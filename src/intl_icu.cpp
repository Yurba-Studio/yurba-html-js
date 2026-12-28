#include "intl_icu.h"
#include "engine/js_codes.h"
#include <windows.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <functional>
#include <memory>
#include <mutex>
#include <unordered_map>
#include <yurba/html/codec.h>

namespace yurba::html::js
{
	namespace intl_icu
	{
		namespace
		{
			// icu.dll's C API; UErrorCode > 0 is a failure
			typedef wchar_t UChar;
			typedef int UErrorCode;
			typedef int8_t UBool;
			typedef void ULocaleDisplayNames;
			typedef void UDateTimePatternGenerator;
			typedef void UCalendar;
			typedef void UEnumeration;
			typedef void UNumberingSystem;
			typedef void UBreakIterator;
			typedef void UNumberFormatter;
			typedef void UFormattedNumber;
			typedef void UListFormatter;
			typedef void UFormattedValue;
			typedef void UConstrainedFieldPosition;
			typedef void UNumberRangeFormatter;
			typedef void UFormattedNumberRange;
			typedef void UPluralRules;
			typedef void UDateFormat;
			typedef void UFieldPositionIterator;
			typedef void UDateIntervalFormat;
			typedef void UFormattedDateInterval;
			typedef void URelativeDateTimeFormatter;
			typedef void UFormattedRelativeDateTime;
			typedef void UFormattedList;
			typedef void UCollator;

			struct api
			{
					int32_t(__cdecl* for_language_tag)(const char*, char*, int32_t, int32_t*, UErrorCode*) = nullptr;
					int32_t(__cdecl* to_language_tag)(const char*, char*, int32_t, UBool, UErrorCode*) = nullptr;
					int32_t(__cdecl* add_likely)(const char*, char*, int32_t, UErrorCode*) = nullptr;
					int32_t(__cdecl* minimize)(const char*, char*, int32_t, UErrorCode*) = nullptr;
					const char*(__cdecl* to_legacy_type)(const char*, const char*) = nullptr;
					const char*(__cdecl* to_unicode_type)(const char*, const char*) = nullptr;
					UBool(__cdecl* is_rtl)(const char*) = nullptr;
					int32_t(__cdecl* count_available)() = nullptr;
					const char*(__cdecl* get_available)(int32_t) = nullptr;
					ULocaleDisplayNames*(__cdecl* ldn_open)(const char*, const int*, int32_t, UErrorCode*) = nullptr;
					void(__cdecl* ldn_close)(ULocaleDisplayNames*) = nullptr;
					int32_t(__cdecl* ldn_locale)(const ULocaleDisplayNames*, const char*, UChar*, int32_t, UErrorCode*) = nullptr;
					int32_t(__cdecl* ldn_region)(const ULocaleDisplayNames*, const char*, UChar*, int32_t, UErrorCode*) = nullptr;
					int32_t(__cdecl* ldn_script)(const ULocaleDisplayNames*, const char*, UChar*, int32_t, UErrorCode*) = nullptr;
					int32_t(__cdecl* ldn_key_value)(const ULocaleDisplayNames*, const char*, const char*, UChar*, int32_t,
					                                UErrorCode*) = nullptr;
					UDateTimePatternGenerator*(__cdecl* dtpg_open)(const char*, UErrorCode*) = nullptr;
					void(__cdecl* dtpg_close)(UDateTimePatternGenerator*) = nullptr;
					int32_t(__cdecl* dtpg_field_name)(const UDateTimePatternGenerator*, int, int, UChar*, int32_t, UErrorCode*) = nullptr;
					int(__cdecl* dtpg_hour_cycle)(const UDateTimePatternGenerator*, UErrorCode*) = nullptr;
					UCalendar*(__cdecl* cal_open)(const UChar*, int32_t, const char*, int, UErrorCode*) = nullptr;
					void(__cdecl* cal_close)(UCalendar*) = nullptr;
					int32_t(__cdecl* cal_attribute)(const UCalendar*, int) = nullptr;
					int(__cdecl* cal_day_type)(const UCalendar*, int, UErrorCode*) = nullptr;
					UEnumeration*(__cdecl* cal_keywords)(const char*, const char*, UBool, UErrorCode*) = nullptr;
					UEnumeration*(__cdecl* cal_zones)(int, const char*, const int32_t*, UErrorCode*) = nullptr;
					UEnumeration*(__cdecl* col_keywords)(const char*, const char*, UBool, UErrorCode*) = nullptr;
					UEnumeration*(__cdecl* col_all_keywords)(const char*, UErrorCode*) = nullptr;
					UEnumeration*(__cdecl* currencies)(uint32_t, UErrorCode*) = nullptr;
					UNumberingSystem*(__cdecl* numsys_open)(const char*, UErrorCode*) = nullptr;
					const char*(__cdecl* numsys_name)(const UNumberingSystem*) = nullptr;
					void(__cdecl* numsys_close)(UNumberingSystem*) = nullptr;
					UEnumeration*(__cdecl* numsys_all)(UErrorCode*) = nullptr;
					const char*(__cdecl* enum_next)(UEnumeration*, int32_t*, UErrorCode*) = nullptr;
					void(__cdecl* enum_close)(UEnumeration*) = nullptr;
					UBreakIterator*(__cdecl* brk_open)(int, const char*, const UChar*, int32_t, UErrorCode*) = nullptr;
					void(__cdecl* brk_close)(UBreakIterator*) = nullptr;
					int32_t(__cdecl* brk_first)(UBreakIterator*) = nullptr;
					int32_t(__cdecl* brk_next)(UBreakIterator*) = nullptr;
					int32_t(__cdecl* brk_status)(const UBreakIterator*) = nullptr;
					UNumberFormatter*(__cdecl* numf_open)(const UChar*, int32_t, const char*, UErrorCode*) = nullptr;
					void(__cdecl* numf_close)(UNumberFormatter*) = nullptr;
					UFormattedNumber*(__cdecl* numf_result)(UErrorCode*) = nullptr;
					void(__cdecl* numf_close_result)(UFormattedNumber*) = nullptr;
					void(__cdecl* numf_double)(const UNumberFormatter*, double, UFormattedNumber*, UErrorCode*) = nullptr;
					int32_t(__cdecl* numf_string)(const UFormattedNumber*, UChar*, int32_t, UErrorCode*) = nullptr;
					UListFormatter*(__cdecl* list_open)(const char*, int, int, UErrorCode*) = nullptr;
					void(__cdecl* list_close)(UListFormatter*) = nullptr;
					int32_t(__cdecl* list_format)(const UListFormatter*, const UChar* const*, const int32_t*, int32_t, UChar*, int32_t,
					                              UErrorCode*) = nullptr;
					void(__cdecl* get_version)(uint8_t*) = nullptr;
					const UFormattedValue*(__cdecl* numf_as_value)(const UFormattedNumber*, UErrorCode*) = nullptr;
					void(__cdecl* numf_decimal)(const UNumberFormatter*, const char*, int32_t, UFormattedNumber*, UErrorCode*) = nullptr;
					const UChar*(__cdecl* fv_string)(const UFormattedValue*, int32_t*, UErrorCode*) = nullptr;
					UBool(__cdecl* fv_next)(const UFormattedValue*, UConstrainedFieldPosition*, UErrorCode*) = nullptr;
					UConstrainedFieldPosition*(__cdecl* cfpos_open)(UErrorCode*) = nullptr;
					void(__cdecl* cfpos_close)(UConstrainedFieldPosition*) = nullptr;
					int32_t(__cdecl* cfpos_category)(const UConstrainedFieldPosition*, UErrorCode*) = nullptr;
					int32_t(__cdecl* cfpos_field)(const UConstrainedFieldPosition*, UErrorCode*) = nullptr;
					void(__cdecl* cfpos_indexes)(const UConstrainedFieldPosition*, int32_t*, int32_t*, UErrorCode*) = nullptr;
					UNumberRangeFormatter*(__cdecl* numrf_open)(const UChar*, int32_t, int, int, const char*, void*, UErrorCode*) = nullptr;
					void(__cdecl* numrf_close)(UNumberRangeFormatter*) = nullptr;
					UFormattedNumberRange*(__cdecl* numrf_result)(UErrorCode*) = nullptr;
					void(__cdecl* numrf_close_result)(UFormattedNumberRange*) = nullptr;
					void(__cdecl* numrf_double)(const UNumberRangeFormatter*, double, double, UFormattedNumberRange*,
					                            UErrorCode*) = nullptr;
					void(__cdecl* numrf_decimal)(const UNumberRangeFormatter*, const char*, int32_t, const char*, int32_t,
					                             UFormattedNumberRange*, UErrorCode*) = nullptr;
					const UFormattedValue*(__cdecl* numrf_as_value)(const UFormattedNumberRange*, UErrorCode*) = nullptr;
					UPluralRules*(__cdecl* plr_open)(const char*, int, UErrorCode*) = nullptr;
					void(__cdecl* plr_close)(UPluralRules*) = nullptr;
					int32_t(__cdecl* plr_select_formatted)(const UPluralRules*, const UFormattedNumber*, UChar*, int32_t,
					                                       UErrorCode*) = nullptr;
					int32_t(__cdecl* plr_select)(const UPluralRules*, double, UChar*, int32_t, UErrorCode*) = nullptr;
					UEnumeration*(__cdecl* plr_keywords)(const UPluralRules*, UErrorCode*) = nullptr;
					int32_t(__cdecl* curr_digits)(const UChar*, UErrorCode*) = nullptr;
					int32_t(__cdecl* dtpg_best)(UDateTimePatternGenerator*, const UChar*, int32_t, int, UChar*, int32_t,
					                            UErrorCode*) = nullptr;
					int32_t(__cdecl* dtpg_skeleton)(UDateTimePatternGenerator*, const UChar*, int32_t, UChar*, int32_t,
					                                UErrorCode*) = nullptr;
					UDateFormat*(__cdecl* dat_open)(int, int, const char*, const UChar*, int32_t, const UChar*, int32_t,
					                                UErrorCode*) = nullptr;
					void(__cdecl* dat_close)(UDateFormat*) = nullptr;
					int32_t(__cdecl* dat_to_pattern)(const UDateFormat*, UBool, UChar*, int32_t, UErrorCode*) = nullptr;
					int32_t(__cdecl* dat_format_fields)(const UDateFormat*, double, UChar*, int32_t, UFieldPositionIterator*,
					                                    UErrorCode*) = nullptr;
					int32_t(__cdecl* dat_format)(const UDateFormat*, double, UChar*, int32_t, void*, UErrorCode*) = nullptr;
					void(__cdecl* dat_set_calendar)(UDateFormat*, const UCalendar*) = nullptr;
					const UCalendar*(__cdecl* dat_get_calendar)(const UDateFormat*) = nullptr;
					UCalendar*(__cdecl* cal_clone)(const UCalendar*, UErrorCode*) = nullptr;
					void(__cdecl* cal_set_gregorian_change)(UCalendar*, double, UErrorCode*) = nullptr;
					void(__cdecl* cal_set_millis)(UCalendar*, double, UErrorCode*) = nullptr;
					int32_t(__cdecl* cal_get)(const UCalendar*, int, UErrorCode*) = nullptr;
					UBool(__cdecl* cal_transition)(const UCalendar*, int, double*, UErrorCode*) = nullptr;
					const char*(__cdecl* cal_type)(const UCalendar*, UErrorCode*) = nullptr;
					int32_t(__cdecl* dat_symbols)(const UDateFormat*, int, int32_t, UChar*, int32_t, UErrorCode*) = nullptr;
					UFieldPositionIterator*(__cdecl* fpi_open)(UErrorCode*) = nullptr;
					void(__cdecl* fpi_close)(UFieldPositionIterator*) = nullptr;
					int32_t(__cdecl* fpi_next)(UFieldPositionIterator*, int32_t*, int32_t*) = nullptr;
					UDateIntervalFormat*(__cdecl* dtitv_open)(const char*, const UChar*, int32_t, const UChar*, int32_t,
					                                          UErrorCode*) = nullptr;
					void(__cdecl* dtitv_close)(UDateIntervalFormat*) = nullptr;
					UFormattedDateInterval*(__cdecl* dtitv_result)(UErrorCode*) = nullptr;
					void(__cdecl* dtitv_close_result)(UFormattedDateInterval*) = nullptr;
					void(__cdecl* dtitv_format)(const UDateIntervalFormat*, double, double, UFormattedDateInterval*, UErrorCode*) = nullptr;
					const UFormattedValue*(__cdecl* dtitv_as_value)(const UFormattedDateInterval*, UErrorCode*) = nullptr;
					URelativeDateTimeFormatter*(__cdecl* rel_open)(const char*, void*, int, int, UErrorCode*) = nullptr;
					void(__cdecl* rel_close)(URelativeDateTimeFormatter*) = nullptr;
					UFormattedRelativeDateTime*(__cdecl* rel_result)(UErrorCode*) = nullptr;
					void(__cdecl* rel_close_result)(UFormattedRelativeDateTime*) = nullptr;
					void(__cdecl* rel_numeric)(const URelativeDateTimeFormatter*, double, int, UFormattedRelativeDateTime*,
					                           UErrorCode*) = nullptr;
					void(__cdecl* rel_auto)(const URelativeDateTimeFormatter*, double, int, UFormattedRelativeDateTime*,
					                        UErrorCode*) = nullptr;
					const UFormattedValue*(__cdecl* rel_as_value)(const UFormattedRelativeDateTime*, UErrorCode*) = nullptr;
					UFormattedList*(__cdecl* list_result)(UErrorCode*) = nullptr;
					void(__cdecl* list_close_result)(UFormattedList*) = nullptr;
					void(__cdecl* list_to_result)(const UListFormatter*, const UChar* const*, const int32_t*, int32_t, UFormattedList*,
					                              UErrorCode*) = nullptr;
					const UFormattedValue*(__cdecl* list_as_value)(const UFormattedList*, UErrorCode*) = nullptr;
					UCollator*(__cdecl* col_open)(const char*, UErrorCode*) = nullptr;
					void(__cdecl* col_close)(UCollator*) = nullptr;
					void(__cdecl* col_set)(UCollator*, int, int, UErrorCode*) = nullptr;
					int(__cdecl* col_get)(const UCollator*, int, UErrorCode*) = nullptr;
					int(__cdecl* col_strcoll)(const UCollator*, const UChar*, int32_t, const UChar*, int32_t) = nullptr;
					int32_t(__cdecl* to_lower)(UChar*, int32_t, const UChar*, int32_t, const char*, UErrorCode*) = nullptr;
					int32_t(__cdecl* to_upper)(UChar*, int32_t, const UChar*, int32_t, const char*, UErrorCode*) = nullptr;
					void*(__cdecl* unum_open)(int, const UChar*, int32_t, const char*, void*, UErrorCode*) = nullptr;
					void(__cdecl* unum_close)(void*) = nullptr;
					void(__cdecl* unum_set_attribute)(void*, int, int32_t) = nullptr;
					const char*(__cdecl* col_locale_by_type)(const UCollator*, int, UErrorCode*) = nullptr;
					int version = 0;
					bool ok = false;
			};

			template<typename F>
			void bind(HMODULE m, F& f, const char* name)
			{
				f = reinterpret_cast<F>(GetProcAddress(m, name));
			}

			const api& icu()
			{
				static const api a = []
				{
					api r;
					HMODULE m = LoadLibraryExW(L"icu.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
					if(!m) return r;

					bind(m, r.for_language_tag, "uloc_forLanguageTag");
					bind(m, r.to_language_tag, "uloc_toLanguageTag");
					bind(m, r.add_likely, "uloc_addLikelySubtags");
					bind(m, r.minimize, "uloc_minimizeSubtags");
					bind(m, r.to_legacy_type, "uloc_toLegacyType");
					bind(m, r.to_unicode_type, "uloc_toUnicodeLocaleType");
					bind(m, r.is_rtl, "uloc_isRightToLeft");
					bind(m, r.count_available, "uloc_countAvailable");
					bind(m, r.get_available, "uloc_getAvailable");
					bind(m, r.ldn_open, "uldn_openForContext");
					bind(m, r.ldn_close, "uldn_close");
					bind(m, r.ldn_locale, "uldn_localeDisplayName");
					bind(m, r.ldn_region, "uldn_regionDisplayName");
					bind(m, r.ldn_script, "uldn_scriptDisplayName");
					bind(m, r.ldn_key_value, "uldn_keyValueDisplayName");
					bind(m, r.dtpg_open, "udatpg_open");
					bind(m, r.dtpg_close, "udatpg_close");
					bind(m, r.dtpg_field_name, "udatpg_getFieldDisplayName");
					bind(m, r.dtpg_hour_cycle, "udatpg_getDefaultHourCycle");
					bind(m, r.cal_open, "ucal_open");
					bind(m, r.cal_close, "ucal_close");
					bind(m, r.cal_attribute, "ucal_getAttribute");
					bind(m, r.cal_day_type, "ucal_getDayOfWeekType");
					bind(m, r.cal_keywords, "ucal_getKeywordValuesForLocale");
					bind(m, r.cal_zones, "ucal_openTimeZoneIDEnumeration");
					bind(m, r.col_keywords, "ucol_getKeywordValuesForLocale");
					bind(m, r.col_all_keywords, "ucol_getKeywordValues");
					bind(m, r.currencies, "ucurr_openISOCurrencies");
					bind(m, r.numsys_open, "unumsys_open");
					bind(m, r.numsys_name, "unumsys_getName");
					bind(m, r.numsys_close, "unumsys_close");
					bind(m, r.numsys_all, "unumsys_openAvailableNames");
					bind(m, r.enum_next, "uenum_next");
					bind(m, r.enum_close, "uenum_close");
					bind(m, r.brk_open, "ubrk_open");
					bind(m, r.brk_close, "ubrk_close");
					bind(m, r.brk_first, "ubrk_first");
					bind(m, r.brk_next, "ubrk_next");
					bind(m, r.brk_status, "ubrk_getRuleStatus");
					bind(m, r.numf_open, "unumf_openForSkeletonAndLocale");
					bind(m, r.numf_close, "unumf_close");
					bind(m, r.numf_result, "unumf_openResult");
					bind(m, r.numf_close_result, "unumf_closeResult");
					bind(m, r.numf_double, "unumf_formatDouble");
					bind(m, r.numf_string, "unumf_resultToString");
					bind(m, r.list_open, "ulistfmt_openForType");
					bind(m, r.list_close, "ulistfmt_close");
					bind(m, r.list_format, "ulistfmt_format");
					bind(m, r.get_version, "u_getVersion");
					bind(m, r.numf_as_value, "unumf_resultAsValue");
					bind(m, r.numf_decimal, "unumf_formatDecimal");
					bind(m, r.fv_string, "ufmtval_getString");
					bind(m, r.fv_next, "ufmtval_nextPosition");
					bind(m, r.cfpos_open, "ucfpos_open");
					bind(m, r.cfpos_close, "ucfpos_close");
					bind(m, r.cfpos_category, "ucfpos_getCategory");
					bind(m, r.cfpos_field, "ucfpos_getField");
					bind(m, r.cfpos_indexes, "ucfpos_getIndexes");
					bind(m, r.numrf_open, "unumrf_openForSkeletonWithCollapseAndIdentityFallback");
					bind(m, r.numrf_close, "unumrf_close");
					bind(m, r.numrf_result, "unumrf_openResult");
					bind(m, r.numrf_close_result, "unumrf_closeResult");
					bind(m, r.numrf_double, "unumrf_formatDoubleRange");
					bind(m, r.numrf_decimal, "unumrf_formatDecimalRange");
					bind(m, r.numrf_as_value, "unumrf_resultAsValue");
					bind(m, r.plr_open, "uplrules_openForType");
					bind(m, r.plr_close, "uplrules_close");
					bind(m, r.plr_select_formatted, "uplrules_selectFormatted");
					bind(m, r.plr_select, "uplrules_select");
					bind(m, r.plr_keywords, "uplrules_getKeywords");
					bind(m, r.curr_digits, "ucurr_getDefaultFractionDigits");
					bind(m, r.dtpg_best, "udatpg_getBestPatternWithOptions");
					bind(m, r.dtpg_skeleton, "udatpg_getSkeleton");
					bind(m, r.dat_open, "udat_open");
					bind(m, r.dat_close, "udat_close");
					bind(m, r.dat_to_pattern, "udat_toPattern");
					bind(m, r.dat_format_fields, "udat_formatForFields");
					bind(m, r.dat_format, "udat_format");
					bind(m, r.dat_set_calendar, "udat_setCalendar");
					bind(m, r.dat_get_calendar, "udat_getCalendar");
					bind(m, r.cal_clone, "ucal_clone");
					bind(m, r.cal_set_gregorian_change, "ucal_setGregorianChange");
					bind(m, r.cal_set_millis, "ucal_setMillis");
					bind(m, r.cal_get, "ucal_get");
					bind(m, r.cal_transition, "ucal_getTimeZoneTransitionDate");
					bind(m, r.cal_type, "ucal_getType");
					bind(m, r.dat_symbols, "udat_getSymbols");
					bind(m, r.fpi_open, "ufieldpositer_open");
					bind(m, r.fpi_close, "ufieldpositer_close");
					bind(m, r.fpi_next, "ufieldpositer_next");
					bind(m, r.dtitv_open, "udtitvfmt_open");
					bind(m, r.dtitv_close, "udtitvfmt_close");
					bind(m, r.dtitv_result, "udtitvfmt_openResult");
					bind(m, r.dtitv_close_result, "udtitvfmt_closeResult");
					bind(m, r.dtitv_format, "udtitvfmt_formatToResult");
					bind(m, r.dtitv_as_value, "udtitvfmt_resultAsValue");
					bind(m, r.rel_open, "ureldatefmt_open");
					bind(m, r.rel_close, "ureldatefmt_close");
					bind(m, r.rel_result, "ureldatefmt_openResult");
					bind(m, r.rel_close_result, "ureldatefmt_closeResult");
					bind(m, r.rel_numeric, "ureldatefmt_formatNumericToResult");
					bind(m, r.rel_auto, "ureldatefmt_formatToResult");
					bind(m, r.rel_as_value, "ureldatefmt_resultAsValue");
					bind(m, r.list_result, "ulistfmt_openResult");
					bind(m, r.list_close_result, "ulistfmt_closeResult");
					bind(m, r.list_to_result, "ulistfmt_formatStringsToResult");
					bind(m, r.list_as_value, "ulistfmt_resultAsValue");
					bind(m, r.col_open, "ucol_open");
					bind(m, r.col_close, "ucol_close");
					bind(m, r.col_set, "ucol_setAttribute");
					bind(m, r.col_get, "ucol_getAttribute");
					bind(m, r.col_strcoll, "ucol_strcoll");
					bind(m, r.to_lower, "u_strToLower");
					bind(m, r.to_upper, "u_strToUpper");
					bind(m, r.unum_open, "unum_open");
					bind(m, r.unum_close, "unum_close");
					bind(m, r.unum_set_attribute, "unum_setAttribute");
					bind(m, r.col_locale_by_type, "ucol_getLocaleByType");

					if(r.get_version)
					{
						uint8_t v[4] = {};
						r.get_version(v);
						r.version = v[0];
					}

					// each feature checks its own functions
					r.ok = r.for_language_tag && r.to_language_tag && r.enum_next && r.enum_close;

					return r;
				}();
				return a;
			}

			bool failed(UErrorCode e)
			{
				return e > 0;
			}

			std::wstring wide(const std::string& s)
			{
				return html::codec::utf8_to_wide(s);
			}

			std::string narrow(const wchar_t* s, int len)
			{
				return html::codec::wide_to_utf8(len < 0 ? std::wstring_view(s) : std::wstring_view(s, (size_t) len));
			}

			template<typename F>
			bool uchars(F&& call, std::string& out)
			{
				UChar buf[256];
				UErrorCode e = 0;
				int32_t n = call(buf, 256, &e);

				if(e == 15 /* U_BUFFER_OVERFLOW_ERROR */ && n > 0)
				{
					std::wstring big(size_t(n) + 1, L'\0');
					e = 0;
					n = call(big.data(), n + 1, &e);
					if(failed(e) || n <= 0) return false;

					out = narrow(big.data(), n);
					return true;
				}

				if(failed(e) || n <= 0) return false;

				out = narrow(buf, std::min(n, 256));
				return true;
			}

			template<typename F>
			std::string chars(F&& call)
			{
				char buf[192];
				UErrorCode e = 0;
				int32_t n = call(buf, (int32_t) sizeof(buf), &e);

				if(failed(e) || n <= 0 || n >= (int32_t) sizeof(buf)) return {};

				return std::string(buf, n);
			}

			// ICU locale id for a BCP 47 tag; "und" maps to "", the root
			// remembered per thread: uloc_forLanguageTag costs about 300 ns and a page asks for the same few tags
			std::string icu_id(const std::string& tag)
			{
				const api& a = icu();
				if(!a.ok || tag.empty()) return {};

				thread_local std::unordered_map<std::string, std::string> known;
				auto it = known.find(tag);
				if(it != known.end()) return it->second;

				std::string id =
					chars([&](char* b, int32_t cap, UErrorCode* e) { return a.for_language_tag(tag.c_str(), b, cap, nullptr, e); });

				if(known.size() >= 512) known.clear();
				known.emplace(tag, id);

				return id;
			}

			std::string bcp47(const std::string& id)
			{
				const api& a = icu();
				if(!a.ok) return {};

				return chars([&](char* b, int32_t cap, UErrorCode* e) { return a.to_language_tag(id.c_str(), b, cap, 0, e); });
			}

			std::vector<std::string> drain(UEnumeration* en, const char* unicode_key)
			{
				const api& a = icu();
				std::vector<std::string> out;
				if(!en) return out;

				UErrorCode e = 0;
				int32_t len = 0;
				while(const char* s = a.enum_next(en, &len, &e))
				{
					if(failed(e)) break;

					std::string v(s, len);
					if(unicode_key && a.to_unicode_type)
					{
						if(const char* t = a.to_unicode_type(unicode_key, v.c_str())) v = t;
					}

					out.push_back(std::move(v));
				}

				a.enum_close(en);
				return out;
			}

			// likely: "en" gets US
			std::string region_of(const std::string& id, bool likely)
			{
				const api& a = icu();
				std::string mx = id;

				if(likely && a.add_likely)
				{
					std::string r = chars([&](char* b, int32_t cap, UErrorCode* e) { return a.add_likely(id.c_str(), b, cap, e); });
					if(!r.empty()) mx = r;
				}

				std::string base = mx.substr(0, mx.find('@'));
				size_t p = 0;
				std::vector<std::string> parts;
				while(p <= base.size())
				{
					size_t q = base.find('_', p);
					if(q == std::string::npos) q = base.size();
					parts.push_back(base.substr(p, q - p));
					p = q + 1;
				}

				for(size_t i = 1; i < parts.size(); i++)
				{
					const std::string& s = parts[i];
					if((s.size() == 2 && isalpha((unsigned char) s[0])) || (s.size() == 3 && isdigit((unsigned char) s[0]))) return s;
				}

				return {};
			}
		} // namespace

		bool available()
		{
			return icu().ok;
		}

		// Intl.DisplayNames types, as 04-intl.js numbers them
		enum name_type
		{
			name_language,
			name_region,
			name_script,
			name_currency,
			name_calendar,
			name_date_time_field
		};

		bool display_name(const std::string& locale, int type, const std::string& code, int style, bool dialect, std::string& out)
		{
			const api& a = icu();
			if(!a.ok) return false;

			std::string loc = icu_id(locale);

			if(type == name_date_time_field)
			{
				if(!a.dtpg_open || !a.dtpg_close || !a.dtpg_field_name) return false;

				UErrorCode e = 0;
				auto* dtpg = a.dtpg_open(loc.c_str(), &e);
				if(!dtpg || failed(e)) return false;

				int field = atoi(code.c_str());
				bool ok =
					uchars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.dtpg_field_name(dtpg, field, style, b, cap, err); }, out);

				a.dtpg_close(dtpg);
				return ok;
			}
			if(!a.ldn_open || !a.ldn_close) return false;

			// UDisplayContext of ICU
			constexpr int k_standard_names = 0;
			constexpr int k_dialect_names = 1;
			constexpr int k_length_full = 512;
			constexpr int k_length_short = 513;
			constexpr int k_no_substitute = 769; // the scripts pick the fallback
			const int contexts[] = {dialect ? k_dialect_names : k_standard_names, style == 0 ? k_length_full : k_length_short,
			                        k_no_substitute};

			UErrorCode e = 0;
			auto* ldn = a.ldn_open(loc.c_str(), contexts, 3, &e);
			if(!ldn || failed(e)) return false;

			bool ok = false;
			switch(type)
			{
			case name_language:
				if(a.ldn_locale)
				{
					std::string id = icu_id(code);
					if(!id.empty())
						ok =
							uchars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.ldn_locale(ldn, id.c_str(), b, cap, err); }, out);
				}
				break;
			case name_region:
				if(a.ldn_region)
					ok = uchars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.ldn_region(ldn, code.c_str(), b, cap, err); }, out);
				break;
			case name_script:
				if(a.ldn_script)
					ok = uchars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.ldn_script(ldn, code.c_str(), b, cap, err); }, out);
				break;
			case name_currency:
				if(a.ldn_key_value)
					ok = uchars([&](UChar* b, int32_t cap, UErrorCode* err)
					            { return a.ldn_key_value(ldn, "currency", code.c_str(), b, cap, err); }, out);
				break;
			case name_calendar:
				if(a.ldn_key_value)
				{
					std::string value = code;
					if(a.to_legacy_type)
					{
						if(const char* t = a.to_legacy_type("calendar", code.c_str())) value = t;
					}
					ok = uchars([&](UChar* b, int32_t cap, UErrorCode* err)
					            { return a.ldn_key_value(ldn, "calendar", value.c_str(), b, cap, err); }, out);
				}
				break;
			}

			a.ldn_close(ldn);
			return ok;
		}

		std::string likely_subtags(int op, const std::string& tag)
		{
			const api& a = icu();
			if(!a.ok || !a.add_likely || !a.minimize) return {};

			std::string id = tag == "und" ? std::string("und") : icu_id(tag);
			if(id.empty()) return {};

			std::string r = chars([&](char* b, int32_t cap, UErrorCode* e)
			                      { return op == 0 ? a.add_likely(id.c_str(), b, cap, e) : a.minimize(id.c_str(), b, cap, e); });

			return r.empty() ? std::string() : bcp47(r);
		}

		std::vector<std::string> locale_values(int what, const std::string& tag)
		{
			const api& a = icu();
			std::vector<std::string> out;
			if(!a.ok) return out;

			std::string loc = icu_id(tag);
			UErrorCode e = 0;

			switch(static_cast<icu_values>(what))
			{
			case icu_values::calendars:
				if(a.cal_keywords) out = drain(a.cal_keywords("calendar", loc.c_str(), tag.empty() ? 0 : 1, &e), "ca");
				break;
			case icu_values::collations:
				if(tag.empty())
				{
					if(a.col_all_keywords) out = drain(a.col_all_keywords("collation", &e), "co");
				}
				else if(a.col_keywords)
				{
					out = drain(a.col_keywords("collation", loc.c_str(), 1, &e), "co");
				}

				// "standard" and "search" aren't valid Intl collations
				std::erase_if(out, [](const std::string& s) { return s == "standard" || s == "search"; });
				std::sort(out.begin(), out.end());
				break;
			case icu_values::hour_cycle:
				if(a.dtpg_open && a.dtpg_close && a.dtpg_hour_cycle)
				{
					auto* dtpg = a.dtpg_open(loc.c_str(), &e);
					if(dtpg && !failed(e))
					{
						int hc = a.dtpg_hour_cycle(dtpg, &e);
						static const char* names[] = {"h11", "h12", "h23", "h24"};
						if(!failed(e) && hc >= 0 && hc < 4) out.push_back(names[hc]);
					}

					if(dtpg) a.dtpg_close(dtpg);
				}
				break;
			case icu_values::numbering:
				if(tag.empty())
				{
					if(a.numsys_all) out = drain(a.numsys_all(&e), nullptr);
					std::sort(out.begin(), out.end());
				}
				else if(a.numsys_open && a.numsys_name && a.numsys_close)
				{
					auto* ns = a.numsys_open(loc.c_str(), &e);
					if(ns && !failed(e))
					{
						if(const char* n = a.numsys_name(ns)) out.push_back(n);
					}

					if(ns) a.numsys_close(ns);
				}
				break;
			case icu_values::zones:
				if(a.cal_zones)
				{
					std::string region = tag.empty() ? std::string() : region_of(loc, false);
					if(!tag.empty() && region.empty()) break;

					// canonical location zones (UCAL_ZONE_TYPE_CANONICAL_LOCATION) in the region
					out = drain(a.cal_zones(2, region.empty() ? nullptr : region.c_str(), nullptr, &e), nullptr);
					std::sort(out.begin(), out.end());
				}
				break;
			case icu_values::currencies:
				// UCURR_COMMON | UCURR_NON_DEPRECATED
				if(a.currencies) out = drain(a.currencies(1 | 8, &e), nullptr);
				std::sort(out.begin(), out.end());
				break;
			}

			return out;
		}

		bool week_info(const std::string& tag, int& first_day, std::vector<int>& weekend, int& minimal_days)
		{
			const api& a = icu();
			if(!a.ok || !a.cal_open || !a.cal_close || !a.cal_attribute || !a.cal_day_type) return false;

			std::string id = icu_id(tag);
			std::string region = region_of(id, true);
			std::string loc = region.empty() ? id : "und_" + region;

			UErrorCode e = 0;
			auto* cal = a.cal_open(L"UTC", 3, loc.c_str(), 1 /* UCAL_GREGORIAN */, &e);
			if(!cal || failed(e))
			{
				if(cal) a.cal_close(cal);
				return false;
			}

			// ICU: 1 Sunday .. 7 Saturday; Intl: 1 Monday .. 7 Sunday
			auto to_intl = [](int d)
			{
				return d == 1 ? 7 : d - 1;
			};

			first_day = to_intl(a.cal_attribute(cal, 1 /* UCAL_FIRST_DAY_OF_WEEK */));
			minimal_days = a.cal_attribute(cal, 2 /* UCAL_MINIMAL_DAYS_IN_FIRST_WEEK */);

			weekend.clear();
			for(int d = 1; d <= 7; d++)
			{
				int type = a.cal_day_type(cal, d, &e);
				if(!failed(e) && type != 0 /* UCAL_WEEKDAY */) weekend.push_back(to_intl(d));
			}

			std::sort(weekend.begin(), weekend.end());
			a.cal_close(cal);
			return true;
		}

		bool right_to_left(const std::string& tag)
		{
			const api& a = icu();
			if(!a.ok || !a.is_rtl) return false;

			std::string id = icu_id(tag);

			if(a.add_likely)
			{
				std::string mx = chars([&](char* b, int32_t cap, UErrorCode* e) { return a.add_likely(id.c_str(), b, cap, e); });
				if(!mx.empty()) id = mx;
			}

			return a.is_rtl(id.c_str()) != 0;
		}

		bool breaks(int type, const std::string& locale, const std::u16string& text, std::vector<int32_t>& out)
		{
			const api& a = icu();
			out.clear();
			if(!a.ok || !a.brk_open || !a.brk_close || !a.brk_first || !a.brk_next || !a.brk_status) return false;
			if(text.size() > 0x7FFFFFFF) return false;

			std::string loc = icu_id(locale);
			UErrorCode e = 0;
			auto* bi = a.brk_open(type, loc.c_str(), reinterpret_cast<const UChar*>(text.data()), (int32_t) text.size(), &e);
			if(!bi || failed(e))
			{
				if(bi) a.brk_close(bi);
				return false;
			}

			for(int32_t p = a.brk_first(bi); p != -1; p = a.brk_next(bi))
			{
				out.push_back(p);
				out.push_back(a.brk_status(bi));
			}

			a.brk_close(bi);
			return true;
		}

		bool format_number(const std::string& locale, double value, const std::string& skeleton, std::string& out)
		{
			const api& a = icu();
			if(!a.ok || !a.numf_open || !a.numf_close || !a.numf_result || !a.numf_close_result || !a.numf_double || !a.numf_string)
				return false;

			std::string loc = icu_id(locale);
			std::wstring sk = wide(skeleton);

			UErrorCode e = 0;
			auto* nf = a.numf_open(sk.c_str(), (int32_t) sk.size(), loc.c_str(), &e);
			if(!nf || failed(e))
			{
				if(nf) a.numf_close(nf);
				return false;
			}

			auto* res = a.numf_result(&e);
			bool ok = false;
			if(res && !failed(e))
			{
				a.numf_double(nf, value, res, &e);
				if(!failed(e)) ok = uchars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.numf_string(res, b, cap, err); }, out);
			}

			if(res) a.numf_close_result(res);
			a.numf_close(nf);
			return ok;
		}

		bool format_list(const std::string& locale, const std::vector<std::string>& items, int type, int width, std::string& out)
		{
			const api& a = icu();
			if(!a.ok || !a.list_open || !a.list_close || !a.list_format) return false;

			std::string loc = icu_id(locale);
			UErrorCode e = 0;
			auto* lf = a.list_open(loc.c_str(), type, width, &e);
			if(!lf || failed(e))
			{
				if(lf) a.list_close(lf);
				return false;
			}

			std::vector<std::wstring> strings;
			std::vector<const UChar*> ptrs;
			std::vector<int32_t> lens;

			for(const auto& s : items)
				strings.push_back(wide(s));
			for(const auto& s : strings)
			{
				ptrs.push_back(s.c_str());
				lens.push_back((int32_t) s.size());
			}

			bool ok = items.empty()
			              ? (out.clear(), true)
			              : uchars([&](UChar* b, int32_t cap, UErrorCode* err)
			                       { return a.list_format(lf, ptrs.data(), lens.data(), (int32_t) ptrs.size(), b, cap, err); }, out);

			a.list_close(lf);
			return ok;
		}

		bool supported(const std::string& tag)
		{
			const api& a = icu();
			if(!a.ok || !a.count_available || !a.get_available) return false;

			static const std::vector<std::string> languages = [&]
			{
				std::vector<std::string> l;
				int32_t n = a.count_available();

				for(int32_t i = 0; i < n; i++)
				{
					const char* id = a.get_available(i);
					if(!id) continue;

					std::string s(id);
					l.push_back(s.substr(0, s.find('_')));
				}

				std::sort(l.begin(), l.end());
				l.erase(std::unique(l.begin(), l.end()), l.end());

				return l;
			}();

			std::string id = icu_id(tag);
			std::string lang = id.substr(0, id.find_first_of("_@"));

			return !lang.empty() && std::binary_search(languages.begin(), languages.end(), lang);
		}

		namespace
		{
			const UChar* uc(const std::u16string& s)
			{
				return reinterpret_cast<const UChar*>(s.c_str());
			}

			// per thread; objects live until the thread ends, since a page keeps recreating the same few
			struct table
			{
					std::unordered_map<std::string, int> keys;
					std::vector<void*> items;
					void(__cdecl* close)(void*) = nullptr;
					size_t limit = 0;

					table(void(__cdecl* c)(void*), size_t l) : close(c), limit(l) {}

					~table()
					{
						if(close)
							for(void* h : items)
								if(h) close(h);
					}

					// -1 if make() fails or the table is full
					template<typename F>
					int get(const std::string& key, F&& make)
					{
						auto it = keys.find(key);
						if(it != keys.end()) return it->second;

						if(items.size() >= limit) return -1;

						void* h = make();
						int id = -1;
						if(h)
						{
							id = (int) items.size();
							items.push_back(h);
						}

						if(h || keys.size() < limit * 2) keys.emplace(key, id);
						return id;
					}

					void* at(int id) const { return id >= 0 && id < (int) items.size() ? items[id] : nullptr; }
			};

			// Formatters a page keeps by number. A page starts on one thread and goes on on another, so the numbers and the
			// ways to make a formatter are shared; the ICU objects are per thread, as they can't be used from two at once.
			class recipes
			{
				public:
					using maker = std::function<void*()>;

					explicit recipes(size_t limit) : m_limit(limit) {}

					// -1 if there are too many
					int add(const std::string& key, maker make)
					{
						std::lock_guard lock(m_mutex);
						auto it = m_keys.find(key);
						if(it != m_keys.end()) return it->second;

						if(m_makers.size() >= m_limit) return -1;

						int id = (int) m_makers.size();
						m_makers.push_back(std::make_shared<const maker>(std::move(make)));
						m_keys.emplace(key, id);
						return id;
					}

					void* make(int id)
					{
						std::shared_ptr<const maker> make;
						{
							std::lock_guard lock(m_mutex);
							if(id < 0 || id >= (int) m_makers.size()) return nullptr;

							make = m_makers[size_t(id)];
						}
						return (*make)();
					}

				private:
					std::mutex m_mutex;
					std::unordered_map<std::string, int> m_keys;
					std::vector<std::shared_ptr<const maker>> m_makers;
					size_t m_limit;
			};

			class numbered_table
			{
				public:
					numbered_table(recipes& shared, void(__cdecl* close)(void*)) : m_shared(shared), m_close(close) {}

					numbered_table(const numbered_table&) = delete;
					numbered_table& operator=(const numbered_table&) = delete;

					~numbered_table()
					{
						for(void* h : m_items)
							if(h) m_close(h);
					}

					// make() may run later and on another thread, so it holds copies; -1 if it fails or there are too many
					template<typename F>
					int get(const std::string& key, F&& make)
					{
						auto it = m_keys.find(key);
						if(it != m_keys.end()) return it->second;

						int id = m_shared.add(key, std::forward<F>(make));
						if(!at(id)) id = -1;
						if(m_keys.size() < MAX_KEYS) m_keys.emplace(key, id);
						return id;
					}

					void* at(int id)
					{
						if(id < 0) return nullptr;
						if(id < (int) m_items.size() && m_items[size_t(id)]) return m_items[size_t(id)];

						void* h = m_shared.make(id);
						if(!h) return nullptr;

						if(m_items.size() <= size_t(id)) m_items.resize(size_t(id) + 1);
						m_items[size_t(id)] = h;
						return h;
					}

				private:
					static constexpr size_t MAX_KEYS = 8192;
					recipes& m_shared;
					void(__cdecl* m_close)(void*);
					std::unordered_map<std::string, int> m_keys;
					std::vector<void*> m_items;
			};

			std::string key_of(const std::string& locale, const std::u16string& s, int extra = 0)
			{
				std::string k = locale;
				k += '\x1f';
				k += std::to_string(extra);
				k += '\x1f';
				k.append(reinterpret_cast<const char*>(s.data()), s.size() * sizeof(char16_t));
				return k;
			}

			bool value_of(const UFormattedValue* fv, UErrorCode e, std::u16string& out, parts* fields)
			{
				const api& a = icu();
				if(failed(e) || !fv || !a.fv_string) return false;

				int32_t len = 0;
				const UChar* s = a.fv_string(fv, &len, &e);
				if(failed(e) || !s || len < 0) return false;

				out.assign(reinterpret_cast<const char16_t*>(s), size_t(len));
				if(!fields) return true;

				fields->clear();
				if(!a.cfpos_open || !a.cfpos_close || !a.fv_next || !a.cfpos_category || !a.cfpos_field || !a.cfpos_indexes) return true;

				auto* pos = a.cfpos_open(&e);
				if(!pos || failed(e)) return true;

				while(a.fv_next(fv, pos, &e) && !failed(e))
				{
					int32_t b = 0;
					int32_t l = 0;
					int32_t cat = a.cfpos_category(pos, &e);
					int32_t f = a.cfpos_field(pos, &e);

					a.cfpos_indexes(pos, &b, &l, &e);
					if(failed(e)) break;

					fields->insert(fields->end(), {cat, f, b, l});
				}

				a.cfpos_close(pos);
				return true;
			}

			numbered_table& number_formatters()
			{
				static recipes& shared = *new recipes(4096); // threads may outlive static objects
				thread_local numbered_table t(shared, reinterpret_cast<void(__cdecl*)(void*)>(icu().numf_close));
				return t;
			}

			numbered_table& range_formatters()
			{
				static recipes& shared = *new recipes(1024); // threads may outlive static objects
				thread_local numbered_table t(shared, reinterpret_cast<void(__cdecl*)(void*)>(icu().numrf_close));
				return t;
			}

			struct number_result
			{
					UFormattedNumber* r = nullptr;

					~number_result()
					{
						if(r) icu().numf_close_result(r);
					}
			};

			UFormattedNumber* number_result_of_thread()
			{
				thread_local number_result nr;
				if(!nr.r)
				{
					UErrorCode e = 0;
					nr.r = icu().numf_result(&e);
					if(failed(e) && nr.r)
					{
						icu().numf_close_result(nr.r);
						nr.r = nullptr;
					}
				}

				return nr.r;
			}

			UFormattedNumber* format_into(int handle, double value, const std::string& decimal)
			{
				const api& a = icu();
				void* nf = number_formatters().at(handle);
				if(!nf) return nullptr;

				UFormattedNumber* res = number_result_of_thread();
				if(!res) return nullptr;

				UErrorCode e = 0;
				if(!decimal.empty() && a.numf_decimal)
					a.numf_decimal(nf, decimal.data(), (int32_t) decimal.size(), res, &e);
				else
					a.numf_double(nf, value, res, &e);

				return failed(e) ? nullptr : res;
			}
		} // namespace

		int number_formatter(const std::string& locale, const std::u16string& skeleton, bool range)
		{
			const api& a = icu();
			if(!a.ok) return -1;

			if(range)
			{
				if(!a.numrf_open || !a.numrf_close || !a.numrf_result || !a.numrf_double || !a.numrf_as_value) return -1;

				return range_formatters().get(key_of(locale, skeleton),
				                              [&a, locale, skeleton]() -> void*
				                              {
												  UErrorCode e = 0;
												  // UNUM_RANGE_COLLAPSE_AUTO, UNUM_IDENTITY_FALLBACK_APPROXIMATELY
												  auto* f = a.numrf_open(uc(skeleton), (int32_t) skeleton.size(), 0, 2,
					                                                     icu_id(locale).c_str(), nullptr, &e);
												  if(f && failed(e))
												  {
													  a.numrf_close(f);
													  f = nullptr;
												  }

												  return f;
											  });
			}

			if(!a.numf_open || !a.numf_close || !a.numf_result || !a.numf_close_result || !a.numf_double || !a.numf_as_value) return -1;

			return number_formatters().get(key_of(locale, skeleton),
			                               [&a, locale, skeleton]() -> void*
			                               {
											   UErrorCode e = 0;
											   auto* f = a.numf_open(uc(skeleton), (int32_t) skeleton.size(), icu_id(locale).c_str(), &e);
											   if(f && failed(e))
											   {
												   a.numf_close(f);
												   f = nullptr;
											   }

											   return f;
										   });
		}

		bool format_number(int handle, double value, const std::string& decimal, std::u16string& out, parts* fields)
		{
			UFormattedNumber* res = format_into(handle, value, decimal);
			if(!res) return false;

			UErrorCode e = 0;
			auto* fv = icu().numf_as_value(res, &e);
			return value_of(fv, e, out, fields);
		}

		bool format_number_range(int handle, double a, const std::string& da, double b, const std::string& db, std::u16string& out,
		                         parts* fields)
		{
			const api& i = icu();
			void* nf = range_formatters().at(handle);
			if(!nf) return false;

			struct range_result
			{
					UFormattedNumberRange* r = nullptr;

					~range_result()
					{
						if(r) icu().numrf_close_result(r);
					}
			};

			thread_local range_result rr;
			UErrorCode e = 0;
			if(!rr.r) rr.r = i.numrf_result(&e);
			if(!rr.r || failed(e)) return false;

			if(!da.empty() && !db.empty() && i.numrf_decimal)
			{
				i.numrf_decimal(nf, da.data(), (int32_t) da.size(), db.data(), (int32_t) db.size(), rr.r, &e);
			}
			else
			{
				i.numrf_double(nf, a, b, rr.r, &e);
			}

			if(failed(e)) return false;

			auto* fv = i.numrf_as_value(rr.r, &e);
			return value_of(fv, e, out, fields);
		}

		bool plural_select(const std::string& locale, int type, int number_handle, double value, const std::string& decimal,
		                   std::string& out)
		{
			const api& a = icu();
			if(!a.ok || !a.plr_open || !a.plr_close || !a.plr_select_formatted) return false;

			thread_local table rules(reinterpret_cast<void(__cdecl*)(void*)>(a.plr_close), 1024);

			// the last rules again without building the key (a page selects in a loop)
			thread_local std::string last_locale;
			thread_local int last_type = -1;
			thread_local int last_id = -1;

			int id = last_id >= 0 && type == last_type && locale == last_locale
			             ? last_id
			             : rules.get(key_of(locale, u"", type),
			                         [&]() -> void*
			                         {
										 UErrorCode e = 0;
										 auto* r = a.plr_open(icu_id(locale).c_str(), type, &e);
										 if(r && failed(e))
										 {
											 a.plr_close(r);
											 r = nullptr;
										 }

										 return r;
									 });

			void* r = rules.at(id);
			if(!r) return false;

			if(id != last_id)
			{
				last_locale = locale;
				last_type = type;
				last_id = id;
			}

			// -2: an integer whose formatted form is itself (no fraction or significant digits forced, no compact
			// notation), so the plural operands are the number's own
			if(number_handle == -2 && a.plr_select)
				return uchars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.plr_select(r, value, b, cap, err); }, out);

			UFormattedNumber* res = format_into(number_handle, value, decimal);
			if(!res) return false;

			return uchars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.plr_select_formatted(r, res, b, cap, err); }, out);
		}

		std::vector<std::string> plural_categories(const std::string& locale, int type)
		{
			const api& a = icu();
			if(!a.ok || !a.plr_open || !a.plr_close || !a.plr_keywords) return {};

			UErrorCode e = 0;
			auto* r = a.plr_open(icu_id(locale).c_str(), type, &e);
			if(!r || failed(e))
			{
				if(r) a.plr_close(r);
				return {};
			}

			std::vector<std::string> out = drain(a.plr_keywords(r, &e), nullptr);
			a.plr_close(r);
			return out;
		}

		int currency_digits(const std::string& code)
		{
			const api& a = icu();
			if(!a.ok || !a.curr_digits || code.size() != 3) return -1;

			UChar c[4] = {UChar(code[0]), UChar(code[1]), UChar(code[2]), 0};
			UErrorCode e = 0;
			int32_t d = a.curr_digits(c, &e);
			return failed(e) ? -1 : d;
		}

		namespace
		{
			UDateTimePatternGenerator* generator(const std::string& locale)
			{
				const api& a = icu();
				thread_local table t(reinterpret_cast<void(__cdecl*)(void*)>(a.dtpg_close), 256);
				return t.at(t.get(locale,
				                  [&]() -> void*
				                  {
									  UErrorCode e = 0;
									  auto* g = a.dtpg_open(icu_id(locale).c_str(), &e);
									  if(g && failed(e))
									  {
										  a.dtpg_close(g);
										  g = nullptr;
									  }

									  return g;
								  }));
			}

			template<typename F>
			std::u16string u16chars(F&& call)
			{
				UChar buf[256];
				UErrorCode e = 0;
				int32_t n = call(buf, 256, &e);

				if(e == 15 /* U_BUFFER_OVERFLOW_ERROR */ && n > 0)
				{
					std::u16string big(size_t(n) + 1, u'\0');
					e = 0;
					n = call(reinterpret_cast<UChar*>(big.data()), n + 1, &e);
					if(failed(e) || n <= 0) return {};

					big.resize(size_t(n));
					return big;
				}

				if(failed(e) || n <= 0) return {};

				return std::u16string(reinterpret_cast<const char16_t*>(buf), size_t(std::min(n, 256)));
			}
		} // namespace

		std::u16string date_pattern(const std::string& locale, const std::u16string& skeleton)
		{
			const api& a = icu();
			if(!a.ok || !a.dtpg_open || !a.dtpg_close || !a.dtpg_best) return {};

			auto* g = generator(locale);
			if(!g) return {};

			// UDATPG_MATCH_HOUR_FIELD_LENGTH: "jj" stays a two-digit hour
			return u16chars([&](UChar* b, int32_t cap, UErrorCode* e)
			                { return a.dtpg_best(g, uc(skeleton), (int32_t) skeleton.size(), 1 << 11, b, cap, e); });
		}

		std::u16string date_style_pattern(const std::string& locale, int date_style, int time_style)
		{
			const api& a = icu();
			if(!a.ok || !a.dat_open || !a.dat_close || !a.dat_to_pattern) return {};

			UErrorCode e = 0;
			auto* f = a.dat_open(time_style, date_style, icu_id(locale).c_str(), L"UTC", 3, nullptr, -1, &e);
			if(!f || failed(e))
			{
				if(f) a.dat_close(f);
				return {};
			}

			std::u16string p = u16chars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.dat_to_pattern(f, 0, b, cap, err); });
			a.dat_close(f);
			return p;
		}

		std::u16string date_skeleton(const std::u16string& pattern)
		{
			const api& a = icu();
			if(!a.ok || !a.dtpg_skeleton) return {};

			return u16chars([&](UChar* b, int32_t cap, UErrorCode* e)
			                { return a.dtpg_skeleton(nullptr, uc(pattern), (int32_t) pattern.size(), b, cap, e); });
		}

		namespace
		{
			numbered_table& date_formatters()
			{
				static recipes& shared = *new recipes(1024); // threads may outlive static objects
				thread_local numbered_table t(shared, reinterpret_cast<void(__cdecl*)(void*)>(icu().dat_close));
				return t;
			}

			// ICU 72 formats a date in about 1.6 us (newer ICU, as in Chrome, in about 0.6). Common Gregorian patterns
			// are formatted here instead: the fields by arithmetic, names from the formatter's own symbols, the zone
			// offset kept until the zone's next transition. A formatter uses this only if it gave ICU's exact text and
			// fields for every probe date when it was made; any other pattern letter (zone names, day periods, week
			// fields...) leaves the formatter to ICU.
			struct fast_date
			{
					struct item
					{
							char16_t ch = 0; // a pattern letter, 0 for literal text
							int n = 0;
							std::u16string text;
					};

					std::vector<item> items;
					std::vector<std::vector<std::u16string>> symbols; // by UDateFormatSymbolType
					UCalendar* cal = nullptr;
					double lo = 1; // the offset holds in [lo, hi)
					double hi = 0;
					double offset = 0;

					~fast_date()
					{
						if(cal) icu().cal_close(cal);
					}
			};

			// the UDateFormatSymbolType a text field reads, -1 for a number; ICU's weekdays start at index 1 (Sunday)
			int symbol_type(char16_t ch, int n)
			{
				switch(ch)
				{
				case u'G':
					return n == 4 ? 7 /* UDAT_ERA_NAMES */ : 0 /* UDAT_ERAS */;
				case u'M':
					return n == 3 ? 2 : n == 4 ? 1 : n == 5 ? 8 : -1; // SHORT_MONTHS, MONTHS, NARROW_MONTHS
				case u'L':
					return n == 3 ? 11 : n == 4 ? 10 : n == 5 ? 12 : -1; // the STANDALONE_ ones
				case u'E':
					return n <= 3 ? 4 : n == 4 ? 3 : n == 5 ? 9 : 20; // SHORT_, (wide), NARROW_, SHORTER_WEEKDAYS
				case u'c':
					return n == 3 ? 14 : n == 4 ? 13 : n == 5 ? 15 : 21; // the STANDALONE_ ones
				case u'a':
					return 5; // UDAT_AM_PMS
				default:
					return -1;
				}
			}

			bool supported(char16_t ch, int n)
			{
				switch(ch)
				{
				case u'G':
					return n <= 4;
				case u'y':
					return n <= 9;
				case u'M':
				case u'L':
					return n <= 5;
				case u'E':
					return n <= 6;
				case u'c':
					return n >= 3 && n <= 6;
				case u'a':
					return n <= 3;
				case u'd':
				case u'h':
				case u'H':
				case u'k':
				case u'K':
				case u'm':
				case u's':
					return n <= 2;
				case u'S':
					return n <= 9;
				default:
					return false;
				}
			}

			// UDateFormatField of each letter
			int32_t field_of(char16_t ch)
			{
				switch(ch)
				{
				case u'G':
					return 0;
				case u'y':
					return 1;
				case u'M':
					return 2;
				case u'd':
					return 3;
				case u'k':
					return 4;
				case u'H':
					return 5;
				case u'm':
					return 6;
				case u's':
					return 7;
				case u'S':
					return 8;
				case u'E':
					return 9;
				case u'a':
					return 14;
				case u'h':
					return 15;
				case u'K':
					return 16;
				case u'c':
					return 25;
				default:
					return 26; // L
				}
			}

			bool compile_pattern(const std::u16string& p, std::vector<fast_date::item>& items)
			{
				std::u16string lit;
				auto flush = [&]()
				{
					if(!lit.empty()) items.push_back({0, 0, std::move(lit)});
					lit.clear();
				};

				for(size_t i = 0; i < p.size();)
				{
					char16_t c = p[i];

					if(c == u'\'')
					{
						if(i + 1 < p.size() && p[i + 1] == u'\'')
						{
							lit += u'\'';
							i += 2;
							continue;
						}

						size_t j = i + 1;
						for(;; j++)
						{
							if(j >= p.size()) return false;

							if(p[j] != u'\'')
							{
								lit += p[j];
								continue;
							}

							if(j + 1 < p.size() && p[j + 1] == u'\'')
							{
								lit += u'\'';
								j++;
								continue;
							}
							break;
						}

						i = j + 1;
						continue;
					}

					if((c >= u'a' && c <= u'z') || (c >= u'A' && c <= u'Z'))
					{
						int n = 1;
						while(i + n < p.size() && p[i + n] == c)
							n++;
						if(!supported(c, n)) return false;

						flush();
						items.push_back({c, n, {}});
						i += size_t(n);
						continue;
					}

					lit += c;
					i++;
				}

				flush();
				return true;
			}

			void put_number(std::u16string& out, int64_t v, int width)
			{
				char16_t buf[24];
				int len = 0;
				do
				{
					buf[len++] = char16_t(u'0' + v % 10);
					v /= 10;
				} while(v > 0);

				for(int k = len; k < width; k++)
					out += u'0';
				while(len > 0)
					out += buf[--len];
			}

			bool fast_offset(fast_date& fd, double ms)
			{
				if(ms >= fd.lo && ms < fd.hi) return true;

				const api& a = icu();
				UErrorCode e = 0;
				a.cal_set_millis(fd.cal, ms, &e);
				int32_t zone = a.cal_get(fd.cal, 15 /* UCAL_ZONE_OFFSET */, &e);
				int32_t dst = a.cal_get(fd.cal, 16 /* UCAL_DST_OFFSET */, &e);

				if(failed(e)) return false;
				fd.offset = double(zone) + double(dst);

				// the offset holds from the last transition at or before ms up to the next one
				double prev = 0;
				double next = 0;
				UErrorCode pe = 0;
				UErrorCode ne = 0;

				bool has_prev = a.cal_transition(fd.cal, 3 /* UCAL_TZ_TRANSITION_PREVIOUS_INCLUSIVE */, &prev, &pe) && !failed(pe);
				bool has_next = a.cal_transition(fd.cal, 0 /* UCAL_TZ_TRANSITION_NEXT */, &next, &ne) && !failed(ne);

				fd.lo = has_prev && prev <= ms ? prev : has_prev ? ms : -INFINITY;
				fd.hi = has_next && next > ms ? next : has_next ? ms : INFINITY;

				if(!(ms >= fd.lo && ms < fd.hi))
				{
					// an odd answer: this instant only
					fd.lo = ms;
					fd.hi = std::nextafter(ms, INFINITY);
				}

				return true;
			}

			bool fast_format(fast_date& fd, double ms, std::u16string& out, parts* fields)
			{
				if(!fast_offset(fd, ms)) return false;

				const int64_t local = (int64_t) std::floor(ms + fd.offset);
				int64_t days = local >= 0 ? local / 86400000 : -((-local + 86399999) / 86400000);
				int64_t in = local - days * 86400000;

				// proleptic Gregorian from days since 1970-01-01 (H. Hinnant's civil_from_days)
				int64_t z = days + 719468;
				int64_t era4 = (z >= 0 ? z : z - 146096) / 146097;
				int64_t doe = z - era4 * 146097;
				int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
				int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
				int64_t mp = (5 * doy + 2) / 153;
				int64_t day = doy - (153 * mp + 2) / 5 + 1;
				int64_t month = mp < 10 ? mp + 3 : mp - 9;
				int64_t year = yoe + era4 * 400 + (month <= 2 ? 1 : 0);

				int wd = int(((days % 7) + 11) % 7); // 0 Sunday
				int64_t hour = in / 3600000;
				int64_t minute = in / 60000 % 60;
				int64_t second = in / 1000 % 60;
				int64_t milli = in % 1000;

				const bool ad = year > 0;
				const int64_t yoe_era = ad ? year : 1 - year;

				out.clear();
				if(fields) fields->clear();

				for(const fast_date::item& it : fd.items)
				{
					if(!it.ch)
					{
						out += it.text;
						continue;
					}

					const int32_t begin = (int32_t) out.size();
					const int type = symbol_type(it.ch, it.n);

					if(type >= 0 && (it.ch != u'M' || it.n >= 3) && (it.ch != u'L' || it.n >= 3))
					{
						size_t index = it.ch == u'G'                      ? (ad ? 1 : 0)
						               : it.ch == u'a'                    ? (hour < 12 ? 0 : 1)
						               : (it.ch == u'E' || it.ch == u'c') ? size_t(wd + 1)
						                                                  : size_t(month - 1);
						const auto& list = fd.symbols[size_t(type)];
						if(index >= list.size()) return false;

						out += list[index];
					}
					else
					{
						switch(it.ch)
						{
						case u'y':
							if(it.n == 2)
								put_number(out, yoe_era % 100, 2);
							else
								put_number(out, yoe_era, it.n);
							break;
						case u'M':
						case u'L':
							put_number(out, month, it.n);
							break;
						case u'd':
							put_number(out, day, it.n);
							break;
						case u'H':
							put_number(out, hour, it.n);
							break;
						case u'k':
							put_number(out, hour == 0 ? 24 : hour, it.n);
							break;
						case u'K':
							put_number(out, hour % 12, it.n);
							break;
						case u'h':
							put_number(out, hour % 12 == 0 ? 12 : hour % 12, it.n);
							break;
						case u'm':
							put_number(out, minute, it.n);
							break;
						case u's':
							put_number(out, second, it.n);
							break;
						case u'S':
						{
							int shown = std::min(it.n, 3);
							int64_t v = milli;
							for(int k = shown; k < 3; k++)
								v /= 10;

							put_number(out, v, shown);
							for(int k = 3; k < it.n; k++)
								out += u'0';
							break;
						}
						default:
							return false;
						}
					}

					if(fields) fields->insert(fields->end(), {1, field_of(it.ch), begin, (int32_t) out.size()});
				}

				return true;
			}

			// the ms of a proleptic Gregorian date at UTC
			double utc_ms(int64_t y, int64_t m, int64_t d, int64_t h, int64_t mi, int64_t s, int64_t ms)
			{
				y -= m <= 2 ? 1 : 0;
				int64_t era = (y >= 0 ? y : y - 399) / 400;
				int64_t yoe = y - era * 400;
				int64_t doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1;
				int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
				int64_t days = era * 146097 + doe - 719468;

				return double(((days * 24 + h) * 60 + mi) * 60 + s) * 1000.0 + double(ms);
			}

			std::unique_ptr<fast_date> make_fast_date(void* f, const std::u16string& pattern)
			{
				const api& a = icu();
				if(!a.cal_set_millis || !a.cal_get || !a.cal_transition || !a.cal_type || !a.dat_symbols || !a.dat_get_calendar ||
				   !a.cal_clone)
					return nullptr;

				auto fd = std::make_unique<fast_date>();
				if(!compile_pattern(pattern, fd->items)) return nullptr;

				const UCalendar* c = a.dat_get_calendar(f);
				UErrorCode e = 0;
				const char* t = c ? a.cal_type(c, &e) : nullptr;
				if(!t || failed(e) || std::strcmp(t, "gregorian") != 0) return nullptr;

				fd->cal = a.cal_clone(c, &e);
				if(!fd->cal || failed(e)) return nullptr;

				fd->symbols.resize(22);

				for(const fast_date::item& it : fd->items)
				{
					int type = it.ch ? symbol_type(it.ch, it.n) : -1;
					if(type < 0 || !fd->symbols[size_t(type)].empty()) continue;

					int count = type == 5 || type == 0 || type == 7 ? 2 : (type == 3 || type == 4 || type == 9 || type >= 13) ? 8 : 12;

					for(int i = 0; i < count; i++)
					{
						std::u16string name =
							u16chars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.dat_symbols(f, type, i, b, cap, err); });
						fd->symbols[size_t(type)].push_back(std::move(name));
					}
				}

				// probes: every month, seven days in a row (each weekday, hours 0, 12, 23), years needing padding, BC
				std::vector<double> probes;
				for(int m = 1; m <= 12; m++)
					probes.push_back(utc_ms(2026 - 3 * m, m, 2 * m, (5 * m) % 24, (7 * m) % 60, (11 * m) % 60, (83 * m) % 1000));
				for(int d = 0; d < 7; d++)
					probes.push_back(utc_ms(2025, 6, 9 + d, d == 3 ? 12 : d == 4 ? 23 : 3 * d + 1, 59, 1, 7));
				probes.push_back(utc_ms(5, 3, 1, 9, 5, 5, 50));
				probes.push_back(utc_ms(-43, 3, 15, 11, 30, 0, 0));
				probes.push_back(utc_ms(1999, 12, 31, 23, 59, 59, 999));

				std::u16string mine;
				std::u16string theirs;
				parts my_fields;
				parts their_fields;

				for(double ms : probes)
				{
					if(!fast_format(*fd, ms, mine, &my_fields)) return nullptr;

					UErrorCode pe = 0;
					auto* fpi = a.fpi_open(&pe);
					if(!fpi || failed(pe)) return nullptr;

					theirs = u16chars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.dat_format_fields(f, ms, b, cap, fpi, err); });
					their_fields.clear();

					int32_t b = 0;
					int32_t l = 0;
					int32_t field;
					while((field = a.fpi_next(fpi, &b, &l)) >= 0)
						their_fields.insert(their_fields.end(), {1, field, b, l});
					a.fpi_close(fpi);

					if(mine != theirs) return nullptr;

					// ICU lists fields in its own order: compare as sets of (field, begin, end)
					std::vector<std::array<int32_t, 3>> x;
					std::vector<std::array<int32_t, 3>> y;

					for(size_t i = 0; i + 3 < my_fields.size(); i += 4)
						x.push_back({my_fields[i + 1], my_fields[i + 2], my_fields[i + 3]});
					for(size_t i = 0; i + 3 < their_fields.size(); i += 4)
						y.push_back({their_fields[i + 1], their_fields[i + 2], their_fields[i + 3]});

					std::sort(x.begin(), x.end());
					std::sort(y.begin(), y.end());

					if(x != y) return nullptr;
				}

				return fd;
			}

			// by date formatter handle. The probes cost about 45 us, so a formatter gets its fast path on its third
			// date: one used once or twice stays with ICU.
			struct fast_slot
			{
					int calls = 0;
					std::unique_ptr<fast_date> fd;
			};

			std::vector<fast_slot>& fast_dates()
			{
				thread_local std::vector<fast_slot> v;
				return v;
			}

			numbered_table& interval_formatters()
			{
				static recipes& shared = *new recipes(512); // threads may outlive static objects
				thread_local numbered_table t(shared, reinterpret_cast<void(__cdecl*)(void*)>(icu().dtitv_close));
				return t;
			}
		} // namespace

		int date_formatter(const std::string& locale, const std::u16string& pattern, const std::u16string& zone)
		{
			const api& a = icu();
			if(!a.ok || !a.dat_open || !a.dat_close || !a.dat_format_fields || !a.fpi_open || !a.fpi_close || !a.fpi_next) return -1;

			std::u16string k = pattern;
			k += u'\x1f';
			k += zone;

			return date_formatters().get(key_of(locale, k),
			                             [&a, locale, pattern, zone]() -> void*
			                             {
											 UErrorCode e = 0;
											 // UDAT_PATTERN
											 auto* f = a.dat_open(-2, -2, icu_id(locale).c_str(), uc(zone), (int32_t) zone.size(),
				                                                  uc(pattern), (int32_t) pattern.size(), &e);
											 if(!f || failed(e))
											 {
												 if(f) a.dat_close(f);
												 return nullptr;
											 }

											 // ECMAScript dates are proleptic Gregorian: no Julian switch
											 if(a.dat_get_calendar && a.cal_clone && a.cal_set_gregorian_change && a.dat_set_calendar &&
				                                a.cal_close)
											 {
												 if(const UCalendar* c = a.dat_get_calendar(f))
												 {
													 UErrorCode ce = 0;
													 UCalendar* cal = a.cal_clone(c, &ce);
													 if(cal && !failed(ce))
													 {
														 a.cal_set_gregorian_change(cal, -8.64e15, &ce);
														 if(!failed(ce)) a.dat_set_calendar(f, cal);
													 }
													 if(cal) a.cal_close(cal);
												 }
											 }

											 return f;
										 });
		}

		bool format_date(int handle, double ms, std::u16string& out, parts* fields)
		{
			const api& a = icu();
			void* f = date_formatters().at(handle);
			if(!f) return false;

			// YURBA_HTML_JS_ICU_DATES=1 leaves every date to ICU (to compare)
			static const bool icu_only = GetEnvironmentVariableA("YURBA_HTML_JS_ICU_DATES", nullptr, 0) > 0;
			if(!icu_only && a.dat_to_pattern)
			{
				auto& fast = fast_dates();
				if(fast.size() <= size_t(handle)) fast.resize(size_t(handle) + 1);

				fast_slot& slot = fast[size_t(handle)];
				if(slot.calls < 3 && ++slot.calls == 3)
				{
					slot.fd = make_fast_date(
						f, u16chars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.dat_to_pattern(f, 0, b, cap, err); }));
				}

				if(slot.fd && fast_format(*slot.fd, ms, out, fields)) return true;
			}

			UErrorCode e = 0;
			if(!fields && a.dat_format)
			{
				out = u16chars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.dat_format(f, ms, b, cap, nullptr, err); });
				return true;
			}

			auto* fpi = fields ? a.fpi_open(&e) : nullptr;
			if(failed(e)) return false;

			out = u16chars([&](UChar* b, int32_t cap, UErrorCode* err) { return a.dat_format_fields(f, ms, b, cap, fpi, err); });

			if(fpi)
			{
				// A retry after overflow formats again, so the iterator only has the last call's fields.
				fields->clear();
				int32_t b = 0;
				int32_t l = 0;
				int32_t field;
				while((field = a.fpi_next(fpi, &b, &l)) >= 0)
					fields->insert(fields->end(), {1, field, b, l});
				a.fpi_close(fpi);
			}

			return true;
		}

		int date_interval_formatter(const std::string& locale, const std::u16string& skeleton, const std::u16string& zone)
		{
			const api& a = icu();
			// udtitvfmt_formatToResult has its current signature since ICU 67
			if(!a.ok || a.version < 67 || !a.dtitv_open || !a.dtitv_close || !a.dtitv_result || !a.dtitv_close_result || !a.dtitv_format ||
			   !a.dtitv_as_value)
				return -1;

			std::u16string k = skeleton;
			k += u'\x1f';
			k += zone;

			return interval_formatters().get(key_of(locale, k),
			                                 [&a, locale, skeleton, zone]() -> void*
			                                 {
												 UErrorCode e = 0;
												 auto* f = a.dtitv_open(icu_id(locale).c_str(), uc(skeleton), (int32_t) skeleton.size(),
				                                                        uc(zone), (int32_t) zone.size(), &e);
												 if(f && failed(e))
												 {
													 a.dtitv_close(f);
													 f = nullptr;
												 }

												 return f;
											 });
		}

		bool format_date_range(int handle, double from, double to, std::u16string& out, parts* fields, bool& same)
		{
			const api& a = icu();
			void* f = interval_formatters().at(handle);
			if(!f) return false;

			struct interval_result
			{
					UFormattedDateInterval* r = nullptr;

					~interval_result()
					{
						if(r) icu().dtitv_close_result(r);
					}
			};

			thread_local interval_result ir;
			UErrorCode e = 0;
			if(!ir.r) ir.r = a.dtitv_result(&e);
			if(!ir.r || failed(e)) return false;

			a.dtitv_format(f, from, to, ir.r, &e);
			if(failed(e)) return false;

			parts all;
			if(!value_of(a.dtitv_as_value(ir.r, &e), e, out, &all)) return false;

			// no span means both dates render the same
			same = true;
			for(size_t i = 0; i + 3 < all.size(); i += 4)
				if(all[i] == 0x1005 /* UFIELD_CATEGORY_DATE_INTERVAL_SPAN */) same = false;

			if(fields) *fields = std::move(all);
			return true;
		}

		bool format_relative(const std::string& locale, int width, bool numeric_auto, double value, int unit, std::u16string& out,
		                     parts* fields)
		{
			const api& a = icu();
			if(!a.ok || !a.rel_open || !a.rel_close || !a.rel_result || !a.rel_close_result || !a.rel_numeric || !a.rel_auto ||
			   !a.rel_as_value)
				return false;

			thread_local table t(reinterpret_cast<void(__cdecl*)(void*)>(a.rel_close), 256);
			void* f = t.at(t.get(key_of(locale, u"", width),
			                     [&]() -> void*
			                     {
									 UErrorCode e = 0;

									 // UNUM_DECIMAL with auto UNUM_MINIMUM_GROUPING_DIGITS, UDISPCTX_CAPITALIZATION_NONE
									 std::string id = icu_id(locale);
									 void* nf = a.unum_open && a.unum_set_attribute ? a.unum_open(1, nullptr, 0, id.c_str(), nullptr, &e)
				                                                                    : nullptr;
									 if(nf && failed(e))
									 {
										 if(a.unum_close) a.unum_close(nf);
										 nf = nullptr;
										 e = 0;
									 }

									 if(nf) a.unum_set_attribute(nf, 22, -2);

									 auto* r = a.rel_open(id.c_str(), nf, width, 256, &e);
									 if(r && failed(e))
									 {
										 a.rel_close(r);
										 r = nullptr;
									 }

									 return r;
								 }));
			if(!f) return false;

			struct relative_result
			{
					UFormattedRelativeDateTime* r = nullptr;

					~relative_result()
					{
						if(r) icu().rel_close_result(r);
					}
			};

			thread_local relative_result rr;
			UErrorCode e = 0;
			if(!rr.r) rr.r = a.rel_result(&e);
			if(!rr.r || failed(e)) return false;

			(numeric_auto ? a.rel_auto : a.rel_numeric)(f, value, unit, rr.r, &e);
			if(failed(e)) return false;

			return value_of(a.rel_as_value(rr.r, &e), e, out, fields);
		}

		bool format_list_parts(const std::string& locale, const std::vector<std::u16string>& items, int type, int width,
		                       std::u16string& out, parts* fields)
		{
			const api& a = icu();
			if(!a.ok || !a.list_open || !a.list_close || !a.list_result || !a.list_close_result || !a.list_to_result || !a.list_as_value)
				return false;

			thread_local table t(reinterpret_cast<void(__cdecl*)(void*)>(a.list_close), 256);
			void* f = t.at(t.get(key_of(locale, u"", type * 3 + width),
			                     [&]() -> void*
			                     {
									 UErrorCode e = 0;
									 auto* l = a.list_open(icu_id(locale).c_str(), type, width, &e);
									 if(l && failed(e))
									 {
										 a.list_close(l);
										 l = nullptr;
									 }

									 return l;
								 }));
			if(!f) return false;

			struct list_result
			{
					UFormattedList* r = nullptr;

					~list_result()
					{
						if(r) icu().list_close_result(r);
					}
			};

			thread_local list_result lr;
			UErrorCode e = 0;
			if(!lr.r) lr.r = a.list_result(&e);
			if(!lr.r || failed(e)) return false;

			std::vector<const UChar*> ptrs;
			std::vector<int32_t> lens;

			for(const auto& s : items)
			{
				ptrs.push_back(uc(s));
				lens.push_back((int32_t) s.size());
			}

			a.list_to_result(f, ptrs.data(), lens.data(), (int32_t) ptrs.size(), lr.r, &e);
			if(failed(e)) return false;

			return value_of(a.list_as_value(lr.r, &e), e, out, fields);
		}

		namespace
		{
			numbered_table& collators()
			{
				static recipes& shared = *new recipes(1024); // threads may outlive static objects
				thread_local numbered_table t(shared, reinterpret_cast<void(__cdecl*)(void*)>(icu().col_close));
				return t;
			}
		} // namespace

		int collator(const std::string& locale, int strength, bool case_level, int case_first, bool numeric, int ignore_punctuation)
		{
			const api& a = icu();
			if(!a.ok || !a.col_open || !a.col_close || !a.col_set || !a.col_strcoll) return -1;

			int options =
				(strength + 1) | (case_level ? 8 : 0) | ((case_first + 1) << 4) | (numeric ? 64 : 0) | ((ignore_punctuation + 1) << 8);

			return collators().get(key_of(locale, u"", options),
			                       [&a, locale, strength, case_level, case_first, numeric, ignore_punctuation]() -> void*
			                       {
									   UErrorCode e = 0;
									   auto* c = a.col_open(icu_id(locale).c_str(), &e);
									   if(!c || failed(e))
									   {
										   if(c) a.col_close(c);
										   return nullptr;
									   }

									   // normalization, strength, case level, case first, numeric, alternate; -1 keeps the default
									   a.col_set(c, 4, 17, &e);
									   if(strength >= 0) a.col_set(c, 5, strength, &e);
									   if(case_level) a.col_set(c, 3, 17, &e);
									   if(case_first >= 0) a.col_set(c, 2, case_first == 0 ? 16 : case_first == 1 ? 24 : 25, &e);
									   if(numeric) a.col_set(c, 7, 17, &e);
									   if(ignore_punctuation >= 0) a.col_set(c, 1, ignore_punctuation ? 20 : 21, &e);

									   return c;
								   });
		}

		int compare(int handle, const char16_t* x, size_t xn, const char16_t* y, size_t yn)
		{
			void* c = collators().at(handle);
			if(!c) return 0;

			return icu().col_strcoll(c, reinterpret_cast<const UChar*>(x), (int32_t) xn, reinterpret_cast<const UChar*>(y), (int32_t) yn);
		}

		bool collator_info(int handle, std::vector<std::string>& out)
		{
			const api& a = icu();
			void* c = collators().at(handle);
			out.clear();
			if(!c || !a.col_get) return false;

			UErrorCode e = 0;
			int strength = a.col_get(c, 5, &e);
			bool level = a.col_get(c, 3, &e) == 17;
			int first = a.col_get(c, 2, &e);

			out.push_back(a.col_get(c, 7, &e) == 17 ? "1" : "0");
			out.push_back(first == 24 ? "lower" : first == 25 ? "upper" : "false");
			out.push_back(strength == 0 ? (level ? "case" : "base") : strength == 1 ? "accent" : "variant");
			out.push_back(a.col_get(c, 1, &e) == 20 ? "1" : "0");
			if(failed(e)) return false;

			// else the locale's first common collation (pinyin for zh)
			std::string collation;
			if(a.col_locale_by_type)
			{
				UErrorCode le = 0;
				const char* valid = a.col_locale_by_type(c, 1 /* ULOC_VALID_LOCALE */, &le);
				std::string v = valid && !failed(le) ? valid : "";
				size_t k = v.find("collation=");
				if(k != std::string::npos)
				{
					size_t end = v.find(';', k);
					collation = v.substr(k + 10, end == std::string::npos ? std::string::npos : end - k - 10);
					if(a.to_unicode_type)
						if(const char* t = a.to_unicode_type("co", collation.c_str())) collation = t;
				}
				else if(a.col_keywords)
				{
					UErrorCode ke = 0;
					std::vector<std::string> list = drain(a.col_keywords("collation", v.substr(0, v.find('@')).c_str(), 1, &ke), "co");
					if(!list.empty() && list[0] != "standard") collation = list[0];
				}
			}

			out.push_back(collation);
			return true;
		}

		bool change_case(const std::string& locale, bool upper, const std::u16string& text, std::u16string& out)
		{
			const api& a = icu();
			auto f = upper ? a.to_upper : a.to_lower;
			if(!a.ok || !f) return false;

			if(text.empty())
			{
				out.clear();
				return true;
			}

			std::string loc = icu_id(locale);
			std::u16string r(text.size() + 16, u'\0');
			UErrorCode e = 0;
			int32_t n = f(reinterpret_cast<UChar*>(r.data()), (int32_t) r.size(), uc(text), (int32_t) text.size(), loc.c_str(), &e);

			if(e == 15 /* U_BUFFER_OVERFLOW_ERROR */ && n > 0)
			{
				r.assign(size_t(n), u'\0');
				e = 0;
				n = f(reinterpret_cast<UChar*>(r.data()), n, uc(text), (int32_t) text.size(), loc.c_str(), &e);
			}

			if(failed(e) || n < 0) return false;

			r.resize(size_t(n));
			out = std::move(r);
			return true;
		}
	} // namespace intl_icu
} // namespace yurba::html::js
