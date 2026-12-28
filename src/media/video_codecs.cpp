#include "media_internal.h"
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mftransform.h>
#include <codecapi.h>
#include <strmif.h>
#include <algorithm>
#include <cstring>
#include <map>
#include <mutex>

#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfuuid.lib")
#pragma comment(lib, "strmiids.lib")

using Microsoft::WRL::ComPtr;

namespace
{
	bool mf_ready()
	{
		thread_local HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
		if(FAILED(com) && com != RPC_E_CHANGED_MODE) return false;

		static std::once_flag started;
		static bool ok = false;
		std::call_once(started, [] { ok = yurba::html::js::media::mf_available() && SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_FULL)); });

		return ok;
	}

	std::string hresult_text(const char* what, HRESULT hr)
	{
		char buf[96];
		snprintf(buf, sizeof(buf), "%s failed (0x%08lX)", what, static_cast<unsigned long>(hr));
		return buf;
	}

	struct codec_info
	{
			GUID subtype = GUID_NULL;
			int family = 0; // 1 vp8, 2 vp9, 3 h264
			int h264_profile = 0;
			int h264_level = 0;
	};

	enum
	{
		family_vp8 = 1,
		family_vp9 = 2,
		family_h264 = 3
	};

	int hex_byte(const std::string& s, size_t at)
	{
		if(at + 2 > s.size()) return -1;

		int v = 0;
		for(size_t i = at; i < at + 2; i++)
		{
			char c = s[i];
			v <<= 4;
			if(c >= '0' && c <= '9')
				v |= c - '0';
			else if(c >= 'a' && c <= 'f')
				v |= c - 'a' + 10;
			else if(c >= 'A' && c <= 'F')
				v |= c - 'A' + 10;
			else
				return -1;
		}

		return v;
	}

	// WebCodecs codec strings: https://www.w3.org/TR/webcodecs-codec-registry/
	bool parse_codec(const std::string& codec, codec_info& out)
	{
		if(codec == "vp8")
		{
			out.subtype = MFVideoFormat_VP80;
			out.family = family_vp8;
			return true;
		}
		if(codec.starts_with("vp09.") && codec.size() >= 13)
		{
			out.subtype = MFVideoFormat_VP90;
			out.family = family_vp9;
			return true;
		}
		if((codec.starts_with("avc1.") || codec.starts_with("avc3.")) && codec.size() == 11)
		{
			int profile = hex_byte(codec, 5);
			int constraints = hex_byte(codec, 7);
			int level = hex_byte(codec, 9);

			if(profile < 0 || constraints < 0 || level < 0) return false;
			// Baseline (and Constrained Baseline), Main, High
			if(profile != 0x42 && profile != 0x4D && profile != 0x64) return false;

			out.subtype = MFVideoFormat_H264;
			out.family = family_h264;
			out.h264_profile = profile;
			out.h264_level = level;
			return true;
		}
		return false;
	}

	// synchronous transforms only: hardware ones are async and need an event loop
	ComPtr<IMFTransform> find_transform(bool encoder, const GUID& subtype)
	{
		if(!mf_ready()) return nullptr;

		MFT_REGISTER_TYPE_INFO type = {MFMediaType_Video, subtype};

		IMFActivate** acts = nullptr;
		UINT32 count = 0;
		UINT32 flags = MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_LOCALMFT | MFT_ENUM_FLAG_SORTANDFILTER;

		HRESULT hr = encoder ? MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, flags, nullptr, &type, &acts, &count)
		                     : MFTEnumEx(MFT_CATEGORY_VIDEO_DECODER, flags, &type, nullptr, &acts, &count);

		ComPtr<IMFTransform> mft;
		if(SUCCEEDED(hr))
		{
			for(UINT32 i = 0; i < count && !mft; i++)
			{
				if(FAILED(acts[i]->ActivateObject(IID_PPV_ARGS(&mft)))) mft.Reset();
			}
			for(UINT32 i = 0; i < count; i++)
				acts[i]->Release();
			CoTaskMemFree(acts);
		}

		return mft;
	}

	// whether a transform exists, cached per kind
	bool transform_exists(bool encoder, const GUID& subtype)
	{
		static std::mutex lock;
		static std::map<std::pair<bool, GUID>, bool, bool (*)(const std::pair<bool, GUID>&, const std::pair<bool, GUID>&)> known(
			[](const std::pair<bool, GUID>& a, const std::pair<bool, GUID>& b)
			{
				if(a.first != b.first) return a.first < b.first;
				return memcmp(&a.second, &b.second, sizeof(GUID)) < 0;
			});

		{
			std::lock_guard<std::mutex> guard(lock);
			auto it = known.find({encoder, subtype});
			if(it != known.end()) return it->second;
		}

		bool exists = find_transform(encoder, subtype) != nullptr;

		std::lock_guard<std::mutex> guard(lock);
		known[{encoder, subtype}] = exists;
		return exists;
	}

	inline uint8_t clamp8(int v)
	{
		return static_cast<uint8_t>(v < 0 ? 0 : v > 255 ? 255 : v);
	}

	// BT.601 limited range, the default for camera streams and these codecs
	void bgra_to_yuv(const yurba::html::video_picture& pic, int width, int height, bool nv12, uint8_t* out)
	{
		const uint8_t* src = pic.pixels->data();
		int sw = pic.width;
		int sh = pic.height;
		std::vector<int> xs(width);
		std::vector<int> ys(height);

		for(int x = 0; x < width; x++)
			xs[x] = std::min(sw - 1, static_cast<int>(static_cast<int64_t>(x) * sw / width));
		for(int y = 0; y < height; y++)
			ys[y] = std::min(sh - 1, static_cast<int>(static_cast<int64_t>(y) * sh / height));

		uint8_t* yp = out;

		for(int y = 0; y < height; y++)
		{
			const uint8_t* row = src + static_cast<size_t>(ys[y]) * sw * 4;
			uint8_t* dst = yp + static_cast<size_t>(y) * width;
			for(int x = 0; x < width; x++)
			{
				const uint8_t* p = row + xs[x] * 4;
				dst[x] = clamp8(((66 * p[2] + 129 * p[1] + 25 * p[0] + 128) >> 8) + 16);
			}
		}

		int cw = width / 2;
		int ch = height / 2;
		uint8_t* up = out + static_cast<size_t>(width) * height;
		uint8_t* vp = up + static_cast<size_t>(cw) * ch;

		for(int y = 0; y < ch; y++)
		{
			const uint8_t* r0 = src + static_cast<size_t>(ys[y * 2]) * sw * 4;
			const uint8_t* r1 = src + static_cast<size_t>(ys[std::min(height - 1, y * 2 + 1)]) * sw * 4;
			for(int x = 0; x < cw; x++)
			{
				int x0 = xs[x * 2] * 4;
				int x1 = xs[std::min(width - 1, x * 2 + 1)] * 4;

				int b = r0[x0] + r0[x1] + r1[x0] + r1[x1];
				int g = r0[x0 + 1] + r0[x1 + 1] + r1[x0 + 1] + r1[x1 + 1];
				int r = r0[x0 + 2] + r0[x1 + 2] + r1[x0 + 2] + r1[x1 + 2];

				uint8_t u = clamp8(((-38 * r - 74 * g + 112 * b + 512) >> 10) + 128);
				uint8_t v = clamp8(((112 * r - 94 * g - 18 * b + 512) >> 10) + 128);

				if(nv12)
				{
					up[(static_cast<size_t>(y) * cw + x) * 2] = u;
					up[(static_cast<size_t>(y) * cw + x) * 2 + 1] = v;
				}
				else
				{
					up[static_cast<size_t>(y) * cw + x] = u;
					vp[static_cast<size_t>(y) * cw + x] = v;
				}
			}
		}
	}

	// NV12 or I420 planes with a stride; the visible width x height starts at the top left
	void yuv_to_bgra(const uint8_t* y_plane, const uint8_t* u_plane, const uint8_t* v_plane, int stride, int chroma_stride, bool nv12,
	                 int width, int height, uint8_t* out)
	{
		for(int y = 0; y < height; y++)
		{
			const uint8_t* yr = y_plane + static_cast<size_t>(y) * stride;
			const uint8_t* ur = u_plane + static_cast<size_t>(y / 2) * chroma_stride;
			const uint8_t* vr = v_plane + static_cast<size_t>(y / 2) * chroma_stride;
			uint8_t* dst = out + static_cast<size_t>(y) * width * 4;
			for(int x = 0; x < width; x++)
			{
				int c = (yr[x] - 16) * 298;
				int d = nv12 ? ur[(x / 2) * 2] - 128 : ur[x / 2] - 128;
				int e = nv12 ? ur[(x / 2) * 2 + 1] - 128 : vr[x / 2] - 128;

				dst[x * 4] = clamp8((c + 516 * d + 128) >> 8);
				dst[x * 4 + 1] = clamp8((c - 100 * d - 208 * e + 128) >> 8);
				dst[x * 4 + 2] = clamp8((c + 409 * e + 128) >> 8);
				dst[x * 4 + 3] = 255;
			}
		}
	}

	bool h264_key(const std::string& data)
	{
		for(size_t i = 0; i + 3 < data.size(); i++)
		{
			if(data[i] != 0 || data[i + 1] != 0) continue;

			size_t at = data[i + 2] == 1 ? i + 3 : (data[i + 2] == 0 && data[i + 3] == 1 ? i + 4 : 0);
			if(!at || at >= data.size()) continue;

			int type = data[at] & 0x1F;
			if(type == 5 || type == 7) return true;
			i = at;
		}
		return false;
	}

	bool chunk_key(int family, const std::string& data, bool clean_point)
	{
		if(data.empty()) return clean_point;
		if(family == family_vp8) return (static_cast<uint8_t>(data[0]) & 1) == 0;
		if(family == family_h264) return h264_key(data);
		return clean_point;
	}

	// a VP8 key frame carries its size: 3-byte tag, 9d 01 2a, then 14-bit width and height
	bool vp8_size(const std::string& data, int& width, int& height)
	{
		if(data.size() < 10 || (static_cast<uint8_t>(data[0]) & 1) != 0) return false;

		if(static_cast<uint8_t>(data[3]) != 0x9d || static_cast<uint8_t>(data[4]) != 0x01 || static_cast<uint8_t>(data[5]) != 0x2a)
			return false;

		width = (static_cast<uint8_t>(data[6]) | static_cast<uint8_t>(data[7]) << 8) & 0x3FFF;
		height = (static_cast<uint8_t>(data[8]) | static_cast<uint8_t>(data[9]) << 8) & 0x3FFF;
		return width > 0 && height > 0;
	}

	ComPtr<IMFSample> make_sample(const uint8_t* data, size_t size, int64_t timestamp_us, int64_t duration_us)
	{
		ComPtr<IMFMediaBuffer> buffer;
		if(FAILED(MFCreateMemoryBuffer(static_cast<DWORD>(std::max<size_t>(size, 1)), &buffer))) return nullptr;

		BYTE* p = nullptr;
		if(FAILED(buffer->Lock(&p, nullptr, nullptr))) return nullptr;

		if(size) memcpy(p, data, size);

		buffer->Unlock();
		buffer->SetCurrentLength(static_cast<DWORD>(size));

		ComPtr<IMFSample> sample;
		if(FAILED(MFCreateSample(&sample))) return nullptr;

		sample->AddBuffer(buffer.Get());
		sample->SetSampleTime(timestamp_us * 10);
		if(duration_us > 0) sample->SetSampleDuration(duration_us * 10);

		return sample;
	}

	// runs ProcessOutput until the transform needs input; on_sample gets each produced sample
	template<class F, class C>
	bool drain_outputs(IMFTransform* mft, F on_sample, C on_stream_change, std::string& error)
	{
		for(int guard = 0; guard < 64; guard++)
		{
			MFT_OUTPUT_STREAM_INFO info = {};
			if(FAILED(mft->GetOutputStreamInfo(0, &info)))
			{
				error = "GetOutputStreamInfo failed";
				return false;
			}

			bool provides = (info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;

			ComPtr<IMFSample> own;
			if(!provides)
			{
				ComPtr<IMFMediaBuffer> buffer;
				if(FAILED(MFCreateMemoryBuffer(std::max<DWORD>(info.cbSize, 1 << 20), &buffer)) || FAILED(MFCreateSample(&own)))
				{
					error = "out of memory";
					return false;
				}
				own->AddBuffer(buffer.Get());
			}

			MFT_OUTPUT_DATA_BUFFER out = {};
			out.pSample = own.Get();
			DWORD status = 0;
			HRESULT hr = mft->ProcessOutput(0, 1, &out, &status);

			if(out.pEvents) out.pEvents->Release();

			ComPtr<IMFSample> produced;
			if(provides && out.pSample)
				produced.Attach(out.pSample);
			else
				produced = own;

			if(hr == MF_E_TRANSFORM_NEED_MORE_INPUT) return true;

			if(hr == MF_E_TRANSFORM_STREAM_CHANGE)
			{
				if(!on_stream_change())
				{
					error = "the stream format changed and could not be renegotiated";
					return false;
				}
				continue;
			}

			if(FAILED(hr))
			{
				error = hresult_text("ProcessOutput", hr);
				return false;
			}

			if(produced && !on_sample(produced.Get())) return false;
		}

		return true;
	}

	std::string sample_bytes(IMFSample* sample)
	{
		ComPtr<IMFMediaBuffer> buffer;
		std::string out;
		if(FAILED(sample->ConvertToContiguousBuffer(&buffer))) return out;

		BYTE* p = nullptr;
		DWORD len = 0;
		if(SUCCEEDED(buffer->Lock(&p, nullptr, &len)))
		{
			out.assign(reinterpret_cast<const char*>(p), len);
			buffer->Unlock();
		}

		return out;
	}

	void set_codec_value(ICodecAPI* api, const GUID& key, ULONG value, VARTYPE type = VT_UI4)
	{
		if(!api) return;

		VARIANT v;
		VariantInit(&v);
		v.vt = type;

		if(type == VT_BOOL)
			v.boolVal = value ? VARIANT_TRUE : VARIANT_FALSE;
		else
			v.ulVal = value;

		api->SetValue(&key, &v);
	}

	class mf_encoder : public yurba::html::video_encoder
	{
			ComPtr<IMFTransform> m_mft;
			ComPtr<ICodecAPI> m_api;
			codec_info m_codec;
			int m_width = 0;
			int m_height = 0;
			bool m_nv12 = true;
			int64_t m_duration = 33333;
			bool m_started = false;

			bool on_sample(IMFSample* sample, std::vector<yurba::html::video_chunk>& out)
			{
				yurba::html::video_chunk chunk;
				chunk.data = sample_bytes(sample);
				if(chunk.data.empty()) return true;

				LONGLONG time = 0;
				if(SUCCEEDED(sample->GetSampleTime(&time))) chunk.timestamp = time / 10;

				UINT32 clean = 0;
				sample->GetUINT32(MFSampleExtension_CleanPoint, &clean);
				chunk.key = chunk_key(m_codec.family, chunk.data, clean != 0);

				out.push_back(std::move(chunk));
				return true;
			}

			bool drain(std::vector<yurba::html::video_chunk>& out, std::string& error)
			{
				return drain_outputs(
					m_mft.Get(), [&](IMFSample* s) { return on_sample(s, out); },
					[&]
					{
						ComPtr<IMFMediaType> t;
						return SUCCEEDED(m_mft->GetOutputAvailableType(0, 0, &t)) && SUCCEEDED(m_mft->SetOutputType(0, t.Get(), 0));
					},
					error);
			}

		public:
			bool init(const yurba::html::video_codec_config& config, std::string& error)
			{
				if(!parse_codec(config.codec, m_codec))
				{
					error = "unsupported codec";
					return false;
				}

				m_mft = find_transform(true, m_codec.subtype);
				if(!m_mft)
				{
					error = "no encoder for " + config.codec;
					return false;
				}

				m_width = std::max(2, config.width & ~1);
				m_height = std::max(2, config.height & ~1);

				double fps = config.framerate > 0 ? config.framerate : 30;
				m_duration = static_cast<int64_t>(1000000 / fps);

				UINT32 bitrate = config.bitrate ? config.bitrate : static_cast<UINT32>(std::max(100000, m_width * m_height * 2));

				m_mft.As(&m_api);
				if(config.realtime) set_codec_value(m_api.Get(), CODECAPI_AVLowLatencyMode, 1, VT_BOOL);
				set_codec_value(m_api.Get(), CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_CBR);
				set_codec_value(m_api.Get(), CODECAPI_AVEncCommonMeanBitRate, bitrate);
				set_codec_value(m_api.Get(), CODECAPI_AVEncMPVDefaultBPictureCount, 0);

				auto output_type = [&](bool with_level)
				{
					ComPtr<IMFMediaType> t;
					MFCreateMediaType(&t);
					t->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
					t->SetGUID(MF_MT_SUBTYPE, m_codec.subtype);
					t->SetUINT32(MF_MT_AVG_BITRATE, bitrate);
					MFSetAttributeSize(t.Get(), MF_MT_FRAME_SIZE, m_width, m_height);
					MFSetAttributeRatio(t.Get(), MF_MT_FRAME_RATE, static_cast<UINT32>(fps * 1000), 1000);
					MFSetAttributeRatio(t.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
					t->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);

					if(m_codec.family == family_h264)
					{
						UINT32 profile = m_codec.h264_profile == 0x64   ? eAVEncH264VProfile_High
						                 : m_codec.h264_profile == 0x4D ? eAVEncH264VProfile_Main
						                                                : eAVEncH264VProfile_Base;
						t->SetUINT32(MF_MT_MPEG2_PROFILE, profile);
						if(with_level && m_codec.h264_level) t->SetUINT32(MF_MT_MPEG2_LEVEL, m_codec.h264_level);
					}

					return t;
				};

				HRESULT hr = m_mft->SetOutputType(0, output_type(true).Get(), 0);
				if(FAILED(hr)) hr = m_mft->SetOutputType(0, output_type(false).Get(), 0);

				if(FAILED(hr))
				{
					error = hresult_text("SetOutputType", hr);
					return false;
				}

				for(const GUID& format : {MFVideoFormat_NV12, MFVideoFormat_IYUV, MFVideoFormat_I420})
				{
					ComPtr<IMFMediaType> t;
					MFCreateMediaType(&t);
					t->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
					t->SetGUID(MF_MT_SUBTYPE, format);
					MFSetAttributeSize(t.Get(), MF_MT_FRAME_SIZE, m_width, m_height);
					MFSetAttributeRatio(t.Get(), MF_MT_FRAME_RATE, static_cast<UINT32>(fps * 1000), 1000);
					MFSetAttributeRatio(t.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
					t->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);

					hr = m_mft->SetInputType(0, t.Get(), 0);
					if(SUCCEEDED(hr))
					{
						m_nv12 = format == MFVideoFormat_NV12;
						break;
					}
				}

				if(FAILED(hr))
				{
					error = hresult_text("SetInputType", hr);
					return false;
				}

				m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
				m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);

				m_started = true;
				return true;
			}

			~mf_encoder() override
			{
				if(m_started && m_mft)
				{
					m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
					m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
				}
			}

			bool encode(const yurba::html::video_picture& picture, bool key, std::vector<yurba::html::video_chunk>& out,
			            std::string& error) override
			{
				mf_ready();

				if(!picture.pixels || picture.width <= 0 || picture.height <= 0 ||
				   picture.pixels->size() < static_cast<size_t>(picture.width) * picture.height * 4)
				{
					error = "empty frame";
					return false;
				}

				size_t size = static_cast<size_t>(m_width) * m_height * 3 / 2;

				ComPtr<IMFMediaBuffer> buffer;
				if(FAILED(MFCreateMemoryBuffer(static_cast<DWORD>(size), &buffer)))
				{
					error = "out of memory";
					return false;
				}

				BYTE* p = nullptr;
				if(FAILED(buffer->Lock(&p, nullptr, nullptr)))
				{
					error = "out of memory";
					return false;
				}

				bgra_to_yuv(picture, m_width, m_height, m_nv12, p);

				buffer->Unlock();
				buffer->SetCurrentLength(static_cast<DWORD>(size));

				ComPtr<IMFSample> sample;
				MFCreateSample(&sample);
				sample->AddBuffer(buffer.Get());
				sample->SetSampleTime(picture.timestamp * 10);
				sample->SetSampleDuration(m_duration * 10);

				if(key)
				{
					set_codec_value(m_api.Get(), CODECAPI_AVEncVideoForceKeyFrame, 1);
					sample->SetUINT32(MFSampleExtension_CleanPoint, TRUE);
				}

				HRESULT hr = m_mft->ProcessInput(0, sample.Get(), 0);
				if(hr == MF_E_NOTACCEPTING)
				{
					if(!drain(out, error)) return false;
					hr = m_mft->ProcessInput(0, sample.Get(), 0);
				}

				if(FAILED(hr))
				{
					error = hresult_text("ProcessInput", hr);
					return false;
				}

				return drain(out, error);
			}

			bool flush(std::vector<yurba::html::video_chunk>& out, std::string& error) override
			{
				mf_ready();
				m_mft->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
				bool ok = drain(out, error);
				m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
				return ok;
			}
	};

	class mf_decoder : public yurba::html::video_decoder
	{
			codec_info m_codec;
			ComPtr<IMFTransform> m_mft;
			int m_width = 0; // coded
			int m_height = 0;
			int m_visible_w = 0;
			int m_visible_h = 0;
			int m_stride = 0;
			GUID m_format = GUID_NULL;

			bool choose_output()
			{
				for(DWORD i = 0;; i++)
				{
					ComPtr<IMFMediaType> t;
					if(FAILED(m_mft->GetOutputAvailableType(0, i, &t))) return false;

					GUID sub = GUID_NULL;
					t->GetGUID(MF_MT_SUBTYPE, &sub);

					if(sub != MFVideoFormat_NV12 && sub != MFVideoFormat_IYUV && sub != MFVideoFormat_I420) continue;
					if(FAILED(m_mft->SetOutputType(0, t.Get(), 0))) continue;

					m_format = sub;

					UINT32 w = 0;
					UINT32 h = 0;
					MFGetAttributeSize(t.Get(), MF_MT_FRAME_SIZE, &w, &h);
					m_width = static_cast<int>(w);
					m_height = static_cast<int>(h);
					m_visible_w = m_width;
					m_visible_h = m_height;

					MFVideoArea area = {};
					if(SUCCEEDED(t->GetBlob(MF_MT_MINIMUM_DISPLAY_APERTURE, reinterpret_cast<UINT8*>(&area), sizeof(area), nullptr)) ||
					   SUCCEEDED(t->GetBlob(MF_MT_GEOMETRIC_APERTURE, reinterpret_cast<UINT8*>(&area), sizeof(area), nullptr)))
					{
						if(area.Area.cx > 0 && area.Area.cy > 0)
						{
							m_visible_w = std::min<int>(m_width, area.Area.cx);
							m_visible_h = std::min<int>(m_height, area.Area.cy);
						}
					}

					UINT32 stride = 0;
					m_stride = SUCCEEDED(t->GetUINT32(MF_MT_DEFAULT_STRIDE, &stride)) ? static_cast<int>(static_cast<INT32>(stride)) : 0;

					if(m_stride < m_width) m_stride = m_width;

					return true;
				}
			}

			bool create(int width, int height, std::string& error)
			{
				m_mft = find_transform(false, m_codec.subtype);
				if(!m_mft)
				{
					error = "no decoder for this codec";
					return false;
				}

				ComPtr<IMFAttributes> attrs;
				if(SUCCEEDED(m_mft->GetAttributes(&attrs)))
				{
					attrs->SetUINT32(CODECAPI_AVLowLatencyMode, TRUE);
					attrs->SetUINT32(MF_LOW_LATENCY, TRUE);
				}

				ComPtr<ICodecAPI> api;
				if(SUCCEEDED(m_mft.As(&api))) set_codec_value(api.Get(), CODECAPI_AVLowLatencyMode, 1, VT_BOOL);

				ComPtr<IMFMediaType> t;
				MFCreateMediaType(&t);
				t->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
				t->SetGUID(MF_MT_SUBTYPE, m_codec.subtype);
				t->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
				if(width > 0 && height > 0) MFSetAttributeSize(t.Get(), MF_MT_FRAME_SIZE, width, height);

				HRESULT hr = m_mft->SetInputType(0, t.Get(), 0);
				if(FAILED(hr))
				{
					error = hresult_text("SetInputType", hr);
					m_mft.Reset();
					return false;
				}

				choose_output();
				m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
				m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);

				return true;
			}

			bool on_sample(IMFSample* sample, std::vector<yurba::html::video_picture>& out)
			{
				if(m_visible_w <= 0 || m_visible_h <= 0) return true;

				ComPtr<IMFMediaBuffer> buffer;
				if(FAILED(sample->ConvertToContiguousBuffer(&buffer))) return true;

				auto pixels = std::make_shared<std::vector<uint8_t>>(static_cast<size_t>(m_visible_w) * m_visible_h * 4);
				bool nv12 = m_format == MFVideoFormat_NV12;

				ComPtr<IMF2DBuffer> two_d;
				BYTE* base = nullptr;
				LONG pitch = 0;
				bool locked = SUCCEEDED(buffer.As(&two_d)) && SUCCEEDED(two_d->Lock2D(&base, &pitch));
				if(locked && pitch <= 0)
				{
					two_d->Unlock2D();
					locked = false;
				}
				if(locked)
				{
					const uint8_t* y = base;
					const uint8_t* u = y + static_cast<size_t>(pitch) * m_height;
					const uint8_t* v = nv12 ? u : u + static_cast<size_t>(pitch / 2) * (m_height / 2);
					yuv_to_bgra(y, u, v, pitch, nv12 ? pitch : pitch / 2, nv12, m_visible_w, m_visible_h, pixels->data());
					two_d->Unlock2D();
				}
				else
				{
					BYTE* p = nullptr;
					DWORD len = 0;
					if(FAILED(buffer->Lock(&p, nullptr, &len))) return true;

					size_t need = static_cast<size_t>(m_stride) * m_height * 3 / 2;

					if(len >= need)
					{
						const uint8_t* y = p;
						const uint8_t* u = y + static_cast<size_t>(m_stride) * m_height;
						const uint8_t* v = nv12 ? u : u + static_cast<size_t>(m_stride / 2) * (m_height / 2);
						yuv_to_bgra(y, u, v, m_stride, nv12 ? m_stride : m_stride / 2, nv12, m_visible_w, m_visible_h, pixels->data());
					}

					buffer->Unlock();
					if(len < need) return true;
				}

				yurba::html::video_picture pic;
				pic.width = m_visible_w;
				pic.height = m_visible_h;
				pic.pixels = std::move(pixels);

				LONGLONG time = 0;
				if(SUCCEEDED(sample->GetSampleTime(&time))) pic.timestamp = time / 10;

				out.push_back(std::move(pic));
				return true;
			}

			bool drain(std::vector<yurba::html::video_picture>& out, std::string& error)
			{
				return drain_outputs(m_mft.Get(), [&](IMFSample* s) { return on_sample(s, out); }, [&] { return choose_output(); }, error);
			}

		public:
			bool init(const yurba::html::video_codec_config& config, std::string& error)
			{
				if(!parse_codec(config.codec, m_codec) || !transform_exists(false, m_codec.subtype))
				{
					error = "unsupported codec";
					return false;
				}

				// VP8 is created at the first key frame, which carries the size
				if(m_codec.family != family_vp8) return create(config.width, config.height, error);

				return true;
			}

			~mf_decoder() override
			{
				if(m_mft)
				{
					m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
					m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
				}
			}

			bool decode(const yurba::html::video_chunk& chunk, std::vector<yurba::html::video_picture>& out, std::string& error) override
			{
				mf_ready();

				if(!m_mft)
				{
					int w = 0;
					int h = 0;
					if(!vp8_size(chunk.data, w, h))
					{
						error = "a key frame is required";
						return false;
					}

					if(!create(w, h, error)) return false;
				}

				auto sample = make_sample(reinterpret_cast<const uint8_t*>(chunk.data.data()), chunk.data.size(), chunk.timestamp, 0);

				if(!sample)
				{
					error = "out of memory";
					return false;
				}

				if(chunk.key) sample->SetUINT32(MFSampleExtension_CleanPoint, TRUE);
				HRESULT hr = m_mft->ProcessInput(0, sample.Get(), 0);

				if(hr == MF_E_NOTACCEPTING)
				{
					if(!drain(out, error)) return false;
					hr = m_mft->ProcessInput(0, sample.Get(), 0);
				}

				if(FAILED(hr))
				{
					error = hresult_text("ProcessInput", hr);
					return false;
				}

				return drain(out, error);
			}

			bool flush(std::vector<yurba::html::video_picture>& out, std::string& error) override
			{
				if(!m_mft) return true;

				mf_ready();
				m_mft->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0);
				bool ok = drain(out, error);
				m_mft->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
				return ok;
			}
	};

	class mf_codecs : public yurba::html::video_codecs
	{
		public:
			bool supported(const yurba::html::video_codec_config& config, bool encoder) override
			{
				codec_info info;
				if(!parse_codec(config.codec, info)) return false;

				if(encoder && (config.width <= 0 || config.height <= 0 || config.width > 4096 || config.height > 4096)) return false;

				return transform_exists(encoder, info.subtype);
			}

			std::unique_ptr<yurba::html::video_encoder> create_encoder(const yurba::html::video_codec_config& config,
			                                                           std::string& error) override
			{
				auto e = std::make_unique<mf_encoder>();
				if(!e->init(config, error)) return nullptr;
				return e;
			}

			std::unique_ptr<yurba::html::video_decoder> create_decoder(const yurba::html::video_codec_config& config,
			                                                           std::string& error) override
			{
				auto d = std::make_unique<mf_decoder>();
				if(!d->init(config, error)) return nullptr;
				return d;
			}
	};
} // namespace

namespace yurba::html::js::media
{
	std::shared_ptr<html::video_codecs> video_codecs()
	{
		static auto codecs = std::make_shared<mf_codecs>();
		return codecs;
	}
} // namespace yurba::html::js::media
