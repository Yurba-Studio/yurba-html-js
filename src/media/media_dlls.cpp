#include "media_internal.h"

namespace yurba::html::js::media
{
	bool media_dll(const wchar_t* name)
	{
		static const bool off = getenv("YURBA_HTML_NO_MEDIA_FOUNDATION") != nullptr;

		// by its full path: the delay-load helper then finds it loaded and doesn't look in the program's folder
		return !off && LoadLibraryExW(name, nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32) != nullptr;
	}

	bool mf_available()
	{
		static const bool there = media_dll(L"mfplat.dll") && media_dll(L"mfreadwrite.dll");
		return there;
	}
} // namespace yurba::html::js::media
