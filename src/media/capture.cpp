#include "media_internal.h"
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mferror.h>
#include <mfreadwrite.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <map>
#include <mutex>
#include <thread>

#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mf.lib")
#pragma comment(lib, "mfreadwrite.lib")
#pragma comment(lib, "mfuuid.lib")

namespace yurba::html::js::media
{
	namespace
	{
		std::string utf8(const wchar_t* w, int len = -1)
		{
			if(!w) return {};

			int n = WideCharToMultiByte(CP_UTF8, 0, w, len, nullptr, 0, nullptr, nullptr);
			if(n <= 0) return {};

			std::string s(size_t(n), '\0');
			WideCharToMultiByte(CP_UTF8, 0, w, len, s.data(), n, nullptr, nullptr);

			if(len < 0 && !s.empty() && s.back() == '\0') s.pop_back();

			return s;
		}

		std::wstring wide(const std::string& s)
		{
			int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), int(s.size()), nullptr, 0);
			std::wstring w(size_t(n), L'\0');
			if(n) MultiByteToWideChar(CP_UTF8, 0, s.c_str(), int(s.size()), w.data(), n);
			return w;
		}

		bool com_ready()
		{
			thread_local HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
			return SUCCEEDED(com) || com == RPC_E_CHANGED_MODE;
		}

		// cameras only: microphones, speakers and the screen don't need Media Foundation
		bool mf_ready()
		{
			if(!com_ready()) return false;

			static std::once_flag started;
			static bool ok = false;
			std::call_once(started,
			               [] { ok = mf_available() && media_dll(L"mf.dll") && SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_FULL)); });
			return ok;
		}

		std::string attr_string(IMFAttributes* a, REFGUID key)
		{
			WCHAR* s = nullptr;
			UINT32 len = 0;
			if(FAILED(a->GetAllocatedString(key, &s, &len)) || !s) return {};

			std::string r = utf8(s, int(len));
			CoTaskMemFree(s);
			return r;
		}

		std::vector<ComPtr<IMFActivate>> camera_activates()
		{
			std::vector<ComPtr<IMFActivate>> out;
			if(!mf_ready()) return out;

			ComPtr<IMFAttributes> attrs;
			if(FAILED(MFCreateAttributes(&attrs, 1))) return out;

			attrs->SetGUID(MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE, MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID);

			IMFActivate** list = nullptr;
			UINT32 count = 0;
			if(FAILED(MFEnumDeviceSources(attrs.Get(), &list, &count))) return out;

			for(UINT32 i = 0; i < count; i++)
			{
				out.emplace_back(list[i]);
				list[i]->Release();
			}

			CoTaskMemFree(list);
			return out;
		}

		void audio_endpoints(EDataFlow flow, int kind, std::vector<html::capture_device>& out)
		{
			ComPtr<IMMDeviceEnumerator> en;
			if(FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&en)))) return;

			std::wstring def;
			ComPtr<IMMDevice> d;
			if(SUCCEEDED(en->GetDefaultAudioEndpoint(flow, eConsole, &d)))
			{
				LPWSTR id = nullptr;
				if(SUCCEEDED(d->GetId(&id)) && id)
				{
					def = id;
					CoTaskMemFree(id);
				}
			}

			ComPtr<IMMDeviceCollection> all;
			if(FAILED(en->EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, &all))) return;

			UINT n = 0;
			all->GetCount(&n);

			for(UINT i = 0; i < n; i++)
			{
				ComPtr<IMMDevice> dev;
				if(FAILED(all->Item(i, &dev))) continue;

				LPWSTR id = nullptr;
				if(FAILED(dev->GetId(&id)) || !id) continue;

				html::capture_device cd;
				cd.kind = kind;
				cd.id = utf8(id);
				cd.is_default = def == id;
				CoTaskMemFree(id);

				ComPtr<IPropertyStore> props;
				if(SUCCEEDED(dev->OpenPropertyStore(STGM_READ, &props)))
				{
					PROPVARIANT v;
					PropVariantInit(&v);
					if(SUCCEEDED(props->GetValue(PKEY_Device_FriendlyName, &v)) && v.vt == VT_LPWSTR) cd.label = utf8(v.pwszVal);
					PropVariantClear(&v);

					PropVariantInit(&v);
					if(SUCCEEDED(props->GetValue(PKEY_Device_ContainerId, &v)) && v.vt == VT_CLSID && v.puuid)
					{
						wchar_t g[64];
						if(StringFromGUID2(*v.puuid, g, 64)) cd.group = utf8(g);
					}
					PropVariantClear(&v);
				}

				if(cd.group.empty()) cd.group = cd.id;

				if(cd.is_default)
					out.insert(out.begin() + std::count_if(out.begin(), out.end(), [kind](auto& x) { return x.kind != kind; }), cd);
				else
					out.push_back(cd);
			}
		}

		// open devices are shared between requests
		std::mutex g_sources_lock;
		std::map<std::string, std::weak_ptr<html::capture_source>> g_sources;

		struct camera_mode
		{
				DWORD index = 0;
				UINT32 width = 0;
				UINT32 height = 0;
				double fps = 0;
				GUID subtype = GUID_NULL;
		};

		class camera_source : public html::capture_source
		{
				std::thread m_thread;
				std::atomic<bool> m_stop{false};
				std::atomic<bool> m_ended{false};
				mutable std::mutex m_lock;
				html::capture_frame m_frame;
				html::capture_settings m_settings;
				html::capture_capabilities m_caps;
				ComPtr<IMFMediaSource> m_source;
				ComPtr<IMFSourceReader> m_reader;
				LONG m_stride = 0; // negative: bottom-up rows

			public:
				~camera_source() override
				{
					m_stop = true;
					if(m_thread.joinable()) m_thread.join();

					m_reader.Reset();
					if(m_source) m_source->Shutdown();
				}

				int kind() const override { return html::capture_video; }

				bool ended() const override { return m_ended; }

				html::capture_settings settings() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_settings;
				}

				html::capture_capabilities capabilities() const override { return m_caps; }

				html::capture_frame frame() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_frame;
				}

				bool open(IMFActivate* act, const html::capture_device& dev, const html::capture_request& req, std::string& error)
				{
					error = "NotReadableError";
					if(FAILED(act->ActivateObject(IID_PPV_ARGS(&m_source)))) return false;

					ComPtr<IMFAttributes> attrs;
					MFCreateAttributes(&attrs, 2);
					attrs->SetUINT32(MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, TRUE);
					attrs->SetUINT32(MF_READWRITE_DISABLE_CONVERTERS, FALSE);
					if(FAILED(MFCreateSourceReaderFromMediaSource(m_source.Get(), attrs.Get(), &m_reader))) return false;

					std::vector<camera_mode> modes;
					for(DWORD i = 0;; i++)
					{
						ComPtr<IMFMediaType> t;
						if(FAILED(m_reader->GetNativeMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, i, &t))) break;

						camera_mode m;
						m.index = i;
						MFGetAttributeSize(t.Get(), MF_MT_FRAME_SIZE, &m.width, &m.height);

						UINT32 num = 0;
						UINT32 den = 0;
						if(SUCCEEDED(MFGetAttributeRatio(t.Get(), MF_MT_FRAME_RATE, &num, &den)) && den) m.fps = double(num) / den;
						t->GetGUID(MF_MT_SUBTYPE, &m.subtype);

						if(!m.width || !m.height) continue;
						modes.push_back(m);

						m_caps.min_width = m_caps.min_width ? std::min<int>(m_caps.min_width, m.width) : int(m.width);
						m_caps.min_height = m_caps.min_height ? std::min<int>(m_caps.min_height, m.height) : int(m.height);
						m_caps.max_width = std::max<int>(m_caps.max_width, m.width);
						m_caps.max_height = std::max<int>(m_caps.max_height, m.height);
						m_caps.max_frame_rate = std::max(m_caps.max_frame_rate, m.fps);
					}

					if(modes.empty()) return false;

					// fitness distance; defaults 640x480 at 30 fps match Chrome
					double tw = req.width > 0 ? req.width : (req.height > 0 ? req.height * 4.0 / 3 : 640);
					double th = req.height > 0 ? req.height : (req.width > 0 ? req.width * 3.0 / 4 : 480);
					double tf = req.frame_rate > 0 ? req.frame_rate : 30;

					auto dist = [](double a, double b)
					{
						return a == b ? 0.0 : std::abs(a - b) / std::max(std::abs(a), std::abs(b));
					};

					const camera_mode* best = nullptr;
					double best_score = 1e9;

					for(const auto& m : modes)
					{
						double score = dist(m.width, tw) + dist(m.height, th) + dist(m.fps, tf);
						if(m.subtype == MFVideoFormat_MJPG) score += 0.001;

						if(score < best_score)
						{
							best_score = score;
							best = &m;
						}
					}

					ComPtr<IMFMediaType> native;
					if(FAILED(m_reader->GetNativeMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, best->index, &native)) ||
					   FAILED(m_reader->SetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, native.Get())))
						return false;

					ComPtr<IMFMediaType> out;
					MFCreateMediaType(&out);
					out->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
					out->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32);
					MFSetAttributeSize(out.Get(), MF_MT_FRAME_SIZE, best->width, best->height);
					if(FAILED(m_reader->SetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, out.Get()))) return false;

					ComPtr<IMFMediaType> got;
					UINT32 w = best->width;
					UINT32 h = best->height;
					if(SUCCEEDED(m_reader->GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, &got)))
					{
						MFGetAttributeSize(got.Get(), MF_MT_FRAME_SIZE, &w, &h);

						UINT32 stride = 0;
						if(SUCCEEDED(got->GetUINT32(MF_MT_DEFAULT_STRIDE, &stride))) m_stride = LONG(stride);
					}

					if(!m_stride) m_stride = LONG(w * 4);

					m_settings.device_id = dev.id;
					m_settings.label = dev.label;
					m_settings.group = dev.group;
					m_settings.width = int(w);
					m_settings.height = int(h);
					m_settings.frame_rate = best->fps;

					// a few frames may come empty while the camera starts
					bool first = false;
					for(int i = 0; i < 60 && !first; i++)
					{
						HRESULT hr = read_frame(first);
						if(FAILED(hr)) return false;
					}

					if(!first) return false;

					m_thread = std::thread(
						[this]
						{
							mf_ready();
							while(!m_stop)
							{
								bool got_frame = false;
								if(FAILED(read_frame(got_frame)))
								{
									m_ended = true;
									break;
								}
							}
						});

					return true;
				}

			private:
				HRESULT read_frame(bool& got)
				{
					DWORD stream = 0;
					DWORD flags = 0;
					LONGLONG ts = 0;
					ComPtr<IMFSample> sample;
					HRESULT hr = m_reader->ReadSample(MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0, &stream, &flags, &ts, &sample);
					if(FAILED(hr)) return hr;
					if(flags & (MF_SOURCE_READERF_ERROR | MF_SOURCE_READERF_ENDOFSTREAM)) return E_FAIL;
					if(!sample) return S_OK;

					ComPtr<IMFMediaBuffer> buf;
					if(FAILED(sample->GetBufferByIndex(0, &buf))) return S_OK;

					int w;
					int h;
					{
						std::lock_guard<std::mutex> guard(m_lock);
						w = m_settings.width;
						h = m_settings.height;
					}

					if(w <= 0 || h <= 0) return S_OK;

					auto px = std::make_shared<std::vector<uint8_t>>(size_t(w) * h * 4);

					ComPtr<IMF2DBuffer> b2;
					BYTE* scan0 = nullptr;
					LONG pitch = 0;
					bool locked2d = SUCCEEDED(buf.As(&b2)) && SUCCEEDED(b2->Lock2D(&scan0, &pitch));

					BYTE* base = nullptr;
					DWORD len = 0;

					if(!locked2d)
					{
						if(FAILED(buf->Lock(&base, nullptr, &len))) return S_OK;
						pitch = m_stride;
						scan0 = pitch < 0 ? base + size_t(-pitch) * (h - 1) : base;
						if(len < DWORD(std::abs(pitch)) * DWORD(h)) scan0 = nullptr;
					}

					if(scan0)
					{
						uint8_t* dst = px->data();
						for(int y = 0; y < h; y++)
						{
							const BYTE* row = scan0 + ptrdiff_t(pitch) * y;
							memcpy(dst + size_t(y) * w * 4, row, size_t(w) * 4);
						}

						for(size_t i = 3; i < px->size(); i += 4)
							(*px)[i] = 255;
					}

					if(locked2d)
						b2->Unlock2D();
					else
						buf->Unlock();

					if(!scan0) return S_OK;

					std::lock_guard<std::mutex> guard(m_lock);
					m_frame.width = w;
					m_frame.height = h;
					m_frame.pixels = std::move(px);
					m_frame.seq++;

					got = true;
					return S_OK;
				}
		};

		class ring_reader : public html::audio_capture_reader
		{
			public:
				int m_rate = 48000;
				int m_channels = 1;
				mutable std::mutex m_lock;
				std::vector<float> m_data; // interleaved
				size_t m_head = 0;

				int sample_rate() const override { return m_rate; }

				int channels() const override { return m_channels; }

				size_t available() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return (m_data.size() - m_head) / size_t(m_channels);
				}

				int read(float* out, int frames) override
				{
					std::lock_guard<std::mutex> guard(m_lock);

					size_t n = std::min(size_t(frames), (m_data.size() - m_head) / size_t(m_channels));
					memcpy(out, m_data.data() + m_head, n * m_channels * sizeof(float));
					m_head += n * m_channels;

					if(m_head > 65536)
					{
						m_data.erase(m_data.begin(), m_data.begin() + ptrdiff_t(m_head));
						m_head = 0;
					}

					return int(n);
				}

				void push(const float* in, size_t frames)
				{
					std::lock_guard<std::mutex> guard(m_lock);

					m_data.insert(m_data.end(), in, in + frames * m_channels);

					size_t keep = size_t(m_rate) * m_channels;
					if(m_data.size() - m_head > keep) m_head = m_data.size() - keep;
				}
		};

		class mic_source : public html::capture_source
		{
				std::thread m_thread;
				std::atomic<bool> m_stop{false};
				std::atomic<bool> m_ended{false};
				HANDLE m_wake = NULL;
				html::capture_settings m_settings;
				std::mutex m_lock;
				std::vector<std::weak_ptr<ring_reader>> m_readers;
				std::atomic<float> m_level{0};
				float m_peak = 0;
				size_t m_peak_len = 0;
				bool m_loopback = false;

			public:
				~mic_source() override
				{
					m_stop = true;
					if(m_wake) SetEvent(m_wake);
					if(m_thread.joinable()) m_thread.join();
					if(m_wake) CloseHandle(m_wake);
				}

				int kind() const override { return m_loopback ? html::capture_display_audio : html::capture_audio; }

				bool ended() const override { return m_ended; }

				float level() const override { return m_level; }

				html::capture_settings settings() const override { return m_settings; }

				std::shared_ptr<html::audio_capture_reader> audio_reader() override
				{
					auto r = std::make_shared<ring_reader>();
					r->m_rate = m_settings.sample_rate;
					r->m_channels = m_settings.channels;

					std::lock_guard<std::mutex> guard(m_lock);
					m_readers.push_back(r);
					return r;
				}

				bool open(const html::capture_device& dev, std::string& error, bool loopback = false)
				{
					error = "NotReadableError";
					m_loopback = loopback;
					m_wake = CreateEvent(nullptr, TRUE, FALSE, nullptr);

					m_settings.device_id = dev.id;
					m_settings.label = dev.label;
					m_settings.group = dev.group;

					// all WASAPI objects live on the thread
					std::mutex lock;
					std::condition_variable cv;
					int state = 0; // 1 ok, 2 failed

					m_thread = std::thread(
						[&, id = dev.id]
						{
							HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
							run(id,
						        [&](bool ok)
						        {
									std::lock_guard<std::mutex> guard(lock);
									state = ok ? 1 : 2;
									cv.notify_all();
								});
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
				template<class F>
				void run(const std::string& id, F&& started)
				{
					ComPtr<IMMDeviceEnumerator> en;
					ComPtr<IMMDevice> dev;
					ComPtr<IAudioClient> client;
					ComPtr<IAudioCaptureClient> capture;

					HANDLE event = CreateEvent(nullptr, FALSE, FALSE, nullptr);
					WAVEFORMATEX* fmt = nullptr;

					bool ok = SUCCEEDED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&en))) &&
					          SUCCEEDED(m_loopback ? en->GetDefaultAudioEndpoint(eRender, eConsole, &dev)
					                               : en->GetDevice(wide(id).c_str(), &dev)) &&
					          SUCCEEDED(dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
					                                  reinterpret_cast<void**>(client.GetAddressOf()))) &&
					          SUCCEEDED(client->GetMixFormat(&fmt)) && fmt;

					bool is_float = false;
					int bits = 16;
					int ch = 1;

					if(ok)
					{
						is_float = fmt->wFormatTag == WAVE_FORMAT_IEEE_FLOAT ||
						           (fmt->wFormatTag == WAVE_FORMAT_EXTENSIBLE &&
						            reinterpret_cast<WAVEFORMATEXTENSIBLE*>(fmt)->SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT);
						bits = fmt->wBitsPerSample;
						ch = fmt->nChannels;
						m_settings.sample_rate = int(fmt->nSamplesPerSec);
						m_settings.channels = std::min(ch, 2);

						// loopback is polled; a silent output yields no packets, so silence is generated
						DWORD flags = m_loopback ? AUDCLNT_STREAMFLAGS_LOOPBACK : AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
						ok = SUCCEEDED(client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags | AUDCLNT_STREAMFLAGS_NOPERSIST, 200000, 0, fmt,
						                                  nullptr)) &&
						     (m_loopback || SUCCEEDED(client->SetEventHandle(event))) &&
						     SUCCEEDED(client->GetService(IID_PPV_ARGS(&capture))) && SUCCEEDED(client->Start());
					}

					if(fmt) CoTaskMemFree(fmt);
					started(ok);

					std::vector<float> buf;
					ULONGLONG start = GetTickCount64();
					uint64_t delivered = 0; // frames

					while(ok && !m_stop)
					{
						if(m_loopback)
						{
							if(WaitForSingleObject(m_wake, 10) == WAIT_OBJECT_0 || m_stop) break;
						}
						else
						{
							HANDLE handles[2] = {event, m_wake};
							DWORD w = WaitForMultipleObjects(2, handles, FALSE, 500);
							if(w == WAIT_OBJECT_0 + 1 || m_stop) break;
						}

						for(;;)
						{
							UINT32 packet = 0;
							if(FAILED(capture->GetNextPacketSize(&packet)))
							{
								m_ended = true;
								ok = false;
								break;
							}
							if(!packet) break;

							BYTE* data = nullptr;
							UINT32 frames = 0;
							DWORD flags = 0;
							if(FAILED(capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) break;

							int out_ch = m_settings.channels;
							buf.resize(size_t(frames) * out_ch);

							for(UINT32 f = 0; f < frames; f++)
							{
								for(int c = 0; c < out_ch; c++)
								{
									float v = 0;
									if(!(flags & AUDCLNT_BUFFERFLAGS_SILENT))
									{
										size_t i = size_t(f) * ch + c;
										if(is_float && bits == 32)
											v = reinterpret_cast<const float*>(data)[i];
										else if(bits == 16)
											v = reinterpret_cast<const int16_t*>(data)[i] / 32768.0f;
										else if(bits == 32)
											v = float(reinterpret_cast<const int32_t*>(data)[i] / 2147483648.0);
										else if(bits == 24)
										{
											const BYTE* p = data + i * 3;
											int32_t s = (int32_t(p[0]) << 8 | int32_t(p[1]) << 16 | int32_t(p[2]) << 24) >> 8;
											v = s / 8388608.0f;
										}
									}

									buf[size_t(f) * out_ch + c] = v;
								}
							}

							capture->ReleaseBuffer(frames);
							deliver(buf.data(), frames, out_ch);
							delivered += frames;
						}

						if(m_loopback)
						{
							uint64_t expected = (GetTickCount64() - start) * uint64_t(m_settings.sample_rate) / 1000;
							uint64_t lag = uint64_t(m_settings.sample_rate) / 20;
							if(expected > delivered + lag)
							{
								size_t n = size_t(expected - delivered - lag / 5 * 2);
								buf.assign(n * size_t(m_settings.channels), 0.0f);
								deliver(buf.data(), n, m_settings.channels);
								delivered += n;
							}
						}
					}

					if(client) client->Stop();
					CloseHandle(event);
					if(!ok) m_ended = true;
				}

				void deliver(const float* data, size_t frames, int ch)
				{
					for(size_t i = 0; i < frames * ch; i++)
						m_peak = std::max(m_peak, std::abs(data[i]));

					m_peak_len += frames;
					if(m_peak_len >= size_t(m_settings.sample_rate) / 10)
					{
						m_level = std::min(1.0f, m_peak);
						m_peak = 0;
						m_peak_len = 0;
					}

					std::lock_guard<std::mutex> guard(m_lock);

					for(auto it = m_readers.begin(); it != m_readers.end();)
					{
						if(auto r = it->lock())
						{
							r->push(data, frames);
							++it;
						}
						else
						{
							it = m_readers.erase(it);
						}
					}
				}
		};

		class stream_sound : public html::audio_render
		{
			public:
				std::shared_ptr<html::audio_capture_reader> reader;
				std::atomic<float> volume{1};
				int out_rate = 48000;
				std::vector<float> in;
				double pos = 0; // input frames

				void render(float* out, int frames, int channels) override
				{
					int ich = reader->channels();
					double step = double(reader->sample_rate()) / out_rate;
					size_t need = size_t(std::ceil(pos + frames * step)) + 2;
					size_t have = in.size() / ich;

					if(have < need)
					{
						in.resize(need * ich);
						have += size_t(reader->read(in.data() + have * ich, int(need - have)));
						in.resize(have * ich);
					}

					if(have > need + size_t(reader->sample_rate()) / 10)
					{
						size_t drop = have - need;
						in.erase(in.begin(), in.begin() + ptrdiff_t(drop * ich));
						have -= drop;
					}

					float v = volume;
					for(int f = 0; f < frames; f++)
					{
						size_t i = size_t(pos);
						double t = pos - double(i);

						for(int c = 0; c < channels; c++)
						{
							int sc = std::min(c, ich - 1);
							float a = i < have ? in[i * ich + sc] : 0.0f;
							float b = i + 1 < have ? in[(i + 1) * ich + sc] : a;
							out[size_t(f) * channels + c] = (a + float(t) * (b - a)) * v;
						}
						pos += step;
					}

					size_t used = std::min(size_t(pos), have);
					in.erase(in.begin(), in.begin() + ptrdiff_t(used * ich));
					pos -= double(used);
				}
		};

		class stream_player : public html::media_player,
							  public yurba::display::video_source,
							  public std::enable_shared_from_this<stream_player>
		{
				std::shared_ptr<html::media_client> m_client;
				// weak: tracks own the sources
				std::weak_ptr<html::capture_source> m_video;
				std::weak_ptr<html::capture_source> m_audio;
				bool m_has_video = false;
				bool m_has_audio = false;
				std::unique_ptr<html::audio_device> m_device;
				std::shared_ptr<stream_sound> m_sound;
				std::atomic<bool> m_paused{true};
				bool m_muted = false;
				bool m_output_muted = false;
				double m_volume = 1;
				// m_announced is set from the frame waiter's thread too
				std::atomic<bool> m_announced{false};
				std::atomic<bool> m_waiting{false};
				std::atomic<bool> m_unloaded{false};
				std::mutex m_event_lock; // keeps play/playing in order across the two threads
				double m_started = 0;
				double m_played = 0;
				std::mutex m_frame_lock;
				yurba::display::frame_slot m_slot;
				uint64_t m_seq = 0;
				std::atomic<uint64_t> m_sent{0}; // the frame_sink's epoch when a frame went there; 0: none
				int m_width = 0;
				int m_height = 0;

				static double now() { return double(GetTickCount64()) / 1000.0; }

				void event(int e)
				{
					if(m_client) m_client->media_event(e, 0, 0);
				}

				// Like Chrome, a stream stays at HAVE_NOTHING while it has no track (a track coming makes a new player) and a
				// video track until its first frame, so videoWidth is known at loadedmetadata. The frame is waited for on a
				// thread of its own: the compositor only pulls frames of videos on screen.
				void announce()
				{
					if(m_announced || m_unloaded || (!m_has_video && !m_has_audio)) return;

					if(m_has_video)
					{
						auto video = m_video.lock();
						if(!video || !video->frame().seq)
						{
							if(video && !m_waiting.exchange(true)) wait_frame(video);
							return;
						}
					}

					announce_now();
				}

				void announce_now()
				{
					std::lock_guard<std::mutex> guard(m_event_lock);
					if(m_unloaded || m_announced.exchange(true)) return;

					event(html::media_ev_loadstart);
					event(html::media_ev_durationchange);
					if(m_has_video) event(html::media_ev_format_change);
					event(html::media_ev_loadedmetadata);
					event(html::media_ev_loadeddata);
					event(html::media_ev_canplay);
					event(html::media_ev_canplaythrough);
					if(!m_paused) event(html::media_ev_playing);
				}

				void wait_frame(const std::shared_ptr<html::capture_source>& video)
				{
					std::weak_ptr<stream_player> self = weak_from_this();
					std::weak_ptr<html::capture_source> src = video;

					std::thread(
						[self, src]
						{
							for(;;)
							{
								std::this_thread::sleep_for(std::chrono::milliseconds(15));
								auto me = self.lock();
								auto v = src.lock();
								if(!me || !v || v->ended() || me->m_unloaded) return;

								if(v->frame().seq)
								{
									me->announce_now();
									return;
								}
							}
						})
						.detach();
				}

				void update_sound()
				{
					auto audio = m_audio.lock();
					bool on = audio && !m_paused && !m_muted && !m_output_muted && m_volume > 0;

					if(on && !m_device)
					{
						m_device = audio_open();
						if(m_device)
						{
							m_sound = std::make_shared<stream_sound>();
							m_sound->reader = audio->audio_reader();
							m_sound->out_rate = m_device->sample_rate();
							if(!m_sound->reader)
								m_device.reset();
							else
								m_device->start(m_sound);
						}
					}
					else if(!on && m_device)
					{
						m_device.reset();
						m_sound.reset();
					}

					if(m_sound) m_sound->volume = float(m_volume);
				}

			public:
				stream_player(std::shared_ptr<html::media_client> client, std::shared_ptr<html::capture_source> video,
				              std::shared_ptr<html::capture_source> audio)
					: m_client(std::move(client)),
					  m_video(video),
					  m_audio(audio),
					  m_has_video(video != nullptr),
					  m_has_audio(audio != nullptr)
				{
				}

				~stream_player() override
				{
					if(!m_sent) return;

					if(auto sink = current_frame_sink()) sink->gone(this);
				}

				void load(std::shared_ptr<html::media_resource>, const std::string&) override {}

				bool attach_source() override { return false; }

				void unload() override
				{
					{
						std::lock_guard<std::mutex> guard(m_event_lock);
						m_unloaded = true;
					}
					{
						// next_frame locks m_video on the compositor's thread
						std::lock_guard<std::mutex> guard(m_frame_lock);
						m_video.reset();
					}

					m_audio.reset();
					m_has_video = m_has_audio = false;
					update_sound();
				}

				void play() override
				{
					announce();
					{
						std::lock_guard<std::mutex> guard(m_event_lock);
						if(!m_paused) return;
						m_paused = false;
						m_started = now();
						event(html::media_ev_play);
						if(m_announced) event(html::media_ev_playing);
					}

					update_sound();
				}

				void pause() override
				{
					announce();
					{
						std::lock_guard<std::mutex> guard(m_event_lock);
						if(m_paused) return;
						m_played += now() - m_started;
						m_paused = true;
						event(html::media_ev_pause);
					}

					update_sound();
				}

				void seek(double, bool) override {}

				void set_volume(double volume) override
				{
					m_volume = volume;
					update_sound();
					event(html::media_ev_volumechange);
				}

				void set_muted(bool muted) override
				{
					if(m_muted == muted) return;

					m_muted = muted;
					update_sound();
					event(html::media_ev_volumechange);
				}

				bool set_output_muted(bool muted) override
				{
					m_output_muted = muted;
					update_sound();
					return false;
				}

				bool audible() override { return m_device != nullptr; }

				void set_rate(double) override {}

				void set_loop(bool) override {}

				void set_preload(int) override { announce(); }

				html::media_status status() override
				{
					html::media_status s;
					s.paused = m_paused;
					s.duration = INFINITY;
					s.current_time = m_played + (m_paused ? 0 : now() - m_started);
					s.ready_state = m_announced ? 4 : 0;
					s.network_state = 2;
					s.muted = m_muted;
					s.volume = m_volume;

					if(auto v = m_video.lock())
					{
						auto st = v->settings();
						s.video_width = st.width;
						s.video_height = st.height;
					}

					return s;
				}

				bool next_frame() override
				{
					std::lock_guard<std::mutex> guard(m_frame_lock);

					auto video = m_video.lock();
					if(!video) return false;

					auto f = video->frame();

					if(auto sink = current_frame_sink())
					{
						const uint64_t epoch = sink->epoch();
						if(!f.seq || (f.seq == m_seq && epoch == m_sent) || !f.pixels) return false;

						sink->pixels(this, f.width, f.height, f.pixels->data(), f.width, f.height);

						if(f.width != m_width || f.height != m_height)
						{
							m_width = f.width;
							m_height = f.height;
							event(html::media_ev_format_change);
						}

						m_seq = f.seq;
						m_sent = epoch;
						return true;
					}

					if(!f.seq || f.seq == m_seq || !f.pixels) return false;
					if(!m_slot.upload(UINT(f.width), UINT(f.height), f.pixels->data(), UINT(f.width * 4))) return false;

					if(f.width != m_width || f.height != m_height)
					{
						m_width = f.width;
						m_height = f.height;
						event(html::media_ev_format_change);
					}

					m_seq = f.seq;
					return true;
				}

				bool has_frame() const override { return m_slot.texture != nullptr || m_sent; }

				bool take_frame() override { return next_frame(); }

				bool frame_ready() const override { return has_frame(); }

				yurba::display::video_frame current_frame() override
				{
					std::lock_guard<std::mutex> guard(m_frame_lock);
					return m_slot.frame();
				}

				void keep_view(ID3D11Texture2D* texture, ComPtr<IUnknown> view) override
				{
					std::lock_guard<std::mutex> guard(m_frame_lock);
					m_slot.keep_view(texture, std::move(view));
				}

				int add_source_buffer(const std::string&, std::string& error) override
				{
					error = "InvalidStateError";
					return -1;
				}

				void remove_source_buffer(int) override {}

				bool append(int, std::string&&) override { return false; }

				bool remove(int, double, double) override { return false; }

				void abort(int) override {}

				void set_timestamp_offset(int, double) override {}

				void set_append_window(int, double, double) override {}

				void set_sequence_mode(int, bool) override {}

				std::vector<html::media_time_range> buffered(int) override { return {}; }

				void set_duration(double) override {}

				void end_of_stream(int) override {}

				int source_state() override { return 1; }
		};
	} // namespace

	namespace
	{
		// YURBA_FAKE_CAPTURE=1: a camera, two microphones and a screen that need no hardware, for automated tests (Chrome's
		// --use-fake-device-for-media-stream). The camera draws a moving square and a frame counter; the microphones play
		// a 440 Hz tone. Speakers stay the real ones, so setSinkId keeps working.
		bool fake_capture()
		{
			static const bool on = []
			{
				const char* v = getenv("YURBA_FAKE_CAPTURE");
				return v && *v && *v != '0';
			}();
			return on;
		}

		class fake_video_source : public html::capture_source
		{
				int m_kind;
				int m_width;
				int m_height;
				double m_rate;
				std::string m_id;
				std::string m_label;
				std::chrono::steady_clock::time_point m_start = std::chrono::steady_clock::now();
				mutable std::mutex m_lock;
				mutable std::shared_ptr<const std::vector<uint8_t>> m_pixels;
				mutable uint64_t m_seq = 0;

				void draw(std::vector<uint8_t>& px, uint64_t n) const
				{
					const int w = m_width;
					const int h = m_height;

					// background: dark green, a little lighter every frame so encoders see change everywhere
					const uint8_t g = uint8_t(80 + (n % 40));
					for(size_t i = 0; i < px.size(); i += 4)
					{
						px[i] = 40;
						px[i + 1] = g;
						px[i + 2] = 30;
						px[i + 3] = 255;
					}

					auto fill = [&](int x0, int y0, int x1, int y1, uint8_t b, uint8_t gg, uint8_t r)
					{
						x0 = std::clamp(x0, 0, w);
						x1 = std::clamp(x1, 0, w);
						y0 = std::clamp(y0, 0, h);
						y1 = std::clamp(y1, 0, h);

						for(int y = y0; y < y1; y++)
						{
							uint8_t* row = px.data() + (size_t(y) * w + x0) * 4;
							for(int x = x0; x < x1; x++, row += 4)
							{
								row[0] = b;
								row[1] = gg;
								row[2] = r;
							}
						}
					};

					// a square bouncing across the frame
					int s = std::max(8, std::min(w, h) / 6);
					int px_ = int(n * 7 % uint64_t(2 * std::max(1, w - s)));
					int py = int(n * 5 % uint64_t(2 * std::max(1, h - s)));

					if(px_ > w - s) px_ = 2 * (w - s) - px_;
					if(py > h - s) py = 2 * (h - s) - py;

					fill(px_, py, px_ + s, py + s, 240, 240, 240);

					// the frame number in binary along the bottom: 16 cells, white = 1
					int cell = std::max(2, w / 32);
					int y0 = h - cell * 2;

					for(int b = 0; b < 16; b++)
					{
						bool one = (n >> (15 - b)) & 1;
						fill(cell * (b * 2), y0, cell * (b * 2 + 1), y0 + cell, one ? 255 : 0, one ? 255 : 0, one ? 255 : 0);
					}
				}

			public:
				fake_video_source(int kind, int width, int height, double rate, std::string id, std::string label)
					: m_kind(kind), m_width(width), m_height(height), m_rate(rate), m_id(std::move(id)), m_label(std::move(label))
				{
				}

				int kind() const override { return m_kind; }

				bool ended() const override { return false; }

				html::capture_settings settings() const override
				{
					html::capture_settings s;
					s.device_id = m_id;
					s.label = m_label;
					s.group = m_id;
					s.width = m_width;
					s.height = m_height;
					s.frame_rate = m_rate;

					if(m_kind == html::capture_display) s.display_surface = "monitor";
					return s;
				}

				html::capture_capabilities capabilities() const override
				{
					html::capture_capabilities c;
					c.min_width = 1;
					c.max_width = 3840;
					c.min_height = 1;
					c.max_height = 2160;

					// Chrome's fake camera: 20 fps at most, exposure time and focus distance 10..100 in steps of 5, at 50,
					// photos up to 1920x1080
					c.max_frame_rate = m_kind == html::capture_display ? 60 : 20;

					if(m_kind != html::capture_display)
					{
						c.exposure_time = c.focus_distance = {10, 100, 5, 50};
						c.max_photo_width = 1920;
						c.max_photo_height = 1080;
					}

					return c;
				}

				html::capture_frame frame() const override
				{
					double t = std::chrono::duration<double>(std::chrono::steady_clock::now() - m_start).count();
					uint64_t n = uint64_t(t * m_rate) + 1;

					std::lock_guard<std::mutex> guard(m_lock);

					if(n != m_seq || !m_pixels)
					{
						auto px = std::make_shared<std::vector<uint8_t>>(size_t(m_width) * size_t(m_height) * 4);
						draw(*px, n);
						m_pixels = std::move(px);
						m_seq = n;
					}

					html::capture_frame f;
					f.width = m_width;
					f.height = m_height;
					f.pixels = m_pixels;
					f.seq = m_seq;
					return f;
				}
		};

		// the tone, made as it is read: as many frames as time has passed since the last read, at most a second
		class fake_tone_reader : public html::audio_capture_reader
		{
				static constexpr int k_rate = 48000;
				std::chrono::steady_clock::time_point m_last = std::chrono::steady_clock::now();
				mutable std::mutex m_lock;
				double m_phase = 0;

				size_t due() const
				{
					double t = std::chrono::duration<double>(std::chrono::steady_clock::now() - m_last).count();
					return size_t(std::min(1.0, t) * k_rate);
				}

			public:
				int sample_rate() const override { return k_rate; }

				int channels() const override { return 1; }

				size_t available() const override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return due();
				}

				int read(float* out, int frames) override
				{
					std::lock_guard<std::mutex> guard(m_lock);

					size_t n = std::min(size_t(std::max(frames, 0)), due());

					for(size_t i = 0; i < n; i++)
					{
						out[i] = float(0.25 * std::sin(m_phase));
						m_phase += 2 * 3.14159265358979 * 440.0 / k_rate;
						if(m_phase > 2 * 3.14159265358979) m_phase -= 2 * 3.14159265358979;
					}

					m_last += std::chrono::nanoseconds(int64_t(double(n) * 1e9 / k_rate));

					// a reader that fell more than a second behind starts from now
					if(std::chrono::steady_clock::now() - m_last > std::chrono::seconds(1)) m_last = std::chrono::steady_clock::now();

					return int(n);
				}
		};

		class fake_audio_source : public html::capture_source
		{
				int m_kind;
				std::string m_id;
				std::string m_label;

			public:
				fake_audio_source(int kind, std::string id, std::string label)
					: m_kind(kind), m_id(std::move(id)), m_label(std::move(label))
				{
				}

				int kind() const override { return m_kind; }

				bool ended() const override { return false; }

				float level() const override { return 0.25f; }

				html::capture_settings settings() const override
				{
					html::capture_settings s;
					s.device_id = m_id;
					s.label = m_label;
					s.group = m_id;
					// what Chrome's fake microphone reports for the device (the tone itself is read at 48 kHz, mono)
					s.sample_rate = 44100;
					s.channels = 2;
					return s;
				}

				std::shared_ptr<html::audio_capture_reader> audio_reader() override { return std::make_shared<fake_tone_reader>(); }
		};

		void fake_devices(std::vector<html::capture_device>& out)
		{
			auto add = [&](int kind, const char* id, const char* label)
			{
				html::capture_device d;
				d.kind = kind;
				d.id = id;
				d.label = label;
				d.group = id;
				d.is_default = std::none_of(out.begin(), out.end(), [&](auto& x) { return x.kind == kind; });
				out.push_back(d);
			};

			add(html::capture_video, "fake:video0", "fake_device_0");
			add(html::capture_audio, "fake:audio0", "Fake Default Audio Input");
			add(html::capture_audio, "fake:audio1", "Fake Audio Input 1");
		}

		std::shared_ptr<html::capture_source> fake_open(const html::capture_request& req)
		{
			if(req.kind == html::capture_video || req.kind == html::capture_display)
			{
				bool screen = req.kind == html::capture_display;
				int w = req.width > 0 ? std::clamp(req.width, 16, 3840) : screen ? 1920 : 640;
				int h = req.height > 0 ? std::clamp(req.height, 16, 2160) : screen ? 1080 : 480;
				double top = screen ? 60.0 : 20.0; // Chrome's fake camera runs at 20 fps
				double rate = req.frame_rate > 0 ? std::min(req.frame_rate, top) : screen ? 30.0 : top;

				if(req.width > 0 && req.height <= 0) h = std::max(16, w * 3 / 4);
				if(req.height > 0 && req.width <= 0) w = std::max(16, h * 4 / 3);

				return std::make_shared<fake_video_source>(req.kind, w, h, rate, screen ? "screen:0:0" : "fake:video0",
				                                           screen ? "screen:0:0" : "fake_device_0");
			}

			if(req.kind == html::capture_display_audio) return std::make_shared<fake_audio_source>(req.kind, "loopback", "System Audio");

			bool second = req.device_id == "fake:audio1";
			return std::make_shared<fake_audio_source>(req.kind, second ? "fake:audio1" : "fake:audio0",
			                                           second ? "Fake Audio Input 1" : "Fake Default Audio Input");
		}
	} // namespace

	namespace
	{
		// The page's device list (enumerateDevices). Listing asks Media Foundation and the audio endpoints, 5-8 ms on the
		// script thread each call, where Chrome answers at once from its browser process; Google's BotGuard times the step
		// that calls it. Calls answer from here, and a worker lists again when the list is older than two seconds.
		struct device_cache
		{
				std::mutex lock;
				std::condition_variable listed;
				std::vector<html::capture_device> list;
				std::chrono::steady_clock::time_point when;
				bool ready = false;
				bool busy = false;
		};

		// never freed: a worker may still run at exit
		device_cache& cached_devices()
		{
			static device_cache* c = new device_cache;
			return *c;
		}

		void list_devices_later()
		{
			device_cache& c = cached_devices();
			{
				std::lock_guard<std::mutex> guard(c.lock);
				if(c.busy) return;
				c.busy = true;
			}

			std::thread(
				[]
				{
					auto list = capture_list_devices();
					device_cache& c = cached_devices();
					{
						std::lock_guard<std::mutex> guard(c.lock);
						c.list = std::move(list);
						c.when = std::chrono::steady_clock::now();
						c.ready = true;
						c.busy = false;
					}

					c.listed.notify_all();
				})
				.detach();
		}
	} // namespace

	void capture_devices_prefetch()
	{
		static std::once_flag once;
		std::call_once(once, [] { list_devices_later(); });
	}

	std::vector<html::capture_device> capture_devices()
	{
		device_cache& c = cached_devices();

		std::unique_lock<std::mutex> guard(c.lock);

		if(!c.ready || std::chrono::steady_clock::now() - c.when > std::chrono::seconds(2))
		{
			guard.unlock();
			list_devices_later();
			guard.lock();
			// only the first call waits
			c.listed.wait(guard, [&] { return c.ready; });
		}

		return c.list;
	}

	std::vector<html::capture_device> capture_list_devices()
	{
		std::vector<html::capture_device> out;
		if(fake_capture())
		{
			fake_devices(out);
			audio_endpoints(eRender, html::capture_audio_output, out);
			return out;
		}

		if(!com_ready()) return out;

		for(auto& act : camera_activates())
		{
			html::capture_device d;
			d.kind = html::capture_video;
			d.id = attr_string(act.Get(), MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK);
			d.label = attr_string(act.Get(), MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME);
			d.group = d.id;
			if(d.id.empty()) continue;

			d.is_default = std::none_of(out.begin(), out.end(), [](auto& x) { return x.kind == html::capture_video; });
			out.push_back(d);
		}

		audio_endpoints(eCapture, html::capture_audio, out);
		audio_endpoints(eRender, html::capture_audio_output, out);
		return out;
	}

	std::shared_ptr<html::capture_source> capture_open(const html::capture_request& req, std::string& error)
	{
		error = "NotFoundError";

		if(req.kind < html::capture_video || req.kind > html::capture_display_audio || req.kind == html::capture_audio_output)
			return nullptr;

		if(fake_capture())
		{
			error.clear();
			return fake_open(req);
		}

		if(!com_ready())
		{
			error = "NotReadableError";
			return nullptr;
		}

		if(req.kind == html::capture_display || req.kind == html::capture_display_audio)
		{
			std::string key = std::to_string(req.kind) + "|" + req.device_id + "|" + std::to_string(int(req.frame_rate));
			{
				std::lock_guard<std::mutex> guard(g_sources_lock);
				auto it = g_sources.find(key);
				if(it != g_sources.end())
				{
					if(auto s = it->second.lock())
					{
						if(!s->ended()) return s;
					}
					g_sources.erase(it);
				}
			}

			std::shared_ptr<html::capture_source> src;
			if(req.kind == html::capture_display)
			{
				src = display_open(req, error);
			}
			else
			{
				html::capture_device dev;
				dev.kind = html::capture_display_audio;
				dev.id = "loopback";
				dev.label = "System Audio";

				auto mic = std::make_shared<mic_source>();
				if(mic->open(dev, error, true)) src = mic;
			}

			if(!src) return nullptr;

			std::lock_guard<std::mutex> guard(g_sources_lock);
			g_sources[key] = src;
			return src;
		}

		auto devices = capture_list_devices();
		const html::capture_device* dev = nullptr;

		for(const auto& d : devices)
		{
			if(d.kind != req.kind) continue;
			if(!req.device_id.empty() ? d.id == req.device_id : (d.is_default || !dev)) dev = &d;
			if(dev && dev->is_default && req.device_id.empty()) break;
		}

		if(!dev) return nullptr;

		std::string key = std::to_string(req.kind) + "|" + dev->id + "|" + std::to_string(req.width) + "x" + std::to_string(req.height) +
		                  "@" + std::to_string(int(req.frame_rate));
		{
			std::lock_guard<std::mutex> guard(g_sources_lock);
			auto it = g_sources.find(key);
			if(it != g_sources.end())
			{
				if(auto s = it->second.lock())
				{
					if(!s->ended()) return s;
				}
				g_sources.erase(it);
			}
		}

		std::shared_ptr<html::capture_source> src;
		if(req.kind == html::capture_video)
		{
			ComPtr<IMFActivate> act;
			for(auto& a : camera_activates())
			{
				if(attr_string(a.Get(), MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK) == dev->id) act = a;
			}

			if(!act) return nullptr;

			auto cam = std::make_shared<camera_source>();
			if(!cam->open(act.Get(), *dev, req, error)) return nullptr;

			src = cam;
		}
		else
		{
			auto mic = std::make_shared<mic_source>();
			if(!mic->open(*dev, error)) return nullptr;

			src = mic;
		}

		std::lock_guard<std::mutex> guard(g_sources_lock);
		g_sources[key] = src;
		return src;
	}

	std::shared_ptr<html::media_player> create_stream_player(std::shared_ptr<html::media_client> client,
	                                                         std::shared_ptr<html::capture_source> video,
	                                                         std::shared_ptr<html::capture_source> audio)
	{
		return std::make_shared<stream_player>(std::move(client), std::move(video), std::move(audio));
	}
} // namespace yurba::html::js::media
