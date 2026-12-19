#pragma once

// Intl data from Windows' icu.dll (V8 is built without ICU). Callers pass BCP 47 tags.

#include <cstdint>
#include <string>
#include <vector>

namespace yurba::html::js
{
	namespace intl_icu
	{
		bool available();

		// type: 0 language, 1 region, 2 script, 3 currency, 4 calendar, 5 date-time field. style: 0 long, 1 short, 2 narrow.
		bool display_name(const std::string& locale, int type, const std::string& code, int style, bool dialect, std::string& out);

		// op 0 adds likely subtags, op 1 removes them
		std::string likely_subtags(int op, const std::string& tag);

		// 0 calendars, 1 collations, 2 hour cycles, 3 numbering systems, 4 time zones, 5 currencies (empty tag only).
		// An empty tag lists everything known.
		std::vector<std::string> locale_values(int what, const std::string& tag);

		// days are 1 Monday .. 7 Sunday
		bool week_info(const std::string& tag, int& first_day, std::vector<int>& weekend, int& minimal_days);
		bool right_to_left(const std::string& tag);

		// type: 0 grapheme, 1 word, 2 line, 3 sentence. out holds (UTF-16 offset, rule status) pairs.
		bool breaks(int type, const std::string& locale, const std::u16string& text, std::vector<int32_t>& out);

		bool format_number(const std::string& locale, double value, const std::string& skeleton, std::string& out);
		// type: 0 and, 1 or, 2 units. width: 0 wide, 1 short, 2 narrow.
		bool format_list(const std::string& locale, const std::vector<std::string>& items, int type, int width, std::string& out);

		bool supported(const std::string& tag);

		// Handles are per thread; -1 means ICU failed or the table is full.
		// parts: [UFieldCategory, field, begin, end] quads with UTF-16 offsets.
		using parts = std::vector<int32_t>;

		int number_formatter(const std::string& locale, const std::u16string& skeleton, bool range);
		// a non-empty decimal string takes precedence over the double
		bool format_number(int handle, double value, const std::string& decimal, std::u16string& out, parts* fields);
		bool format_number_range(int handle, double a, const std::string& da, double b, const std::string& db, std::u16string& out,
		                         parts* fields);
		// type: 0 cardinal, 1 ordinal
		bool plural_select(const std::string& locale, int type, int number_handle, double value, const std::string& decimal,
		                   std::string& out);
		std::vector<std::string> plural_categories(const std::string& locale, int type);
		// -1 if unknown
		int currency_digits(const std::string& code);

		// styles are 0 full .. 3 short, -1 none
		std::u16string date_pattern(const std::string& locale, const std::u16string& skeleton);
		std::u16string date_style_pattern(const std::string& locale, int date_style, int time_style);
		std::u16string date_skeleton(const std::u16string& pattern);
		int date_formatter(const std::string& locale, const std::u16string& pattern, const std::u16string& zone);
		bool format_date(int handle, double ms, std::u16string& out, parts* fields);
		int date_interval_formatter(const std::string& locale, const std::u16string& skeleton, const std::u16string& zone);
		// same: both dates render identically
		bool format_date_range(int handle, double a, double b, std::u16string& out, parts* fields, bool& same);

		// width: 0 long, 1 short, 2 narrow. unit is URelativeDateTimeUnit.
		bool format_relative(const std::string& locale, int width, bool numeric_auto, double value, int unit, std::u16string& out,
		                     parts* fields);
		bool format_list_parts(const std::string& locale, const std::vector<std::u16string>& items, int type, int width,
		                       std::u16string& out, parts* fields);

		// strength: 0 primary .. 2 tertiary. case_first: 0 off, 1 lower, 2 upper. -1 keeps the locale's default.
		int collator(const std::string& locale, int strength, bool case_level, int case_first, bool numeric, int ignore_punctuation);
		int compare(int handle, const char16_t* a, size_t an, const char16_t* b, size_t bn);
		// [numeric, caseFirst, sensitivity, ignorePunctuation, collation or ""]
		bool collator_info(int handle, std::vector<std::string>& out);

		bool change_case(const std::string& locale, bool upper, const std::u16string& text, std::u16string& out);
	} // namespace intl_icu
} // namespace yurba::html::js
