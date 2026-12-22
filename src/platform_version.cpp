#include "platform_version.h"
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <algorithm>
#include <cfgmgr32.h>
#include <initguid.h>
#include <bthdef.h>
#include <yurba/html/js/engine.h>
#pragma comment(lib, "cfgmgr32.lib")

namespace yurba::html::js
{
	const std::string& ua_platform_version()
	{
		// the UniversalApiContract version each Windows build ships
		static const std::string version = []
		{
			using rtl_get_version = LONG(WINAPI*)(OSVERSIONINFOW*);
			OSVERSIONINFOW info = {sizeof(info)};
			auto get = (rtl_get_version) GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion");
			if(!get || get(&info) != 0) return std::string("10.0.0");
			if(info.dwMajorVersion < 10) return std::string("0.0.0");

			static const struct
			{
					DWORD build;
					int contract;
			} builds[] = {{26100, 19}, {22621, 15}, {22000, 14}, {19041, 10}, {18362, 8}, {17763, 7},
			              {17134, 6},  {16299, 5},  {15063, 4},  {14393, 3},  {10586, 2}};

			for(const auto& b : builds)
			{
				if(info.dwBuildNumber >= b.build) return std::to_string(b.contract) + ".0.0";
			}

			return std::string("1.0.0");
		}();

		return version;
	}
} // namespace yurba::html::js

// the host default (a worker's host): navigator.deviceMemory as the page reports it
double yurba::html::js::host::memory_gb()
{
	MEMORYSTATUSEX ms = {sizeof(ms)};
	return GlobalMemoryStatusEx(&ms) ? ms.ullTotalPhys / 1073741824.0 : 8;
}

// an enabled Bluetooth radio shows as a present BTHPORT device interface
bool yurba::html::js::bluetooth_available()
{
	ULONG len = 0;
	return CM_Get_Device_Interface_List_SizeW(&len, const_cast<GUID*>(&GUID_BTHPORT_DEVICE_INTERFACE), nullptr,
	                                          CM_GET_DEVICE_INTERFACE_LIST_PRESENT) == CR_SUCCESS &&
	       len > 1;
}

// the version of the Chrome installed here, when its major is ours: Sec-CH-UA-Full-Version and navigator.userAgentData
// then name the build a real Chrome on this machine has (Chrome updates its minor every week or two; a fixed one ages).
// Chrome keeps it in BLBeacon (per user) and Google Update's client key (per machine).
static std::string installed_chrome_version(int major, const char* fallback)
{
	const wchar_t* places[][2] = {
		{L"Software\\Google\\Chrome\\BLBeacon", L"version"},
		{L"SOFTWARE\\WOW6432Node\\Google\\Update\\Clients\\{8A69D345-D564-463c-AFF1-A69D9E530F96}", L"pv"},
		{L"SOFTWARE\\Google\\Update\\Clients\\{8A69D345-D564-463c-AFF1-A69D9E530F96}", L"pv"},
	};

	const std::string prefix = std::to_string(major) + ".";

	for(auto& p : places)
	{
		for(HKEY root : {HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE})
		{
			wchar_t buf[64] = {};
			DWORD size = sizeof(buf);
			if(RegGetValueW(root, p[0], p[1], RRF_RT_REG_SZ, nullptr, buf, &size) != ERROR_SUCCESS) continue;

			std::string v;
			for(const wchar_t* c = buf; *c && v.size() < 32; c++)
			{
				if((*c < L'0' || *c > L'9') && *c != L'.')
				{
					v.clear();
					break;
				}
				v += (char) *c;
			}

			if(v.compare(0, prefix.size(), prefix) == 0 && std::count(v.begin(), v.end(), '.') == 3) return v;
		}
	}

	return fallback;
}

const std::string& yurba::html::js::chrome_full_version()
{
	static const std::string v = installed_chrome_version(158, "158.0.8127.107");
	return v;
}
