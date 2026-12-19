#pragma once
#include <string>

namespace yurba::html::js
{
	// major UniversalApiContract version, "19.0.0" on Windows 11 24H2; matches Chrome
	const std::string& ua_platform_version();
	// a Bluetooth radio is present (navigator.bluetooth.getAvailability(), as Chrome answers it)
	bool bluetooth_available();
	// the installed Chrome's version when its major is 158, else the fallback (as YurbaHTML-Net's chrome_full_version)
	const std::string& chrome_full_version();
} // namespace yurba::html::js
