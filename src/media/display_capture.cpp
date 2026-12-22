// WinRT is loaded at run time for systems without it.
#include "media_internal.h"
#include <d3d11.h>
#include <dxgi.h>
#include <dwmapi.h>
#include <roapi.h>
#include <winstring.h>
#include <inspectable.h>
#include <windows.graphics.capture.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <thread>
#include <yurba/display/d3d11.h>

#pragma comment(lib, "dwmapi.lib")
#pragma comment(lib, "d3d11.lib")

namespace yurba::html::js::media
{
	namespace wgc = ABI::Windows::Graphics::Capture;
	namespace wdx = ABI::Windows::Graphics::DirectX;
	namespace wd3d = ABI::Windows::Graphics::DirectX::Direct3D11;

	namespace
	{
		std::string utf8(const std::wstring& w)
		{
			if(w.empty()) return {};

			int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), int(w.size()), nullptr, 0, nullptr, nullptr);
			std::string s(size_t(n), '\0');
			WideCharToMultiByte(CP_UTF8, 0, w.c_str(), int(w.size()), s.data(), n, nullptr, nullptr);
			return s;
		}

		struct winrt_api
		{
				decltype(&RoGetActivationFactory) factory = nullptr;
				decltype(&WindowsCreateString) create_str = nullptr;
				decltype(&WindowsDeleteString) delete_str = nullptr;
				HRESULT(WINAPI* create_device)(IDXGIDevice*, IInspectable**) = nullptr;
				bool ok = false;
		};

		const winrt_api& api()
		{
			static winrt_api a = []
			{
				winrt_api r;
				HMODULE combase = LoadLibraryW(L"combase.dll");
				HMODULE d3d = LoadLibraryW(L"d3d11.dll");
				if(!combase || !d3d) return r;

				r.factory = (decltype(&RoGetActivationFactory)) GetProcAddress(combase, "RoGetActivationFactory");
				r.create_str = (decltype(&WindowsCreateString)) GetProcAddress(combase, "WindowsCreateString");
				r.delete_str = (decltype(&WindowsDeleteString)) GetProcAddress(combase, "WindowsDeleteString");
				r.create_device =
					(HRESULT(WINAPI*)(IDXGIDevice*, IInspectable**)) GetProcAddress(d3d, "CreateDirect3D11DeviceFromDXGIDevice");

				r.ok = r.factory && r.create_str && r.delete_str && r.create_device;
				return r;
			}();
			return a;
		}

		template<class T>
		HRESULT activation_factory(const wchar_t* name, ComPtr<T>& out)
		{
			const auto& a = api();
			if(!a.ok) return E_NOTIMPL;

			HSTRING s = nullptr;
			HRESULT hr = a.create_str(name, UINT32(wcslen(name)), &s);
			if(FAILED(hr)) return hr;

			hr = a.factory(s, __uuidof(T), reinterpret_cast<void**>(out.ReleaseAndGetAddressOf()));
			a.delete_str(s);
			return hr;
		}

		void close_winrt(IUnknown* obj)
		{
			if(!obj) return;

			ComPtr<ABI::Windows::Foundation::IClosable> c;
			if(SUCCEEDED(obj->QueryInterface(IID_PPV_ARGS(&c)))) c->Close();
		}

		std::vector<HMONITOR> monitors()
		{
			std::vector<HMONITOR> out;
			EnumDisplayMonitors(
				nullptr, nullptr,
				[](HMONITOR m, HDC, LPRECT, LPARAM p) -> BOOL
				{
					reinterpret_cast<std::vector<HMONITOR>*>(p)->push_back(m);
					return TRUE;
				},
				reinterpret_cast<LPARAM>(&out));
			return out;
		}

		bool shareable_window(HWND hwnd)
		{
			if(!IsWindowVisible(hwnd)) return false;

			LONG ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
			if(ex & WS_EX_TOOLWINDOW) return false;
			if(GetWindow(hwnd, GW_OWNER) && !(ex & WS_EX_APPWINDOW)) return false;

			DWORD cloaked = 0;
			if(SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked) return false;

			wchar_t cls[64] = {};
			GetClassNameW(hwnd, cls, 64);

			for(const wchar_t* skip : {L"Progman", L"Button", L"Shell_TrayWnd", L"Shell_SecondaryTrayWnd", L"WorkerW"})
			{
				if(!wcscmp(cls, skip)) return false;
			}

			return GetWindowTextLengthW(hwnd) > 0;
		}

		// "screen:N:0" -> monitor N; "window:HWND:0" -> that window
		bool parse_id(const std::string& id, HMONITOR& monitor, HWND& window)
		{
			monitor = nullptr;
			window = nullptr;
			if(id.starts_with("screen:"))
			{
				size_t index = size_t(strtoul(id.c_str() + 7, nullptr, 10));
				auto list = monitors();
				if(index >= list.size()) return false;

				monitor = list[index];
				return true;
			}
			if(id.starts_with("window:"))
			{
				window = reinterpret_cast<HWND>(uintptr_t(strtoull(id.c_str() + 7, nullptr, 10)));
				return IsWindow(window) != FALSE;
			}
			return false;
		}

		// without the invisible resize borders
		RECT window_bounds(HWND hwnd)
		{
			RECT rc = {};
			if(FAILED(DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &rc, sizeof(rc))) || rc.right <= rc.left)
				GetWindowRect(hwnd, &rc);
			return rc;
		}

		// width, height 0 = source size; top-down opaque BGRA
		bool gdi_grab(HMONITOR monitor, HWND window, int width, int height, std::vector<uint8_t>& out, int& out_w, int& out_h)
		{
			RECT src = {};

			if(monitor)
			{
				MONITORINFO mi = {sizeof(mi)};
				if(!GetMonitorInfoW(monitor, &mi)) return false;
				src = mi.rcMonitor;
			}
			else
			{
				if(!IsWindow(window) || IsIconic(window) || IsHungAppWindow(window)) return false;
				src = window_bounds(window);
			}

			int sw = src.right - src.left;
			int sh = src.bottom - src.top;
			if(sw <= 0 || sh <= 0) return false;

			if(width <= 0 || height <= 0)
			{
				width = sw;
				height = sh;
			}

			HDC screen = GetDC(nullptr);
			HDC dst = CreateCompatibleDC(screen);

			BITMAPINFO bi = {};
			bi.bmiHeader.biSize = sizeof(bi.bmiHeader);
			bi.bmiHeader.biWidth = width;
			bi.bmiHeader.biHeight = -height;
			bi.bmiHeader.biPlanes = 1;
			bi.bmiHeader.biBitCount = 32;
			bi.bmiHeader.biCompression = BI_RGB;

			void* bits = nullptr;
			HBITMAP bmp = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);

			bool ok = false;
			if(bmp && bits)
			{
				HGDIOBJ old = SelectObject(dst, bmp);
				SetStretchBltMode(dst, HALFTONE);
				SetBrushOrgEx(dst, 0, 0, nullptr);

				if(monitor)
				{
					ok = width == sw && height == sh
					         ? BitBlt(dst, 0, 0, sw, sh, screen, src.left, src.top, SRCCOPY | CAPTUREBLT) != FALSE
					         : StretchBlt(dst, 0, 0, width, height, screen, src.left, src.top, sw, sh, SRCCOPY | CAPTUREBLT) != FALSE;
				}
				else
				{
					RECT wr;
					GetWindowRect(window, &wr);

					int ww = wr.right - wr.left;
					int wh = wr.bottom - wr.top;

					HDC full = CreateCompatibleDC(screen);
					HBITMAP fullbmp = CreateCompatibleBitmap(screen, ww, wh);

					if(full && fullbmp)
					{
						HGDIOBJ old_full = SelectObject(full, fullbmp);
						if(PrintWindow(window, full, 2 /* PW_RENDERFULLCONTENT */))
						{
							int ox = src.left - wr.left;
							int oy = src.top - wr.top;
							ok = width == sw && height == sh ? BitBlt(dst, 0, 0, sw, sh, full, ox, oy, SRCCOPY) != FALSE
							                                 : StretchBlt(dst, 0, 0, width, height, full, ox, oy, sw, sh, SRCCOPY) != FALSE;
						}
						SelectObject(full, old_full);
					}

					if(fullbmp) DeleteObject(fullbmp);
					if(full) DeleteDC(full);
				}

				GdiFlush();

				if(ok)
				{
					out.assign(static_cast<uint8_t*>(bits), static_cast<uint8_t*>(bits) + size_t(width) * height * 4);
					for(size_t i = 3; i < out.size(); i += 4)
						out[i] = 255;
					out_w = width;
					out_h = height;
				}

				SelectObject(dst, old);
			}

			if(bmp) DeleteObject(bmp);
			DeleteDC(dst);
			ReleaseDC(nullptr, screen);

			return ok;
		}

		class display_source : public html::capture_source
		{
				std::thread m_thread;
				std::atomic<bool> m_stop{false};
				std::atomic<bool> m_ended{false};
				mutable std::mutex m_lock;
				html::capture_frame m_frame;
				html::capture_settings m_settings;
				HMONITOR m_monitor = nullptr;
				HWND m_window = nullptr;
				double m_fps = 30;

			public:
				~display_source() override
				{
					m_stop = true;
					if(m_thread.joinable()) m_thread.join();
				}

				int kind() const override { return html::capture_display; }

				bool ended() const override { return m_ended; }

				html::capture_settings settings() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_settings;
				}

				html::capture_capabilities capabilities() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					html::capture_capabilities c;

					c.min_width = c.min_height = 1;
					c.max_width = m_settings.width;
					c.max_height = m_settings.height;
					c.max_frame_rate = 60;
					return c;
				}

				html::capture_frame frame() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_frame;
				}

				bool open(const html::capture_request& req, std::string& error)
				{
					error = "NotFoundError";
					if(!parse_id(req.device_id, m_monitor, m_window)) return false;

					error = "NotReadableError";
					if(req.frame_rate > 0) m_fps = std::min(60.0, std::max(1.0, req.frame_rate));

					m_settings.device_id = req.device_id;
					m_settings.label = req.device_id;
					m_settings.display_surface = m_monitor ? "monitor" : "window";
					m_settings.frame_rate = m_fps;

					std::mutex lock;
					std::condition_variable cv;
					int state = 0; // 1 ok, 2 failed

					auto started = [&](bool ok)
					{
						std::lock_guard<std::mutex> guard(lock);
						state = ok ? 1 : 2;
						cv.notify_all();
					};

					m_thread = std::thread(
						[this, started]
						{
							HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
							if(!run_wgc(started)) run_gdi(started);
							if(SUCCEEDED(com)) CoUninitialize();
						});

					std::unique_lock<std::mutex> l(lock);
					cv.wait(l, [&] { return state != 0; });

					if(state != 1)
					{
						l.unlock();
						m_thread.join();
						return false;
					}

					return true;
				}

			private:
				void publish(std::shared_ptr<std::vector<uint8_t>> px, int w, int h)
				{
					std::lock_guard<std::mutex> guard(m_lock);
					m_frame.width = w;
					m_frame.height = h;
					m_frame.pixels = std::move(px);
					m_frame.seq++;
					m_settings.width = w;
					m_settings.height = h;
				}

				bool gone() const { return m_window && (!IsWindow(m_window)); }

				static int64_t now_us()
				{
					return std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now().time_since_epoch())
					    .count();
				}

				// false if unavailable; started hasn't been called then
				template<class F>
				bool run_wgc(F& started)
				{
					const auto& a = api();
					if(!a.ok) return false;

					// the system's default GPU, hardware only
					yurba::display::d3d11::device::options o;
					o.choice = yurba::display::gpu_preference::system_default;
					o.allow_warp = false;
					o.max_frame_latency = 0;

					auto display_dev = yurba::display::d3d11::device::create(o);
					if(!display_dev) return false;

					ComPtr<ID3D11Device> dev = display_dev->d3d();
					ComPtr<ID3D11DeviceContext> ctx = display_dev->context();
					ComPtr<IDXGIDevice> dxgi;
					ComPtr<IInspectable> insp;
					ComPtr<wd3d::IDirect3DDevice> rtdev;
					if(FAILED(dev.As(&dxgi)) || FAILED(a.create_device(dxgi.Get(), &insp)) || FAILED(insp.As(&rtdev))) return false;

					ComPtr<IGraphicsCaptureItemInterop> interop;
					ComPtr<wgc::IGraphicsCaptureItem> item;
					if(FAILED(activation_factory(RuntimeClass_Windows_Graphics_Capture_GraphicsCaptureItem, interop))) return false;

					HRESULT hr = m_window ? interop->CreateForWindow(m_window, __uuidof(wgc::IGraphicsCaptureItem),
					                                                 reinterpret_cast<void**>(item.GetAddressOf()))
					                      : interop->CreateForMonitor(m_monitor, __uuidof(wgc::IGraphicsCaptureItem),
					                                                  reinterpret_cast<void**>(item.GetAddressOf()));
					if(FAILED(hr) || !item) return false;

					ABI::Windows::Graphics::SizeInt32 size = {};
					item->get_Size(&size);

					ComPtr<wgc::IDirect3D11CaptureFramePoolStatics2> statics;
					ComPtr<wgc::IDirect3D11CaptureFramePool> pool;
					ComPtr<wgc::IGraphicsCaptureSession> session;
					const auto fmt = wdx::DirectXPixelFormat_B8G8R8A8UIntNormalized;

					if(FAILED(activation_factory(RuntimeClass_Windows_Graphics_Capture_Direct3D11CaptureFramePool, statics)) ||
					   FAILED(statics->CreateFreeThreaded(rtdev.Get(), fmt, 2, size, &pool)) ||
					   FAILED(pool->CreateCaptureSession(item.Get(), &session)))
						return false;

					ComPtr<wgc::IGraphicsCaptureSession2> session2;
					if(SUCCEEDED(session.As(&session2))) session2->put_IsCursorCaptureEnabled(TRUE);

					if(FAILED(session->StartCapture()))
					{
						close_winrt(session.Get());
						close_winrt(pool.Get());
						return false;
					}

					started(true);

					ComPtr<ID3D11Texture2D> latest;
					ComPtr<ID3D11Texture2D> staging;
					int lw = 0;
					int lh = 0;
					bool dirty = false;

					// microseconds from the performance counter: GetTickCount64 steps by 15.6 ms (30 fps came out as 21)
					int64_t due = 0;
					const auto period = int64_t(1e6 / m_fps);

					while(!m_stop)
					{
						ComPtr<wgc::IDirect3D11CaptureFrame> frame;
						if(FAILED(pool->TryGetNextFrame(&frame)))
						{
							m_ended = true;
							break;
						}

						if(frame)
						{
							ABI::Windows::Graphics::SizeInt32 cs = {};
							frame->get_ContentSize(&cs);

							ComPtr<wd3d::IDirect3DSurface> surface;
							ComPtr<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess> access;
							ComPtr<ID3D11Texture2D> tex;
							if(SUCCEEDED(frame->get_Surface(&surface)) && SUCCEEDED(surface.As(&access)) &&
							   SUCCEEDED(access->GetInterface(IID_PPV_ARGS(&tex))))
							{
								D3D11_TEXTURE2D_DESC desc;
								tex->GetDesc(&desc);

								int w = std::min<int>(cs.Width, desc.Width);
								int h = std::min<int>(cs.Height, desc.Height);

								if(w > 0 && h > 0)
								{
									if(!latest || w != lw || h != lh)
									{
										D3D11_TEXTURE2D_DESC d = {};
										d.Width = UINT(w);
										d.Height = UINT(h);
										d.MipLevels = d.ArraySize = 1;
										d.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
										d.SampleDesc.Count = 1;
										d.Usage = D3D11_USAGE_DEFAULT;

										latest.Reset();
										staging.Reset();
										dev->CreateTexture2D(&d, nullptr, &latest);
										d.Usage = D3D11_USAGE_STAGING;
										d.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
										dev->CreateTexture2D(&d, nullptr, &staging);

										lw = w;
										lh = h;

										// both or neither: an old-size frame must not be copied
										if(!latest || !staging)
										{
											latest.Reset();
											staging.Reset();
											dirty = false;
										}
									}
									if(latest)
									{
										D3D11_BOX box = {0, 0, 0, UINT(w), UINT(h), 1};
										ctx->CopySubresourceRegion(latest.Get(), 0, 0, 0, 0, tex.Get(), 0, &box);
										dirty = true;
									}
								}
							}

							close_winrt(frame.Get());

							if(cs.Width != size.Width || cs.Height != size.Height)
							{
								size = cs;
								if(size.Width > 0 && size.Height > 0) pool->Recreate(rtdev.Get(), fmt, 2, size);
							}
						}

						int64_t now = now_us();

						if(dirty && staging && latest && now >= due)
						{
							dirty = false;

							// keep the cadence: a frame late by less than a period doesn't delay the next one
							due = now - due < period ? due + period : now + period;

							ctx->CopyResource(staging.Get(), latest.Get());

							D3D11_MAPPED_SUBRESOURCE map;
							if(SUCCEEDED(ctx->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &map)))
							{
								auto px = std::make_shared<std::vector<uint8_t>>(size_t(lw) * lh * 4);

								for(int y = 0; y < lh; y++)
								{
									memcpy(px->data() + size_t(y) * lw * 4,
									       static_cast<const uint8_t*>(map.pData) + size_t(y) * map.RowPitch, size_t(lw) * 4);
								}
								ctx->Unmap(staging.Get(), 0);

								for(size_t i = 3; i < px->size(); i += 4)
									(*px)[i] = 255;

								publish(std::move(px), lw, lh);
							}
						}

						if(gone())
						{
							m_ended = true;
							break;
						}

						if(!frame) Sleep(4);
					}

					close_winrt(session.Get());
					close_winrt(pool.Get());
					return true;
				}

				template<class F>
				void run_gdi(F& started)
				{
					std::vector<uint8_t> px;
					int w = 0;
					int h = 0;

					// a minimized window delivers frames once restored
					if(!gdi_grab(m_monitor, m_window, 0, 0, px, w, h) && (!m_window || !IsIconic(m_window)))
					{
						started(false);
						return;
					}

					if(w > 0) publish(std::make_shared<std::vector<uint8_t>>(std::move(px)), w, h);
					started(true);

					const auto period = int64_t(1e6 / m_fps);
					while(!m_stop)
					{
						int64_t t0 = now_us();

						if(gone())
						{
							m_ended = true;
							break;
						}

						if(gdi_grab(m_monitor, m_window, 0, 0, px, w, h))
							publish(std::make_shared<std::vector<uint8_t>>(std::move(px)), w, h);

						int64_t spent = now_us() - t0;
						Sleep(spent < period ? DWORD((period - spent + 999) / 1000) : 1);
					}
				}
		};
	} // namespace

	namespace
	{
		void set_rect(display_item& d, const RECT& r)
		{
			d.left = r.left;
			d.top = r.top;
			d.right = r.right;
			d.bottom = r.bottom;
		}
	} // namespace

	std::vector<display_item> display_list()
	{
		std::vector<display_item> out;
		auto list = monitors();
		for(size_t i = 0; i < list.size(); i++)
		{
			MONITORINFO mi = {sizeof(mi)};
			if(!GetMonitorInfoW(list[i], &mi)) continue;

			display_item d;
			d.id = "screen:" + std::to_string(i) + ":0";
			d.monitor = true;
			d.primary = (mi.dwFlags & MONITORINFOF_PRIMARY) != 0;
			set_rect(d, mi.rcMonitor);
			out.push_back(d);
		}

		EnumWindows(
			[](HWND hwnd, LPARAM p) -> BOOL
			{
				if(!shareable_window(hwnd)) return TRUE;

				auto& out = *reinterpret_cast<std::vector<display_item>*>(p);

				display_item d;
				d.id = "window:" + std::to_string(reinterpret_cast<uintptr_t>(hwnd)) + ":0";

				int len = GetWindowTextLengthW(hwnd);
				std::wstring title(size_t(len) + 1, L'\0');
				title.resize(size_t(GetWindowTextW(hwnd, title.data(), len + 1)));
				d.title = utf8(title);
				d.minimized = IsIconic(hwnd) != FALSE;
				set_rect(d, window_bounds(hwnd));

				DWORD process = 0;
				GetWindowThreadProcessId(hwnd, &process);
				d.process = process;

				if(!d.minimized && (d.right - d.left < 2 || d.bottom - d.top < 2)) return TRUE;

				DWORD_PTR icon = 0;
				if(!SendMessageTimeoutW(hwnd, WM_GETICON, ICON_SMALL2, 0, SMTO_ABORTIFHUNG, 50, &icon) || !icon)
				{
					if(!SendMessageTimeoutW(hwnd, WM_GETICON, ICON_BIG, 0, SMTO_ABORTIFHUNG, 50, &icon)) icon = 0;
				}

				if(!icon) icon = DWORD_PTR(GetClassLongPtrW(hwnd, GCLP_HICONSM));
				if(!icon) icon = DWORD_PTR(GetClassLongPtrW(hwnd, GCLP_HICON));

				d.icon = uintptr_t(icon);
				out.push_back(d);
				return TRUE;
			},
			reinterpret_cast<LPARAM>(&out));

		return out;
	}

	bool display_thumbnail(const std::string& id, int max_width, int max_height, std::vector<uint8_t>& bgra, int& width, int& height)
	{
		HMONITOR monitor;
		HWND window;
		if(!parse_id(id, monitor, window)) return false;

		RECT src = {};
		if(monitor)
		{
			MONITORINFO mi = {sizeof(mi)};
			if(!GetMonitorInfoW(monitor, &mi)) return false;
			src = mi.rcMonitor;
		}
		else
		{
			src = window_bounds(window);
		}

		double sw = src.right - src.left;
		double sh = src.bottom - src.top;
		if(sw <= 0 || sh <= 0) return false;

		double k = std::min({1.0, max_width / sw, max_height / sh});
		return gdi_grab(monitor, window, std::max(1, int(sw * k + 0.5)), std::max(1, int(sh * k + 0.5)), bgra, width, height);
	}

	std::shared_ptr<html::capture_source> display_open(const html::capture_request& req, std::string& error)
	{
		auto src = std::make_shared<display_source>();
		if(!src->open(req, error)) return nullptr;
		return src;
	}
} // namespace yurba::html::js::media
