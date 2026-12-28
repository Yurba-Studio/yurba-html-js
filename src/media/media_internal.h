#pragma once
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <yurba/html/js/media.h>
#include <yurba/html.h>
#include <yurba/html/codec.h>
#include <yurba/display/d3d11.h>
#include <yurba/display/draw.h>
#include <wincodec.h>
#include <wrl/client.h>
#include <atomic>
#include <functional>
#include <mutex>
#include <yurba/display/video.h>

namespace yurba::html::js::media
{
	using Microsoft::WRL::ComPtr;
	namespace draw = yurba::display::draw;

	// These DLLs are delay-loaded: calling into one that isn't there raises an exception, so ask first, once per DLL.
	// YURBA_HTML_NO_MEDIA_FOUNDATION=1: false for all of them.
	bool media_dll(const wchar_t* name);
	// mfplat.dll and mfreadwrite.dll; Windows N has them only with the Media Feature Pack
	bool mf_available();
} // namespace yurba::html::js::media
