#pragma once

// Without icu.dll only UTC and fixed offsets work.

#include <cstdint>
#include <string>

namespace yurba::html::js
{
	namespace time_zone
	{
		// empty if it isn't a zone
		std::string canonical(const std::string& zone);
		// minutes, east positive
		double offset_minutes(const std::string& zone, double utc_ms);
		std::string display_name(const std::string& zone, double utc_ms, bool long_name, const std::string& locale,
		                         bool current_names = false);
	} // namespace time_zone
} // namespace yurba::html::js
