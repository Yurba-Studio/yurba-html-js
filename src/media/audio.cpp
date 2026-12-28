#include "media_internal.h"
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <avrt.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <shlwapi.h>
#include <atomic>
#include <condition_variable>
#include <mutex>
#include <thread>

#pragma comment(lib, "avrt.lib")
#pragma comment(lib, "mfreadwrite.lib")
#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfuuid.lib")
#pragma comment(lib, "shlwapi.lib")

namespace yurba::html::js::media
{
	namespace
	{
		// WASAPI objects live on the device thread; a lost device is reopened, maybe with other channels or sample format
		class wasapi_device : public html::audio_device
		{
				std::thread m_thread;
				std::atomic<bool> m_stop{false};
				HANDLE m_wake = NULL;
				std::mutex m_lock;
				std::condition_variable m_cv;
				bool m_ready = false;
				bool m_ok = false;
				int m_rate = 48000;
				int m_channels = 2;
				double m_latency = 0.02;
				std::shared_ptr<html::audio_render> m_renderer;
				std::atomic<bool> m_started{false};

				struct stream
				{
						ComPtr<IAudioClient> client;
						ComPtr<IAudioRenderClient> render;
						HANDLE event = NULL;
						UINT32 frames = 0;
						int rate = 0;
						int channels = 0;
						bool is_float = true;
						int bytes = 4; // per sample; 24-bit may be packed in 3

						~stream()
						{
							if(client) client->Stop();
							if(event) CloseHandle(event);
						}
				};

				// rate: what the renderer was started with, 0 = the device's own
				static bool open(stream& s, int rate = 0)
				{
					ComPtr<IMMDeviceEnumerator> en;
					if(FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&en)))) return false;

					ComPtr<IMMDevice> dev;
					if(FAILED(en->GetDefaultAudioEndpoint(eRender, eConsole, &dev))) return false;

					if(FAILED(
						   dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(s.client.GetAddressOf()))))
						return false;

					WAVEFORMATEX* fmt = nullptr;
					if(FAILED(s.client->GetMixFormat(&fmt)) || !fmt) return false;

					DWORD flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_NOPERSIST;

					if(rate && DWORD(rate) != fmt->nSamplesPerSec)
					{
						fmt->nSamplesPerSec = DWORD(rate);
						fmt->nAvgBytesPerSec = DWORD(rate) * fmt->nBlockAlign;
						flags |= AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
					}

					s.rate = int(fmt->nSamplesPerSec);
					s.channels = fmt->nChannels;
					s.bytes = fmt->nChannels ? fmt->nBlockAlign / fmt->nChannels : 0;
					s.is_float = fmt->wFormatTag == WAVE_FORMAT_IEEE_FLOAT ||
					             (fmt->wFormatTag == WAVE_FORMAT_EXTENSIBLE &&
					              reinterpret_cast<WAVEFORMATEXTENSIBLE*>(fmt)->SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT);

					// 20 ms buffer
					HRESULT hr = s.client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 200000, 0, fmt, nullptr);
					CoTaskMemFree(fmt);
					if(FAILED(hr)) return false;

					s.event = CreateEvent(nullptr, FALSE, FALSE, nullptr);
					if(!s.event || FAILED(s.client->SetEventHandle(s.event)) || FAILED(s.client->GetBufferSize(&s.frames)) ||
					   FAILED(s.client->GetService(IID_PPV_ARGS(&s.render))))
						return false;

					return true;
				}

				void run()
				{
					HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
					DWORD task = 0;
					static const bool avrt = media_dll(L"avrt.dll");
					HANDLE mm = avrt ? AvSetMmThreadCharacteristicsW(L"Pro Audio", &task) : nullptr;

					auto s = std::make_unique<stream>();
					bool ok = open(*s);
					{
						std::lock_guard<std::mutex> guard(m_lock);
						m_ok = ok;
						m_ready = true;
						if(ok)
						{
							m_rate = s->rate;
							m_channels = s->channels;
							m_latency = double(s->frames) / s->rate;
						}
					}
					m_cv.notify_all();

					std::vector<float> buf;
					bool playing = false;
					while(!m_stop)
					{
						if(!s)
						{
							if(WaitForSingleObject(m_wake, 500) == WAIT_OBJECT_0) break;

							s = std::make_unique<stream>();
							if(!open(*s, m_rate))
							{
								s.reset();
								continue;
							}
							playing = false;
						}

						if(!m_started)
						{
							WaitForSingleObject(m_wake, 20);
							continue;
						}

						if(!playing)
						{
							playing = SUCCEEDED(s->client->Start());
						}

						HANDLE handles[2] = {s->event, m_wake};
						DWORD w = WaitForMultipleObjects(2, handles, FALSE, 200);
						if(w == WAIT_OBJECT_0 + 1 || m_stop) break;

						UINT32 padding = 0;
						HRESULT hr = s->client->GetCurrentPadding(&padding);
						if(FAILED(hr))
						{
							s.reset();
							continue;
						}

						UINT32 avail = s->frames - padding;
						if(!avail) continue;

						BYTE* data = nullptr;
						if(FAILED(s->render->GetBuffer(avail, &data)))
						{
							s.reset();
							continue;
						}

						std::shared_ptr<html::audio_render> r;
						{
							std::lock_guard<std::mutex> guard(m_lock);
							r = m_renderer;
						}

						DWORD flags = 0;
						if(s->is_float && s->bytes == 4)
						{
							if(r)
								r->render(reinterpret_cast<float*>(data), int(avail), s->channels);
							else
								memset(data, 0, size_t(avail) * s->channels * 4);
						}
						else if(s->is_float || s->bytes < 1 || s->bytes > 4)
						{
							// unsupported format: silence rather than the wrong sample size
							flags = AUDCLNT_BUFFERFLAGS_SILENT;
						}
						else
						{
							buf.resize(size_t(avail) * s->channels);
							if(r)
								r->render(buf.data(), int(avail), s->channels);
							else
								std::fill(buf.begin(), buf.end(), 0.0f);

							// left-justified in their container
							for(size_t i = 0; i < buf.size(); i++)
							{
								int32_t v = int32_t(std::clamp(double(buf[i]), -1.0, 1.0) * 2147483647.0);
								BYTE* o = data + i * s->bytes;

								if(s->bytes == 1)
									o[0] = BYTE((v >> 24) + 128); // 8-bit is unsigned
								else
									memcpy(o, reinterpret_cast<const BYTE*>(&v) + 4 - s->bytes, s->bytes);
							}
						}

						s->render->ReleaseBuffer(avail, flags);
					}

					s.reset();
					if(mm) AvRevertMmThreadCharacteristics(mm);
					if(SUCCEEDED(com)) CoUninitialize();
				}

			public:
				bool init()
				{
					m_wake = CreateEvent(nullptr, TRUE, FALSE, nullptr);
					m_thread = std::thread([this] { run(); });

					std::unique_lock<std::mutex> lock(m_lock);
					m_cv.wait(lock, [this] { return m_ready; });
					return m_ok;
				}

				~wasapi_device() override
				{
					m_stop = true;
					if(m_wake) SetEvent(m_wake);
					if(m_thread.joinable()) m_thread.join();
					if(m_wake) CloseHandle(m_wake);
				}

				int sample_rate() const override { return m_rate; }

				int channels() const override { return m_channels; }

				double latency() const override { return m_latency; }

				void start(std::shared_ptr<html::audio_render> renderer) override
				{
					{
						std::lock_guard<std::mutex> guard(m_lock);
						m_renderer = std::move(renderer);
					}

					m_started = true;
				}
		};
	} // namespace

	namespace
	{
		std::atomic<bool> g_output{true};
	}

	void set_audio_output(bool on)
	{
		g_output = on;
	}

	std::unique_ptr<html::audio_device> audio_open()
	{
		if(!g_output) return nullptr;
		auto dev = std::make_unique<wasapi_device>();

		if(!dev->init()) return nullptr;

		return dev;
	}

	bool audio_decode(const std::string& bytes, double& rate, std::vector<std::vector<float>>& channels, std::string& error)
	{
		channels.clear();

		if(!mf_available())
		{
			error = "Unable to decode audio data";
			return false;
		}

		HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);

		struct com_end
		{
				HRESULT hr;

				~com_end()
				{
					if(SUCCEEDED(hr)) CoUninitialize();
				}
		} end{com};

		static std::once_flag started;
		std::call_once(started, [] { MFStartup(MF_VERSION, MFSTARTUP_LITE); });

		ComPtr<IStream> mem;
		mem.Attach(SHCreateMemStream(reinterpret_cast<const BYTE*>(bytes.data()), UINT(bytes.size())));

		ComPtr<IMFByteStream> bs;
		if(!mem || FAILED(MFCreateMFByteStreamOnStream(mem.Get(), &bs)))
		{
			error = "Unable to decode audio data";
			return false;
		}

		ComPtr<IMFSourceReader> reader;
		if(FAILED(MFCreateSourceReaderFromByteStream(bs.Get(), nullptr, &reader)))
		{
			error = "Unable to decode audio data";
			return false;
		}

		reader->SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS, FALSE);
		reader->SetStreamSelection(MF_SOURCE_READER_FIRST_AUDIO_STREAM, TRUE);

		ComPtr<IMFMediaType> want;
		MFCreateMediaType(&want);
		want->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
		want->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_Float);
		if(FAILED(reader->SetCurrentMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM, nullptr, want.Get())))
		{
			error = "Unable to decode audio data";
			return false;
		}

		ComPtr<IMFMediaType> got;
		if(FAILED(reader->GetCurrentMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM, &got)))
		{
			error = "Unable to decode audio data";
			return false;
		}

		UINT32 ch = 0;
		UINT32 sr = 0;
		got->GetUINT32(MF_MT_AUDIO_NUM_CHANNELS, &ch);
		got->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &sr);

		if(!ch || !sr)
		{
			error = "Unable to decode audio data";
			return false;
		}

		rate = sr;
		channels.assign(ch, {});

		for(;;)
		{
			DWORD flags = 0;
			ComPtr<IMFSample> sample;
			if(FAILED(reader->ReadSample(MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, nullptr, &flags, nullptr, &sample))) break;
			if(flags & MF_SOURCE_READERF_ENDOFSTREAM) break;
			if(!sample) continue;

			ComPtr<IMFMediaBuffer> buf;
			if(FAILED(sample->ConvertToContiguousBuffer(&buf))) continue;

			BYTE* p = nullptr;
			DWORD len = 0;
			if(FAILED(buf->Lock(&p, nullptr, &len))) continue;

			const float* f = reinterpret_cast<const float*>(p);
			size_t n = len / sizeof(float) / ch;

			for(UINT32 c = 0; c < ch; c++)
			{
				auto& v = channels[c];
				size_t at = v.size();
				v.resize(at + n);
				for(size_t i = 0; i < n; i++)
					v[at + i] = f[i * ch + c];
			}

			buf->Unlock();
		}

		if(channels[0].empty())
		{
			error = "Unable to decode audio data";
			return false;
		}

		return true;
	}
} // namespace yurba::html::js::media
