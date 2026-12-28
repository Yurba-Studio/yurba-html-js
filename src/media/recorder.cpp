// MediaRecorder: fragmented MP4 (H.264, AAC); Media Foundation has no WebM writer.
#include "media_internal.h"
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <mutex>
#include <thread>
#include <yurba/html/codec.h>

#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfreadwrite.lib")
#pragma comment(lib, "mfuuid.lib")

namespace yurba::html::js::media
{
	namespace
	{
		bool mf_ready()
		{
			thread_local HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
			if(FAILED(com) && com != RPC_E_CHANGED_MODE) return false;

			static std::once_flag started;
			static bool ok = false;
			std::call_once(started, [] { ok = mf_available() && SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_FULL)); });

			return ok;
		}

		std::string lower(std::string s)
		{
			return html::codec::ascii_lower(s);
		}

		// a fragmented MP4 is written forward, so taken bytes are never rewritten
		class memory_stream : public IStream
		{
				LONG m_refs = 1;
				std::mutex m_lock;
				std::vector<uint8_t> m_data;
				uint64_t m_pos = 0;
				uint64_t m_taken = 0;

			public:
				std::string take()
				{
					std::lock_guard<std::mutex> guard(m_lock);
					std::string out;

					if(m_data.size() > m_taken)
						out.assign(reinterpret_cast<const char*>(m_data.data()) + m_taken, size_t(m_data.size() - m_taken));

					m_taken = m_data.size();
					return out;
				}

				STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override
				{
					if(riid == __uuidof(IUnknown) || riid == __uuidof(IStream) || riid == __uuidof(ISequentialStream))
					{
						*ppv = static_cast<IStream*>(this);
						AddRef();
						return S_OK;
					}

					*ppv = nullptr;
					return E_NOINTERFACE;
				}

				STDMETHODIMP_(ULONG) AddRef() override { return ULONG(InterlockedIncrement(&m_refs)); }

				STDMETHODIMP_(ULONG) Release() override
				{
					LONG n = InterlockedDecrement(&m_refs);
					if(!n) delete this;
					return ULONG(n);
				}

				STDMETHODIMP Read(void* pv, ULONG cb, ULONG* read) override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					ULONG n = m_pos >= m_data.size() ? 0 : ULONG(std::min<uint64_t>(cb, m_data.size() - m_pos));

					if(n) memcpy(pv, m_data.data() + m_pos, n);
					m_pos += n;

					if(read) *read = n;
					return n == cb ? S_OK : S_FALSE;
				}

				STDMETHODIMP Write(const void* pv, ULONG cb, ULONG* written) override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					if(m_pos + cb > m_data.size()) m_data.resize(size_t(m_pos + cb));

					memcpy(m_data.data() + m_pos, pv, cb);
					m_pos += cb;

					if(written) *written = cb;
					return S_OK;
				}

				STDMETHODIMP Seek(LARGE_INTEGER move, DWORD origin, ULARGE_INTEGER* pos) override
				{
					std::lock_guard<std::mutex> guard(m_lock);

					int64_t base = origin == STREAM_SEEK_SET ? 0 : origin == STREAM_SEEK_CUR ? int64_t(m_pos) : int64_t(m_data.size());
					int64_t to = base + move.QuadPart;
					if(to < 0) return STG_E_INVALIDFUNCTION;

					m_pos = uint64_t(to);
					if(pos) pos->QuadPart = m_pos;
					return S_OK;
				}

				STDMETHODIMP SetSize(ULARGE_INTEGER size) override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					m_data.resize(size_t(size.QuadPart));
					return S_OK;
				}

				STDMETHODIMP CopyTo(IStream*, ULARGE_INTEGER, ULARGE_INTEGER*, ULARGE_INTEGER*) override { return E_NOTIMPL; }

				STDMETHODIMP Commit(DWORD) override { return S_OK; }

				STDMETHODIMP Revert() override { return E_NOTIMPL; }

				STDMETHODIMP LockRegion(ULARGE_INTEGER, ULARGE_INTEGER, DWORD) override { return E_NOTIMPL; }

				STDMETHODIMP UnlockRegion(ULARGE_INTEGER, ULARGE_INTEGER, DWORD) override { return E_NOTIMPL; }

				STDMETHODIMP Stat(STATSTG* st, DWORD) override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					memset(st, 0, sizeof(*st));
					st->type = STGTY_STREAM;
					st->cbSize.QuadPart = m_data.size();
					st->grfMode = STGM_READWRITE;
					return S_OK;
				}

				STDMETHODIMP Clone(IStream**) override { return E_NOTIMPL; }
		};

		class mf_recorder : public html::media_recorder
		{
				std::shared_ptr<html::capture_source> m_video;
				std::shared_ptr<html::capture_source> m_audio;
				std::shared_ptr<html::audio_capture_reader> m_reader;
				html::recorder_options m_opt;
				std::shared_ptr<html::recorder_client> m_client;
				std::thread m_thread;
				std::mutex m_lock;
				std::condition_variable m_cv;
				bool m_stop = false;
				bool m_paused = false;
				bool m_flush = false;

			public:
				mf_recorder(std::shared_ptr<html::capture_source> v, std::shared_ptr<html::capture_source> a,
				            const html::recorder_options& o, std::shared_ptr<html::recorder_client> c)
					: m_video(std::move(v)), m_audio(std::move(a)), m_opt(o), m_client(std::move(c))
				{
				}

				~mf_recorder() override
				{
					{
						std::lock_guard<std::mutex> guard(m_lock);
						m_stop = true;
						m_client = nullptr;
					}
					m_cv.notify_all();
					if(m_thread.joinable()) m_thread.join();
				}

				bool start() override
				{
					if(m_audio) m_reader = m_audio->audio_reader();
					m_thread = std::thread([this] { run(); });
					return true;
				}

				void flush() override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					m_flush = true;
					m_cv.notify_all();
				}

				void pause() override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					m_paused = true;
				}

				void resume() override
				{
					std::lock_guard<std::mutex> guard(m_lock);
					m_paused = false;
				}

				void stop() override
				{
					{
						std::lock_guard<std::mutex> guard(m_lock);
						m_stop = true;
					}
					m_cv.notify_all();
				}

			private:
				std::shared_ptr<html::recorder_client> client()
				{
					std::lock_guard<std::mutex> guard(m_lock);
					return m_client;
				}

				void run()
				{
					std::string error = mf_ready() ? record() : std::string("Media Foundation is not available");
					if(auto c = client()) c->recorder_end(error);
				}

				std::string record()
				{
					auto* mem = new memory_stream;
					ComPtr<IStream> stream;
					stream.Attach(mem);

					ComPtr<IMFByteStream> bs;
					if(FAILED(MFCreateMFByteStreamOnStream(stream.Get(), &bs))) return "the file can't be made";

					ComPtr<IMFAttributes> attrs;
					MFCreateAttributes(&attrs, 3);
					attrs->SetGUID(MF_TRANSCODE_CONTAINERTYPE, MFTranscodeContainerType_FMPEG4);
					attrs->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);
					attrs->SetUINT32(MF_SINK_WRITER_DISABLE_THROTTLING, TRUE);

					ComPtr<IMFSinkWriter> writer;
					if(FAILED(MFCreateSinkWriterFromURL(L".mp4", bs.Get(), attrs.Get(), &writer))) return "the encoder can't be made";

					DWORD vs = DWORD(-1);
					DWORD as = DWORD(-1);

					// H.264 wants even sizes, so an odd frame loses its last row or column (Chrome's VP8 keeps it); the
					// Media Foundation encoder ignores a display aperture, so padding would show a row more instead
					int w = 0;
					int h = 0;
					UINT32 fps = 30;

					if(m_video)
					{
						auto st = m_video->settings();
						w = st.width & ~1;
						h = st.height & ~1;
						if(st.frame_rate >= 1) fps = UINT32(std::lround(st.frame_rate));

						ComPtr<IMFMediaType> out;
						ComPtr<IMFMediaType> in;
						MFCreateMediaType(&out);
						out->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
						out->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
						out->SetUINT32(MF_MT_AVG_BITRATE, m_opt.video_bits ? m_opt.video_bits : 2500000);
						out->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
						MFSetAttributeSize(out.Get(), MF_MT_FRAME_SIZE, UINT32(w), UINT32(h));
						MFSetAttributeRatio(out.Get(), MF_MT_FRAME_RATE, fps, 1);
						MFSetAttributeRatio(out.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);

						if(w <= 0 || h <= 0 || FAILED(writer->AddStream(out.Get(), &vs))) return "the video can't be encoded";

						MFCreateMediaType(&in);
						in->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
						in->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32);
						in->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
						in->SetUINT32(MF_MT_DEFAULT_STRIDE, UINT32(w * 4));
						MFSetAttributeSize(in.Get(), MF_MT_FRAME_SIZE, UINT32(w), UINT32(h));
						MFSetAttributeRatio(in.Get(), MF_MT_FRAME_RATE, fps, 1);
						MFSetAttributeRatio(in.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
						if(FAILED(writer->SetInputMediaType(vs, in.Get(), nullptr))) return "the video can't be encoded";
					}

					int rate = 0;
					int ch = 0;

					if(m_reader)
					{
						rate = m_reader->sample_rate();
						ch = std::max(1, std::min(m_reader->channels(), 2));
						// the AAC encoder accepts 44.1 and 48 kHz
						if(rate == 44100 || rate == 48000)
						{
							UINT32 bytes = m_opt.audio_bits >= 180000   ? 24000
							               : m_opt.audio_bits >= 150000 ? 20000
							               : m_opt.audio_bits >= 110000 ? 16000
							                                            : 12000;

							ComPtr<IMFMediaType> out;
							ComPtr<IMFMediaType> in;
							MFCreateMediaType(&out);
							out->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
							out->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_AAC);
							out->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
							out->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, UINT32(rate));
							out->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, UINT32(ch));
							out->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, bytes);

							MFCreateMediaType(&in);
							in->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
							in->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
							in->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
							in->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, UINT32(rate));
							in->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, UINT32(ch));
							in->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, UINT32(ch * 2));
							in->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, UINT32(rate * ch * 2));

							if(FAILED(writer->AddStream(out.Get(), &as)) || FAILED(writer->SetInputMediaType(as, in.Get(), nullptr)))
								as = DWORD(-1);
						}
					}

					if(vs == DWORD(-1) && as == DWORD(-1)) return "nothing can be recorded";
					if(FAILED(writer->BeginWriting())) return "the encoder can't start";

					auto t0 = std::chrono::steady_clock::now();
					LONGLONG paused_100ns = 0;
					auto pause_start = t0;
					bool was_paused = false;
					uint64_t last_seq = 0;
					uint64_t audio_frames = 0;
					LONGLONG last_video = -1;
					int in_ch = m_reader ? std::max(1, m_reader->channels()) : 1;
					std::vector<float> fbuf(size_t(4096) * size_t(in_ch));
					std::vector<int16_t> ibuf;

					auto deliver = [&](std::string&& bytes)
					{
						if(bytes.empty()) return;
						if(auto c = client()) c->recorder_data(std::move(bytes));
					};

					for(;;)
					{
						bool stop;
						bool paused;
						bool flush;
						{
							std::unique_lock<std::mutex> l(m_lock);
							m_cv.wait_for(l, std::chrono::milliseconds(8), [this] { return m_stop || m_flush; });
							stop = m_stop;
							paused = m_paused;
							flush = m_flush;
							m_flush = false;
						}

						auto now = std::chrono::steady_clock::now();

						if(paused != was_paused)
						{
							if(paused)
								pause_start = now;
							else
								paused_100ns +=
									LONGLONG(std::chrono::duration_cast<std::chrono::microseconds>(now - pause_start).count()) * 10;

							was_paused = paused;
						}

						LONGLONG t = LONGLONG(std::chrono::duration_cast<std::chrono::microseconds>(now - t0).count()) * 10 - paused_100ns;

						if(vs != DWORD(-1))
						{
							auto f = m_video->frame();

							if(!paused && f.seq && f.seq != last_seq && f.pixels && f.width >= w && f.height >= h && t > last_video)
							{
								last_seq = f.seq;

								ComPtr<IMFMediaBuffer> buf;
								ComPtr<IMFSample> sample;
								DWORD size = DWORD(w * h * 4);
								BYTE* p = nullptr;
								if(SUCCEEDED(MFCreateMemoryBuffer(size, &buf)) && SUCCEEDED(buf->Lock(&p, nullptr, nullptr)))
								{
									for(int y = 0; y < h; y++)
										memcpy(p + size_t(y) * w * 4, f.pixels->data() + size_t(y) * f.width * 4, size_t(w) * 4);

									buf->Unlock();
									buf->SetCurrentLength(size);

									MFCreateSample(&sample);
									sample->AddBuffer(buf.Get());
									sample->SetSampleTime(t);
									sample->SetSampleDuration(10000000 / fps);

									writer->WriteSample(vs, sample.Get());
									last_video = t;
								}
							}
						}

						if(as != DWORD(-1))
						{
							int n;
							while((n = m_reader->read(fbuf.data(), 4096)) > 0)
							{
								if(paused) continue;

								ibuf.resize(size_t(n) * ch);

								for(int i = 0; i < n; i++)
								{
									for(int c = 0; c < ch; c++)
									{
										float v = fbuf[size_t(i) * in_ch + std::min(c, in_ch - 1)];
										ibuf[size_t(i) * ch + c] = int16_t(std::clamp(v, -1.0f, 1.0f) * 32767);
									}
								}

								ComPtr<IMFMediaBuffer> buf;
								ComPtr<IMFSample> sample;
								DWORD size = DWORD(ibuf.size() * 2);
								BYTE* p = nullptr;
								if(SUCCEEDED(MFCreateMemoryBuffer(size, &buf)) && SUCCEEDED(buf->Lock(&p, nullptr, nullptr)))
								{
									memcpy(p, ibuf.data(), size);

									buf->Unlock();
									buf->SetCurrentLength(size);

									MFCreateSample(&sample);
									sample->AddBuffer(buf.Get());
									sample->SetSampleTime(LONGLONG(audio_frames * 10000000 / uint64_t(rate)));
									sample->SetSampleDuration(LONGLONG(uint64_t(n) * 10000000 / uint64_t(rate)));

									writer->WriteSample(as, sample.Get());
									audio_frames += uint64_t(n);
								}
							}
						}

						if(stop)
						{
							HRESULT hr = writer->Finalize();
							deliver(mem->take());
							return SUCCEEDED(hr) ? std::string() : std::string("the file could not be finished");
						}

						if(flush) deliver(mem->take());
					}
				}
		};
	} // namespace

	bool recorder_supports(const std::string& mime_type)
	{
		if(!mf_available()) return false;

		std::string t = lower(mime_type);
		if(t.empty()) return true;

		size_t semi = t.find(';');
		std::string base = t.substr(0, semi);
		while(!base.empty() && base.back() == ' ')
			base.pop_back();

		if(base != "video/mp4" && base != "audio/mp4") return false;
		if(semi == std::string::npos) return true;

		std::string codecs = t.substr(semi + 1);

		for(const char* bad : {"vp8", "vp9", "vp09", "av1", "av01", "opus", "hev1", "hvc1", "flac", "pcm"})
		{
			if(codecs.contains(bad)) return false;
		}

		return true;
	}

	std::shared_ptr<html::media_recorder> recorder_create(std::shared_ptr<html::capture_source> video,
	                                                      std::shared_ptr<html::capture_source> audio,
	                                                      const html::recorder_options& options,
	                                                      std::shared_ptr<html::recorder_client> client)
	{
		if(!recorder_supports(options.mime_type) || (!video && !audio)) return nullptr;
		if(lower(options.mime_type).starts_with("audio/mp4")) video.reset();
		if(!video && !audio) return nullptr;

		return std::make_shared<mf_recorder>(std::move(video), std::move(audio), options, std::move(client));
	}
} // namespace yurba::html::js::media
