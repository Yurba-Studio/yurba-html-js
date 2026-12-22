#include "time_zone.h"
#include <windows.h>
#include <cmath>
#include <cstring>
#include <map>
#include <memory>
#include <yurba/html/codec.h>

namespace yurba::html::js
{
	namespace time_zone
	{
		namespace
		{
			typedef void UCalendar;
			typedef int32_t(__cdecl* canonical_fn)(const wchar_t*, int32_t, wchar_t*, int32_t, int8_t*, int*);
			typedef UCalendar*(__cdecl* open_fn)(const wchar_t*, int32_t, const char*, int, int*);
			typedef void(__cdecl* close_fn)(UCalendar*);
			typedef void(__cdecl* set_millis_fn)(UCalendar*, double, int*);
			typedef int32_t(__cdecl* get_fn)(const UCalendar*, int, int*);
			typedef int8_t(__cdecl* in_dst_fn)(const UCalendar*, int*);
			typedef int32_t(__cdecl* name_fn)(const UCalendar*, int, const char*, wchar_t*, int32_t, int*);
			typedef void UEnumeration;
			typedef UEnumeration*(__cdecl* open_zones_fn)(int*);
			typedef const wchar_t*(__cdecl* unext_fn)(UEnumeration*, int32_t*, int*);
			typedef void(__cdecl* uenum_close_fn)(UEnumeration*);

			std::string narrow(const wchar_t* s, int len);

			const int ucal_gregorian = 1;
			const int ucal_zone_offset = 15;
			const int ucal_dst_offset = 16;
			const int ucal_standard = 0;
			const int ucal_short_standard = 1;
			const int ucal_dst = 2;
			const int ucal_short_dst = 3;

			struct icu_api
			{
					canonical_fn canonical = nullptr;
					open_fn open = nullptr;
					close_fn close = nullptr;
					set_millis_fn set_millis = nullptr;
					get_fn get = nullptr;
					in_dst_fn in_dst = nullptr;
					name_fn name = nullptr;
					bool ok = false;
					// Intl zone names are case-insensitive
					std::map<std::string, std::string> by_lower;
			};

			const icu_api& icu()
			{
				static const icu_api api = []
				{
					icu_api a;
					HMODULE m = LoadLibraryExW(L"icu.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
					if(!m) return a;

					a.canonical = (canonical_fn) GetProcAddress(m, "ucal_getCanonicalTimeZoneID");
					a.open = (open_fn) GetProcAddress(m, "ucal_open");
					a.close = (close_fn) GetProcAddress(m, "ucal_close");
					a.set_millis = (set_millis_fn) GetProcAddress(m, "ucal_setMillis");
					a.get = (get_fn) GetProcAddress(m, "ucal_get");
					a.in_dst = (in_dst_fn) GetProcAddress(m, "ucal_inDaylightTime");
					a.name = (name_fn) GetProcAddress(m, "ucal_getTimeZoneDisplayName");
					a.ok = a.canonical && a.open && a.close && a.set_millis && a.get && a.in_dst && a.name;

					auto open_zones = (open_zones_fn) GetProcAddress(m, "ucal_openTimeZones");
					auto unext = (unext_fn) GetProcAddress(m, "uenum_unext");
					auto uenum_close = (uenum_close_fn) GetProcAddress(m, "uenum_close");

					if(a.ok && open_zones && unext && uenum_close)
					{
						int status = 0;
						UEnumeration* zones = open_zones(&status);
						if(zones && status <= 0)
						{
							int32_t len = 0;
							while(const wchar_t* id = unext(zones, &len, &status))
							{
								if(status > 0) break;

								std::string s = narrow(id, len);
								std::string l = s;

								for(auto& c : l)
									c = (char) tolower((unsigned char) c);
								a.by_lower.emplace(std::move(l), std::move(s));
							}
						}
						if(zones) uenum_close(zones);
					}

					return a;
				}();
				return api;
			}

			std::wstring widen(const std::string& s)
			{
				std::wstring w(s.begin(), s.end()); // zone names are ASCII
				return w;
			}

			std::string narrow(const wchar_t* s, int len)
			{
				return html::codec::wide_to_utf8(len < 0 ? std::wstring_view(s) : std::wstring_view(s, (size_t) len));
			}

			std::string lower(const std::string& s)
			{
				return html::codec::ascii_lower(s);
			}

			// minutes; "+05:30", "-0800", "+03" and Etc/GMT+5
			bool fixed_offset(const std::string& zone, double& minutes, std::string& name)
			{
				std::string l = lower(zone);

				if(l == "utc" || l == "etc/utc" || l == "gmt" || l == "etc/gmt" || l == "etc/uct" || l == "uct" || l == "etc/universal" ||
				   l == "etc/zulu" || l == "universal" || l == "zulu" || l == "etc/greenwich" || l == "greenwich" || l == "etc/gmt0" ||
				   l == "etc/gmt+0" || l == "etc/gmt-0" || l == "gmt0")
				{
					minutes = 0;
					name = "UTC";
					return true;
				}

				if(l.starts_with("etc/gmt") && l.size() > 8 && (l[7] == '+' || l[7] == '-'))
				{
					if(l.size() > 10) return false;

					int h = 0;

					for(size_t i = 8; i < l.size(); i++)
					{
						if(!isdigit((unsigned char) l[i])) return false;
						h = h * 10 + (l[i] - '0');
					}

					if(h > 14) return false;
					// POSIX signs: Etc/GMT+5 is five hours behind UTC
					minutes = (l[7] == '+' ? -h : h) * 60.0;
					name = "Etc/GMT" + std::string(1, l[7]) + std::to_string(h);
					return true;
				}

				if(!zone.empty() && (zone[0] == '+' || zone[0] == '-'))
				{
					std::string digits;

					for(size_t i = 1; i < zone.size(); i++)
					{
						if(zone[i] == ':' && i == 3) continue;
						if(!isdigit((unsigned char) zone[i])) return false;
						digits += zone[i];
					}

					if(digits.size() != 2 && digits.size() != 4) return false;

					int h = std::stoi(digits.substr(0, 2));
					int m = digits.size() == 4 ? std::stoi(digits.substr(2)) : 0;

					if(h > 23 || m > 59) return false;

					minutes = (zone[0] == '-' ? -1 : 1) * (h * 60.0 + m);

					char buf[8];
					snprintf(buf, sizeof(buf), "%c%02d:%02d", zone[0], h, m);
					name = buf;
					return true;
				}

				return false;
			}

			// per thread: each tab's engine runs on its own thread
			UCalendar* calendar(const std::string& zone)
			{
				struct cals
				{
						std::map<std::string, UCalendar*> map;

						~cals()
						{
							for(auto& it : map)
								if(it.second) icu().close(it.second);
						}
				};

				thread_local cals cache;
				auto it = cache.map.find(zone);

				if(it != cache.map.end()) return it->second;

				if(cache.map.size() > 64)
				{
					for(auto& c : cache.map)
						if(c.second) icu().close(c.second);

					cache.map.clear();
				}

				std::wstring w = widen(zone);
				int status = 0;
				UCalendar* cal = icu().open(w.c_str(), (int32_t) w.size(), "en_US", ucal_gregorian, &status);

				if(status > 0 && cal)
				{
					icu().close(cal);
					cal = nullptr;
				}

				return cache.map[zone] = cal;
			}
		} // namespace

		std::string canonical(const std::string& zone)
		{
			double minutes;
			std::string name;
			if(fixed_offset(zone, minutes, name)) return name;

			if(!icu().ok || zone.empty() || zone.size() > 64) return std::string();

			auto exact = icu().by_lower.find(lower(zone));
			std::wstring w = widen(exact != icu().by_lower.end() ? exact->second : zone);

			wchar_t buf[96];
			int8_t system = 0;
			int status = 0;
			int32_t len = icu().canonical(w.c_str(), (int32_t) w.size(), buf, 95, &system, &status);
			if(status > 0 || len <= 0 || len > 95 || !system) return std::string();

			std::string ret = narrow(buf, len);

			// ECMA-402 canonicalizes UTC aliases to "UTC"
			if(ret == "Etc/UTC" || ret == "Etc/GMT" || ret == "Etc/UCT") return "UTC";
			return ret;
		}

		double offset_minutes(const std::string& zone, double utc_ms)
		{
			double minutes;
			std::string name;
			if(fixed_offset(zone, minutes, name)) return minutes;

			if(!icu().ok) return 0;

			UCalendar* cal = calendar(zone);
			if(!cal) return 0;

			int status = 0;
			icu().set_millis(cal, utc_ms, &status);
			int32_t raw = icu().get(cal, ucal_zone_offset, &status);
			int32_t dst = icu().get(cal, ucal_dst_offset, &status);

			if(status > 0) return 0;

			return (raw + dst) / 60000.0;
		}

		std::string display_name(const std::string& zone, double utc_ms, bool long_name, const std::string& locale, bool current_names)
		{
			double minutes;
			std::string name;
			if(fixed_offset(zone, minutes, name)) return std::string();

			if(!icu().ok) return std::string();

			UCalendar* cal = calendar(zone);
			if(!cal) return std::string();

			int status = 0;
			icu().set_millis(cal, utc_ms, &status);
			bool dst = icu().in_dst(cal, &status) != 0;
			if(status > 0) return std::string();

			// Date.prototype.toString names the zone as it is today (ICU's TimeZone::getDisplayName without a date, as in
			// Chrome): Kyiv in 1985 is "Eastern European Summer Time", not the Moscow time it kept then
			if(current_names)
			{
				FILETIME ft;
				GetSystemTimeAsFileTime(&ft);
				double now = (double) html::codec::filetime_to_unix_ms(((uint64_t) ft.dwHighDateTime << 32) | ft.dwLowDateTime);
				icu().set_millis(cal, now, &status);
				if(status > 0) return std::string();
			}

			std::string loc = locale;
			for(auto& c : loc)
				if(c == '-') c = '_';

			wchar_t buf[128];
			int type = long_name ? (dst ? ucal_dst : ucal_standard) : (dst ? ucal_short_dst : ucal_short_standard);
			int32_t len = icu().name(cal, type, loc.c_str(), buf, 127, &status);

			if(status > 0 || len <= 0 || len > 127) return std::string();

			return narrow(buf, len);
		}
	} // namespace time_zone
} // namespace yurba::html::js
