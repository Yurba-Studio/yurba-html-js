#include "js_engine_impl.h"
#include <simdutf.h>
#include <ada.h>
#include <yurba/html/codec.h>

namespace yurba::html::js
{
	// V8 is built without ICU, so String.prototype.normalize would do nothing
	value engine::impl::n_normalize(const args& in)
	{
		std::string s = in.argc > 0 ? in.cx.to_string(in[0]) : std::string();
		int form = in.argc > 1 ? in.cx.to_int32(in[1]) : 0;
		if(form < 0 || form > 3) form = 0;

		// to_string guarantees valid UTF-8
		std::u32string cps;
		cps.reserve(s.size());

		for(size_t i = 0; i < s.size();)
		{
			unsigned char c = (unsigned char) s[i];
			int n = c < 0x80 ? 1 : c < 0xE0 ? 2 : c < 0xF0 ? 3 : 4;
			uint32_t cp = n == 1 ? c : n == 2 ? (c & 0x1F) : n == 3 ? (c & 0x0F) : (c & 0x07);
			for(int k = 1; k < n && i + k < s.size(); k++)
				cp = (cp << 6) | ((unsigned char) s[i + k] & 0x3F);
			cps += char32_t(cp);
			i += n;
		}

		std::u32string out = html::unicode::normalize(cps, (html::unicode::normal_form) form);

		std::string r;
		r.reserve(out.size());
		for(char32_t ch : out)
			html::append_char(r, ch);

		return in.cx.str(r);
	}

	// format: 0 gzip, 1 deflate, 2 deflate-raw
	value engine::impl::n_z_create(const args& in)
	{
		impl* m = self(in.cx);
		int format = int_arg(in, 0, -1);
		bool inflating = in.argc > 1 && in.cx.to_bool(in[1]);
		if(format < 0 || format > 2) return in.cx.int32(0);

		auto c = std::make_unique<impl::z_codec>();
		int bits = format == 0 ? 15 + 16 : format == 1 ? 15 : -15;
		int r =
			inflating ? inflateInit2(&c->zs, bits) : deflateInit2(&c->zs, Z_DEFAULT_COMPRESSION, Z_DEFLATED, bits, 8, Z_DEFAULT_STRATEGY);
		if(r != Z_OK) return in.cx.int32(0);

		c->inflating = inflating;

		int id = ++m->znext;
		m->zcodecs[id] = std::move(c);
		return in.cx.int32(id);
	}

	value engine::impl::n_z_push(const args& in)
	{
		impl* m = self(in.cx);
		int id = int_arg(in, 0);

		// read the bytes first: getters can free the stream
		bool threw = false;
		std::string input = in.argc > 1 && !in[1].is_nullish() ? bytes_of(in.cx, in[1], &threw) : std::string();
		if(threw) return value::exception();

		bool finish = in.argc > 2 && in.cx.to_bool(in[2]);

		auto it = m->zcodecs.find(id);
		if(it == m->zcodecs.end()) return in.cx.throw_type_error("The compression stream is closed");

		impl::z_codec& c = *it->second;
		if(input.size() > 0x7FFFFFFF) return in.cx.throw_range_error("The chunk is too large");

		std::string out;
		unsigned char buf[32768];

		c.zs.next_in = (Bytef*) input.data();
		c.zs.avail_in = (uInt) input.size();

		if(c.inflating)
		{
			while(c.zs.avail_in > 0 || !c.ended)
			{
				if(c.ended) return in.cx.throw_type_error("Junk found after end of compressed data.");
				c.zs.next_out = buf;
				c.zs.avail_out = sizeof(buf);
				int r = inflate(&c.zs, Z_NO_FLUSH);
				out.append((const char*) buf, sizeof(buf) - c.zs.avail_out);

				if(r == Z_STREAM_END)
				{
					c.ended = true;
					continue;
				}

				if(r == Z_BUF_ERROR) break;
				if(r != Z_OK) return in.cx.throw_type_error("The compressed data was not valid: %s", c.zs.msg ? c.zs.msg : "corrupt data");
				if(c.zs.avail_in == 0 && c.zs.avail_out != 0) break;
			}
			if(finish && !c.ended) return in.cx.throw_type_error("Compressed input was truncated.");
		}
		else
		{
			for(;;)
			{
				c.zs.next_out = buf;
				c.zs.avail_out = sizeof(buf);
				int r = deflate(&c.zs, finish ? Z_FINISH : Z_NO_FLUSH);
				out.append((const char*) buf, sizeof(buf) - c.zs.avail_out);

				if(r == Z_STREAM_ERROR) return in.cx.throw_type_error("The compression failed");
				if(finish ? r == Z_STREAM_END : c.zs.avail_in == 0 && c.zs.avail_out != 0) break;
			}
		}

		return in.cx.array_buffer(out);
	}

	value engine::impl::n_z_free(const args& in)
	{
		self(in.cx)->zcodecs.erase(int_arg(in, 0));
		return value();
	}

	std::u16string engine::impl::utf16_of(const std::string& s)
	{
		std::u16string out(simdutf::utf16_length_from_utf8(s.data(), s.size()), u'\0');
		if(simdutf::convert_utf8_to_utf16(s.data(), s.size(), out.data()) == out.size()) return out;
		return html::codec::utf8_to_utf16(s);
	}

	std::string engine::impl::str_arg(const args& in, int index)
	{
		return in.argc > index && !in[index].is_nullish() ? in.cx.to_string(in[index]) : std::string();
	}

	value engine::impl::string_array(const context& c, const std::vector<std::string>& list)
	{
		value arr = c.array();
		for(size_t i = 0; i < list.size(); i++)
			c.set_index(arr, (uint32_t) i, c.str(list[i]));
		return arr;
	}

	// null if none, undefined without ICU
	value engine::impl::n_icu_name(const args& in)
	{
		if(!intl_icu::available()) return value();
		std::string out;
		if(!intl_icu::display_name(str_arg(in, 0), int_arg(in, 1), str_arg(in, 2), int_arg(in, 3), in.argc > 4 && in.cx.to_bool(in[4]),
		                           out))
			return value::null();

		return in.cx.str(out);
	}

	// [first day, minimal days, ...weekend days], 1 = Monday
	value engine::impl::n_icu_week(const args& in)
	{
		int first = 0;
		int minimal = 0;
		std::vector<int> weekend;
		if(!intl_icu::week_info(str_arg(in, 0), first, weekend, minimal)) return value::null();

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.int32(first));
		in.cx.set_index(arr, 1, in.cx.int32(minimal));
		for(size_t i = 0; i < weekend.size(); i++)
			in.cx.set_index(arr, uint32_t(2 + i), in.cx.int32(weekend[i]));
		return arr;
	}

	value engine::impl::n_icu_rtl(const args& in)
	{
		if(!intl_icu::available()) return value::null();
		return value::boolean(intl_icu::right_to_left(str_arg(in, 0)));
	}

	// [position, rule status, ...] in UTF-16 offsets
	value engine::impl::n_icu_breaks(const args& in)
	{
		std::vector<int32_t> out;
		if(!intl_icu::breaks(int_arg(in, 0), str_arg(in, 1), utf16_of(str_arg(in, 2)), out)) return value::null();

		value arr = in.cx.array();
		for(size_t i = 0; i < out.size(); i++)
			in.cx.set_index(arr, (uint32_t) i, in.cx.int32(out[i]));
		return arr;
	}

	value engine::impl::n_icu_number(const args& in)
	{
		std::string out;
		if(!intl_icu::format_number(str_arg(in, 0), num_arg(in, 1), str_arg(in, 2), out)) return value::null();
		return in.cx.str(out);
	}

	value engine::impl::n_icu_list(const args& in)
	{
		std::vector<std::string> items;
		if(in.argc > 1 && in[1].is_object())
		{
			int32_t len = in.cx.to_int32(in.cx.get(in[1], "length"));
			for(int32_t i = 0; i < len && i < 10000; i++)
				items.push_back(in.cx.to_string(in.cx.get_index(in[1], (uint32_t) i)));
		}

		std::string out;
		if(!intl_icu::format_list(str_arg(in, 0), items, int_arg(in, 2), int_arg(in, 3), out)) return value::null();
		return in.cx.str(out);
	}

	value engine::impl::n_icu_supported(const args& in)
	{
		if(!intl_icu::available()) return value::null();
		return value::boolean(intl_icu::supported(str_arg(in, 0)));
	}

	std::u16string engine::impl::u16_arg(const args& in, int index)
	{
		return in.argc > index && !in[index].is_nullish() ? in.cx.to_u16(in[index]) : std::u16string();
	}

	// The text alone, or for formatToParts [text, then field, begin, end, flags per run]: each UTF-16 unit takes
	// the innermost field of `category` (-1: none, a literal), and a run ends where that changes, where the
	// source changes, or where a field starts. flags: 1 the run starts a field, 2/4 inside the start/end span of
	// a range (`source`, field 0/1). only >= 0 keeps one field (the others stay literal but still start runs).
	value engine::impl::formatted(const context& c, const std::u16string& out, const intl_icu::parts* fields, int category, int source,
	                              int only)
	{
		if(!fields) return c.str16(out);
		const int32_t n = (int32_t) out.size();

		struct span
		{
				int32_t f;
				int32_t b;
				int32_t e;
		};

		std::vector<span> spans;
		std::vector<int32_t> owner(size_t(n), -1);
		std::vector<uint8_t> flags(size_t(n) + 1, 0);

		for(size_t i = 0; i + 3 < fields->size(); i += 4)
		{
			const int32_t cat = (*fields)[i];
			const int32_t f = (*fields)[i + 1];
			const int32_t b = std::clamp((*fields)[i + 2], 0, n);
			const int32_t e = std::clamp((*fields)[i + 3], b, n);

			if(cat == category)
			{
				flags[size_t(b)] |= 1;
				if(only < 0 || f == only) spans.push_back({f, b, e});
			}
			else if(cat == source)
			{
				for(int32_t k = b; k < e; k++)
					flags[size_t(k)] = uint8_t((flags[size_t(k)] & 1) | (f == 0 ? 2 : 4));
			}
		}

		// longest first, so the innermost field is written last; ties keep ICU's order
		std::stable_sort(spans.begin(), spans.end(),
		                 [](const span& x, const span& y) { return (x.e - x.b) != (y.e - y.b) ? (x.e - x.b) > (y.e - y.b) : x.b < y.b; });

		for(const span& s : spans)
			for(int32_t k = s.b; k < s.e; k++)
				owner[size_t(k)] = s.f;

		std::vector<int32_t> runs;
		for(int32_t i = 0; i < n;)
		{
			int32_t j = i + 1;
			while(j < n && owner[size_t(j)] == owner[size_t(i)] && (flags[size_t(j)] & 6) == (flags[size_t(i)] & 6) &&
			      !((flags[size_t(j)] & 1) && owner[size_t(j)] >= 0))
				j++;

			runs.insert(runs.end(), {owner[size_t(i)], i, j, flags[size_t(i)]});
			i = j;
		}

		return c.array_of(runs.size() + 1, [&](size_t k) { return k == 0 ? c.str16(out) : c.int32(runs[k - 1]); });
	}

	// formatter handles are per thread
	value engine::impl::n_icu_number_formatter(const args& in)
	{
		return in.cx.int32(intl_icu::number_formatter(str_arg(in, 0), u16_arg(in, 1), in.argc > 2 && in.cx.to_bool(in[2])));
	}

	value engine::impl::n_icu_format_number(const args& in)
	{
		std::u16string out;
		intl_icu::parts fields;
		bool want = in.argc > 3 && in.cx.to_bool(in[3]);
		if(!intl_icu::format_number(int_arg(in, 0, -1), num_arg(in, 1), str_arg(in, 2), out, want ? &fields : nullptr))
			return value::null();

		return formatted(in.cx, out, want ? &fields : nullptr, 2);
	}

	value engine::impl::n_icu_format_number_range(const args& in)
	{
		std::u16string out;
		intl_icu::parts fields;
		bool want = in.argc > 5 && in.cx.to_bool(in[5]);
		if(!intl_icu::format_number_range(int_arg(in, 0, -1), num_arg(in, 1), str_arg(in, 2), num_arg(in, 3), str_arg(in, 4), out,
		                                  want ? &fields : nullptr))
			return value::null();

		return formatted(in.cx, out, want ? &fields : nullptr, 2, 0x1002);
	}

	value engine::impl::n_icu_plural(const args& in)
	{
		std::string out;
		if(!intl_icu::plural_select(str_arg(in, 0), int_arg(in, 1), int_arg(in, 2, -1), num_arg(in, 3), str_arg(in, 4), out))
			return value::null();
		return in.cx.str(out);
	}

	value engine::impl::n_icu_date_style_pattern(const args& in)
	{
		return in.cx.str16(intl_icu::date_style_pattern(str_arg(in, 0), int_arg(in, 1, -1), int_arg(in, 2, -1)));
	}

	value engine::impl::n_icu_format_date(const args& in)
	{
		std::u16string out;
		intl_icu::parts fields;
		bool want = in.argc > 2 && in.cx.to_bool(in[2]);
		if(!intl_icu::format_date(int_arg(in, 0, -1), num_arg(in, 1), out, want ? &fields : nullptr)) return value::null();

		return formatted(in.cx, out, want ? &fields : nullptr, 1);
	}

	value engine::impl::n_icu_interval_formatter(const args& in)
	{
		return in.cx.int32(intl_icu::date_interval_formatter(str_arg(in, 0), u16_arg(in, 1), u16_arg(in, 2)));
	}

	value engine::impl::n_icu_format_date_range(const args& in)
	{
		std::u16string out;
		intl_icu::parts fields;
		bool want = in.argc > 3 && in.cx.to_bool(in[3]);
		bool same = false;
		if(!intl_icu::format_date_range(int_arg(in, 0, -1), num_arg(in, 1), num_arg(in, 2), out, want ? &fields : nullptr, same))
			return value::null();

		if(same) return value::boolean(false);
		return formatted(in.cx, out, want ? &fields : nullptr, 1, 0x1005);
	}

	value engine::impl::n_icu_relative(const args& in)
	{
		std::u16string out;
		intl_icu::parts fields;
		bool want = in.argc > 5 && in.cx.to_bool(in[5]);
		if(!intl_icu::format_relative(str_arg(in, 0), int_arg(in, 1), in.argc > 2 && in.cx.to_bool(in[2]), num_arg(in, 3), int_arg(in, 4),
		                              out, want ? &fields : nullptr))
			return value::null();

		return formatted(in.cx, out, want ? &fields : nullptr, 2);
	}

	value engine::impl::n_icu_list_parts(const args& in)
	{
		std::vector<std::u16string> items;
		if(in.argc > 1 && in[1].is_object())
		{
			int32_t len = in.cx.to_int32(in.cx.get(in[1], "length"));
			for(int32_t i = 0; i < len && i < 100000; i++)
				items.push_back(in.cx.to_u16(in.cx.get_index(in[1], (uint32_t) i)));
		}

		std::u16string out;
		intl_icu::parts fields;
		bool want = in.argc > 4 && in.cx.to_bool(in[4]);
		if(!intl_icu::format_list_parts(str_arg(in, 0), items, int_arg(in, 2), int_arg(in, 3), out, want ? &fields : nullptr))
			return value::null();

		return formatted(in.cx, out, want ? &fields : nullptr, 3, -1, 1);
	}

	value engine::impl::n_icu_collator(const args& in)
	{
		return in.cx.int32(intl_icu::collator(str_arg(in, 0), int_arg(in, 1, -1), in.argc > 2 && in.cx.to_bool(in[2]), int_arg(in, 3, -1),
		                                      in.argc > 4 && in.cx.to_bool(in[4]), int_arg(in, 5, -1)));
	}

	value engine::impl::n_icu_compare(const args& in)
	{
		// called per pair when sorting, so short strings use stack buffers
		char16_t a[128];
		char16_t b[128];
		size_t an = in.argc > 1 ? in.cx.write_u16(in[1], a, 128) : 0;
		size_t bn = in.argc > 2 ? in.cx.write_u16(in[2], b, 128) : 0;

		if(an <= 128 && bn <= 128) return in.cx.int32(intl_icu::compare(int_arg(in, 0, -1), a, an, b, bn));

		std::u16string x = u16_arg(in, 1);
		std::u16string y = u16_arg(in, 2);
		return in.cx.int32(intl_icu::compare(int_arg(in, 0, -1), x.data(), x.size(), y.data(), y.size()));
	}

	value engine::impl::n_icu_collator_info(const args& in)
	{
		std::vector<std::string> out;
		if(!intl_icu::collator_info(int_arg(in, 0, -1), out)) return value::null();
		return string_array(in.cx, out);
	}

	value engine::impl::n_icu_case(const args& in)
	{
		std::u16string out;
		if(!intl_icu::change_case(str_arg(in, 0), in.argc > 1 && in.cx.to_bool(in[1]), u16_arg(in, 2), out)) return value::null();
		return in.cx.str16(out);
	}

	value engine::impl::n_keyboard_layout(const args& in)
	{
		value arr = in.cx.array();
		auto map = device_input::keyboard_layout();

		for(size_t i = 0; i < map.size(); i++)
		{
			value pair = in.cx.array();
			in.cx.set_index(pair, 0, in.cx.str(map[i].first));
			in.cx.set_index(pair, 1, in.cx.str(map[i].second));
			in.cx.set_index(arr, (uint32_t) i, pair);
		}

		return arr;
	}

	// 4 XInput slots, each null or [packet, buttons, lt, rt, lx, ly, rx, ry]
	value engine::impl::n_gamepads(const args& in)
	{
		value arr = in.cx.array();
		for(int slot = 0; slot < 4; slot++)
		{
			device_input::gamepad_state s;
			if(!device_input::gamepad(slot, s))
			{
				in.cx.set_index(arr, (uint32_t) slot, value::null());
				continue;
			}

			const double v[8] = {double(s.packet),   double(s.buttons),  double(s.left_trigger), double(s.right_trigger),
			                     double(s.thumb_lx), double(s.thumb_ly), double(s.thumb_rx),     double(s.thumb_ry)};

			value pad = in.cx.array();
			for(uint32_t i = 0; i < 8; i++)
				in.cx.set_index(pad, i, in.cx.num(v[i]));

			in.cx.set_index(arr, (uint32_t) slot, pad);
		}
		return arr;
	}

	value engine::impl::n_gamepad_rumble(const args& in)
	{
		return value::boolean(device_input::gamepad_rumble(int_arg(in, 0), num_arg(in, 1), num_arg(in, 2)));
	}

	// [family, [[url, format, local]...], min weight, max weight, italic, unicode ranges, base URL, sheet id]
	value engine::impl::n_font_faces(const args& in)
	{
		impl* m = self(in.cx);
		value arr = in.cx.array();
		if(!m->doc) return arr;

		const auto& faces = m->doc->font_faces();

		for(size_t i = 0; i < faces.size(); i++)
		{
			const auto& f = faces[i];
			value face = in.cx.array();
			value src = in.cx.array();

			for(size_t k = 0; k < f.src.size(); k++)
			{
				value s = in.cx.array();
				in.cx.set_index(s, 0, in.cx.str(f.src[k].url));
				in.cx.set_index(s, 1, in.cx.str(f.src[k].format));
				in.cx.set_index(s, 2, value::boolean(f.src[k].local));
				in.cx.set_index(src, (uint32_t) k, s);
			}

			value ranges = in.cx.array();
			for(size_t k = 0; k < f.unicode_range.size(); k++)
			{
				in.cx.set_index(ranges, uint32_t(2 * k), in.cx.num(f.unicode_range[k].first));
				in.cx.set_index(ranges, uint32_t(2 * k + 1), in.cx.num(f.unicode_range[k].second));
			}

			in.cx.set_index(face, 0, in.cx.str(f.family));
			in.cx.set_index(face, 1, src);
			in.cx.set_index(face, 2, in.cx.int32(f.weight_min));
			in.cx.set_index(face, 3, in.cx.int32(f.weight_max));
			in.cx.set_index(face, 4, value::boolean(f.style == font_style_italic));
			in.cx.set_index(face, 5, ranges);
			in.cx.set_index(face, 6, in.cx.str(f.baseurl));
			in.cx.set_index(face, 7, in.cx.int32(f.sheet));
			in.cx.set_index(arr, (uint32_t) i, face);
		}

		return arr;
	}

	// 0 not requested, 1 downloading, 2 loaded, 3 failed, -1 unknown
	value engine::impl::n_font_state(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return in.cx.int32(-1);
		return in.cx.int32(m->doc->container()->web_font_state(str_arg(in, 0)));
	}

	// (url, bytes): FontFace.load's fetch hands the file to the engine
	value engine::impl::n_font_data(const args& in)
	{
		impl* m = self(in.cx);
		if(m->doc && in.argc > 1) m->doc->container()->web_font_data(str_arg(in, 0), bytes_of(in.cx, in[1]));
		return value();
	}

	value engine::impl::n_font_installed(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->doc) return in.cx.int32(-1);
		return in.cx.int32(m->doc->container()->font_installed(str_arg(in, 0)));
	}

	value engine::impl::n_utf8_encode(const args& in)
	{
		return in.cx.array_buffer(in.argc > 0 ? in.cx.to_string(in[0]) : std::string());
	}

	value engine::impl::n_utf8_decode(const args& in)
	{
		if(in.argc < 1 || in[0].is_undefined()) return in.cx.str("");

		std::string bytes = bytes_of(in.cx, in[0]);
		bool fatal = in.argc > 1 && in.cx.to_bool(in[1]);
		bool keep = in.argc > 2 && in.cx.to_bool(in[2]);

		size_t offset = 0;
		if(!keep && bytes.size() >= 3 && (unsigned char) bytes[0] == 0xEF && (unsigned char) bytes[1] == 0xBB &&
		   (unsigned char) bytes[2] == 0xBF)
		{
			offset = 3;
		}

		if(fatal && !simdutf::validate_utf8(bytes.data() + offset, bytes.size() - offset))
			return in.cx.throw_type_error("The encoded data was not valid for encoding utf-8");

		return in.cx.str(bytes.data() + offset, bytes.size() - offset);
	}

	value engine::impl::n_import_map(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 1) return value();

		std::string json = in.cx.to_string(in[0]);
		value obj = in.cx.json_parse(json, "importmap");
		if(obj.is_exception()) return obj;

		std::vector<std::string> keys;
		if(obj.is_object() && in.cx.own_keys(obj, keys))
		{
			for(const auto& key : keys)
			{
				value v = in.cx.get(obj, key.c_str());
				if(v.is_string()) m->import_map[key] = resolve_url(m->url, in.cx.to_string(v));
			}
		}

		return value();
	}

	value engine::impl::n_eval_script(const args& in)
	{
		impl* m = self(in.cx);
		if(m->sandboxed(sb_scripts)) return value();

		// a fetched script's bytes, read as UTF-8 like lh.utf8Decode: a JS string in between cost YouTube's 10 MB
		// script 26 ms (decoded, then encoded back)
		std::string code;
		if(in.argc > 0 && (in[0].is_array_buffer() || in[0].is_typed_array()))
		{
			code = bytes_of(in.cx, in[0]);
			if(code.size() >= 3 && !code.compare(0, 3, "\xEF\xBB\xBF")) code.erase(0, 3);
		}
		else if(in.argc > 0)
		{
			code = in.cx.to_string(in[0]);
		}

		std::string filename = in.argc > 1 ? in.cx.to_string(in[1]) : "<script>";
		bool module = in.argc > 2 && in.cx.to_bool(in[2]);

		double line = 0;
		double column = 0;
		if(in.argc > 4)
		{
			in.cx.to_number(line, in[3]);
			in.cx.to_number(column, in[4]);
		}

		m->eval_script(code, filename, module, int_of<int>(line), int_of<int>(column));
		return value();
	}

	// compileFunction(code, name, params, url, scope...): an event handler attribute's function as Chrome makes it
	// (params comma-separated, scopes outermost first)
	value engine::impl::n_compile_function(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->rt || in.argc < 4) return value::null();

		std::string code = in.cx.to_string(in[0]);
		std::string name = in.cx.to_string(in[1]);
		std::string list = in.cx.to_string(in[2]);
		std::string url = in.cx.to_string(in[3]);

		std::vector<std::string> params;
		for(size_t start = 0; start <= list.size() && !list.empty();)
		{
			size_t comma = list.find(',', start);
			if(comma == std::string::npos) comma = list.size();
			params.push_back(list.substr(start, comma - start));
			start = comma + 1;
		}

		std::vector<value> scopes;
		for(int i = 4; i < in.argc; i++)
			if(in[i].is_object()) scopes.push_back(in[i]);

		return m->rt->compile_function(in.cx, code, name, params, scopes, url);
	}

	// codeLike(proto, text): a TrustedScript, an object eval and Function run as code
	value engine::impl::n_code_like(const args& in)
	{
		impl* m = self(in.cx);
		std::string text = in.argc > 1 ? in.cx.to_string(in[1]) : "";

		if(!m->rt) return value::null();

		return m->rt->make_code_like(in.cx, in.argc > 0 ? in[0] : value(), text);
	}

	// scriptPosition(script): [line, column] of its text in the page source (0-based), or null
	value engine::impl::n_script_position(const args& in)
	{
		NODE_ARG(el, 0);
		auto* script = dynamic_cast<el_script*>(el.get());
		if(!script || script->source_line() < 0) return value::null();

		value a = in.cx.array();
		in.cx.set_index(a, 0, in.cx.int32(script->source_line()));
		in.cx.set_index(a, 1, in.cx.int32(script->source_column()));
		return a;
	}

	// HTML "clean up after running script": jobs still see document.currentScript
	value engine::impl::n_microtask_checkpoint(const args& in)
	{
		self(in.cx)->run_jobs();
		return value();
	}

	// whether the engine called the running script itself, not from a script of this or another frame
	value engine::impl::n_outermost_task(const args& in)
	{
		const impl* m = self(in.cx);
		return value::boolean(m->depth == 1 && (!m->root_frame || m->root_frame->tasks == 1));
	}

	value engine::impl::set_timer(const args& in, bool own)
	{
		impl* m = self(in.cx);
		if(in.argc < 1 || !in.cx.is_function(in[0])) return in.cx.int32(0);

		// a long in Web IDL: Infinity is 0, 2 ** 31 is negative
		double delay = in.argc > 1 ? std::max(0, in.cx.to_int32(in[1])) : 0;
		bool repeat = in.argc > 2 && in.cx.to_bool(in[2]);
		if(repeat && !own) delay = std::max(delay, 4.0); // setInterval

		// HTML timer nesting clamp: 4 ms after 5 levels
		int nesting = std::min(m->timer_nesting + 1, 100);
		if(nesting > 5 && delay < 4) delay = 4;

		timer_entry t;
		t.nesting = nesting;
		t.id = own ? m->next_task_id-- : m->next_timer_id++;
		t.due = m->now() + delay;
		t.interval = std::max(delay, repeat ? 1.0 : 0.0);
		t.repeat = repeat;
		t.fn.reset(in.cx, in[0]);
		for(int i = 3; i < in.argc; i++)
			t.args.emplace_back(in.cx, in[i]);

		m->timers.push_back(std::move(t));
		return in.cx.int32(m->timers.back().id);
	}

	value engine::impl::n_frame_window(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		impl* c = m->tree_frame_of(el);

		// a parsed iframe already has its empty document for scripts (a srcdoc one too, if the host loads no frames)
		if(!c && connected(el) && !el->get_attr("src") && (!el->get_attr("srcdoc") || !m->h->loads_frames()))
		{
			m->connect_frames(el);
			c = m->frame_of(el);
		}

		if(!c || !m->same_origin(c) || !connected(el)) return value::null();

		return c->cx().global_object();
	}

	value engine::impl::n_caller_window(const args& in)
	{
		auto* c = static_cast<impl*>(in.cx.caller_opaque());
		impl* m = self(in.cx);
		if(!c || !c->alive() || c->root_frame != m->root_frame) return value::null();

		return c->cx().global_object();
	}

	value engine::impl::n_frame_exists(const args& in)
	{
		NODE_ARG(el, 0);
		return in.cx.boolean(self(in.cx)->frame_of(el) != nullptr && connected(el));
	}

	// location.ancestorOrigins: the parent's origin, its parent's... ("null" for a sandboxed one), as in Chrome
	value engine::impl::n_ancestor_origins(const args& in)
	{
		impl* m = self(in.cx);
		value arr = in.cx.array();
		uint32_t i = 0;
		for(impl* p = m->parent_frame; p && p->alive(); p = p->parent_frame)
			in.cx.set_index(arr, i++, in.cx.str(p->page_origin()));
		return arr;
	}

	auto engine::impl::ancestor(int level) -> impl*
	{
		impl* p = this;
		for(; p && level > 0; level--)
			p = p->parent_frame;
		return p && p->alive() ? p : nullptr;
	}

	// frameParent(level = 1): the window that many levels up, null if it is of another origin
	value engine::impl::n_frame_parent(const args& in)
	{
		impl* m = self(in.cx);
		impl* p = m->ancestor(in.argc > 0 ? std::max(1, in.cx.to_int32(in[0])) : 1);
		if(!p || p == m || !m->same_origin(p)) return value::null();

		return p->cx().global_object();
	}

	// frameNamed(name): the iframe of that name this window may navigate: this window's own first, then the tab's others
	value engine::impl::n_frame_named(const args& in)
	{
		impl* m = self(in.cx);
		const std::string name = in.argc > 0 ? in.cx.to_string(in[0]) : std::string();
		if(name.empty()) return value::null();

		auto find = [&](auto& find, impl* in_tree) -> impl*
		{
			for(auto* c : in_tree->child_frames)
			{
				auto el = c->alive() ? c->frame_element.lock() : nullptr;
				const char* n = el ? el->get_attr("name") : nullptr;
				if(n && name == n) return c;
				if(impl* inner = find(find, c)) return inner;
			}
			return nullptr;
		};

		impl* f = find(find, m);
		if(!f && m->root_frame) f = find(find, m->root_frame);
		if(!f) return value::null();

		// as in the HTML spec: a frame of this origin, or one below a window of it
		bool familiar = false;
		for(impl* p = f; p && !familiar; p = p->parent_frame)
			familiar = p == m || m->same_origin(p);

		// a sandboxed frame reaches only those below it
		if(familiar && (m->sandbox & sb_on))
		{
			familiar = false;
			for(impl* p = f->parent_frame; p && !familiar; p = p->parent_frame)
				familiar = p == m;
		}

		return familiar ? m->wrap(f->frame_element.lock()) : value::null();
	}

	// frameOwner(iframe): the iframe its document is in; null for this window's own document
	value engine::impl::n_frame_owner(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		impl* f = m->tree_frame_of(el);
		if(!f || !f->parent_frame || f->parent_frame == m) return value::null();

		auto owner = f->parent_frame->frame_element.lock();
		return owner ? m->wrap(owner) : value::null();
	}

	// dom.js functions print as native code
	value engine::impl::n_function_to_string(const args& in)
	{
		return in.cx.function_to_string(in.this_value(), "dom.js");
	}

	value engine::impl::n_memory_info(const args& in)
	{
		impl* m = self(in.cx);
		impl* r = m->root_frame ? m->root_frame : m;
		const auto now = std::chrono::steady_clock::now();
		if(r->mem_time == std::chrono::steady_clock::time_point{} || now - r->mem_time >= std::chrono::milliseconds(50))
		{
			double heap[3] = {};
			in.cx.heap_sizes(heap);

			// what an empty page reads in Chrome 158 (666902) less what it does here without this (~3.75 MB: the
			// main context's document wrappers and compiled dom.js); YURBA_HTML_JS_MEM_ADJUST=<bytes> to calibrate again
			static const double adjust = []
			{
				const char* v = getenv("YURBA_HTML_JS_MEM_ADJUST");
				return v ? atof(v) : -3082000.0;
			}();

			r->mem_used = std::max(heap[0] - (m->rt ? m->rt->snapshot_heap() : 0.0) + adjust, 500000.0);
			r->mem_total = r->mem_used + std::max(0.0, heap[1] - heap[0]);
			r->mem_time = now;
		}

		double gb = m->h->memory_gb();
		double device = 0.25;
		while(device * 2 <= gb + 0.5 && device < 32)
			device *= 2;

		double limit = gb >= 15 ? 4395630592.0 : gb >= 7 ? 4294705152.0 : 2172649472.0;

		value arr = in.cx.array();
		double v[4] = {std::floor(r->mem_used), std::floor(r->mem_total), limit, device};
		for(uint32_t i = 0; i < 4; i++)
			in.cx.set_index(arr, i, in.cx.num(v[i]));
		return arr;
	}

	value engine::impl::n_keep_builtin_to_string(const args& in)
	{
		in.cx.keep_builtin_to_string(in[0]);
		return value();
	}

	value engine::impl::n_set_function_name(const args& in)
	{
		in.cx.set_function_name(in[0], in[1]);
		return value();
	}

	value engine::impl::n_mark_native(const args& in)
	{
		in.cx.mark_native(in[0]);
		return value();
	}

	// calledByPage(): whether the function that called the current dom.js function is page code
	value engine::impl::n_called_by_page(const args& in)
	{
		return in.cx.boolean(in.cx.frame_script(1) != "dom.js");
	}

	// Native like Chrome's: BotGuard times its own steps and flags a slow JS btoa/atob.
	// null: not Latin-1 / not forgiving-base64 (the caller throws).
	value engine::impl::n_btoa(const args& in)
	{
		std::u16string s = in.argc > 0 ? in.cx.to_u16(in[0]) : std::u16string();
		std::string bytes(s.size(), '\0');
		if(simdutf::convert_utf16_to_latin1(s.data(), s.size(), bytes.data()) != s.size()) return value::null();

		std::string out(simdutf::base64_length_from_binary(bytes.size()), '\0');
		simdutf::binary_to_base64(bytes.data(), bytes.size(), out.data());
		return in.cx.str(out.data(), out.size());
	}

	value engine::impl::n_atob(const args& in)
	{
		std::u16string s = in.argc > 0 ? in.cx.to_u16(in[0]) : std::u16string();
		std::string bytes(simdutf::maximal_binary_length_from_base64(s.data(), s.size()), '\0');
		size_t len = bytes.size();
		if(simdutf::base64_to_binary_safe(s.data(), s.size(), bytes.data(), len).error != simdutf::error_code::SUCCESS)
			return value::null();

		std::u16string out(len, u'\0');
		simdutf::convert_latin1_to_utf16(bytes.data(), len, out.data());
		return in.cx.str16(out);
	}

	// the URL class's parts: href, protocol, username, password, host, hostname, port, pathname, search, hash, origin
	static value url_parts(const context& c, const ada::url_aggregator& u)
	{
		const std::string parts[] = {std::string(u.get_href()),
		                             std::string(u.get_protocol()),
		                             std::string(u.get_username()),
		                             std::string(u.get_password()),
		                             std::string(u.get_host()),
		                             std::string(u.get_hostname()),
		                             std::string(u.get_port()),
		                             std::string(u.get_pathname()),
		                             std::string(u.get_search()),
		                             std::string(u.get_hash()),
		                             u.get_origin()};
		return c.array_of(std::size(parts), [&](size_t i) { return c.str(parts[i].data(), parts[i].size()); });
	}

	// null: not a URL (or the base isn't one)
	value engine::impl::n_url_parse(const args& in)
	{
		std::string input = str_arg(in, 0);

		if(in.argc < 2 || in[1].is_undefined())
		{
			auto u = ada::parse(input);
			return u ? url_parts(in.cx, *u) : value::null();
		}

		auto base = ada::parse(in.cx.to_string(in[1]));
		if(!base) return value::null();

		auto u = ada::parse(input, &*base);
		return u ? url_parts(in.cx, *u) : value::null();
	}

	// href with one part set (the index in url_parts); a value the part can't take leaves the URL as it was
	value engine::impl::n_url_set(const args& in)
	{
		auto u = ada::parse(str_arg(in, 0));
		if(!u) return value::null();

		std::string v = str_arg(in, 2);

		switch(int_arg(in, 1))
		{
		case 0:
			u->set_href(v);
			break;
		case 1:
			u->set_protocol(v);
			break;
		case 2:
			u->set_username(v);
			break;
		case 3:
			u->set_password(v);
			break;
		case 4:
			u->set_host(v);
			break;
		case 5:
			u->set_hostname(v);
			break;
		case 6:
			u->set_port(v);
			break;
		case 7:
			u->set_pathname(v);
			break;
		case 8:
			u->set_search(v);
			break;
		case 9:
			u->set_hash(v);
			break;
		}

		return url_parts(in.cx, *u);
	}

	// Object.defineProperty(obj, name, { get: getter, enumerable: true, configurable: false }) on a new object,
	// without a descriptor object to read: each new Event() defines its own isTrusted getter, as Chrome's
	// [LegacyUnforgeable] attribute is, and the descriptor was a tenth of new Event() + dispatchEvent(). False: the
	// arguments aren't (object, name, function), and the caller defines it itself.
	value engine::impl::n_define_getter(const args& in)
	{
		if(in.argc < 3) return value::boolean(false);

		v8::Local<v8::Value> obj = in[0].local();
		v8::Local<v8::Value> name = in[1].local();
		v8::Local<v8::Value> getter = in[2].local();
		if(obj.IsEmpty() || name.IsEmpty() || getter.IsEmpty() || !obj->IsObject() || obj->IsProxy() || !name->IsName() ||
		   !getter->IsFunction())
			return value::boolean(false);

		obj.As<v8::Object>()->SetAccessorProperty(name.As<v8::Name>(), getter.As<v8::Function>(), v8::Local<v8::Function>(),
		                                          v8::DontDelete);
		return value::boolean(true);
	}

	// An event's path without shadow trees in one call: [the node, its parents..., the document for a connected
	// node]; the window is the caller's to add. Null for anything that isn't a node, or a node whose parents script
	// sees aren't the engine's (a slot, a shadow tree): the caller walks parentNode then. It took a parentNode, a
	// nodeType and a field look-up per node.
	value engine::impl::n_event_path(const args& in)
	{
		impl* m = self(in.cx);
		node_data* nd = in.argc > 0 ? m->node_of(in[0]) : nullptr;
		if(!nd || !nd->el) return value::null();

		v8::Isolate* iso = in.cx.isolate();
		v8::LocalVector<v8::Value> items(iso);
		items.push_back(in[0].local());
		element* e = nd->el.get();

		for(;;)
		{
			element* p = shown_parent(e);
			if(!light_plain(e, p)) return value::null();
			if(!p) break;
			if(auto* pd = static_cast<node_data*>(p->script_data()))
				items.push_back(static_cast<jsb::wrapper_shim*>(pd->shim)->self.Get(iso));
			else
			{
				value w = m->wrap(p->shared_from_this());
				if(w.is_exception() || w.local().IsEmpty()) return value::null();
				items.push_back(w.local());
			}

			e = p;
		}

		if(e->is_root() && !(m->doc && e == m->doc->root().get())) return value::null(); // another document's

		if(m->doc && e == m->doc->root().get())
		{
			value d = m->document_obj.get(in.cx);
			if(!d.is_object()) return value::null();
			items.push_back(d.local());
		}

		return value(v8::Array::New(iso, items.data(), items.size()));
	}

	value engine::impl::n_heard(const args& in)
	{
		if(node_data* nd = self(in.cx)->node_of(in[0])) nd->heard |= (uint8_t) in.cx.to_int32(in[1]);
		return value();
	}

	// hears(target, type, bits, root): the listeners a node, its shadow root, the document or the window has for a type now
	value engine::impl::n_hears(const args& in)
	{
		impl* m = self(in.cx);
		if(!m || in.argc < 4) return value(); // no page: the snapshot is being made

		node_data::hears_list* list = nullptr;
		if(node_data* nd = m->node_of(in[0]))
		{
			if(!nd->hears) nd->hears = std::make_unique<node_data::hears_list>();
			list = nd->hears.get();
		}
		else if(in[0].local()->StrictEquals(in.cx.raw()->Global()))
			list = &m->window_hears;
		else if(const value d = m->document_obj.get(in.cx); d.is_object() && in[0].local()->StrictEquals(d.local()))
			list = &m->document_hears;
		else
			return value();

		const auto type = (string_id) in.cx.to_int32(in[1]);
		const auto bits = (uint8_t) in.cx.to_int32(in[2]);
		const bool of_root = in.cx.to_bool(in[3]);

		const auto it = std::ranges::find_if(*list, [&](const auto& h) { return h.type == type && h.of_root == of_root; });
		if(it == list->end())
			list->push_back({type, bits, of_root});
		else if(bits)
			it->bits = bits;
		else
			list->erase(it);

		return value();
	}

	value engine::impl::n_event_type(const args& in)
	{
		return in.cx.int32((int) _id(in.cx.to_string(in[0])));
	}

	// The nodes with something to call on an event's path through shadow trees, the document and the window among them.
	// Empty: one dom.js walks itself. When nobody hears it 1 or 0 (whether the path gets to a document), or
	// [event.target afterwards] when it left a shadow tree. Else [event.target afterwards, step, and for each from the target
	// up: node, event.target, bits | index << 5]: bits are HEARS in 01-core.js, with root the node is the host. The path is
	// kept for routePath(depth).
	v8::Local<v8::Value> engine::impl::event_route(const context& cx, element* target, string_id type, int flags, size_t depth, int step)
	{
		enum
		{
			handler = 4,
			at_target = 8,
			of_root = 16,
			index_shift = 5
		};

		struct path_step
		{
				element* el; // null: the shadow root of the next step's
				element* shown;
		};

		struct hearing
		{
				element* el;
				element* shown;
				int bits;
		};

		static thread_local std::vector<path_step> steps;
		static thread_local std::vector<hearing> heard;
		steps.clear();
		heard.clear();

		const std::string& name = _s(type);

		auto data_of = [](element* e)
		{
			return static_cast<node_data*>(e->script_data());
		};

		// a handler in the markup has no slot until script changes it
		auto bits_of = [&](element* e) -> int
		{
			const node_data* d = data_of(e);
			const int bits = d ? d->hears_bits(type, false) : 0;
			if(bits & handler) return bits;

			const auto tag = e->tag();
			if((flags & route_body_handler) && (tag == _body_ || tag == _frameset_)) return bits | handler;

			for(const auto& a : e->attributes())
			{
				const char* n = a.first.c_str();
				if(n[0] == 'o' && n[1] == 'n' && name == n + 2) return bits | handler;
			}
			return bits;
		};

		element* shown = target;
		element* e = target;
		bool inside = true; // false: it ended at the target's own shadow root
		int slots = 0;      // slots the path is in whose host it hasn't passed: that host's root isn't shown's own

		for(;;)
		{
			if(const int bits = bits_of(e))
				heard.push_back({e, shown, bits | (e == shown ? at_target : 0) | (int) steps.size() << index_shift});
			steps.push_back({e, shown});

			element* p = shown_parent(e);
			if(!p) break;
			if(e->is_slotted()) slots++;

			// a host's child in its shadow tree, not a light child no slot took
			if(const int scope = p->shadow_scope(); scope != 0 && e->scope_root() == scope)
			{
				const node_data* d = data_of(p);
				if(const int bits = d ? d->hears_bits(type, true) : 0)
					heard.push_back({p, shown, bits | of_root | (int) steps.size() << index_shift});
				steps.push_back({nullptr, shown});

				if(slots > 0)
					slots--;
				else if(shown == target && !(flags & route_composed))
				{
					inside = false;
					break;
				}
				else
					shown = p;
			}

			e = p;
		}

		impl* top = nullptr;
		if(inside && doc && e == doc->root().get())
			top = this;
		else if(inside)
		{
			// another document's: a frame's, or one made by script
			const node_data* d = data_of(e);
			if(d && (d->heard & node_data::k_foreign)) return {};

			const auto other = e->get_document();
			if(!other) return {};
			if(other->root().get() == e)
			{
				top = root_frame ? root_frame->impl_of(other) : nullptr;
				if(!top || !top->alive()) return {};
			}
		}

		int document_bits = 0;
		int window_bits = 0;
		const bool to_window = top && !(flags & route_no_window);
		if(top) document_bits = node_data::hears_bits(top->document_hears, type, false);
		if(to_window) window_bits = node_data::hears_bits(top->window_hears, type, false) | (flags & route_window_handler ? handler : 0);

		v8::Isolate* iso = cx.isolate();
		if(heard.empty() && !document_bits && !window_bits)
		{
			if(shown == target) return v8::Integer::New(iso, top ? 1 : 0);
			v8::Local<v8::Value> r[] = {object_of(iso, shown)};
			return v8::Array::New(iso, r, 1);
		}

		if(depth >= event_routes.size()) event_routes.resize(depth + 1);
		route_path& kept = event_routes[depth];
		kept.steps.clear();
		kept.steps.reserve(steps.size());
		kept.top = top ? top->doc : nullptr;
		kept.to_window = to_window;
		for(const path_step& s : steps)
		{
			auto to =
				kept.steps.empty() || kept.steps.back().shown.get() != s.shown ? s.shown->shared_from_this() : kept.steps.back().shown;
			kept.steps.push_back({s.el ? s.el->shared_from_this() : nullptr, std::move(to)});
		}

		v8::LocalVector<v8::Value> items(iso);
		items.reserve(8 + heard.size() * 3);
		items.push_back(object_of(iso, shown));
		items.push_back(v8::Integer::New(iso, step));

		auto add = [&](v8::Local<v8::Value> object, v8::Local<v8::Value> to, int bits)
		{
			items.push_back(object);
			items.push_back(to);
			items.push_back(v8::Integer::New(iso, bits));
		};

		for(const hearing& h : heard)
		{
			const auto object = object_of(iso, h.el);
			add(object, h.shown == h.el ? object : object_of(iso, h.shown), h.bits);
		}

		if(document_bits) add(top->document_obj.get(cx).local(), items[0], document_bits | (int) steps.size() << index_shift);
		if(window_bits) add(top->v8ctx.Get(iso)->Global(), items[0], window_bits | (int) (steps.size() + 1) << index_shift);

		if(std::ranges::any_of(items, [](const auto& o) { return o.IsEmpty(); })) return {};
		return v8::Array::New(iso, items.data(), items.size());
	}

	// eventRoute(target, type, flags, depth)
	value engine::impl::n_event_route(const args& in)
	{
		impl* m = self(in.cx);
		node_data* nd = in.argc > 3 ? m->node_of(in[0]) : nullptr;
		if(!nd || !nd->el || !m->doc) return value::null();

		const auto route = m->event_route(in.cx, nd->el.get(), (string_id) in.cx.to_int32(in[1]), in.cx.to_int32(in[2]),
		                                  (size_t) in.cx.to_int32(in[3]), 0);
		return route.IsEmpty() ? value::null() : value(route);
	}

	v8::Local<v8::Value> engine::impl::object_of(v8::Isolate* iso, element* el)
	{
		if(auto* d = static_cast<node_data*>(el->script_data())) return static_cast<jsb::wrapper_shim*>(d->shim)->self.Get(iso);
		return wrap(el->shared_from_this()).local();
	}

	// routePath(depth): [path, targets] of the event eventRoute was asked about at that depth. A null in the path is the
	// shadow root of the host after it, targets is null when all are the target.
	value engine::impl::n_route_path(const args& in)
	{
		impl* m = self(in.cx);
		const auto depth = (size_t) in.cx.to_int32(in[0]);
		v8::Isolate* iso = in.cx.isolate();
		v8::LocalVector<v8::Value> path(iso), targets(iso);

		if(depth < m->event_routes.size())
		{
			const route_path& kept = m->event_routes[depth];
			const bool retargeted = std::ranges::any_of(kept.steps, [](const auto& s) { return !s.el; });

			for(const auto& s : kept.steps)
			{
				path.push_back(s.el ? m->object_of(iso, s.el.get()) : v8::Null(iso).As<v8::Value>());
				if(retargeted) targets.push_back(m->object_of(iso, s.shown.get()));
			}

			const auto doc = kept.top.lock();
			impl* top = !doc || !m->root_frame ? nullptr : m->root_frame->impl_of(doc);
			if(top && top->alive())
			{
				path.push_back(top->document_obj.get(in.cx).local());
				if(kept.to_window) path.push_back(top->v8ctx.Get(iso)->Global());
			}
			while(!targets.empty() && targets.size() < path.size())
				targets.push_back(targets.back());
		}

		v8::Local<v8::Value> r[] = {v8::Array::New(iso, path.data(), path.size()),
		                            targets.empty() ? v8::Null(iso).As<v8::Value>()
		                                            : v8::Array::New(iso, targets.data(), targets.size()).As<v8::Value>()};
		return value(v8::Array::New(iso, r, 2));
	}

	// click(el, step, depth): what click() does up to the next event somebody hears, whose route it returns. step is the
	// one of the event dispatched last, negative when it was canceled, 0 at the beginning. A number: it is over (done, or turned
	// for a checkbox whose last events nobody heard), or 01-core.js goes on (script: with all of it, actions: with what
	// the click does) and calls clickEnd(el).
	value engine::impl::n_click(const args& in)
	{
		NODE_ARG_COPY(el, 0);
		impl* m = self(in.cx);

		enum
		{
			done = 0,
			script = 1,
			actions = 2,
			turned = 3
		};

		enum
		{
			step_click = 1,
			step_off = 2,
			step_on = 3,
			step_input = 4,
			step_change = 5
		};

		static const string_id click = _id("click"), input = _id("input"), change = _id("change");

		int step = in.cx.to_int32(in[1]);
		const auto depth = (size_t) in.cx.to_int32(in[2]);
		el_control* control = el->tag() == _input_ ? control_of(el) : nullptr;
		const std::string type = control ? control->type() : "";

		auto end = [&](int ret)
		{
			std::erase(m->clicking, el.get());
			return in.cx.int32(ret);
		};
		auto turn = [&](bool on)
		{
			for(const auto& changed : control->change_checked(on))
				attr_changed_now(in.cx, changed, "checked", "", "");
		};
		auto heard = [](v8::Local<v8::Value> route)
		{
			return !route.IsEmpty() && route->IsArray() && route.As<v8::Array>()->Length() > 1;
		};

		if(step == 0)
		{
			if(std::ranges::contains(m->clicking, el.get()) || (click_at(el.get()) & 1)) return in.cx.int32(done);
			m->clicking.push_back(el.get());

			const bool checkbox = type == "checkbox";
			if(type == "radio" || (checkbox && el->has_pseudo_class(_indeterminate_))) return in.cx.int32(script);

			step = !checkbox ? step_click : control->checked() ? step_on : step_off;
			const auto route = m->event_route(in.cx, el.get(), click, route_composed, depth, step);
			if(route.IsEmpty()) return in.cx.int32(script);

			if(checkbox) turn(step == step_off);
			if(heard(route)) return value(route);
		}

		if(step < 0)
		{
			if(step != -step_click) turn(step == -step_on);
			return end(done);
		}

		if(step == step_click)
		{
			if((click_at(el.get()) & ~1) || type == "file" || type == "color" || (el->tag() == _a_ && !connected(el)))
				return in.cx.int32(actions);

			if(connected(el) && click_acts(el.get()))
			{
				el->on_click();
				m->changed(true);
			}
			return end(done);
		}

		if(step == step_off || step == step_on)
		{
			if(control->checked() == (step == step_on) || !connected(el)) return end(done);

			const auto route = m->event_route(in.cx, el.get(), input, route_composed, depth, step_input);
			if(heard(route)) return value(route);
			step = step_input;
		}

		if(step == step_input)
		{
			const auto route = m->event_route(in.cx, el.get(), change, 0, depth, step_change);
			return heard(route) ? value(route) : end(turned);
		}

		return end(done);
	}

	value engine::impl::n_click_end(const args& in)
	{
		NODE_ARG(el, 0);
		std::erase(self(in.cx)->clicking, el.get());
		return value();
	}

	// What click() needs of the elements around: 1 a disabled control, 2 in a button with a command or a popover, 4 in a
	// reset button
	int engine::impl::click_at(element* el)
	{
		int ret = 0;
		const auto tag = el->tag();
		if(tag == _button_ || tag == _input_ || tag == _select_ || tag == _textarea_)
		{
			auto* control = dynamic_cast<const html_tag*>(el);
			if(control && control->control_disabled()) ret |= 1;
		}

		for(element* e = el; e; e = shown_parent(e))
		{
			if(e->tag() != _button_ && e->tag() != _input_) continue;

			if(e->get_attr("commandfor") || e->get_attr("popovertarget")) ret |= 2;

			const char* type = e->get_attr("type");
			if(type && !_stricmp(type, "reset")) ret |= 4;
		}

		return ret;
	}

	value engine::impl::n_click_at(const args& in)
	{
		NODE_ARG(el, 0);
		return in.cx.int32(click_at(el.get()));
	}

	// the nearest <button> or <input>, el itself among them
	value engine::impl::n_control_above(const args& in)
	{
		NODE_ARG(el, 0);
		element* e = el.get();
		while(e && e->tag() != _button_ && e->tag() != _input_)
			e = shown_parent(e);

		return wrap_fast(in, e);
	}

	value engine::impl::n_private_symbol(const args& in)
	{
		return in.cx.private_symbol(in[0], in.argc > 1 && in.cx.to_bool(in[1]));
	}

	value engine::impl::n_is_frame(const args& in)
	{
		return in.cx.boolean(self(in.cx)->parent_frame != nullptr);
	}

	// the iframe's name attribute, whatever its origin
	value engine::impl::n_frame_name(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->parent_frame || !m->parent_frame->alive()) return in.cx.str("");

		auto el = m->frame_element.lock();
		const char* name = el ? el->get_attr("name") : nullptr;
		return in.cx.str(name ? name : "");
	}

	value engine::impl::n_load_fired(const args& in)
	{
		impl* m = self(in.cx);
		m->load_fired = true;
		if(m->load_report) m->report_frame_load();
		return value();
	}

	value engine::impl::n_frame_element(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->parent_frame || !m->parent_frame->alive() || !m->same_origin(m->parent_frame)) return value::null();

		auto el = m->frame_element.lock();
		return el ? m->parent_frame->wrap(el) : value::null();
	}

	// framePost(iframe or the level of a window above, serialized, targetOrigin, ports)
	value engine::impl::n_frame_post(const args& in)
	{
		impl* m = self(in.cx);
		impl* dst = nullptr;
		if(in.argc > 0 && in[0].is_number())
		{
			dst = m->ancestor(in.cx.to_int32(in[0]));
		}
		else
		{
			NODE_ARG(el, 0);
			dst = m->tree_frame_of(el);
		}

		if(!dst || !dst->alive()) return value();

		std::string bytes = in.argc > 1 ? bytes_of(in.cx, in[1]) : std::string();
		std::string target = in.argc > 2 ? in.cx.to_string(in[2]) : "*";
		if(target == "/") target = m->page_origin();
		if(target != "*" && target != dst->page_origin()) return value(); // not delivered, as in browsers

		context dc = dst->cx();
		value data;
		if(!bytes.empty())
		{
			try_catch tc(dc);
			data = dc.deserialize(bytes);
			if(data.is_exception())
			{
				tc.reset();
				data = value();
			}
		}

		value source = value::null();

		// window.top of a frame may be the proxy its parent made, so the sender is who called
		impl* from = static_cast<impl*>(in.cx.caller_opaque());
		if(!from || !from->alive() || !m->same_origin(from) || from->root_frame != m->root_frame) from = m;

		int above = 0;
		for(impl* p = dst; p && p != from; p = p->parent_frame)
			above++;

		if(dst->ancestor(above) == from && above)
			source = dc.int32(above);
		else if(auto fe = from->frame_element.lock())
			source = dst->wrap(fe);

		// same-origin frames get the port objects; cross-origin ones get bridges
		value ports = value::null();
		value ids = value();
		if(in.argc > 3 && in[3].is_array())
		{
			if(m->same_origin(dst))
			{
				ports = in[3];
			}
			else
			{
				m->bridge_ports(dst, in.cx, in[3], ports, ids);
			}
		}

		m->post_hook_task(dst, {dc.str("framemessage"), data, dc.str(m->page_origin()), source, ports});
		return ids;
	}

	// portSend(bridge, serialized, ports) -> ids of bridged ports
	value engine::impl::n_port_send(const args& in)
	{
		impl* m = self(in.cx);
		impl* root = m->root_frame ? m->root_frame : m;

		int32_t id = 0;
		if(in.argc < 2 || !in.cx.to_int32(id, in[0])) return value();

		auto it = root->port_bridges.find((uint32_t) id);
		if(it == root->port_bridges.end()) return value();

		impl* dst = it->second.first == m ? it->second.second : it->second.second == m ? it->second.first : nullptr;

		if(!dst || !m->frame_running(dst))
		{
			if(!dst || !dst->alive()) root->port_bridges.erase(it);
			return value();
		}

		std::string bytes = bytes_of(in.cx, in[1]);

		context dc = dst->cx();
		value data;
		if(!bytes.empty())
		{
			try_catch tc(dc);
			data = dc.deserialize(bytes);
			if(data.is_exception())
			{
				tc.reset();
				data = value();
			}
		}

		value ports = value::null();
		value ids = value();
		if(in.argc > 2 && in[2].is_array() && in.cx.length(in[2]) > 0) m->bridge_ports(dst, in.cx, in[2], ports, ids);

		m->post_hook_task(dst, {dc.str("portmessage"), dc.num(id), data, ports});
		return ids;
	}

	// setTimeout(fn, 0) without the nesting clamp, for postMessage chains
	value engine::impl::n_queue_task(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 1 || !in.cx.is_function(in[0])) return value();

		timer_entry t;
		t.id = m->next_task_id--;
		t.due = m->now();
		t.interval = 0;
		t.repeat = false;
		t.fn.reset(in.cx, in[0]);

		m->timers.push_back(std::move(t));
		// this frame's loop may be asleep while another frame's script posts
		m->h->schedule(0);
		return value();
	}

	value engine::impl::n_clear_timer(const args& in)
	{
		impl* m = self(in.cx);
		int32_t id = 0;
		if(in.argc > 0) in.cx.to_int32(id, in[0]);

		for(auto it = m->timers.begin(); it != m->timers.end(); ++it)
		{
			if(it->id == id)
			{
				m->free_timer(*it);
				m->timers.erase(it);
				break;
			}
		}

		return value();
	}

	value engine::impl::n_observing(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc > 0 && !in.cx.to_bool(in[0]))
		{
			m->observing = false;
			return value();
		}

		m->observing = true;
		if(!m->observers_dirty)
		{
			m->observers_dirty = true;
			if(m->h) m->h->animation_frames_requested();
		}

		return value();
	}

	value engine::impl::n_raf(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 1 || !in.cx.is_function(in[0])) return in.cx.int32(0);

		int id = in.argc > 1 && in.cx.to_bool(in[1]) ? m->next_own_raf_id-- : m->next_raf_id++;
		m->rafs.emplace_back(id, global(in.cx, in[0]));
		return in.cx.int32(id);
	}

	// a frame is coming: animation frame callbacks, observations or playing media wait for it
	value engine::impl::n_frames_pending(const args& in)
	{
		impl* m = self(in.cx);
		return in.cx.boolean(!m->rafs.empty() || m->observers_dirty || (!m->media.empty() && m->media_animating()));
	}

	value engine::impl::n_loads_frames(const args& in)
	{
		return in.cx.boolean(self(in.cx)->h->loads_frames());
	}

	// [PCI vendor id, device id] of the GPU WebGL uses, for WebGPU's adapter info; null without one
	value engine::impl::n_gpu_adapter(const args& in)
	{
		unsigned vendor = 0;
		unsigned device = 0;
		if(!webgl::adapter_ids(vendor, device)) return in.cx.null();

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.num(vendor));
		in.cx.set_index(arr, 1, in.cx.num(device));
		return arr;
	}

	value engine::impl::n_cancel_raf(const args& in)
	{
		impl* m = self(in.cx);
		int32_t id = 0;
		if(in.argc > 0) in.cx.to_int32(id, in[0]);

		for(auto it = m->rafs.begin(); it != m->rafs.end(); ++it)
		{
			if(it->first == id)
			{
				m->rafs.erase(it);
				return value();
			}
		}

		if(!m->running_rafs) return value();

		for(auto& f : *m->running_rafs)
		{
			if(f.first == id)
			{
				f.second.reset();
				break;
			}
		}

		return value();
	}

	value engine::impl::n_gc(const args& in)
	{
		jsb::collect_garbage(in.cx);
		return value();
	}

	value engine::impl::n_undetectable(const args& in)
	{
		return in.cx.undetectable(in.argc > 0 ? in[0] : value());
	}

	value engine::impl::n_memory(const args& in)
	{
		return in.cx.num((double) jsb::heap_used(in.cx));
	}
} // namespace yurba::html::js
