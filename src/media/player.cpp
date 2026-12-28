// <video> and <audio>: IMFMediaEngine in frame server mode; MediaSource through "yb-mse:" URLs.
#include "media_internal.h"
#include <dxgi1_4.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mferror.h>
#include <mfmediaengine.h>
#include <mfreadwrite.h>
#include <atomic>
#include <thread>
#include <algorithm>
#include <condition_variable>
#include <deque>
#include <map>
#include <mutex>
#include <yurba/display/d3d11.h>

#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfuuid.lib")
#pragma comment(lib, "mfreadwrite.lib")

namespace yurba::html::js::media
{
	namespace
	{
		// for frames read into memory when the engine has no device
		IWICImagingFactory* wic_factory()
		{
			static ComPtr<IWICImagingFactory> factory = []
			{
				ComPtr<IWICImagingFactory> made;
				CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&made));
				return made;
			}();
			return factory.Get();
		}

		// Media Foundation stays started until exit; the device manager follows the drawing device
		struct media_globals
		{
				std::mutex lock;
				bool started = false;
				bool failed = false;
				ComPtr<IMFDXGIDeviceManager> manager;
				UINT token = 0;
				uint64_t generation = 0;
				// the decoders' device (decoder_device): null when they share the drawing device
				ComPtr<ID3D11Device> decoder;
				ComPtr<IMFMediaEngine> probe;              // canPlayType
				ComPtr<IMFMediaSourceExtension> mse_probe; // MediaSource.isTypeSupported
				std::map<std::string, std::string> answers;
				uint64_t decoder_luid = 0; // with a frame_sink: the adapter whoever shows the frames draws with
				// with a frame_sink: that adapter has no device a decoder can use (software drawing): the frames go as pixels.
				// decoder then stays what it was, for the engines on it.
				bool as_pixels = false;

				static media_globals& get()
				{
					// never freed: at exit the driver would wait for its threads while Media Foundation unloads a decoder on
					// another one, and neither ends
					static media_globals& g = *new media_globals;
					return g;
				}
		};

		// Media Foundation needs the MTA
		bool com_ready()
		{
			thread_local HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
			return SUCCEEDED(hr) || hr == RPC_E_CHANGED_MODE;
		}

		bool mf_start()
		{
			if(!com_ready()) return false;

			auto& g = media_globals::get();
			std::lock_guard<std::mutex> guard(g.lock);

			if(!g.started && !g.failed)
			{
				if(mf_available() && SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_FULL)))
					g.started = true;
				else
					g.failed = true;
			}

			return g.started;
		}

		ComPtr<ID3D11Device> device_on(IDXGIAdapter* adapter);

		// A device of the decoders' own on the drawing device's adapter. Starting a decoder (a 4K video coming back into
		// view after it gave its decoder up, media_player::suspend_playing) allocates its surfaces for 100-200 ms while
		// holding its device: on the drawing device that stopped the tiles and the compositor for as long. Frames come
		// over through a shared texture (mf_player::transfer_frame). YURBA_HTML_VIDEO_SHARED_DEVICE=1: the drawing device.
		ComPtr<ID3D11Device> decoder_device(ID3D11Device* drawing)
		{
			static const bool shared = getenv("YURBA_HTML_VIDEO_SHARED_DEVICE") != nullptr;
			if(shared) return nullptr;

			ComPtr<IDXGIDevice> dxgi;
			ComPtr<IDXGIAdapter> adapter;
			if(FAILED(drawing->QueryInterface(IID_PPV_ARGS(&dxgi))) || FAILED(dxgi->GetAdapter(&adapter))) return nullptr;

			return device_on(adapter.Get());
		}

		// the adapter of the process that shows the frames (frame_sink)
		ComPtr<ID3D11Device> decoder_device(uint64_t luid)
		{
			ComPtr<IDXGIFactory4> factory;
			ComPtr<IDXGIAdapter> adapter;
			LUID id = {(DWORD) luid, (LONG) (luid >> 32)};
			if(!luid || FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))) ||
			   FAILED(factory->EnumAdapterByLuid(id, IID_PPV_ARGS(&adapter))))
				return nullptr;

			return device_on(adapter.Get());
		}

		// on that adapter and no other, with video support; null when either can't be had (software decoding then)
		ComPtr<ID3D11Device> device_on(IDXGIAdapter* adapter)
		{
			DXGI_ADAPTER_DESC desc{};
			if(!adapter || FAILED(adapter->GetDesc(&desc))) return nullptr;

			const uint64_t luid = ((uint64_t) (uint32_t) desc.AdapterLuid.HighPart << 32) | desc.AdapterLuid.LowPart;

			yurba::display::d3d11::device::options o;
			o.adapter_luid = luid;
			o.choice = yurba::display::gpu_preference::system_default;
			o.allow_warp = false;
			o.video = true;
			// Media Foundation's threads and ours use it
			o.multithread_protected = true;
			o.max_frame_latency = 0;

			auto dev = yurba::display::d3d11::device::create(o);
			if(!dev || dev->adapter_luid() != luid) return nullptr;

			ComPtr<ID3D11VideoDevice> video;
			if(FAILED(dev->d3d()->QueryInterface(IID_PPV_ARGS(&video)))) return nullptr;

			return dev->d3d();
		}

		// nullptr: software decoding
		ComPtr<IMFDXGIDeviceManager> device_manager()
		{
			auto& g = media_globals::get();
			if(auto sink = current_frame_sink())
			{
				const uint64_t luid = sink->adapter();
				std::lock_guard<std::mutex> guard(g.lock);
				if(!g.manager && FAILED(MFCreateDXGIDeviceManager(&g.token, &g.manager))) return nullptr;

				if(g.decoder_luid != luid || (!g.as_pixels && (!g.decoder || FAILED(g.decoder->GetDeviceRemovedReason()))))
				{
					ComPtr<ID3D11Device> dev = decoder_device(luid);
					g.as_pixels = !dev || FAILED(g.manager->ResetDevice(dev.Get(), g.token));
					if(!g.as_pixels) g.decoder = dev;
					g.decoder_luid = luid;
				}

				return g.as_pixels ? nullptr : g.manager;
			}
			uint64_t gen = 0;
			ComPtr<ID3D11Device> dev = display::frame_device(&gen);
			std::lock_guard<std::mutex> guard(g.lock);
			if(!dev) return nullptr;

			if(!g.manager && FAILED(MFCreateDXGIDeviceManager(&g.token, &g.manager))) return nullptr;

			if(g.generation != gen)
			{
				g.decoder = decoder_device(dev.Get());
				if(FAILED(g.manager->ResetDevice(g.decoder ? g.decoder.Get() : dev.Get(), g.token))) return nullptr;
				g.generation = gen;
			}

			return g.manager;
		}

		// the decoders' own device, or null when they decode on the drawing device
		ComPtr<ID3D11Device> current_decoder_device()
		{
			auto& g = media_globals::get();
			std::lock_guard<std::mutex> guard(g.lock);
			return g.decoder;
		}

		bool frames_as_pixels()
		{
			auto& g = media_globals::get();
			std::lock_guard<std::mutex> guard(g.lock);
			return g.as_pixels;
		}

		BSTR bstr(const std::string& s)
		{
			int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
			BSTR b = SysAllocStringLen(nullptr, n);
			if(b && n) MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), b, n);
			return b;
		}

		struct bstr_holder
		{
				BSTR b;

				explicit bstr_holder(const std::string& s) : b(bstr(s)) {}

				~bstr_holder() { SysFreeString(b); }

				operator BSTR() const { return b; }
		};

		std::vector<html::media_time_range> ranges(IMFMediaTimeRange* r)
		{
			std::vector<html::media_time_range> out;
			if(!r) return out;

			DWORD n = r->GetLength();
			for(DWORD i = 0; i < n; i++)
			{
				html::media_time_range t;
				if(SUCCEEDED(r->GetStart(i, &t.start)) && SUCCEEDED(r->GetEnd(i, &t.end))) out.push_back(t);
			}

			return out;
		}

		template<class I>
		class com_object : public I
		{
				std::atomic<ULONG> m_refs{1};

			public:
				virtual ~com_object() = default;

				STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override
				{
					if(!ppv) return E_POINTER;

					if(riid == __uuidof(IUnknown) || riid == __uuidof(I))
					{
						*ppv = static_cast<I*>(this);
						this->AddRef();
						return S_OK;
					}

					*ppv = nullptr;
					return E_NOINTERFACE;
				}

				STDMETHODIMP_(ULONG) AddRef() override { return ++m_refs; }

				STDMETHODIMP_(ULONG) Release() override
				{
					ULONG r = --m_refs;
					if(!r) delete this;
					return r;
				}
		};

		// called on Media Foundation threads; the client is dropped at shutdown, so late callbacks go nowhere
		struct event_sink
		{
				std::mutex lock;
				std::shared_ptr<html::media_client> client;
				// a resumed engine is catching up with the suspended state: its load events are hidden from the page (engine_notify)
				std::atomic<bool> holding{false};
				std::atomic<bool> restore_seek{false}; // catch-up ends at the seeked event
				std::atomic<bool> quiet_play{false};   // resumed after suspend_playing: no play events
				// events to come for settings the page made before (new_engine)
				std::atomic<int> quiet_volume{0};
				std::atomic<int> quiet_rate{0};

				void send(int event, int sb, double value)
				{
					std::shared_ptr<html::media_client> c;
					{
						std::lock_guard<std::mutex> guard(lock);
						c = client;
					}
					if(c) c->media_event(event, sb, value);
				}

				void drop()
				{
					std::lock_guard<std::mutex> guard(lock);
					client.reset();
				}
		};

		class engine_notify : public com_object<IMFMediaEngineNotify>
		{
				std::shared_ptr<event_sink> m_sink;

			public:
				explicit engine_notify(std::shared_ptr<event_sink> sink) : m_sink(std::move(sink)) {}

				STDMETHODIMP EventNotify(DWORD event, DWORD_PTR param1, DWORD param2) override
				{
					std::atomic<int>* quiet = event == MF_MEDIA_ENGINE_EVENT_VOLUMECHANGE ? &m_sink->quiet_volume
					                          : event == MF_MEDIA_ENGINE_EVENT_RATECHANGE ? &m_sink->quiet_rate
					                                                                      : nullptr;

					if(quiet && *quiet > 0)
					{
						--*quiet;
						return S_OK;
					}

					// playing again after suspend_playing: the page never saw it stop
					if(m_sink->quiet_play && (event == MF_MEDIA_ENGINE_EVENT_PLAY || event == MF_MEDIA_ENGINE_EVENT_PLAYING))
					{
						if(event == MF_MEDIA_ENGINE_EVENT_PLAYING) m_sink->quiet_play = false;
						return S_OK;
					}

					if(m_sink->holding)
					{
						// restored position reached: the page sees events from the next one on
						if(event == MF_MEDIA_ENGINE_EVENT_SEEKED || (event == MF_MEDIA_ENGINE_EVENT_CANPLAY && !m_sink->restore_seek))
						{
							m_sink->holding = false;
							return S_OK;
						}
						if(event == MF_MEDIA_ENGINE_EVENT_ERROR) m_sink->holding = false;
						// play requests and frames still go through
						else if(event != MF_MEDIA_ENGINE_EVENT_PLAY && event != MF_MEDIA_ENGINE_EVENT_PLAYING &&
						        event != MF_MEDIA_ENGINE_EVENT_PAUSE && event != MF_MEDIA_ENGINE_EVENT_ENDED &&
						        event != MF_MEDIA_ENGINE_EVENT_FORMATCHANGE && event != MF_MEDIA_ENGINE_EVENT_FIRSTFRAMEREADY)
							return S_OK;
					}

					if(event >= MF_MEDIA_ENGINE_EVENT_LOADSTART && event <= MF_MEDIA_ENGINE_EVENT_VOLUMECHANGE)
					{
						m_sink->send(static_cast<int>(event), -1, event == MF_MEDIA_ENGINE_EVENT_ERROR ? double(param2) : 0.0);
					}
					else if(event == MF_MEDIA_ENGINE_EVENT_FORMATCHANGE)
					{
						m_sink->send(html::media_ev_format_change, -1, 0);
					}
					else if(event == MF_MEDIA_ENGINE_EVENT_FIRSTFRAMEREADY)
					{
						m_sink->send(html::media_ev_frame_ready, -1, 0);
					}

					(void) param1;
					return S_OK;
				}
		};

		class source_notify : public com_object<IMFMediaSourceExtensionNotify>
		{
				std::shared_ptr<event_sink> m_sink;

			public:
				explicit source_notify(std::shared_ptr<event_sink> sink) : m_sink(std::move(sink)) {}

				void STDMETHODCALLTYPE OnSourceOpen() override { m_sink->send(html::media_ev_source_open, -1, 0); }

				void STDMETHODCALLTYPE OnSourceEnded() override { m_sink->send(html::media_ev_source_ended, -1, 0); }

				void STDMETHODCALLTYPE OnSourceClose() override { m_sink->send(html::media_ev_source_close, -1, 0); }
		};

		// appended data must live until the update ends: Media Foundation reads it later
		struct buffer_state
		{
				std::mutex lock;
				std::deque<std::string> data;

				bool aborted = false;
				std::string kept; // an aborted append may still read its data: kept until the next update ends

				// an aborted append can end once more, during the next update: that end belongs to no update of ours
				bool updating()
				{
					std::lock_guard<std::mutex> guard(lock);
					return !data.empty();
				}

				bool done()
				{
					std::lock_guard<std::mutex> guard(lock);
					if(data.empty()) return false;

					std::string().swap(kept);
					if(aborted) kept = std::move(data.front());
					aborted = false;
					data.pop_front();
					return true;
				}

				void abort()
				{
					std::lock_guard<std::mutex> guard(lock);
					aborted = !data.empty();
				}
		};

		class buffer_notify : public com_object<IMFSourceBufferNotify>
		{
				std::shared_ptr<event_sink> m_sink;
				std::shared_ptr<buffer_state> m_state;
				int m_id;

			public:
				buffer_notify(std::shared_ptr<event_sink> sink, std::shared_ptr<buffer_state> state, int id)
					: m_sink(std::move(sink)), m_state(std::move(state)), m_id(id)
				{
				}

				void STDMETHODCALLTYPE OnUpdateStart() override { m_sink->send(html::media_ev_update_start, m_id, 0); }

				void STDMETHODCALLTYPE OnAbort() override { m_sink->send(html::media_ev_update_abort, m_id, 0); }

				void STDMETHODCALLTYPE OnError(HRESULT hr) override
				{
					m_sink->send(html::media_ev_update_error, m_id, double(static_cast<uint32_t>(hr)));
				}

				void STDMETHODCALLTYPE OnUpdate() override
				{
					if(m_state->updating()) m_sink->send(html::media_ev_update, m_id, 0);
				}

				void STDMETHODCALLTYPE OnUpdateEnd() override
				{
					if(m_state->done()) m_sink->send(html::media_ev_update_end, m_id, 0);
				}
		};

		class source_extension : public com_object<IMFMediaEngineExtension>
		{
			public:
				std::mutex lock;
				ComPtr<IUnknown> source;

				STDMETHODIMP CanPlayType(BOOL, BSTR, MF_MEDIA_ENGINE_CANPLAY* answer) override
				{
					*answer = MF_MEDIA_ENGINE_CANPLAY_NOT_SUPPORTED;
					return S_OK;
				}

				STDMETHODIMP BeginCreateObject(BSTR url, IMFByteStream*, MF_OBJECT_TYPE type, IUnknown** cancel, IMFAsyncCallback* callback,
				                               IUnknown* state) override
				{
					if(cancel) *cancel = nullptr;

					ComPtr<IUnknown> src;
					{
						std::lock_guard<std::mutex> guard(lock);
						src = source;
					}

					if(type != MF_OBJECT_MEDIASOURCE || !url || wcsncmp(url, L"yb-mse:", 7) != 0 || !src) return MF_E_UNSUPPORTED_SCHEME;

					ComPtr<IMFAsyncResult> result;
					HRESULT hr = MFCreateAsyncResult(src.Get(), callback, state, &result);
					if(FAILED(hr)) return hr;

					result->SetStatus(S_OK);
					return MFInvokeCallback(result.Get());
				}

				STDMETHODIMP CancelObjectCreation(IUnknown*) override { return S_OK; }

				STDMETHODIMP EndCreateObject(IMFAsyncResult* result, IUnknown** object) override
				{
					if(!object) return E_POINTER;
					*object = nullptr;

					HRESULT hr = result->GetStatus();
					if(FAILED(hr)) return hr;

					return result->GetObject(object);
				}
		};

		// async reads get their own work queue: a read blocked on the network mustn't stall Media Foundation's
		class read_op : public com_object<IUnknown>
		{
			public:
				BYTE* buf = nullptr;
				ULONG size = 0;
				ULONG done = 0;
				QWORD pos = 0;
		};

		class resource_stream : public IMFByteStream, public IMFAttributes, public IMFAsyncCallback
		{
				std::atomic<ULONG> m_refs{1};
				std::shared_ptr<html::media_resource> m_res;
				ComPtr<IMFAttributes> m_attrs;
				std::mutex m_lock;
				QWORD m_pos = 0;
				DWORD m_queue = 0;
				bool m_queue_ok = false;

				HRESULT read_at(QWORD pos, BYTE* buf, ULONG size, ULONG* done)
				{
					*done = 0;
					while(*done < size)
					{
						int64_t n = m_res->read(pos + *done, buf + *done, size - *done);
						if(n < 0) return *done ? S_OK : E_FAIL;
						if(n == 0) break;
						*done += static_cast<ULONG>(n);
					}
					return S_OK;
				}

			public:
				resource_stream(std::shared_ptr<html::media_resource> res, const std::string& url) : m_res(std::move(res))
				{
					MFCreateAttributes(&m_attrs, 2);

					std::string type = m_res->content_type();
					if(!type.empty())
					{
						bstr_holder t(type.substr(0, type.find(';')));
						m_attrs->SetString(MF_BYTESTREAM_CONTENT_TYPE, t);
					}

					bstr_holder u(url);
					m_attrs->SetString(MF_BYTESTREAM_ORIGIN_NAME, u);

					m_queue_ok = SUCCEEDED(MFAllocateWorkQueue(&m_queue));
				}

				virtual ~resource_stream()
				{
					if(m_queue_ok) MFUnlockWorkQueue(m_queue);
				}

				void close() { m_res->close(); }

				STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override
				{
					if(!ppv) return E_POINTER;

					if(riid == __uuidof(IUnknown) || riid == __uuidof(IMFByteStream))
						*ppv = static_cast<IMFByteStream*>(this);
					else if(riid == __uuidof(IMFAttributes))
						*ppv = static_cast<IMFAttributes*>(this);
					else if(riid == __uuidof(IMFAsyncCallback))
						*ppv = static_cast<IMFAsyncCallback*>(this);
					else
					{
						*ppv = nullptr;
						return E_NOINTERFACE;
					}

					AddRef();
					return S_OK;
				}

				STDMETHODIMP_(ULONG) AddRef() override { return ++m_refs; }

				STDMETHODIMP_(ULONG) Release() override
				{
					ULONG r = --m_refs;
					if(!r) delete this;
					return r;
				}

				STDMETHODIMP GetCapabilities(DWORD* caps) override
				{
					*caps = MFBYTESTREAM_IS_READABLE | MFBYTESTREAM_IS_SEEKABLE | MFBYTESTREAM_IS_REMOTE;
					return S_OK;
				}

				STDMETHODIMP GetLength(QWORD* length) override
				{
					int64_t n = m_res->size();
					*length = n >= 0 ? static_cast<QWORD>(n) : static_cast<QWORD>(-1);
					return S_OK;
				}

				STDMETHODIMP SetLength(QWORD) override { return E_NOTIMPL; }

				STDMETHODIMP GetCurrentPosition(QWORD* pos) override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					*pos = m_pos;
					return S_OK;
				}

				STDMETHODIMP SetCurrentPosition(QWORD pos) override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					m_pos = pos;
					return S_OK;
				}

				STDMETHODIMP IsEndOfStream(BOOL* end) override
				{
					int64_t n = m_res->size();
					std::lock_guard<std::mutex> guard(m_lock);
					*end = n >= 0 && m_pos >= static_cast<QWORD>(n);
					return S_OK;
				}

				STDMETHODIMP Read(BYTE* buf, ULONG size, ULONG* read) override
				{
					QWORD pos;
					{
						std::lock_guard<std::mutex> guard(m_lock);
						pos = m_pos;
					}

					ULONG done = 0;
					HRESULT hr = read_at(pos, buf, size, &done);
					{
						std::lock_guard<std::mutex> guard(m_lock);
						m_pos = pos + done;
					}

					if(read) *read = done;
					return hr;
				}

				STDMETHODIMP BeginRead(BYTE* buf, ULONG size, IMFAsyncCallback* callback, IUnknown* state) override
				{
					if(!m_queue_ok) return E_FAIL;

					ComPtr<read_op> op;
					op.Attach(new read_op);
					op->buf = buf;
					op->size = size;

					{
						// the position moves now; reads are sequential
						std::lock_guard<std::mutex> guard(m_lock);
						op->pos = m_pos;
						m_pos += size;
					}

					ComPtr<IMFAsyncResult> result;
					HRESULT hr = MFCreateAsyncResult(op.Get(), callback, state, &result);
					if(FAILED(hr)) return hr;

					return MFPutWorkItem2(m_queue, 0, this, result.Get());
				}

				STDMETHODIMP EndRead(IMFAsyncResult* result, ULONG* read) override
				{
					ComPtr<IUnknown> obj;
					HRESULT hr = result->GetObject(&obj);
					if(FAILED(hr)) return hr;

					auto* op = static_cast<read_op*>(obj.Get());
					if(read) *read = op->done;
					return result->GetStatus();
				}

				STDMETHODIMP Write(const BYTE*, ULONG, ULONG*) override { return E_NOTIMPL; }

				STDMETHODIMP BeginWrite(const BYTE*, ULONG, IMFAsyncCallback*, IUnknown*) override { return E_NOTIMPL; }

				STDMETHODIMP EndWrite(IMFAsyncResult*, ULONG*) override { return E_NOTIMPL; }

				STDMETHODIMP Seek(MFBYTESTREAM_SEEK_ORIGIN origin, LONGLONG offset, DWORD, QWORD* current) override
				{
					std::lock_guard<std::mutex> guard(m_lock);

					if(origin == msoBegin)
						m_pos = static_cast<QWORD>(std::max<LONGLONG>(0, offset));
					else
						m_pos = static_cast<QWORD>(std::max<LONGLONG>(0, static_cast<LONGLONG>(m_pos) + offset));

					if(current) *current = m_pos;
					return S_OK;
				}

				STDMETHODIMP Flush() override { return S_OK; }

				STDMETHODIMP Close() override { return S_OK; }

				STDMETHODIMP GetParameters(DWORD*, DWORD*) override { return E_NOTIMPL; }

				STDMETHODIMP Invoke(IMFAsyncResult* work) override
				{
					ComPtr<IUnknown> state;
					work->GetState(&state);

					ComPtr<IMFAsyncResult> caller;
					if(!state || FAILED(state.As(&caller))) return S_OK;

					ComPtr<IUnknown> obj;
					caller->GetObject(&obj);
					auto* op = static_cast<read_op*>(obj.Get());

					HRESULT hr = op ? read_at(op->pos, op->buf, op->size, &op->done) : E_FAIL;

					if(op)
					{
						std::lock_guard<std::mutex> guard(m_lock);
						if(op->done < op->size && m_pos == op->pos + op->size) m_pos = op->pos + op->done;
					}

					caller->SetStatus(hr);
					MFInvokeCallback(caller.Get());
					return S_OK;
				}

				STDMETHODIMP GetItem(REFGUID k, PROPVARIANT* v) override { return m_attrs->GetItem(k, v); }

				STDMETHODIMP GetItemType(REFGUID k, MF_ATTRIBUTE_TYPE* t) override { return m_attrs->GetItemType(k, t); }

				STDMETHODIMP CompareItem(REFGUID k, REFPROPVARIANT v, BOOL* r) override { return m_attrs->CompareItem(k, v, r); }

				STDMETHODIMP Compare(IMFAttributes* a, MF_ATTRIBUTES_MATCH_TYPE t, BOOL* r) override { return m_attrs->Compare(a, t, r); }

				STDMETHODIMP GetUINT32(REFGUID k, UINT32* v) override { return m_attrs->GetUINT32(k, v); }

				STDMETHODIMP GetUINT64(REFGUID k, UINT64* v) override { return m_attrs->GetUINT64(k, v); }

				STDMETHODIMP GetDouble(REFGUID k, double* v) override { return m_attrs->GetDouble(k, v); }

				STDMETHODIMP GetGUID(REFGUID k, GUID* v) override { return m_attrs->GetGUID(k, v); }

				STDMETHODIMP GetStringLength(REFGUID k, UINT32* n) override { return m_attrs->GetStringLength(k, n); }

				STDMETHODIMP GetString(REFGUID k, LPWSTR v, UINT32 n, UINT32* l) override { return m_attrs->GetString(k, v, n, l); }

				STDMETHODIMP GetAllocatedString(REFGUID k, LPWSTR* v, UINT32* l) override { return m_attrs->GetAllocatedString(k, v, l); }

				STDMETHODIMP GetBlobSize(REFGUID k, UINT32* n) override { return m_attrs->GetBlobSize(k, n); }

				STDMETHODIMP GetBlob(REFGUID k, UINT8* b, UINT32 n, UINT32* l) override { return m_attrs->GetBlob(k, b, n, l); }

				STDMETHODIMP GetAllocatedBlob(REFGUID k, UINT8** b, UINT32* n) override { return m_attrs->GetAllocatedBlob(k, b, n); }

				STDMETHODIMP GetUnknown(REFGUID k, REFIID i, LPVOID* p) override { return m_attrs->GetUnknown(k, i, p); }

				STDMETHODIMP SetItem(REFGUID k, REFPROPVARIANT v) override { return m_attrs->SetItem(k, v); }

				STDMETHODIMP DeleteItem(REFGUID k) override { return m_attrs->DeleteItem(k); }

				STDMETHODIMP DeleteAllItems() override { return m_attrs->DeleteAllItems(); }

				STDMETHODIMP SetUINT32(REFGUID k, UINT32 v) override { return m_attrs->SetUINT32(k, v); }

				STDMETHODIMP SetUINT64(REFGUID k, UINT64 v) override { return m_attrs->SetUINT64(k, v); }

				STDMETHODIMP SetDouble(REFGUID k, double v) override { return m_attrs->SetDouble(k, v); }

				STDMETHODIMP SetGUID(REFGUID k, REFGUID v) override { return m_attrs->SetGUID(k, v); }

				STDMETHODIMP SetString(REFGUID k, LPCWSTR v) override { return m_attrs->SetString(k, v); }

				STDMETHODIMP SetBlob(REFGUID k, const UINT8* b, UINT32 n) override { return m_attrs->SetBlob(k, b, n); }

				STDMETHODIMP SetUnknown(REFGUID k, IUnknown* p) override { return m_attrs->SetUnknown(k, p); }

				STDMETHODIMP LockStore() override { return m_attrs->LockStore(); }

				STDMETHODIMP UnlockStore() override { return m_attrs->UnlockStore(); }

				STDMETHODIMP GetCount(UINT32* n) override { return m_attrs->GetCount(n); }

				STDMETHODIMP GetItemByIndex(UINT32 i, GUID* k, PROPVARIANT* v) override { return m_attrs->GetItemByIndex(i, k, v); }

				STDMETHODIMP CopyAllItems(IMFAttributes* d) override { return m_attrs->CopyAllItems(d); }
		};

		// MediaElementAudioSourceNode: the resource decoded again, following the engine's time; the engine is muted
		class tap_reader : public html::audio_capture_reader, public std::enable_shared_from_this<tap_reader>
		{
				// one source being decoded, on a thread of its own
				struct run
				{
						std::atomic<bool> stop{false};
				};

				mutable std::mutex m_lock;
				std::vector<float> m_data; // interleaved
				size_t m_head = 0;
				int m_rate = 48000;
				int m_chans = 2;
				mutable int m_told_chans = 0; // the layout the consumer reads in
				std::shared_ptr<run> m_run;

				size_t frames() const { return (m_data.size() - m_head) / size_t(m_chans); }

				// false: another run or none has the reader
				bool set_format(const run& r, int rate, int chans)
				{
					std::lock_guard<std::mutex> guard(m_lock);
					if(r.stop) return false;

					m_rate = rate;
					m_chans = chans;
					return true;
				}

				void push(const run& r, const float* in, size_t count)
				{
					std::lock_guard<std::mutex> guard(m_lock);
					if(r.stop) return;

					m_data.insert(m_data.end(), in, in + count * m_chans);
					size_t keep = size_t(m_rate) * m_chans;
					if(m_data.size() - m_head > keep) m_head = m_data.size() - keep;
				}

				void drop(const run& r)
				{
					std::lock_guard<std::mutex> guard(m_lock);
					if(r.stop) return;

					m_data.clear();
					m_head = 0;
				}

				static void decode(const std::weak_ptr<tap_reader>& tap, const run& r, IMFMediaEngine* engine, IMFByteStream* stream)
				{
					ComPtr<IMFSourceReader> reader;
					ComPtr<IMFAttributes> attrs;
					MFCreateAttributes(&attrs, 1);
					if(FAILED(MFCreateSourceReaderFromByteStream(stream, attrs.Get(), &reader))) return;

					reader->SetStreamSelection((DWORD) MF_SOURCE_READER_ALL_STREAMS, FALSE);
					reader->SetStreamSelection((DWORD) MF_SOURCE_READER_FIRST_AUDIO_STREAM, TRUE);

					ComPtr<IMFMediaType> type;
					MFCreateMediaType(&type);
					type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
					type->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_Float);
					if(FAILED(reader->SetCurrentMediaType((DWORD) MF_SOURCE_READER_FIRST_AUDIO_STREAM, nullptr, type.Get()))) return;

					ComPtr<IMFMediaType> got;
					if(FAILED(reader->GetCurrentMediaType((DWORD) MF_SOURCE_READER_FIRST_AUDIO_STREAM, &got))) return;

					UINT32 rate = 0;
					UINT32 src_chans = 0;
					got->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &rate);
					got->GetUINT32(MF_MT_AUDIO_NUM_CHANNELS, &src_chans);
					if(!rate || !src_chans) return;

					const size_t chans = std::min<UINT32>(src_chans, 2);
					{
						auto t = tap.lock();
						if(!t || !t->set_format(r, int(rate), int(chans))) return;
					}

					double next = 0;
					bool eos = false;
					std::vector<float> buf;
					while(!r.stop)
					{
						double now = engine->GetCurrentTime();
						bool paused = engine->IsPaused() || engine->IsEnded() || engine->IsSeeking();

						if(std::abs(now - next) > 0.25)
						{
							PROPVARIANT pos;
							PropVariantInit(&pos);
							pos.vt = VT_I8;
							pos.hVal.QuadPart = (LONGLONG) (now * 1e7);
							reader->SetCurrentPosition(GUID_NULL, pos);
							if(auto t = tap.lock()) t->drop(r);
							next = now;
							eos = false;
						}

						if(paused || eos || next > now + 0.08)
						{
							Sleep(8);
							continue;
						}

						DWORD index = 0;
						DWORD flags = 0;
						LONGLONG ts = 0;
						ComPtr<IMFSample> sample;
						if(FAILED(reader->ReadSample((DWORD) MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, &index, &flags, &ts, &sample))) break;

						if(flags & MF_SOURCE_READERF_ENDOFSTREAM)
						{
							eos = true;
							continue;
						}

						if(!sample) continue;

						ComPtr<IMFMediaBuffer> mb;
						if(FAILED(sample->ConvertToContiguousBuffer(&mb))) continue;

						BYTE* p = nullptr;
						DWORD len = 0;
						if(FAILED(mb->Lock(&p, nullptr, &len))) continue;

						size_t count = len / (sizeof(float) * size_t(src_chans));
						const float* f = reinterpret_cast<const float*>(p);
						buf.resize(count * chans);

						for(size_t i = 0; i < count; i++)
						{
							for(size_t c = 0; c < chans; c++)
								buf[i * chans + c] = f[i * src_chans + c];
						}

						mb->Unlock();

						double t0 = ts / 1e7;
						double dur = double(count) / rate;
						size_t skip = t0 < now - 0.02 ? size_t(std::min(dur, now - t0) * rate) : 0;

						if(skip < count)
						{
							if(auto t = tap.lock()) t->push(r, buf.data() + skip * chans, count - skip);
						}

						next = t0 + dur;
					}
				}

			public:
				std::atomic<float> gain{1.0f};

				~tap_reader() override { stop(); }

				int sample_rate() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_rate;
				}

				int channels() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					m_told_chans = m_chans;
					return m_chans;
				}

				bool live() const override { return false; }

				size_t available() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return frames();
				}

				int read(float* out, int count) override
				{
					std::lock_guard<std::mutex> guard(m_lock);

					// out has room for the channels the consumer asked about
					if(m_told_chans != m_chans) return 0;

					size_t n = std::min(size_t(count), frames());
					float g = gain;

					for(size_t i = 0; i < n * m_chans; i++)
						out[i] = m_data[m_head + i] * g;
					m_head += n * m_chans;

					if(m_head > 65536)
					{
						m_data.erase(m_data.begin(), m_data.begin() + ptrdiff_t(m_head));
						m_head = 0;
					}

					return int(n);
				}

				// The thread isn't waited for: it may be in a read that waits for the network, which the engine's thread
				// (the caller) has to ask for. It ends when that read does, at the latest when the resource is closed.
				void stop()
				{
					std::lock_guard<std::mutex> guard(m_lock);
					if(m_run) m_run->stop = true;
					m_run.reset();
					m_data.clear();
					m_head = 0;
				}

				// The source is opened on the thread too: that reads the file's index, which may not be there yet.
				void start(ComPtr<IMFMediaEngine> engine, ComPtr<IMFByteStream> stream)
				{
					stop();

					auto r = std::make_shared<run>();
					{
						std::lock_guard<std::mutex> guard(m_lock);
						m_run = r;
					}

					std::thread(
						[tap = weak_from_this(), r, engine = std::move(engine), stream = std::move(stream)]() mutable
						{
							HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
							decode(tap, *r, engine.Get(), stream.Get());
							stream.Reset();
							engine.Reset();
							if(SUCCEEDED(com)) CoUninitialize();
						})
						.detach();
				}
		};

		std::atomic<int> g_live_players{0};

		class mf_player : public html::media_player, public yurba::display::video_source
		{
				std::shared_ptr<event_sink> m_sink = std::make_shared<event_sink>();
				ComPtr<IMFMediaEngineClassFactory> m_factory;
				ComPtr<IMFMediaEngine> m_engine;
				ComPtr<IMFMediaEngineEx> m_engine_ex;
				ComPtr<source_extension> m_extension;
				ComPtr<IMFMediaSourceExtension> m_source;
				ComPtr<resource_stream> m_stream;

				struct buffer
				{
						ComPtr<IMFSourceBuffer> sb;
						std::shared_ptr<buffer_state> state;
				};

				std::map<int, buffer> m_buffers;
				int m_next_buffer = 1;
				int m_next_source = 1;
				bool m_video = true;
				yurba::display::frame_slot m_slot;
				UINT m_width = 0; // the video's size the texture was made for
				UINT m_height = 0;
				UINT m_tex_width = 0; // the texture's own size
				UINT m_tex_height = 0;
				std::atomic<bool> m_has_frame{false}; // read on the document thread without m_frame_lock
				bool m_page_muted = false;
				bool m_output_muted = false;
				double m_volume = 1;
				std::shared_ptr<html::media_resource> m_resource;
				std::string m_url;
				std::weak_ptr<tap_reader> m_tap;
				bool m_tapped = false;
				std::shared_ptr<html::media_client> m_client;
				// engine settings, kept to recreate the engine on resume
				bool m_loop = false;
				double m_rate = 1;
				int m_preload = -1;
				// Idle suspend (suspend, resume): a paused player with a plain source releases its engine, decoder, frame pool
				// and full-size output texture (~150 MB of GPU memory for a large hero video), keeping the status the page sees
				// and the last frame at its drawn size. m_restoring: the engine is back and seeking to the saved time; until
				// then the saved status is reported.
				bool m_suspended = false;
				bool m_restoring = false;
				bool m_resume_playing = false; // suspend_playing: play again on resume
				// Between the page's unload and the next source, which may come seconds later from the network: the engine
				// still holds the old one, so play and pause only set what the new source starts with, and the status is empty.
				bool m_unloaded = false;
				bool m_play_on_load = false;
				std::atomic<ULONGLONG> m_canvas_read_ms{0}; // GetTickCount64 of the last frame_bitmap()
				html::media_status m_saved;
				D2D1_SIZE_F m_drawn = {0, 0};     // device px of the last draw
				D2D1_SIZE_F m_drawn_max = {0, 0}; // the largest draw since m_drawn_max_ms
				ULONGLONG m_drawn_max_ms = 0;

				void update_mute()
				{
					if(m_engine) m_engine->SetMuted(m_tapped || m_page_muted || m_output_muted);
					if(auto t = m_tap.lock()) t->gain = (m_page_muted || m_output_muted) ? 0.0f : (float) m_volume;
				}

				// frames are taken and drawn on the compositor or the page thread
				std::mutex m_frame_lock;
				// with a decoder device of their own (decoder_device): the frame goes into m_bridge on that device, then into
				// the drawing texture through m_bridge_drawing, the same texture opened on the drawing device
				ComPtr<ID3D11Texture2D> m_bridge;
				ComPtr<ID3D11Texture2D> m_bridge_drawing;
				ComPtr<IDXGIKeyedMutex> m_bridge_mutex;
				ComPtr<IDXGIKeyedMutex> m_bridge_drawing_mutex;
				ID3D11Device* m_bridge_decoder = nullptr; // the devices it was made for
				ID3D11Device* m_bridge_device = nullptr;
				UINT m_bridge_width = 0;
				UINT m_bridge_height = 0;

				// with a frame_sink: the texture the frames go out in (m_tex_width, m_tex_height), on the decoder device
				ComPtr<ID3D11Texture2D> m_out;
				ComPtr<IDXGIKeyedMutex> m_out_mutex;
				ID3D11Device* m_out_device = nullptr;
				uint64_t m_out_epoch = 0;
				bool m_sent = false; // the sink knows this player
				// or, when its frames go as pixels (frames_as_pixels): they are read back from here
				bool m_on_device = false; // the engine decodes on the decoder device
				ComPtr<ID3D11Texture2D> m_read;
				ComPtr<ID3D11Texture2D> m_staging;
				ComPtr<IWICBitmap> m_read_bitmap; // an engine without a device
				ID3D11Device* m_read_device = nullptr;

				// The size the frames are copied at: as large as the video is drawn (in 64 px steps), not as its frames.
				void frame_size(UINT w, UINT h, UINT& tw, UINT& th) const
				{
					tw = w;
					th = h;

					if(m_drawn_max.width >= 1 && m_drawn_max.height >= 1 && !m_canvas_read_ms.load())
					{
						// one scale for both sides: the texture has the video's shape (see frame_part)
						const double scale = std::max(m_drawn_max.width / w, m_drawn_max.height / h);
						tw = std::min<UINT>(w, ((UINT) std::ceil(w * scale) + 63) / 64 * 64);
						th = tw == w ? h : std::clamp<UINT>((UINT) std::lround((double) tw * h / w), 1, h);
					}
				}

				// the engine's frame into m_out (made anew at tw x th if it differs) and on to the sink
				bool send_frame(frame_sink& sink, ID3D11Device* dev, UINT w, UINT h, UINT tw, UINT th, bool locked)
				{
					const uint64_t epoch = sink.epoch();

					if(!m_out || m_out_device != dev || m_out_epoch != epoch || w != m_width || h != m_height || tw != m_tex_width ||
					   th != m_tex_height)
					{
						if(locked) m_out_mutex->ReleaseSync(0);
						locked = false;
						drop_out();

						D3D11_TEXTURE2D_DESC desc = {};
						desc.Width = tw;
						desc.Height = th;
						desc.MipLevels = 1;
						desc.ArraySize = 1;
						desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
						desc.SampleDesc.Count = 1;
						desc.Usage = D3D11_USAGE_DEFAULT;
						desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
						desc.MiscFlags = D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX | D3D11_RESOURCE_MISC_SHARED_NTHANDLE;

						ComPtr<IDXGIResource1> resource;
						HANDLE handle = nullptr;

						if(FAILED(dev->CreateTexture2D(&desc, nullptr, &m_out)) || FAILED(m_out.As(&m_out_mutex)) ||
						   FAILED(m_out.As(&resource)) ||
						   FAILED(resource->CreateSharedHandle(nullptr, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE, nullptr,
						                                       &handle)))
						{
							drop_out();
							return false;
						}

						m_out_device = dev;
						m_out_epoch = epoch;
						m_width = w;
						m_height = h;
						m_tex_width = tw;
						m_tex_height = th;
						m_sent = true;

						sink.texture(this, handle, (int) tw, (int) th, (int) w, (int) h);
					}

					// S_OK only: a timeout is a success code too
					if(!locked && m_out_mutex->AcquireSync(0, 200) != S_OK) return false;

					const RECT dst = {0, 0, (LONG) tw, (LONG) th};
					const MFARGB border = {0, 0, 0, 255};
					const MFVideoNormalizedRect part = frame_part(w, h, tw, th);

					HRESULT hr = m_engine->TransferVideoFrame(m_out.Get(), tw == w && th == h ? nullptr : &part, &dst, &border);
					if(FAILED(hr))
					{
						m_out_mutex->ReleaseSync(0);
						return false;
					}

					m_out_mutex->ReleaseSync(1);
					sink.frame(this);
					m_has_frame = true;
					return true;
				}

				// the engine's frame at tw x th to the sink, as pixels
				bool send_pixels(frame_sink& sink, UINT w, UINT h, UINT tw, UINT th)
				{
					ComPtr<ID3D11Device> dev = m_on_device ? current_decoder_device() : nullptr;
					const RECT dst = {0, 0, (LONG) tw, (LONG) th};
					const MFARGB border = {0, 0, 0, 255};
					const MFVideoNormalizedRect whole = frame_part(w, h, tw, th);
					const auto* part = tw == w && th == h ? nullptr : &whole;

					const UINT row = tw * 4;
					std::vector<uint8_t> px((size_t) row * th);

					const bool anew = tw != m_tex_width || th != m_tex_height || m_read_device != dev.Get() || (!m_read && !m_read_bitmap);
					if(anew)
					{
						m_read.Reset();
						m_staging.Reset();
						m_read_bitmap.Reset();
						m_tex_width = m_tex_height = 0;

						D3D11_TEXTURE2D_DESC desc = {};
						desc.Width = tw;
						desc.Height = th;
						desc.MipLevels = 1;
						desc.ArraySize = 1;
						desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
						desc.SampleDesc.Count = 1;
						desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;

						if(dev && FAILED(dev->CreateTexture2D(&desc, nullptr, &m_read))) return false;

						desc.BindFlags = 0;
						desc.Usage = D3D11_USAGE_STAGING;
						desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
						if(dev && FAILED(dev->CreateTexture2D(&desc, nullptr, &m_staging))) return false;

						if(!dev &&
						   FAILED(wic_factory()->CreateBitmap(tw, th, GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnLoad, &m_read_bitmap)))
							return false;

						m_read_device = dev.Get();
						m_tex_width = tw;
						m_tex_height = th;
					}

					if(dev)
					{
						if(FAILED(m_engine->TransferVideoFrame(m_read.Get(), part, &dst, &border))) return false;

						ComPtr<ID3D11DeviceContext> ctx;
						dev->GetImmediateContext(&ctx);
						ctx->CopyResource(m_staging.Get(), m_read.Get());
						D3D11_MAPPED_SUBRESOURCE map;
						if(FAILED(ctx->Map(m_staging.Get(), 0, D3D11_MAP_READ, 0, &map))) return false;

						for(UINT y = 0; y < th; y++)
							memcpy(&px[(size_t) row * y], (const uint8_t*) map.pData + (size_t) map.RowPitch * y, row);

						ctx->Unmap(m_staging.Get(), 0);
					}
					else if(FAILED(m_engine->TransferVideoFrame(m_read_bitmap.Get(), part, &dst, &border)) ||
					        FAILED(m_read_bitmap->CopyPixels(nullptr, row, (UINT) px.size(), px.data())))
					{
						return false;
					}

					m_width = w;
					m_height = h;
					m_sent = true;
					m_has_frame = true;
					m_out_epoch = sink.epoch();

					sink.pixels(this, (int) tw, (int) th, px.data(), (int) w, (int) h);
					return true;
				}

				void drop_out()
				{
					m_out.Reset();
					m_out_mutex.Reset();
					m_out_device = nullptr;
				}

				// next_frame with a frame_sink; under m_frame_lock
				bool next_sink_frame(frame_sink& sink)
				{
					// whoever draws started anew, maybe on another adapter: the decoder's device follows
					if(m_out_epoch && m_out_epoch != sink.epoch()) device_manager();

					if(!m_on_device || frames_as_pixels())
					{
						if(m_out) drop_out();

						// a process that shows frames knows the shown one until it is another process
						const bool again = m_has_frame && m_out_epoch != sink.epoch();

						LONGLONG pts = 0;
						DWORD w = 0;
						DWORD h = 0;
						if((m_engine->OnVideoStreamTick(&pts) != S_OK && !again) || FAILED(m_engine->GetNativeVideoSize(&w, &h)) || !w ||
						   !h)
							return false;

						UINT tw;
						UINT th;
						frame_size(w, h, tw, th);

						return send_pixels(sink, w, h, tw, th);
					}

					ComPtr<ID3D11Device> dev = current_decoder_device();
					if(!dev) return false;

					// the last one isn't read yet: the engine keeps this one for the next call
					bool locked = false;
					if(m_out && m_out_device == dev.Get() && m_out_epoch == sink.epoch())
					{
						HRESULT hr = m_out_mutex->AcquireSync(0, 0);
						if(hr == (HRESULT) WAIT_TIMEOUT) return false;

						if(hr == S_OK)
							locked = true;
						else
							drop_out(); // the reader died with it
					}

					// what was sent is gone: the shown frame goes again, even of a paused video
					const bool again = m_has_frame && (!m_out || m_out_epoch != sink.epoch());

					LONGLONG pts = 0;
					DWORD w = 0;
					DWORD h = 0;
					if((m_engine->OnVideoStreamTick(&pts) != S_OK && !again) || FAILED(m_engine->GetNativeVideoSize(&w, &h)) || !w || !h)
					{
						if(locked) m_out_mutex->ReleaseSync(0);
						return false;
					}

					UINT tw;
					UINT th;
					frame_size(w, h, tw, th);

					// it shrinks only to less than half, so a box that changes size doesn't remake it every frame
					if(m_out && w == m_width && h == m_height && tw <= m_tex_width && th <= m_tex_height &&
					   (uint64_t) tw * th * 2 > (uint64_t) m_tex_width * m_tex_height)
					{
						tw = m_tex_width;
						th = m_tex_height;
					}

					return send_frame(sink, dev.Get(), w, h, tw, th, locked);
				}

				void note_drawn(double width, double height)
				{
					m_drawn = {(float) width, (float) height};

					// the largest of the last seconds: a small copy drawn in between (a preview) doesn't shrink the texture
					const ULONGLONG now = GetTickCount64();
					if(now - m_drawn_max_ms > 2000)
					{
						m_drawn_max = m_drawn;
						m_drawn_max_ms = now;
					}
					else
					{
						m_drawn_max = {std::max(m_drawn_max.width, m_drawn.width), std::max(m_drawn_max.height, m_drawn.height)};
					}
				}

				// The engine's frame (part of it, or all with part null) into target, a texture of the drawing device sized
				// as dst. Through the decoder device's shared texture when there is one: its keyed mutex hands it from the
				// engine's write to the drawing device's copy.
				HRESULT transfer_frame(ID3D11Device* dev, ID3D11Texture2D* target, const MFVideoNormalizedRect* part, const RECT& dst,
				                       const MFARGB& border)
				{
					ComPtr<ID3D11Device> decoder = current_decoder_device();

					if(!decoder)
					{
						// drawing uses the device on other threads
						draw::device_lock lock;
						return m_engine->TransferVideoFrame(target, part, &dst, &border);
					}

					const UINT w = (UINT) (dst.right - dst.left);
					const UINT h = (UINT) (dst.bottom - dst.top);
					if(!m_bridge || m_bridge_decoder != decoder.Get() || m_bridge_device != dev || w != m_bridge_width ||
					   h != m_bridge_height)
					{
						m_bridge.Reset();
						m_bridge_drawing.Reset();
						m_bridge_mutex.Reset();
						m_bridge_drawing_mutex.Reset();

						D3D11_TEXTURE2D_DESC desc = {};
						desc.Width = w;
						desc.Height = h;
						desc.MipLevels = 1;
						desc.ArraySize = 1;
						desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
						desc.SampleDesc.Count = 1;
						desc.Usage = D3D11_USAGE_DEFAULT;
						desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
						desc.MiscFlags = D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX;

						ComPtr<IDXGIResource> resource;
						HANDLE handle = nullptr;

						if(FAILED(decoder->CreateTexture2D(&desc, nullptr, &m_bridge)) || FAILED(m_bridge.As(&resource)) ||
						   FAILED(resource->GetSharedHandle(&handle)) || FAILED(m_bridge.As(&m_bridge_mutex)) ||
						   FAILED(dev->OpenSharedResource(handle, IID_PPV_ARGS(&m_bridge_drawing))) ||
						   FAILED(m_bridge_drawing.As(&m_bridge_drawing_mutex)))
						{
							m_bridge.Reset();
							m_bridge_drawing.Reset();
							return E_FAIL;
						}

						m_bridge_decoder = decoder.Get();
						m_bridge_device = dev;
						m_bridge_width = w;
						m_bridge_height = h;
					}

					const RECT whole = {0, 0, (LONG) w, (LONG) h};
					// a timeout is a success code
					if(m_bridge_mutex->AcquireSync(0, 1000) != S_OK) return E_FAIL;

					HRESULT hr = m_engine->TransferVideoFrame(m_bridge.Get(), part, &whole, &border);
					m_bridge_mutex->ReleaseSync(FAILED(hr) ? 0 : 1);
					if(FAILED(hr)) return hr;

					ComPtr<ID3D11DeviceContext> ctx;
					dev->GetImmediateContext(&ctx);

					draw::device_lock lock;
					if(m_bridge_drawing_mutex->AcquireSync(1, 1000) != S_OK)
					{
						m_bridge.Reset(); // nobody else gives the key back
						return E_FAIL;
					}

					ctx->CopyResource(target, m_bridge_drawing.Get());
					m_bridge_drawing_mutex->ReleaseSync(0);
					return S_OK;
				}

				bool create_engine()
				{
					ComPtr<IMFAttributes> attrs;
					if(FAILED(MFCreateAttributes(&attrs, 5))) return false;

					ComPtr<engine_notify> notify;
					notify.Attach(new engine_notify(m_sink));

					attrs->SetUnknown(MF_MEDIA_ENGINE_CALLBACK, notify.Get());
					attrs->SetUnknown(MF_MEDIA_ENGINE_EXTENSION, m_extension.Get());

					DWORD flags = 0;
					if(m_video)
					{
						auto manager = device_manager();
						m_on_device = manager != nullptr;
						if(manager) attrs->SetUnknown(MF_MEDIA_ENGINE_DXGI_MANAGER, manager.Get());
						attrs->SetUINT32(MF_MEDIA_ENGINE_VIDEO_OUTPUT_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM);
					}
					else
					{
						flags |= MF_MEDIA_ENGINE_AUDIOONLY;
					}

					if(FAILED(m_factory->CreateInstance(flags, attrs.Get(), &m_engine))) return false;

					m_engine.As(&m_engine_ex);
					g_live_players++;

					return true;
				}

				// keep_resource: close the stream but keep its resource readable for resume
				void shut_engine(bool keep_resource = false)
				{
					if(m_stream)
					{
						if(!keep_resource) m_stream->close();
						m_stream.Reset();
					}

					if(m_engine)
					{
						m_engine->Shutdown();
						g_live_players--;
					}

					m_engine.Reset();
					m_engine_ex.Reset();
				}

				// A texture smaller than the video keeps its shape only to a pixel, and the engine would fill the difference
				// with black bars. The part of the frame with exactly the texture's shape is taken instead: less than a
				// texture pixel is cut off.
				static MFVideoNormalizedRect frame_part(UINT w, UINT h, UINT tw, UINT th)
				{
					MFVideoNormalizedRect part = {0, 0, 1, 1};
					const double video = (double) w / h;
					const double texture = (double) tw / th;

					if(texture > video)
					{
						const float cut = (float) ((1 - video / texture) / 2);
						part.top = cut;
						part.bottom = 1 - cut;
					}
					else if(texture < video)
					{
						const float cut = (float) ((1 - texture / video) / 2);
						part.left = cut;
						part.right = 1 - cut;
					}

					return part;
				}

				// copies the current frame at its last drawn size (at most 640 px if never drawn)
				void keep_small_frame()
				{
					DWORD w = 0;
					DWORD h = 0;
					auto sink = current_frame_sink();

					if(!m_has_frame || (!m_slot.texture && !sink) || FAILED(m_engine->GetNativeVideoSize(&w, &h)) || !w || !h) return;

					double tw = m_drawn.width;
					double th = m_drawn.height;

					if(tw < 1 || th < 1)
					{
						double s = std::min(1.0, 640.0 / std::max(w, h));
						tw = w * s;
						th = h * s;
					}

					// the video's shape, whatever the box was
					const double scale = std::max(tw / w, th / h);
					UINT sw = std::clamp<UINT>((UINT) std::lround(w * scale), 1, w);
					UINT sh = std::clamp<UINT>((UINT) std::lround(h * scale), 1, h);

					if(sink)
					{
						ComPtr<ID3D11Device> decoder = current_decoder_device();

						if(!m_on_device || frames_as_pixels())
							send_pixels(*sink, w, h, sw, sh);
						else if(decoder && (sw != m_tex_width || sh != m_tex_height))
							send_frame(*sink, decoder.Get(), w, h, sw, sh, false);

						m_read.Reset();
						m_staging.Reset();
						m_read_bitmap.Reset();

						// the other side has its own copy
						drop_out();
						m_width = m_height = 0;
						return;
					}

					if(sw == w && sh == h) return;

					uint64_t gen = 0;
					ComPtr<ID3D11Device> dev = display::frame_device(&gen);
					if(!dev) return;

					D3D11_TEXTURE2D_DESC desc = {};
					desc.Width = sw;
					desc.Height = sh;
					desc.MipLevels = 1;
					desc.ArraySize = 1;
					desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
					desc.SampleDesc.Count = 1;
					desc.Usage = D3D11_USAGE_DEFAULT;
					desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;

					ComPtr<ID3D11Texture2D> texture;
					if(FAILED(dev->CreateTexture2D(&desc, nullptr, &texture))) return;

					RECT dst = {0, 0, (LONG) sw, (LONG) sh};
					MFARGB border = {0, 0, 0, 255};
					const MFVideoNormalizedRect part = frame_part(w, h, sw, sh);

					HRESULT hr = transfer_frame(dev.Get(), texture.Get(), &part, dst, border);

					// the engine and its device go now
					m_bridge.Reset();
					m_bridge_drawing.Reset();
					m_bridge_mutex.Reset();
					m_bridge_drawing_mutex.Reset();
					m_bridge_decoder = m_bridge_device = nullptr;

					if(FAILED(hr)) return;

					m_slot.set(texture, gen);

					// next_frame recreates the full-size texture
					m_width = m_height = 0;
				}

				// a suspended player's engine, made anew with the page's settings
				bool new_engine()
				{
					m_suspended = false;

					// new sink: late events from the old engine go nowhere
					m_sink->drop();
					m_sink = std::make_shared<event_sink>();
					m_sink->client = m_client;

					if(!create_engine()) return false;

					m_sink->quiet_volume = (m_volume != 1) + (m_tapped || m_page_muted || m_output_muted);
					m_sink->quiet_rate = m_rate != 1;

					m_engine->SetVolume(m_volume);
					update_mute();

					m_engine->SetLoop(m_loop);
					m_engine->SetDefaultPlaybackRate(m_rate);
					m_engine->SetPlaybackRate(m_rate);

					return true;
				}

				// call before anything that needs the engine
				void resume()
				{
					if(!m_suspended || !new_engine()) return;

					m_engine->SetPreload(MF_MEDIA_ENGINE_PRELOAD_AUTOMATIC);

					const bool seek = m_saved.current_time > 0;
					m_sink->restore_seek = seek;
					m_sink->holding = true;
					m_restoring = true;

					m_stream.Attach(new resource_stream(m_resource, m_url));
					bstr_holder u(m_url);
					m_engine_ex->SetSourceFromByteStream(m_stream.Get(), u);

					if(seek) m_engine->SetCurrentTime(m_saved.current_time);

					if(m_resume_playing)
					{
						// the page saw it playing all along: no play events
						m_resume_playing = false;
						m_sink->quiet_play = true;
						m_engine->Play();
					}
				}

			public:
				bool init(std::shared_ptr<html::media_client> client, bool video)
				{
					m_video = video;
					m_client = client;
					m_sink->client = std::move(client);

					if(!mf_start()) return false;

					if(FAILED(CoCreateInstance(CLSID_MFMediaEngineClassFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&m_factory))))
						return false;

					m_extension.Attach(new source_extension);
					return create_engine();
				}

				~mf_player() override
				{
					m_sink->drop();
					shut_engine();

					if(m_sent)
					{
						if(auto sink = current_frame_sink()) sink->gone(this);
					}

					if(m_extension)
					{
						std::lock_guard<std::mutex> guard(m_extension->lock);
						m_extension->source.Reset();
					}
				}

				bool suspend() override
				{
					static const bool off = getenv("YURBA_HTML_NO_MEDIA_SUSPEND") != nullptr;

					if(off || m_suspended || m_restoring || !m_engine || m_source || m_tapped || !m_resource || !m_tap.expired())
						return false;

					if((!m_engine->IsPaused() && !m_engine->IsEnded()) || m_engine->IsSeeking()) return false;
					if(m_engine->GetNetworkState() == MF_MEDIA_ENGINE_NETWORK_LOADING) return false;

					std::lock_guard<std::mutex> guard(m_frame_lock);
					m_saved = status();
					if(m_video) keep_small_frame();

					m_sink->drop();
					shut_engine(true);
					m_suspended = true;

					return true;
				}

				bool suspend_playing() override
				{
					static const bool off = getenv("YURBA_HTML_NO_BACKGROUND_VIDEO_SUSPEND") != nullptr;

					if(off || !m_video || m_suspended || m_restoring || !m_engine || m_source || m_tapped || !m_resource ||
					   !m_tap.expired())
						return false;

					if(m_engine->IsPaused() || m_engine->IsEnded() || m_engine->IsSeeking()) return false;

					// audible: keep playing, as in Chrome (tab mute is the user's choice and may be undone)
					if(!m_page_muted && m_engine->HasAudio() && m_engine->GetVolume() > 0) return false;

					// Still downloading is fine, the resource keeps loading without the engine. But wait until it plays, so the
					// page gets metadata, playing events and the size as in a visible tab.
					if(m_engine->GetReadyState() < MF_MEDIA_ENGINE_READY_HAVE_FUTURE_DATA) return false;

					// a canvas draws its frames (a video kept off screen as a texture): they must go on changing
					if(GetTickCount64() - m_canvas_read_ms.load() < 5000) return false;

					std::lock_guard<std::mutex> guard(m_frame_lock);
					m_saved = status();
					keep_small_frame();

					m_sink->drop();
					shut_engine(true);
					m_suspended = true;
					m_resume_playing = true;
					return true;
				}

				void resume_playing() override
				{
					if(m_resume_playing) resume();
				}

				void load(std::shared_ptr<html::media_resource> resource, const std::string& url) override
				{
					drop_source();
					if(!m_engine_ex || !resource) return;

					m_resource = resource;
					m_url = url;

					m_stream.Attach(new resource_stream(std::move(resource), url));

					if(auto t = m_tap.lock())
					{
						ComPtr<resource_stream> s;
						s.Attach(new resource_stream(m_resource, m_url));
						t->start(m_engine, s);
					}

					bstr_holder u(url);
					m_engine_ex->SetSourceFromByteStream(m_stream.Get(), u);

					source_set();
				}

				bool attach_source() override
				{
					drop_source();

					if(!m_engine) return false;

					ComPtr<IMFMediaEngineClassFactoryEx> fx;
					if(FAILED(m_factory.As(&fx))) return false;

					ComPtr<IMFAttributes> attrs;
					if(FAILED(MFCreateAttributes(&attrs, 3))) return false;

					ComPtr<source_notify> notify;
					notify.Attach(new source_notify(m_sink));

					attrs->SetUnknown(MF_MSE_CALLBACK, notify.Get());
					attrs->SetUINT32(MF_MSE_VP9_SUPPORT, MF_MSE_VP9_SUPPORT_ON);
					attrs->SetUINT32(MF_MSE_OPUS_SUPPORT, MF_MSE_OPUS_SUPPORT_ON);

					if(FAILED(fx->CreateMediaSourceExtension(0, attrs.Get(), &m_source))) return false;

					{
						std::lock_guard<std::mutex> guard(m_extension->lock);
						m_extension->source = m_source;
					}

					bstr_holder u("yb-mse:" + std::to_string(m_next_source++));
					if(FAILED(m_engine->SetSource(u))) return false;

					source_set();
					return true;
				}

				// the page's load algorithm: the element is paused until the next source, and a play() before it plays that
				void unload() override
				{
					drop_source();
					m_unloaded = true;
					m_play_on_load = false;
				}

				void source_set()
				{
					// a source set while the engine was paused starts paused, so a play() made before it is made again
					if(m_unloaded && m_play_on_load && m_engine) m_engine->Play();
					m_unloaded = false;
					m_play_on_load = false;
				}

				void drop_source()
				{
					// new source or none: discard the suspended state
					if(m_suspended && new_engine() && m_preload >= 0) set_preload(m_preload);

					// the sound of the old source ends; load starts it again
					if(auto t = m_tap.lock()) t->stop();

					m_resume_playing = false;
					m_restoring = false;
					m_sink->holding = false;

					if(m_stream)
					{
						m_stream->close();
						m_stream.Reset();
					}

					m_buffers.clear();
					m_source.Reset();

					{
						std::lock_guard<std::mutex> guard(m_extension->lock);
						m_extension->source.Reset();
					}

					m_has_frame = false;
				}

				void play() override
				{
					if(m_unloaded)
					{
						// not the old source, which may have ended: playing it would restart it until the new one comes
						m_play_on_load = true;
						return;
					}

					resume();
					if(m_engine) m_engine->Play();
				}

				void pause() override
				{
					if(m_unloaded)
					{
						m_play_on_load = false;
						return;
					}

					if(m_suspended && m_resume_playing)
					{
						// suspended while playing: pause there, with the event the engine would send
						m_resume_playing = false;
						m_saved.paused = true;
						if(m_client) m_client->media_event(html::media_ev_pause, -1, 0);
						return;
					}

					// a suspended player is already paused
					if(m_engine) m_engine->Pause();
				}

				void seek(double time, bool fast) override
				{
					resume();

					// the page's seek replaces the catch-up seek, so its events go to the page
					if(m_restoring)
					{
						m_sink->holding = false;
						m_restoring = false;
					}

					if(m_engine_ex && fast)
						m_engine_ex->SetCurrentTimeEx(time, MF_MEDIA_ENGINE_SEEK_MODE_APPROXIMATE);
					else if(m_engine)
						m_engine->SetCurrentTime(time);
				}

				void set_volume(double volume) override
				{
					m_volume = std::clamp(volume, 0.0, 1.0);
					if(m_engine) m_engine->SetVolume(m_volume);
					update_mute();
				}

				void set_muted(bool muted) override
				{
					m_page_muted = muted;
					update_mute();
				}

				bool set_output_muted(bool muted) override
				{
					bool before = m_page_muted || m_output_muted;
					m_output_muted = muted;

					if(!m_engine || before == (m_page_muted || m_output_muted)) return false;

					update_mute();
					return true;
				}

				std::shared_ptr<html::audio_capture_reader> audio_tap() override
				{
					resume();
					if(!m_engine || m_source) return nullptr;

					m_tapped = true;
					return start_tap();
				}

				std::shared_ptr<tap_reader> start_tap()
				{
					auto tap = std::make_shared<tap_reader>();
					m_tap = tap;
					update_mute();

					if(m_resource)
					{
						ComPtr<resource_stream> s;
						s.Attach(new resource_stream(m_resource, m_url));
						tap->start(m_engine, s);
					}

					return tap;
				}

				bool audible() override
				{
					return m_engine && !m_page_muted && !m_engine->IsPaused() && !m_engine->IsEnded() && m_engine->HasAudio() &&
					       m_engine->GetVolume() > 0;
				}

				void set_rate(double rate) override
				{
					m_rate = rate;

					if(m_engine)
					{
						m_engine->SetDefaultPlaybackRate(rate);
						m_engine->SetPlaybackRate(rate);
					}
				}

				void set_loop(bool loop) override
				{
					m_loop = loop;
					if(m_engine) m_engine->SetLoop(loop);
				}

				void set_preload(int preload) override
				{
					m_preload = preload;

					if(m_engine)
						m_engine->SetPreload(preload == 0   ? MF_MEDIA_ENGINE_PRELOAD_NONE
						                     : preload == 1 ? MF_MEDIA_ENGINE_PRELOAD_METADATA
						                                    : MF_MEDIA_ENGINE_PRELOAD_AUTOMATIC);
				}

				html::media_status status() override
				{
					html::media_status s;

					if(m_unloaded)
					{
						// nothing of the old source: a new one is loading
						s.paused = !m_play_on_load;
						s.network_state = 2;
						s.muted = m_page_muted;
						s.volume = m_volume;
						return s;
					}

					if(m_suspended)
					{
						s = m_saved;
						s.muted = m_page_muted;
						s.volume = m_volume;
						return s;
					}

					if(!m_engine) return s;

					if(m_restoring && !m_sink->holding) m_restoring = false;

					if(m_restoring)
					{
						// still catching up: report the saved position and the current playing state
						s = m_saved;
						s.paused = m_engine->IsPaused() != FALSE;
						s.ended = s.ended && s.paused;
						s.seeking = false;
						s.muted = m_page_muted;
						s.volume = m_volume;
						return s;
					}

					s.current_time = m_engine->GetCurrentTime();
					s.duration = m_engine->GetDuration();
					s.paused = m_engine->IsPaused() != FALSE;
					s.ended = m_engine->IsEnded() != FALSE;
					s.seeking = m_engine->IsSeeking() != FALSE;
					s.ready_state = m_engine->GetReadyState();
					s.network_state = m_engine->GetNetworkState();
					s.muted = m_page_muted; // not the tab's mute
					s.volume = m_engine->GetVolume();

					ComPtr<IMFMediaError> err;
					if(SUCCEEDED(m_engine->GetError(&err)) && err) s.error = err->GetErrorCode();

					DWORD w = 0;
					DWORD h = 0;
					if(m_video && SUCCEEDED(m_engine->GetNativeVideoSize(&w, &h)))
					{
						// non-square pixels
						DWORD ax = 0;
						DWORD ay = 0;
						if(SUCCEEDED(m_engine->GetVideoAspectRatio(&ax, &ay)) && ax && ay && w && h && ax * h != ay * w)
							w = static_cast<DWORD>(static_cast<double>(h) * ax / ay + 0.5);

						s.video_width = static_cast<int>(w);
						s.video_height = static_cast<int>(h);
					}

					ComPtr<IMFMediaTimeRange> r;
					if(SUCCEEDED(m_engine->GetBuffered(&r))) s.buffered = ranges(r.Get());

					r.Reset();
					if(SUCCEEDED(m_engine->GetSeekable(&r))) s.seekable = ranges(r.Get());

					return s;
				}

				bool next_frame() override
				{
					std::lock_guard<std::mutex> guard(m_frame_lock);

					if(!m_engine || !m_video) return false;

					// a resumed engine's first frames predate the saved time: keep the old frame until it gets there
					if(m_restoring && m_sink->holding) return false;

					if(auto sink = current_frame_sink()) return next_sink_frame(*sink);

					LONGLONG pts = 0;
					if(m_engine->OnVideoStreamTick(&pts) != S_OK) return false;

					DWORD w = 0;
					DWORD h = 0;
					if(FAILED(m_engine->GetNativeVideoSize(&w, &h)) || !w || !h) return false;

					uint64_t gen = 0;
					ComPtr<ID3D11Device> dev = display::frame_device(&gen);
					if(!dev) return false;

					// The texture is as large as the video is drawn, not as its frames: a 2560x1728 hero video shown 1200 px
					// wide takes 4 MB instead of 18. A canvas that reads the frames gets them whole. It shrinks only to less
					// than half, so a box that changes size doesn't remake it every frame.
					UINT tw;
					UINT th;
					frame_size(w, h, tw, th);

					const bool fits = m_slot.texture && w == m_width && h == m_height && gen == m_slot.generation && tw <= m_tex_width &&
					                  th <= m_tex_height && (uint64_t) tw * th * 2 > (uint64_t) m_tex_width * m_tex_height;

					if(fits)
					{
						tw = m_tex_width;
						th = m_tex_height;
					}
					else
					{
						m_has_frame = false;
						m_slot.reset();

						D3D11_TEXTURE2D_DESC desc = {};
						desc.Width = tw;
						desc.Height = th;
						desc.MipLevels = 1;
						desc.ArraySize = 1;
						desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
						desc.SampleDesc.Count = 1;
						desc.Usage = D3D11_USAGE_DEFAULT;
						desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;

						ComPtr<ID3D11Texture2D> texture;
						if(FAILED(dev->CreateTexture2D(&desc, nullptr, &texture))) return false;

						m_slot.set(texture, gen);
						m_width = w;
						m_height = h;
						m_tex_width = tw;
						m_tex_height = th;
					}

					RECT dst = {0, 0, static_cast<LONG>(tw), static_cast<LONG>(th)};
					MFARGB border = {0, 0, 0, 255};
					const MFVideoNormalizedRect part = frame_part(w, h, tw, th);

					HRESULT hr = transfer_frame(dev.Get(), m_slot.texture.Get(), tw == w && th == h ? nullptr : &part, dst, border);
					if(FAILED(hr)) return false;

					m_has_frame = true;
					return true;
				}

				// m_has_frame is cleared before the texture goes, and set after a frame is in it
				bool has_frame() const override { return m_has_frame; }

				bool take_frame() override { return next_frame(); }

				bool frame_ready() const override { return has_frame(); }

				void drawn_at(double width, double height) override
				{
					std::lock_guard<std::mutex> guard(m_frame_lock);
					note_drawn(width, height);
				}

				void canvas_reads() override
				{
					// a canvas reads it: a player suspended while it played unseen plays on (this frame is still the kept one)
					m_canvas_read_ms = GetTickCount64();
					if(m_suspended && m_resume_playing) resume();
				}

				yurba::display::video_frame current_frame() override
				{
					std::lock_guard<std::mutex> guard(m_frame_lock);
					return has_frame() ? m_slot.frame() : yurba::display::video_frame();
				}

				void keep_view(ID3D11Texture2D* texture, ComPtr<IUnknown> view) override
				{
					std::lock_guard<std::mutex> guard(m_frame_lock);
					m_slot.keep_view(texture, std::move(view));
				}

				int add_source_buffer(const std::string& type, std::string& error) override
				{
					if(!m_source)
					{
						error = "InvalidStateError";
						return -1;
					}

					bstr_holder t(type);
					if(!m_source->IsTypeSupported(t))
					{
						error = "NotSupportedError";
						return -1;
					}

					int id = m_next_buffer++;
					buffer b;
					b.state = std::make_shared<buffer_state>();

					ComPtr<buffer_notify> notify;
					notify.Attach(new buffer_notify(m_sink, b.state, id));

					HRESULT hr = m_source->AddSourceBuffer(t, notify.Get(), &b.sb);
					if(FAILED(hr))
					{
						error = hr == MF_E_NOT_INITIALIZED || hr == MF_E_INVALIDREQUEST ? "InvalidStateError" : "QuotaExceededError";
						return -1;
					}

					m_buffers[id] = b;
					return id;
				}

				void remove_source_buffer(int sb) override
				{
					auto it = m_buffers.find(sb);
					if(it == m_buffers.end()) return;

					if(m_source) m_source->RemoveSourceBuffer(it->second.sb.Get());
					m_buffers.erase(it);
				}

				bool append(int sb, std::string&& data) override
				{
					auto it = m_buffers.find(sb);
					if(it == m_buffers.end()) return false;

					const BYTE* p = nullptr;
					DWORD n = static_cast<DWORD>(data.size());
					{
						std::lock_guard<std::mutex> guard(it->second.state->lock);
						it->second.state->data.push_back(std::move(data));
						p = reinterpret_cast<const BYTE*>(it->second.state->data.back().data());
					}

					if(SUCCEEDED(it->second.sb->Append(p, n))) return true;

					{
						std::lock_guard<std::mutex> guard(it->second.state->lock);
						it->second.state->data.pop_back();
					}

					return false;
				}

				bool remove(int sb, double start, double end) override
				{
					auto it = m_buffers.find(sb);
					if(it == m_buffers.end()) return false;

					{
						// the update's end pops an entry
						std::lock_guard<std::mutex> guard(it->second.state->lock);
						it->second.state->data.emplace_back();
					}

					if(SUCCEEDED(it->second.sb->Remove(start, end))) return true;

					{
						std::lock_guard<std::mutex> guard(it->second.state->lock);
						it->second.state->data.pop_back();
					}

					return false;
				}

				void abort(int sb) override
				{
					auto it = m_buffers.find(sb);
					if(it == m_buffers.end()) return;

					it->second.state->abort();
					it->second.sb->Abort();
				}

				void set_timestamp_offset(int sb, double offset) override
				{
					auto it = m_buffers.find(sb);
					if(it != m_buffers.end()) it->second.sb->SetTimeStampOffset(offset);
				}

				void set_append_window(int sb, double start, double end) override
				{
					auto it = m_buffers.find(sb);
					if(it == m_buffers.end()) return;

					it->second.sb->SetAppendWindowStart(start);
					it->second.sb->SetAppendWindowEnd(end);
				}

				void set_sequence_mode(int sb, bool sequence) override
				{
					auto it = m_buffers.find(sb);
					if(it == m_buffers.end()) return;

					ComPtr<IMFSourceBufferAppendMode> mode;
					if(SUCCEEDED(it->second.sb.As(&mode)))
						mode->SetAppendMode(sequence ? MF_MSE_APPEND_MODE_SEQUENCE : MF_MSE_APPEND_MODE_SEGMENTS);
				}

				std::vector<html::media_time_range> buffered(int sb) override
				{
					auto it = m_buffers.find(sb);
					if(it == m_buffers.end()) return {};

					ComPtr<IMFMediaTimeRange> r;
					if(FAILED(it->second.sb->GetBuffered(&r))) return {};

					return ranges(r.Get());
				}

				void set_duration(double duration) override
				{
					if(m_source) m_source->SetDuration(duration);
				}

				void end_of_stream(int error) override
				{
					if(m_source)
						m_source->SetEndOfStream(error == 1   ? MF_MSE_ERROR_NETWORK
						                         : error == 2 ? MF_MSE_ERROR_DECODE
						                                      : MF_MSE_ERROR_NOERROR);
				}

				int source_state() override { return m_source ? static_cast<int>(m_source->GetReadyState()) : 1; }
		};

		class probe_notify : public com_object<IMFMediaEngineNotify>
		{
			public:
				STDMETHODIMP EventNotify(DWORD, DWORD_PTR, DWORD) override { return S_OK; }
		};

		class probe_source_notify : public com_object<IMFMediaSourceExtensionNotify>
		{
			public:
				void STDMETHODCALLTYPE OnSourceOpen() override {}

				void STDMETHODCALLTYPE OnSourceEnded() override {}

				void STDMETHODCALLTYPE OnSourceClose() override {}
		};
	} // namespace

	int live_players()
	{
		return g_live_players.load();
	}

	std::shared_ptr<html::media_player> create_player(std::shared_ptr<html::media_client> client, bool video)
	{
		auto player = std::make_shared<mf_player>();
		if(!player->init(std::move(client), video)) return nullptr;
		return player;
	}

	std::string can_play(const std::string& type, bool mse)
	{
		// 07-media.js asks with an empty type whether anything can play
		if(type.empty()) return mf_available() ? "maybe" : "";
		if(type.size() > 512 || !mf_start()) return "";

		auto& g = media_globals::get();
		std::lock_guard<std::mutex> guard(g.lock);

		std::string key = (mse ? "m:" : "e:") + type;
		auto it = g.answers.find(key);
		if(it != g.answers.end()) return it->second;

		std::string answer;
		bstr_holder t(type);

		if(mse)
		{
			if(!g.mse_probe)
			{
				ComPtr<IMFMediaEngineClassFactoryEx> fx;
				ComPtr<IMFAttributes> attrs;
				ComPtr<probe_source_notify> notify;
				notify.Attach(new probe_source_notify);

				if(SUCCEEDED(CoCreateInstance(CLSID_MFMediaEngineClassFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&fx))) &&
				   SUCCEEDED(MFCreateAttributes(&attrs, 3)))
				{
					attrs->SetUnknown(MF_MSE_CALLBACK, notify.Get());
					attrs->SetUINT32(MF_MSE_VP9_SUPPORT, MF_MSE_VP9_SUPPORT_ON);
					attrs->SetUINT32(MF_MSE_OPUS_SUPPORT, MF_MSE_OPUS_SUPPORT_ON);
					fx->CreateMediaSourceExtension(0, attrs.Get(), &g.mse_probe);
				}
			}

			if(g.mse_probe && g.mse_probe->IsTypeSupported(t)) answer = "probably";
		}
		else
		{
			if(!g.probe)
			{
				ComPtr<IMFMediaEngineClassFactory> factory;
				ComPtr<IMFAttributes> attrs;
				ComPtr<probe_notify> notify;
				notify.Attach(new probe_notify);

				if(SUCCEEDED(CoCreateInstance(CLSID_MFMediaEngineClassFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory))) &&
				   SUCCEEDED(MFCreateAttributes(&attrs, 2)))
				{
					attrs->SetUnknown(MF_MEDIA_ENGINE_CALLBACK, notify.Get());
					attrs->SetUINT32(MF_MEDIA_ENGINE_VIDEO_OUTPUT_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM);
					factory->CreateInstance(0, attrs.Get(), &g.probe);
				}
			}

			MF_MEDIA_ENGINE_CANPLAY can = MF_MEDIA_ENGINE_CANPLAY_NOT_SUPPORTED;
			if(g.probe && SUCCEEDED(g.probe->CanPlayType(t, &can)))
				answer = can == MF_MEDIA_ENGINE_CANPLAY_PROBABLY ? "probably" : can == MF_MEDIA_ENGINE_CANPLAY_MAYBE ? "maybe" : "";
		}

		if(g.answers.size() < 1000) g.answers[key] = answer;
		return answer;
	}

	namespace
	{
		std::mutex g_frame_sink_lock;
		std::shared_ptr<frame_sink> g_frame_sink;
	} // namespace

	void set_frame_sink(std::shared_ptr<frame_sink> sink)
	{
		std::lock_guard<std::mutex> guard(g_frame_sink_lock);
		g_frame_sink = std::move(sink);
	}

	std::shared_ptr<frame_sink> current_frame_sink()
	{
		std::lock_guard<std::mutex> guard(g_frame_sink_lock);
		return g_frame_sink;
	}
} // namespace yurba::html::js::media
