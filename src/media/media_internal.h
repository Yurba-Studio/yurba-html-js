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
} // namespace yurba::html::js::media
