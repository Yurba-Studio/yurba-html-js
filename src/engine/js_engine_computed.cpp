#include "js_engine_impl.h"

namespace yurba::html::js
{
	std::string engine::impl::color_string(const web_color& c)
	{
		char buf[64];
		if(c.alpha == 255)
			snprintf(buf, sizeof(buf), "rgb(%d, %d, %d)", c.red, c.green, c.blue);
		else if(c.alpha == 0)
			return "rgba(0, 0, 0, 0)";
		else
		{
			// as few decimals as give the same byte
			double alpha = std::round(c.alpha / 255.0 * 100) / 100;
			if(std::lround(alpha * 255) != c.alpha) alpha = std::round(c.alpha / 255.0 * 1000) / 1000;
			snprintf(buf, sizeof(buf), "rgba(%d, %d, %d, %g)", c.red, c.green, c.blue, alpha);
		}
		return buf;
	}

	std::string engine::impl::px_string(float v)
	{
		char buf[32];
		snprintf(buf, sizeof(buf), "%gpx", v);
		return buf;
	}

	std::string engine::impl::number_text(double v, const char* unit)
	{
		char buf[48];
		snprintf(buf, sizeof(buf), "%g%s", v, unit);
		return buf;
	}

	// A length as computed, in px with the font of the element it was declared on. Empty for a keyword and for
	// math the engine can't fold to calc(<percentage> + <length>).
	std::string engine::impl::length_text(css_length l, const html_tag* tag, html::document* doc)
	{
		if(l.is_predefined() || l.is_calc_size()) return "";
		if(l.units() == css_units_percentage) return number_text(l.val(), "%");
		if(l.units() == css_units_none) return number_text(l.val());
		if(l.units() != css_units_px) doc->cvt_units(l, tag->css().get_font_metrics(), 0_px);
		if(!l.calc()) return l.units() == css_units_px ? px_string(l.val()) : "";

		float size = 0;
		float px = 0;
		float percent = 0;
		if(!l.calc()->linear(1, size, px, percent) || size != 0) return "";

		if(!l.calc()->has_percentage()) return px_string(px);
		if(px == 0) return number_text(percent, "%");
		return "calc(" + number_text(percent, "%") + (px < 0 ? " - " : " + ") + px_string(std::fabs(px)) + ")";
	}

	// url() with the address made absolute; one that is only a fragment stays
	std::string engine::impl::url_text(const std::string& address, const std::string& base) const
	{
		const std::string full = address.empty() || address[0] == '#' ? address : resolve_url(base.empty() ? url : base, address);

		std::string out = "url(\"";
		for(char c : full)
		{
			if(c == '"' || c == '\\') out += '\\';
			out += c;
		}

		return out + "\")";
	}

	// An address that the scripts have to write out the way URL does: with a space or a character outside ASCII,
	// an upper-case host, dot segments or a bare origin
	bool engine::impl::url_needs_canonical(const std::string& address)
	{
		for(unsigned char c : address)
		{
			if(c <= ' ' || c >= 0x7f || c == '\\' || c == '"' || c == '<' || c == '>' || c == '`' || c == '{' || c == '}') return true;
		}

		if(address.contains("/./") || address.contains("/../")) return true;

		const size_t scheme = address.find("://");
		if(scheme == std::string::npos) return false;

		const size_t path = address.find_first_of("/?#", scheme + 3);
		for(size_t i = 0; i < std::min(path, address.size()); i++)
		{
			if(address[i] >= 'A' && address[i] <= 'Z') return true;
		}

		return path == std::string::npos || address[path] != '/';
	}

	auto engine::impl::find_declared(const element::ptr& el, string_id id) -> declared_at
	{
		for(element::ptr e = el; e; e = e->parent())
		{
			const html_tag* tag = e->as_html_tag();
			if(!tag) break;

			const property_value& v = tag->cascaded_property(id);
			if(v.is<inherit>()) continue;
			if(v.is<invalid>() || v.is<initial>() || v.is<unset>()) break;

			return {tag, &v};
		}

		return {};
	}

	// Tokens as text with lengths in px, addresses absolute and, for an image, colors as rgb()
	void engine::impl::computed_tokens(std::string& out, const css_token_vector& tokens, const html_tag* tag, const std::string& base,
	                                   bool is_image) const
	{
		bool first = true;
		for(const auto& tok : tokens)
		{
			if(tok.type == WHITESPACE) continue;

			if(!first) out += ' ';
			first = false;

			std::string address;
			if(parse_url(tok, address))
			{
				out += url_text(address, base);
				continue;
			}

			web_color color;
			if(is_image && is_one_of(tok.type, IDENT, HASH, CV_FUNCTION) && parse_color(tok, color, doc->container()))
			{
				// the color spaces with their own function keep it
				const std::string fn = tok.type == CV_FUNCTION ? lowcase(tok.name()) : std::string();
				if(!is_one_of(fn, "oklab", "oklch", "lab", "lch", "color"))
				{
					out += color_string(color.is_current_color ? tag->css().get_color() : color.for_scheme(tag->css().dark_scheme()));
					continue;
				}
			}

			if(tok.type == NUMBER || tok.type == PERCENTAGE)
			{
				std::string text = tok.get_repr();
				out += text.empty() ? number_text(tok.n.number, tok.type == PERCENTAGE ? "%" : "") : text;
			}
			else if(tok.type == DIMENSION)
			{
				css_length l;
				std::string text = l.from_token(tok, f_length) ? length_text(l, tag, doc.get()) : std::string();
				out += text.empty() ? tok.get_repr() : text;
			}
			else if(tok.type == CV_FUNCTION)
			{
				const std::string name = lowcase(tok.name());
				if(is_one_of(name, "calc", "min", "max", "clamp"))
				{
					css_length l;
					std::string text = l.from_token(tok, f_length_percentage) ? length_text(l, tag, doc.get()) : std::string();
					if(!text.empty())
					{
						out += text;
						continue;
					}
				}

				out += tok.name() + "(";
				// a string names an image there, but not in type()
				if(is_one_of(name, "image-set", "-webkit-image-set"))
				{
					css_token_vector args = tok.value;
					for(auto& arg : args)
					{
						if(arg.type == STRING) arg = css_token(URL, arg.str());
					}
					computed_tokens(out, args, tag, base, is_image);
				}
				else
					computed_tokens(out, tok.value, tag, base, is_image);
				out += ")";
			}
			else if(tok.type == SQUARE_BLOCK || tok.type == ROUND_BLOCK)
			{
				out += tok.type == SQUARE_BLOCK ? "[" : "(";
				computed_tokens(out, tok.value, tag, base, is_image);
				out += tok.type == SQUARE_BLOCK ? "]" : ")";
			}
			else
				out += tok.get_repr();
		}
	}

	std::string engine::impl::image_text(const image& img, const html_tag* tag, const std::string& base, bool& raw) const
	{
		if(img.source)
		{
			raw = true;
			std::string out;
			computed_tokens(out, normalize(*img.source, f_componentize | f_remove_whitespace), tag, base, true);
			return out;
		}

		if(img.type != image::type_url) return "none";

		std::string out = url_text(img.url, base);
		if(url_needs_canonical(out.substr(5, out.size() - 7))) raw = true;

		return out;
	}

	// The longhands of background and mask: a value for each image, whatever the length of the property's own list.
	// False for a property that is not one of them.
	bool engine::impl::layered_computed(const element::ptr& el, const std::string& prop, std::string& out) const
	{
		const bool mask = prop[0] == 'm';
		const std::string part = prop.substr(mask ? 5 : 11);
		const auto images = find_declared(el, mask ? _mask_image_ : _background_image_);
		const bool listed = images.value && images.value->is<std::vector<image>>();
		const size_t count = listed ? images.value->get<std::vector<image>>().size() : 1;

		// one entry per image, as Chrome: a longer list is cut, a shorter one repeated (WPT's parsing tests expect the
		// list as declared; Chrome fails those too)
		auto each = [&](const auto& one)
		{
			out.clear();
			for(size_t i = 0; i < count; i++)
				out += (i ? ", " : "") + one(i);
			return true;
		};

		// one(tag, value of the layer), or the initial text if nothing is declared
		auto list = [&]<class T>(string_id id, std::type_identity<std::vector<T>>, const std::string& initial, const auto& one)
		{
			const auto at = find_declared(el, id);
			if(!at.value || !at.value->is<std::vector<T>>() || at.value->get<std::vector<T>>().empty())
				return each([&](size_t) { return initial; });

			const auto& values = at.value->get<std::vector<T>>();
			return each([&](size_t i) { return one(at.tag, values[i % values.size()]); });
		};

		auto keywords = [&](string_id id, const std::string& initial, const auto& text)
		{
			return list(id, std::type_identity<int_vector>(), initial, [&](const html_tag*, int v) { return std::string(text(v)); });
		};

		auto length = [&](const html_tag* tag, const css_length& l)
		{
			return l.units() == css_units_none && !l.is_predefined() && l.val() == 0 ? std::string("0px") : length_text(l, tag, doc.get());
		};

		if(part == "image")
		{
			if(!listed)
			{
				out = "none";
				return true;
			}

			const auto base = find_declared(el, mask ? _mask_image_baseurl_ : _background_image_baseurl_);
			std::string where = base.value && base.value->is<std::string>() ? base.value->get<std::string>() : std::string();

			bool raw = false;
			each([&](size_t i) { return image_text(images.value->get<std::vector<image>>()[i], images.tag, where, raw); });

			if(raw) out.insert(out.begin(), raw_text);
			return true;
		}

		if(part == "repeat")
			return keywords(mask ? _mask_repeat_ : _background_repeat_, "repeat",
			                [](int v)
			                {
								const int x = (v >> 4) & 0xF;
								const int y = (v >> 8) & 0xF;

								if(!x || !y) return std::string(background_repeat_strings[v & background_repeat_drawn]);
								std::string text(background_repeat_pair_strings[x - 1]);
								return x == y ? text : text + " " + std::string(background_repeat_pair_strings[y - 1]);
							});

		auto box = [](int v)
		{
			return mask_box_strings[v];
		};

		if(part == "clip") return keywords(mask ? _mask_clip_ : _background_clip_, "border-box", box);
		if(part == "origin") return keywords(mask ? _mask_origin_ : _background_origin_, mask ? "border-box" : "padding-box", box);
		if(part == "attachment" && !mask)
			return keywords(_background_attachment_, "scroll", [](int v) { return background_attachment_strings[v]; });
		if(part == "blend-mode" && !mask)
			return keywords(_background_blend_mode_, "normal", [](int v) { return mix_blend_mode_strings[v]; });
		if(part == "mode" && mask) return keywords(_mask_mode_, "match-source", [](int v) { return mask_mode_strings[v]; });
		if(part == "composite" && mask)
			return keywords(_mask_composite_, "add",
			                [](int v) { return v >> 4 ? mask_composite_legacy_strings[(v >> 4) - 1] : mask_composite_strings[v]; });

		if(part == "position-x" || part == "position-y" || part == "position")
		{
			auto axis = [&](bool x)
			{
				return list(x ? (mask ? _mask_position_x_ : _background_position_x_) : (mask ? _mask_position_y_ : _background_position_y_),
				            std::type_identity<length_vector>(), "0%", length);
			};
			if(part == "position-y") return axis(false);
			axis(true);
			if(part == "position-x") return true;
			// a calc() holds no comma here
			const std::string xs = out;
			axis(false);
			const std::string ys = out;

			out.clear();
			size_t a = 0;
			size_t b = 0;

			for(size_t i = 0; i < count; i++)
			{
				const size_t ea = std::min(xs.find(", ", a), xs.size());
				const size_t eb = std::min(ys.find(", ", b), ys.size());

				out += (i ? ", " : "") + xs.substr(a, ea - a) + " " + ys.substr(b, eb - b);

				a = std::min(ea + 2, xs.size());
				b = std::min(eb + 2, ys.size());
			}

			return true;
		}

		if(part == "size")
			return list(mask ? _mask_size_ : _background_size_, std::type_identity<size_vector>(), "auto",
			            [&](const html_tag* tag, const css_size& s) -> std::string
			            {
							if(s.width.is_predefined() && s.width.predef() != background_size_auto)
								return s.width.predef() == background_size_cover ? "cover" : "contain";

							auto side = [&](const css_length& l)
							{
								return l.is_predefined() ? std::string("auto") : length(tag, l);
							};

							const std::string w = side(s.width);
							const std::string h = side(s.height);
							return w == "auto" && h == "auto" ? w : w + " " + h;
						});

		return false;
	}

	// The longhands of transition and animation as they were declared: each list keeps its own length. Empty for a
	// property that is not one of them.
	std::string engine::impl::timing_computed(const element::ptr& el, const std::string& prop)
	{
		static const struct
		{
				const char* name;
				string_id id;
				const char* initial;
		} parts[] = {
			{"transition-property", _transition_property_, "all"},
			{"transition-duration", _transition_duration_, "0s"},
			{"transition-timing-function", _transition_timing_function_, "ease"},
			{"transition-delay", _transition_delay_, "0s"},
			{"transition-behavior", _transition_behavior_, "normal"},
			{"animation-name", _animation_name_, "none"},
			{"animation-duration", _animation_duration_, "0s"},
			{"animation-timing-function", _animation_timing_function_, "ease"},
			{"animation-delay", _animation_delay_, "0s"},
			{"animation-iteration-count", _animation_iteration_count_, "1"},
			{"animation-direction", _animation_direction_, "normal"},
			{"animation-fill-mode", _animation_fill_mode_, "none"},
			{"animation-play-state", _animation_play_state_, "running"},
			{"animation-composition", _animation_composition_, "replace"},
		};

		for(const auto& p : parts)
		{
			if(prop != p.name) continue;

			const auto at = find_declared(el, p.id);
			if(!at.value || !at.value->is<css_token_vector>()) return p.initial;

			std::string out;
			bool raw = false;

			for(const auto& tok : at.value->get<css_token_vector>())
			{
				if(tok.type == WHITESPACE) continue;
				if(tok.ch == ',')
				{
					out += ", ";
					continue;
				}

				const std::string word = tok.ident();
				const bool time = tok.type == DIMENSION && is_one_of(lowcase(tok.unit()), "s", "ms");

				if(word == "initial" || (word == "auto" && p.id == _animation_duration_)) out += p.initial;
				// a name keeps its case and may need escapes
				else if(!word.empty() && (p.id != _animation_name_ || word == "none") && !word.starts_with("step-"))
					out += word;
				else if(time)
					out += number_text(lowcase(tok.unit()) == "s" ? (double) tok.n.number : tok.n.number / 1000.0, "s");
				else
				{
					raw = true;
					out += tok.get_repr(true);
				}
			}

			return raw ? raw_text + out : out;
		}

		return "";
	}

	// From the element's own cascade, or the parent it inherits from in words. Empty for what isn't covered: the
	// scripts take the parent's value of an inherited property, then the initial one.
	std::string engine::impl::cascaded_computed(const element::ptr& el, const std::string& prop) const
	{
		// resolved from the box or encoded differently
		static const char* skip[] = {"aspect-ratio",
		                             "transform-origin",
		                             "perspective-origin",
		                             "contain-intrinsic-size",
		                             "contain-intrinsic-width",
		                             "contain-intrinsic-height",
		                             "row-gap",
		                             "column-gap",
		                             "gap",
		                             "text-emphasis-position",
		                             "font-variant",
		                             "clip"};
		for(const char* s : skip)
		{
			if(prop == s) return "";
		}

		// the engine keeps these two families under their names without the prefix
		const bool prefixed = prop.starts_with("-webkit-text-stroke") || prop == "-webkit-text-fill-color";
		const string_id id = _id(prefixed ? prop.substr(8) : prop);

		// kept as tokens; all but list-style-type are not inherited
		static const std::set<string_id> as_tokens = {
			_grid_template_columns_, _grid_template_rows_,  _grid_template_areas_, _grid_auto_columns_,
			_grid_auto_rows_,        _grid_row_start_,      _grid_row_end_,        _grid_column_start_,
			_grid_column_end_,       _list_style_type_,     _border_image_source_, _border_image_slice_,
			_border_image_width_,    _border_image_outset_, _border_image_repeat_, _clip_path_,
			_offset_path_,           _offset_position_,     _offset_rotate_,       _offset_anchor_};

		const bool tokens = as_tokens.contains(id);

		for(element::ptr e = el; e; e = e->parent())
		{
			const html_tag* tag = e->as_html_tag();
			if(!tag) return "";

			const property_value& v = tag->cascaded_property(id);

			if((v.is<initial>() || v.is<unset>()) &&
			   (prop == "column-rule-color" || prop == "outline-color" || prop == "text-decoration-color" ||
			    prop == "text-emphasis-color" || prop == "-webkit-text-stroke-color"))
				return color_string(tag->css().get_color());

			// inherited colors resolve with the color-scheme of the ancestor they come from
			if(v.is<inherit>()) continue;
			if(v.is<initial>()) return initial_text;
			// not the declared text: what was declared was not valid
			if(v.is<invalid>() || v.is<unset>()) return tokens && id != _list_style_type_ ? initial_text : "";

			if(v.is<css_length>())
			{
				const css_length& l = v.get<css_length>();
				// a unitless 0 that is a length
				if(is_one_of(id, _offset_distance_, _column_width_) && l.units() == css_units_none && !l.is_predefined()) return "0px";
				return length_text(l, tag, doc.get());
			}

			if(v.is<length_vector>())
			{
				std::string out;
				for(const auto& l : v.get<length_vector>())
				{
					std::string s =
						l.units() == css_units_none && !l.is_predefined() && l.val() == 0 ? "0px" : length_text(l, tag, doc.get());
					if(s.empty()) return "";
					out += (out.empty() ? "" : " ") + s;
				}
				return out;
			}

			if(v.is<float>()) return number_text(v.get<float>());

			if(v.is<web_color>())
			{
				web_color c = v.get<web_color>();
				return color_string(c.is_current_color ? tag->css().get_color() : c.for_scheme(tag->css().dark_scheme()));
			}

			if(v.is<int>())
			{
				const int value = v.get<int>();
				if(id == _grid_auto_flow_)
				{
					const bool column = value & grid_auto_flow_column;
					const bool dense = value & grid_auto_flow_dense;

					return column ? (dense ? "column dense" : "column") : dense ? "dense" : "row";
				}

				const css_values* words = style::keywords(id);
				if(!words) return "";

				std::string word(words->value_by_index(value & ~content_position_safe));
				if(id == _container_type_)
				{
					const property_value& scroll = tag->cascaded_property(_container_scroll_state_);
					if(scroll.is<int>() && scroll.get<int>()) return word == "normal" ? "scroll-state" : word + " scroll-state";
				}

				return value & content_position_safe ? "safe " + word : word;
			}

			if(id == _container_name_ && v.is<string_vector>())
			{
				std::string out;
				for(const auto& name : v.get<string_vector>())
					out += (out.empty() ? "" : " ") + name;
				return out.empty() ? "none" : out;
			}

			if(id == _list_style_type_ && v.is<std::string>())
			{
				std::string out = "\"";
				for(char c : v.get<std::string>())
				{
					if(c == '"' || c == '\\') out += '\\';
					out += c;
				}
				return out + "\"";
			}

			if(id == _list_style_image_ && v.is<std::string>())
			{
				if(v.get<std::string>().empty()) return "none";

				const property_value& base = tag->cascaded_property(_list_style_image_baseurl_);
				std::string out = url_text(v.get<std::string>(), base.is<std::string>() ? base.get<std::string>() : std::string());
				return url_needs_canonical(out.substr(5, out.size() - 7)) ? raw_text + out : out;
			}

			if(v.is<css_token_vector>() && tokens)
			{
				const bool source = id == _border_image_source_;
				const property_value& base = tag->cascaded_property(_border_image_baseurl_);

				std::string out(1, raw_text);
				computed_tokens(out, v.get<css_token_vector>(), tag,
				                source && base.is<std::string>() ? base.get<std::string>() : std::string(), source);

				return out;
			}

			return "";
		}

		return "";
	}

	// text-decoration and its longhands as declared on the element: the engine's own values hold the parents' lines too
	std::string engine::impl::decoration_computed(const element::ptr& el, const std::string& prop) const
	{
		const auto line_at = find_declared(el, _text_decoration_line_);
		const auto style_at = find_declared(el, _text_decoration_style_);
		const auto thick_at = find_declared(el, _text_decoration_thickness_);
		const auto color_at = find_declared(el, _text_decoration_color_);

		const int line = line_at.value && line_at.value->is<int>() ? line_at.value->get<int>() : 0;
		const int style = style_at.value && style_at.value->is<int>() ? style_at.value->get<int>() : 0;

		std::string lines;
		if(line & text_decoration_line_underline) lines += "underline";
		if(line & text_decoration_line_overline) lines += std::string(lines.empty() ? "" : " ") + "overline";
		if(line & text_decoration_line_line_through) lines += std::string(lines.empty() ? "" : " ") + "line-through";
		if(line & text_decoration_line_blink) lines += std::string(lines.empty() ? "" : " ") + "blink";

		if(prop == "text-decoration-line") return lines.empty() ? "none" : lines;

		std::string words(style_text_decoration_style_strings[style >= 0 && style < 5 ? style : 0]);
		if(prop == "text-decoration-style") return words;

		std::string thickness = "auto";
		if(thick_at.value && thick_at.value->is<css_length>())
		{
			const css_length& l = thick_at.value->get<css_length>();
			if(l.is_predefined())
				thickness = l.predef() == text_decoration_thickness_from_font ? "from-font" : "auto";
			else if(std::string text = length_text(l, thick_at.tag, doc.get()); !text.empty())
				thickness = l.units() == css_units_none ? "0px" : text;
		}
		if(prop == "text-decoration-thickness") return thickness;

		const bool has_color = color_at.value && color_at.value->is<web_color>();
		const web_color c = has_color ? color_at.value->get<web_color>() : web_color::current_color;

		std::string color = color_string(!has_color           ? el->css().get_color()
		                                 : c.is_current_color ? color_at.tag->css().get_color()
		                                                      : c.for_scheme(color_at.tag->css().dark_scheme()));
		if(prop == "text-decoration-color") return color;

		// only what differs from the initial value
		std::string out = lines;
		auto add = [&](const std::string& text)
		{
			out += (out.empty() ? "" : " ") + text;
		};

		if(thickness != "auto") add(thickness);
		if(words != "solid") add(words);
		if(!c.is_current_color) add(color);

		return out.empty() ? "none" : out;
	}

	bool engine::impl::compat2_computed(const css_properties& css, const std::string& prop, std::string& out)
	{
		const css_extra& x = css.extra();

		auto kw = [&](const auto& strings, int i)
		{
			out = i >= 0 && i < (int) strings.size() ? std::string(strings[i]) : std::string();
			return true;
		};

		auto length = [](const css_length& l, const char* predef) -> std::string
		{
			if(l.is_predefined()) return predef;

			if(l.units() == css_units_percentage)
			{
				char buf[32];
				snprintf(buf, sizeof(buf), "%g%%", l.val());
				return buf;
			}
			return px_string((float) l.val());
		};

		auto color = [&](const web_color& c)
		{
			return c.is_current_color ? color_string(css.get_color()) : color_string(c);
		};

		if(prop == "filter" || prop == "backdrop-filter")
		{
			// as Chrome: amounts as numbers, lengths in px, drop-shadow's color first
			const bool backdrop = prop[0] == 'b';
			const css_filter& filter = backdrop ? css.get_backdrop_filter() : css.get_filter();
			const auto& tokens = css.get_filter_tokens(backdrop);

			if(filter.empty())
			{
				// none, or a list with url()s, which aren't parsed: url("#f") as Chrome
				out.clear();
				for(const auto& tok : tokens)
				{
					if(tok.type == WHITESPACE) continue;
					if(!out.empty()) out += ' ';

					std::string ref;
					bool is_url = tok.type == URL;
					if(is_url)
						ref = tok.str();
					else if(tok.type == CV_FUNCTION && lowcase(tok.name()) == "url")
					{
						is_url = true;
						for(const auto& arg : tok.value)
						{
							if(arg.type == STRING) ref = arg.str();
						}
					}

					out += is_url ? "url(\"" + ref + "\")" : tok.get_repr();
				}

				if(out.empty()) out = "none";
				return true;
			}

			static const char* const names[] = {"blur",   "brightness", "contrast", "grayscale", "hue-rotate",
			                                    "invert", "opacity",    "saturate", "sepia",     "drop-shadow"};

			out.clear();
			for(const auto& fn : filter)
			{
				if(!out.empty()) out += ' ';
				out += names[fn.kind];
				out += '(';

				char buf[32];
				if(fn.kind == css_filter_function::k_blur)
					out += px_string((float) fn.blur.val());
				else if(fn.kind == css_filter_function::k_drop_shadow)
				{
					out += color(fn.color) + " " + px_string((float) fn.x.val()) + " " + px_string((float) fn.y.val()) + " " +
					       px_string((float) fn.blur.val());
				}
				else
				{
					snprintf(buf, sizeof(buf), fn.kind == css_filter_function::k_hue_rotate ? "%gdeg" : "%g", fn.amount);
					out += buf;
				}
				out += ')';
			}

			return true;
		}

		if(prop == "outline-style")
		{
			out = css.get_outline_style() == outline_style_auto ? std::string("auto")
			                                                    : std::string(border_style_strings[css.get_outline_style()]);
			return true;
		}

		if(prop == "white-space")
		{
			const int c = css.get_ws_collapse();
			const int m = css.get_text_wrap_mode();

			if(c == ws_collapse_collapse && m == 0)
				out = "normal";
			else if(c == ws_collapse_preserve && m == 1)
				out = "pre";
			else if(c == ws_collapse_preserve && m == 0)
				out = "pre-wrap";
			else if(c == ws_collapse_preserve_breaks && m == 0)
				out = "pre-line";
			else if(c == ws_collapse_collapse && m == 1)
				out = "nowrap";
			else if(c == ws_collapse_break_spaces && m == 0)
				out = "break-spaces";
			else
				out = std::string(white_space_collapse_strings[c]) + " " + std::string(text_wrap_mode_strings[m]);
			return true;
		}

		if(prop == "white-space-collapse") return kw(white_space_collapse_strings, css.get_ws_collapse());
		if(prop == "text-wrap-mode") return kw(text_wrap_mode_strings, css.get_text_wrap_mode());

		if(prop == "text-wrap-style" || prop == "text-wrap")
		{
			const int w = css.get_text_wrap();
			std::string style = w == text_wrap_balance  ? "balance"
			                    : w == text_wrap_pretty ? "pretty"
			                    : w == text_wrap_stable ? "stable"
			                                            : "auto";

			if(prop == "text-wrap-style")
				out = style;
			else
			{
				std::string mode = css.get_text_wrap_mode() == 1 ? "nowrap" : "wrap";
				out = style == "auto" ? mode : mode == "wrap" ? style : mode + " " + style;
			}
			return true;
		}

		if(prop == "vertical-align")
		{
			// a keyword from a style sheet used to fall through to the cascaded text and come out as baseline
			if(css.get_vertical_align() != va_length) return kw(vertical_align_strings, css.get_vertical_align());
			out = length(css.get_va_shift(), "baseline");
			return true;
		}

		if(prop == "resize") return kw(resize_strings, x.resize);
		if(prop == "scroll-behavior") return kw(scroll_behavior_strings, x.scroll_behavior);
		if(prop == "isolation") return kw(isolation_strings, x.isolation);

		if(prop == "will-change")
		{
			auto colon = x.will_change_text.find(':');
			out = colon == std::string::npos ? x.will_change_text : x.will_change_text.substr(colon + 1);
			return true;
		}

		if(prop == "backface-visibility") return kw(backface_visibility_strings, x.backface_visibility);
		if(prop == "transform-style") return kw(transform_style_strings, x.transform_style);

		if(prop == "perspective")
		{
			out = length(x.perspective, "none");
			return true;
		}

		if(prop == "transform-box") return kw(transform_box_strings, x.transform_box);
		if(prop == "overscroll-behavior-x" || prop == "overscroll-behavior-inline") return kw(overscroll_behavior_strings, x.overscroll_x);
		if(prop == "overscroll-behavior-y" || prop == "overscroll-behavior-block") return kw(overscroll_behavior_strings, x.overscroll_y);

		if(prop == "overscroll-behavior")
		{
			out = std::string(overscroll_behavior_strings[x.overscroll_x]);
			if(x.overscroll_y != x.overscroll_x) out += " " + std::string(overscroll_behavior_strings[x.overscroll_y]);
			return true;
		}

		if(prop == "unicode-bidi") return kw(unicode_bidi_strings, x.unicode_bidi);

		static const char* sides[] = {"top", "right", "bottom", "left"};
		for(int i = 0; i < 4; i++)
		{
			if(prop == std::string("scroll-margin-") + sides[i])
			{
				out = length(x.scroll_margin[i], "0px");
				return true;
			}
			if(prop == std::string("scroll-padding-") + sides[i])
			{
				out = length(x.scroll_padding[i], "auto");
				return true;
			}
		}

		if(prop == "scroll-snap-stop") return kw(scroll_snap_stop_strings, x.scroll_snap_stop);
		if(prop == "scroll-snap-type")
		{
			const int type = css.get_scroll_snap_type();
			const bool both = (type & scroll_snap_x) && (type & scroll_snap_y);
			out = both ? "both" : type & scroll_snap_x ? "x" : type & scroll_snap_y ? "y" : "none";
			if(type & scroll_snap_mandatory) out += " mandatory";
			return true;
		}

		if(prop == "scroll-snap-align")
		{
			static const char* names[] = {"none", "start", "end", "center"};
			const int block = css.get_scroll_snap_align() & 3;
			const int inl = (css.get_scroll_snap_align() >> 2) & 3;

			out = names[block];
			if(inl != block) out += std::string(" ") + names[inl];
			return true;
		}

		if(prop == "box-decoration-break" || prop == "-webkit-box-decoration-break")
			return kw(box_decoration_break_strings, x.box_decoration_break);
		if(prop == "-webkit-user-drag") return kw(user_drag_strings, x.user_drag);

		if(prop == "touch-action")
		{
			out = x.touch_action;
			return true;
		}

		if(prop == "text-align-last") return kw(text_align_last_strings, x.text_align_last);
		if(prop == "text-underline-offset")
		{
			out = length(x.text_underline_offset, "auto");
			return true;
		}

		if(prop == "text-underline-position")
		{
			const int b = x.text_underline_position;
			out = b == 0   ? "auto"
			      : b == 8 ? "from-font"
			               : std::string(b & 1 ? "under" : "") + (b & 1 && b & 6 ? " " : "") +
			                     (b & 2   ? "left"
			                      : b & 4 ? "right"
			                              : "");
			return true;
		}

		if(prop == "text-decoration-skip-ink") return kw(skip_ink_strings, x.skip_ink);
		if(prop == "text-rendering")
		{
			static const char* names[] = {"auto", "optimizeSpeed", "optimizeLegibility", "geometricPrecision"};
			out = names[std::clamp(x.text_rendering, 0, 3)];
			return true;
		}

		if(prop == "text-size-adjust" || prop == "-webkit-text-size-adjust")
		{
			out = x.text_size_adjust;
			return true;
		}

		if(prop == "-webkit-tap-highlight-color")
		{
			out = color(x.tap_highlight);
			return true;
		}

		if(prop == "-webkit-font-smoothing") return kw(font_smoothing_strings, x.font_smoothing);
		if(prop == "caret-color")
		{
			out = color(x.caret_color);
			return true;
		}

		if(prop == "quotes")
		{
			if(x.quotes == "auto" || x.quotes == "none")
				out = x.quotes;
			else
			{
				out.clear();
				for(size_t pos = 0; pos < x.quotes.size();)
				{
					size_t end = x.quotes.find('\x1f', pos);
					if(end == std::string::npos) end = x.quotes.size();

					if(!out.empty()) out += " ";
					out += "\"" + x.quotes.substr(pos, end - pos) + "\"";
					pos = end + 1;
				}
			}
			return true;
		}

		if(prop == "forced-color-adjust") return kw(forced_color_adjust_strings, x.forced_color_adjust);
		if(prop == "speak") return kw(speak_strings, x.speak);
		if(prop == "interpolate-size") return kw(interpolate_size_strings, x.interpolate_size);

		if(prop == "font-feature-settings")
		{
			if(x.font_feature_settings.empty())
				out = "normal";
			else
			{
				out.clear();
				for(size_t pos = 0; pos < x.font_feature_settings.size();)
				{
					size_t end = x.font_feature_settings.find(',', pos);
					if(end == std::string::npos) end = x.font_feature_settings.size();

					std::string item = x.font_feature_settings.substr(pos, end - pos);
					if(!out.empty()) out += ", ";
					out += "\"" + item.substr(0, 4) + "\"";
					if(item.size() > 5 && item.substr(5) != "1") out += " " + item.substr(5);
					pos = end + 1;
				}
			}
			return true;
		}

		auto bits = [&](int value, const char* const* names, int count, const char* none)
		{
			if(value == 0) return std::string(none);

			std::string s;
			for(int i = 0; i < count; i++)
			{
				if(value & (1 << i)) s += std::string(s.empty() ? "" : " ") + names[i];
			}
			return s;
		};

		if(prop == "font-variant-ligatures")
		{
			static const char* names[] = {"common-ligatures",
			                              "no-common-ligatures",
			                              "discretionary-ligatures",
			                              "no-discretionary-ligatures",
			                              "historical-ligatures",
			                              "no-historical-ligatures",
			                              "contextual",
			                              "no-contextual"};
			out = x.font_variant_ligatures == 256 ? std::string("none") : bits(x.font_variant_ligatures, names, 8, "normal");
			return true;
		}

		if(prop == "font-variant-numeric")
		{
			static const char* names[] = {"lining-nums",        "oldstyle-nums",     "proportional-nums", "tabular-nums",
			                              "diagonal-fractions", "stacked-fractions", "ordinal",           "slashed-zero"};
			out = bits(x.font_variant_numeric, names, 8, "normal");
			return true;
		}

		if(prop == "font-variant-east-asian")
		{
			static const char* variants[] = {"", "jis78", "jis83", "jis90", "jis04", "simplified", "traditional"};
			const int v = x.font_variant_east_asian;

			out.clear();
			if(v & 7) out = variants[v & 7];
			if(v & 8) out += std::string(out.empty() ? "" : " ") + "full-width";
			if(v & 16) out += std::string(out.empty() ? "" : " ") + "proportional-width";
			if(v & 32) out += std::string(out.empty() ? "" : " ") + "ruby";

			if(out.empty()) out = "normal";
			return true;
		}

		if(prop == "font-variant-caps") return kw(font_variant_caps_strings, x.font_variant_caps);
		if(prop == "font-variant-position") return kw(font_variant_position_strings, x.font_variant_position);
		if(prop == "font-variant-emoji") return kw(font_variant_emoji_strings, x.font_variant_emoji);

		if(prop == "font-variant-alternates")
		{
			out = x.font_variant_alternates;
			return true;
		}

		if(prop == "font-kerning") return kw(font_kerning_strings, x.font_kerning);
		if(prop == "font-optical-sizing") return kw(font_optical_sizing_strings, x.font_optical_sizing);
		if(prop == "font-synthesis-weight") return kw(auto_none_strings, x.font_synthesis_weight);
		if(prop == "font-synthesis-style") return kw(auto_none_strings, x.font_synthesis_style);
		if(prop == "font-synthesis-small-caps") return kw(auto_none_strings, x.font_synthesis_small_caps);

		if(prop == "font-synthesis")
		{
			out.clear();
			if(!x.font_synthesis_weight) out = "weight";
			if(!x.font_synthesis_style) out += std::string(out.empty() ? "" : " ") + "style";
			if(!x.font_synthesis_small_caps) out += std::string(out.empty() ? "" : " ") + "small-caps";
			if(out.empty()) out = "none";
			return true;
		}

		if(prop == "font-stretch")
		{
			char buf[32];
			snprintf(buf, sizeof(buf), "%g%%", x.font_stretch);
			out = buf;
			return true;
		}

		return false;
	}

	std::string engine::impl::compat_computed(const css_properties& css, const std::string& prop)
	{
		if(prop == "word-break") return std::string(word_break_strings[css.get_word_break()]);
		if(prop == "hyphens" || prop == "-webkit-hyphens") return std::string(hyphens_strings[css.get_hyphens()]);
		if(prop == "overflow-wrap" || prop == "word-wrap") return std::string(overflow_wrap_strings[css.get_overflow_wrap()]);
		if(prop == "pointer-events") return std::string(pointer_events_strings[css.get_pointer_events()]);
		if(prop == "user-select") return std::string(user_select_strings[css.get_user_select()]);
		if(prop == "image-rendering") return std::string(image_rendering_strings[css.get_image_rendering()]);
		if(prop == "table-layout") return std::string(table_layout_strings[css.get_table_layout()]);
		if(prop == "writing-mode") return std::string(writing_mode_strings[css.get_writing_mode()]);
		if(prop == "tab-size") return std::to_string(css.get_tab_size());
		if(prop == "word-spacing") return px_string((float) css.get_word_spacing().val());
		if(prop == "outline-style") return std::string(border_style_strings[css.get_outline_style()]);
		// not 0 for outline-style: none, as Chrome
		if(prop == "outline-width") return px_string((float) css.get_outline_width().val());
		if(prop == "outline-offset") return px_string((float) css.get_outline_offset().val());
		if(prop == "column-rule-width") return px_string((float) css.get_column_rule_width().val());
		if(prop == "outline-color")
			return css.get_outline_color().is_current_color ? color_string(css.get_color()) : color_string(css.get_outline_color());
		if(prop == "accent-color") return css.get_accent_color().alpha == 0 ? std::string("auto") : color_string(css.get_accent_color());
		return "";
	}

	// attr(name) as the string it stands for
	static std::string with_attr_values(const std::string& content, const element::ptr& el)
	{
		std::string out;
		size_t from = 0;
		for(;;)
		{
			const size_t at = content.find("attr(", from);
			const size_t end = at == std::string::npos ? at : content.find(')', at);
			if(end == std::string::npos) return out + content.substr(from);

			std::string name = content.substr(at + 5, end - at - 5);
			lcase(trim(name));

			out += content.substr(from, at - from) + '"';
			for(const char* c = el->get_attr(name.c_str(), ""); *c; c++)
			{
				if(is_one_of(*c, '"', '\\')) out += '\\';
				out += *c;
			}
			out += '"';
			from = end + 1;
		}
	}

	// strings get their escapes decoded and are re-quoted, those next to each other become one; the rest stays
	std::string engine::impl::serialize_content(const std::string& src)
	{
		auto put_utf8 = [](std::string& s, uint32_t cp)
		{
			if(cp == 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) cp = 0xFFFD;
			html::append_char(s, cp);
		};

		std::string out;
		size_t string_end = 0;
		size_t i = 0;
		while(i < src.size())
		{
			char q = src[i];
			if(q != '"' && q != '\'')
			{
				out += src[i++];
				continue;
			}
			i++;

			std::string text;
			while(i < src.size() && src[i] != q)
			{
				if(src[i] != '\\')
				{
					text += src[i++];
					continue;
				}

				i++;
				if(i >= src.size()) break;

				if(isxdigit((unsigned char) src[i]))
				{
					uint32_t cp = 0;
					for(int n = 0; n < 6 && i < src.size() && isxdigit((unsigned char) src[i]); n++, i++)
					{
						char c = src[i];
						cp = cp * 16 + (c <= '9' ? c - '0' : (c | 0x20) - 'a' + 10);
					}
					if(i < src.size() && isspace((unsigned char) src[i])) i++;
					put_utf8(text, cp);
				}
				else if(src[i] == '\n')
				{
					i++;
				}
				else
				{
					text += src[i++];
				}
			}

			if(i < src.size()) i++; // the closing quote

			const size_t end = out.find_last_not_of(' ');
			if(string_end > 0 && end + 1 == string_end)
				out.resize(end);
			else
				out += '"';

			for(unsigned char c : text)
			{
				if(c == '"' || c == '\\')
				{
					out += '\\';
					out += (char) c;
				}
				else if(c < 0x20 || c == 0x7F)
				{
					char esc[8];
					snprintf(esc, sizeof(esc), "\\%x ", c);
					out += esc;
				}
				else
					out += (char) c;
			}
			out += '"';
			string_end = out.size();
		}

		return out;
	}

	// "name value" pairs as Chrome gives them: a name alone gets 1 or 0
	std::string engine::impl::counter_computed(const element::ptr& el, const std::string& prop)
	{
		auto tag = el->as_html_tag();
		const auto& decl =
			tag ? tag->get_declared_property(prop == "counter-reset" ? _counter_reset_ : _counter_increment_) : property_value();

		std::vector<std::string> words;
		if(decl.is<string_vector>())
		{
			for(const auto& w : decl.get<string_vector>())
			{
				std::string t = trim(w);
				if(!t.empty()) words.push_back(t);
			}
		}

		std::string out;
		for(size_t i = 0; i < words.size(); i++)
		{
			if(words.size() == 1 && t_strcasecmp(words[0].c_str(), "none") == 0) break;
			if(!out.empty()) out += ' ';
			out += words[i];

			const std::string next = i + 1 < words.size() ? words[i + 1] : std::string();
			const std::string digits = !next.empty() && (next[0] == '-' || next[0] == '+') ? next.substr(1) : next;
			const bool number = !digits.empty() && is_number(digits, false);

			out += ' ';
			out += number ? std::to_string(atoi(words[++i].c_str())) : std::string(prop == "counter-reset" ? "0" : "1");
		}

		return out.empty() ? "none" : out;
	}

	// transform-origin and perspective-origin
	bool engine::impl::origin_computed(impl* m, const element::ptr& el, const std::string& prop, std::string& ret)
	{
		const auto& css = el->css();

		// resolved against the border box if there is one, else as computed (percentages stay)
		css_length x = css_length(50, css_units_percentage);
		css_length y = x;
		css_length z;

		if(prop == "transform-origin")
		{
			// computed style has it only for elements with a transform or animation
			auto tag = el->as_html_tag();
			const property_value& v = tag ? tag->cascaded_property(_transform_origin_) : property_value();

			if(v.is<length_vector>() && v.get<length_vector>().size() >= 2)
			{
				x = v.get<length_vector>()[0];
				y = v.get<length_vector>()[1];
				m->doc->cvt_units(x, css.get_font_metrics(), pixel_t(0));
				m->doc->cvt_units(y, css.get_font_metrics(), pixel_t(0));
				if(v.get<length_vector>().size() > 2)
				{
					z = v.get<length_vector>()[2];
					m->doc->cvt_units(z, css.get_font_metrics(), pixel_t(0));
				}
			}
			else
			{
				x = css.get_transform_origin_x();
				y = css.get_transform_origin_y();
			}
		}
		else if(const auto& po = css.extra().perspective_origin; po.size() == 2)
		{
			x = po[0];
			y = po[1];
		}

		auto ri = render_of(m, el);

		auto one = [&](const css_length& l, pixel_t size) -> std::string
		{
			if(ri) return px_string((float) l.calc_percent(size));
			if(l.is_predefined() || l.calc()) return "";
			if(l.units() != css_units_percentage) return px_string((float) l.val());

			char buf[32];
			snprintf(buf, sizeof(buf), "%g%%", l.val());
			return buf;
		};

		pixel_t w = 0;
		pixel_t hh = 0;
		if(ri)
		{
			position p = ri->get_placement();
			w = p.width + ri->get_paddings().width() + ri->get_borders().width();
			hh = p.height + ri->get_paddings().height() + ri->get_borders().height();
		}

		std::string sx = one(x, w);
		std::string sy = one(y, hh);
		if(sx.empty() || sy.empty()) return false;

		ret = sx + " " + sy;
		if(!z.is_predefined() && !z.calc() && z.val() != 0) ret += " " + px_string((float) z.val());
		return true;
	}

	// margin, padding, border and the offsets
	bool engine::impl::box_computed(impl* m, const element::ptr& el, const std::string& prop, std::string& ret)
	{
		const auto& css = el->css();

		auto length_string = [](const css_length& len, bool auto_ok) -> std::string
		{
			if(len.is_predefined()) return auto_ok ? "auto" : "0px";

			if(len.units() == css_units_percentage)
			{
				char buf[32];
				snprintf(buf, sizeof(buf), "%g%%", len.val());
				return buf;
			}

			float s = 0;
			float px = 0;
			float percent = 0;
			if(len.calc() && len.calc()->linear(1, s, px, percent) && s == 0)
			{
				char buf[64];
				if(px == 0)
					snprintf(buf, sizeof(buf), "%g%%", percent);
				else if(percent == 0 && !len.calc()->has_percentage())
					return px_string(px);
				else
					snprintf(buf, sizeof(buf), "calc(%g%% %c %gpx)", percent, px < 0 ? '-' : '+', std::fabs(px));
				return buf;
			}

			return px_string((float) len.val());
		};

		// sides are stored turned in a vertical flow
		auto side = [&](const std::string& name) -> int
		{
			int s = 3;
			if(name.contains("top"))
				s = 0;
			else if(name.contains("right"))
				s = 1;
			else if(name.contains("bottom"))
				s = 2;

			if(css.turned() > 0) return (s + 3) % 4;
			if(css.turned() < 0) return (s + 1) % 4;
			return s;
		};

		const css_margins& mar = css.get_margins();
		const css_margins& pad = css.get_padding();
		const css_borders& bdr = css.get_borders();
		const css_offsets& off = css.get_offsets();

		auto margin_at = [&](int s) -> const css_length&
		{
			return s == 0 ? mar.top : s == 1 ? mar.right : s == 2 ? mar.bottom : mar.left;
		};

		auto padding_at = [&](int s) -> const css_length&
		{
			return s == 0 ? pad.top : s == 1 ? pad.right : s == 2 ? pad.bottom : pad.left;
		};

		auto offset_at = [&](int s) -> const css_length&
		{
			return s == 0 ? off.top : s == 1 ? off.right : s == 2 ? off.bottom : off.left;
		};

		auto border_at = [&](int s) -> const css_border&
		{
			return s == 0 ? bdr.top : s == 1 ? bdr.right : s == 2 ? bdr.bottom : bdr.left;
		};

		// with a box, the resolved value is the used one
		auto used = [&](bool margin, int s, std::string& out)
		{
			m->ensure_layout();
			auto ri = render_of(m, el);
			if(!ri || css.get_display() == display_none) return false;

			const auto& box = margin ? ri->get_margins() : ri->get_paddings();
			out = px_string((float) (s == 0 ? box.top : s == 1 ? box.right : s == 2 ? box.bottom : box.left));
			return true;
		};

		if(prop.starts_with("margin-"))
		{
			const css_length& len = margin_at(side(prop));
			if(!(len.is_predefined() || len.has_percentage()) || !used(true, side(prop), ret)) ret = length_string(len, true);
		}
		else if(prop.starts_with("padding-"))
		{
			const css_length& len = padding_at(side(prop));
			if(!len.has_percentage() || !used(false, side(prop), ret)) ret = length_string(len, false);
		}
		else if(prop.starts_with("border-") && prop.contains("-width"))
		{
			const css_border& b = border_at(side(prop));
			ret = b.style == border_style_none || b.style == border_style_hidden ? "0px" : length_string(b.width, false);
		}
		else if(prop.starts_with("border-") && prop.contains("-style"))
		{
			ret = std::string(border_style_strings[border_at(side(prop)).style]);
		}
		else if(prop.starts_with("border-") && prop.contains("-color"))
		{
			const web_color& c = border_at(side(prop)).color;
			ret = c.is_current_color ? color_string(css.get_color()) : color_string(c);
		}
		else if(prop == "top" || prop == "left" || prop == "right" || prop == "bottom")
		{
			ret = length_string(offset_at(side(prop)), true);
		}
		else if(prop.starts_with("border-") && prop != "border-radius" && prop.size() > 7 && prop.find("-radius") == prop.size() - 7)
		{
			const css_border_radius& r = bdr.radius;
			const bool top = prop.contains("top");
			const bool left = prop.contains("left");

			const css_length& x = top ? (left ? r.top_left_x : r.top_right_x) : (left ? r.bottom_left_x : r.bottom_right_x);
			const css_length& y = top ? (left ? r.top_left_y : r.top_right_y) : (left ? r.bottom_left_y : r.bottom_right_y);

			std::string sx = length_string(x, false);
			std::string sy = length_string(y, false);

			ret = sx == sy ? sx : sx + " " + sy;
		}
		else
			return false; // shorthands: dom.js joins the longhands
		return true;
	}

	static bool is_svg_block(const char* name)
	{
		return strcmp(name, "text") == 0 || _stricmp(name, "foreignObject") == 0;
	}

	// Values of the browser's own rules that the layout has no use for: they are given only to scripts. "" for the
	// value the element has.
	// a checkbox and a slider have colours and borders of the drawn look, and a closed list hides its options
	std::string engine::impl::own_control_computed(const element::ptr& el, const std::string& prop)
	{
		const html_tag& tag = *el->as_html_tag();
		const auto by_author = [&tag](string_id id)
		{
			const property_value& v = tag.cascaded_property(id);
			return v.m_cascade >= 2 * cascade_origin_author * cascade_origin_span && !v.m_revert;
		};

		if(tag.tag() == _textarea_)
		{
			const bool off = prop == "overflow-wrap" && t_strcasecmp(tag.get_attr("wrap", ""), "off") == 0;
			return off && !by_author(_overflow_wrap_) ? "normal" : "";
		}

		if(tag.tag() != _input_) return prop == "display" && !by_author(_display_) ? "block" : "";

		const auto* control = dynamic_cast<const el_control*>(&tag);
		if(!control || tag.css().get_appearance() == appearance_none) return "";

		const bool dark = tag.css().is_dark_scheme();
		const bool back = prop == "background-color" && !by_author(_background_color_);
		const bool ink = prop == "color" && !by_author(_color_);
		if(control->is_range())
		{
			if(ink && control->disabled()) return "rgb(197, 197, 197)";
			if(!back) return "";
			if(control->disabled()) return "rgba(0, 0, 0, 0)";
			return dark ? "rgb(59, 59, 59)" : "rgb(255, 255, 255)";
		}

		if(control->type() == "file") return prop == "appearance" && !by_author(_appearance_) ? "none" : "";
		if(control->type() == "color")
		{
			const bool edge = prop.starts_with("border-") && prop.ends_with("-color") && !by_author(_id(prop));
			if(!control->disabled()) return !edge && !ink ? "" : dark ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)";

			if(ink) return dark ? "rgba(255, 255, 255, 0.3)" : "rgba(16, 16, 16, 0.3)";
			if(back && dark) return "rgba(19, 1, 1, 0.3)";
			return edge && dark ? "rgba(195, 195, 195, 0.3)" : "";
		}

		if(!control->is_checkable()) return "";
		if(back) return "rgba(0, 0, 0, 0)";
		if(prop == "vertical-align") return by_author(_vertical_align_) ? "" : "baseline";
		if(!prop.starts_with("border-") || by_author(_id(prop))) return "";

		for(const char* side : {"top", "right", "bottom", "left"})
		{
			const std::string name = std::string("border-") + side;
			if(prop == name + "-width") return "0px";
			if(prop == name + "-style") return "none";
			if(prop == name + "-color") return color_string(tag.css().get_color());
		}

		return prop.ends_with("-radius") && control->type() == "checkbox" ? "0px" : "";
	}

	static std::string own_rule_computed(const element::ptr& el, const std::string& prop)
	{
		const html_tag* tag = el->as_html_tag();
		if(!tag) return "";

		const auto& css = el->css();
		const string_id name = el->tag();

		if(prop == "display" && tag->cascaded_property(_display_).is<invalid>())
		{
			// annotations are laid out as inline text, and the parentheses for that are shown
			if(name == _ruby_) return "ruby";
			if(name == _rt_ && el->parent_ptr() && el->parent_ptr()->tag() == _ruby_) return "ruby-text";
			if(name == _rp_) return "none";
			if(css.get_display() == display_inline && is_svg_block(el->get_tagName())) return "block";
		}

		if(prop == "white-space" && strcmp(el->get_tagName(), "text") == 0 && tag->cascaded_property(_white_space_collapse_).is<invalid>())
			return "nowrap";

		// hidden without a rule
		if(name == _noscript_ && prop == "display") return "inline";

		// an inert element isn't hit, but not by its style
		if(prop == "pointer-events" && css.get_pointer_events() == pointer_events_none)
		{
			for(const element* at = el.get(); at; at = at->parent_ptr())
			{
				if(at->get_attr("inert")) return "auto";
			}
		}

		if(prop == "unicode-bidi")
		{
			if(!tag->cascaded_property(_unicode_bidi_).is<invalid>()) return "";

			const char* dir = el->get_attr("dir");
			if(name == _bdo_) return "isolate-override";
			if(dir && _stricmp(dir, "auto") == 0 && is_one_of(name, _pre_, _textarea_)) return "plaintext";
			if(dir && !dynamic_cast<const el_svg*>(el.get())) return "isolate";

			static const std::unordered_set<std::string_view> isolated = {
				"address", "article", "aside", "bdi", "blockquote", "caption", "center",    "col",    "colgroup", "dd",
				"dir",     "div",     "dl",    "dt",  "figcaption", "figure",  "footer",    "form",   "h1",       "h2",
				"h3",      "h4",      "h5",    "h6",  "header",     "hgroup",  "hr",        "legend", "li",       "listing",
				"main",    "menu",    "nav",   "ol",  "output",     "p",       "plaintext", "pre",    "search",   "section",
				"summary", "table",   "tbody", "td",  "tfoot",      "th",      "thead",     "tr",     "ul",       "xmp"};
			return isolated.contains(el->get_tagName()) ? "isolate" : "";
		}

		// an image is laid out as an inline block; so is a line break
		if(prop == "display" && css.get_display() == display_inline_block && (el->is_replaced() || name == _br_))
		{
			const property_value& v = tag->cascaded_property(_display_);
			const bool given = v.is<int>() && v.get<int>() == display_inline_block;
			return name == _br_ || !given ? "inline" : "";
		}

		if((prop == "overflow" || prop == "overflow-x" || prop == "overflow-y") &&
		   tag->cascaded_property(prop == "overflow-y" ? _overflow_y_ : _overflow_x_).is<invalid>())
		{
			if(is_one_of(name, _img_, _iframe_, _object_, _embed_, _canvas_, _video_, _select_)) return "clip";
			if(name == _svg_ || _stricmp(el->get_tagName(), "foreignObject") == 0) return "hidden";
		}

		return "";
	}

	value engine::impl::n_computed_style(const args& in)
	{
		NODE_ARG(node, 0);
		impl* m = self(in.cx)->engine_of(node);

		std::string prop = in.argc > 1 ? in.cx.to_string(in[1]) : "";

		// a grid's track lists as declared, not the used ones
		const bool declared = in.argc > 3 && in.cx.to_bool(in[3]);

		if(prop == "overflow-inline" || prop == "overflow-block")
		{
			// the writing mode of the current style
			m->ensure_style(node);
			prop =
				(prop == "overflow-inline") == (node->css().get_writing_mode() == writing_mode_horizontal_tb) ? "overflow-x" : "overflow-y";
		}

		if(node->css().get_writing_mode() == writing_mode_horizontal_tb)
		{
			static const std::pair<const char*, const char*> logical[] = {
				{"inline-size", "width"},         {"block-size", "height"},         {"min-inline-size", "min-width"},
				{"min-block-size", "min-height"}, {"max-inline-size", "max-width"}, {"max-block-size", "max-height"}};
			for(const auto& l : logical)
			{
				if(prop == l.first) prop = l.second;
			}
		}

		// lay out only for box-dependent values
		if(prop.empty() || prop == "width" || prop == "height" || prop == "transform" || prop == "transform-origin" ||
		   prop == "perspective-origin" || prop == "grid-template-columns" || prop == "grid-template-rows")
		{
			m->ensure_layout();
			m->doc->ensure_hidden_style(node);
		}
		else
			m->ensure_style(node);

		if(auto tag = node->as_html_tag()) tag->note_style_read();

		std::string pseudo = in.argc > 2 && in[2].is_string() ? in.cx.to_string(in[2]) : "";
		element::ptr el = node;

		if(pseudo == "before" || pseudo == "after")
		{
			string_id tag = pseudo == "before" ? __tag_before_ : __tag_after_;
			element::ptr found;
			for(const auto& child : node->children())
			{
				if(child->tag() == tag) found = child;
			}

			if(found)
				el = found;
			else if(prop == "content")
				return in.cx.str("none");
			else if(auto owner = node->as_html_tag())
			{
				el = owner->pseudo_style(_id(pseudo), false);
				if(is_one_of(prop, "width", "height") && el->css().get_width().is_predefined()) return in.cx.str("auto");
			}
		}
		else if(pseudo == "file-selector-button")
		{
			const auto tag = node->as_html_tag();
			if(const element::ptr button = tag ? tag->find_file_button() : nullptr) el = button;
		}
		else if(auto tag = pseudo.empty() ? nullptr : node->as_html_tag())
		{
			if(prop == "display" && is_one_of(pseudo, "marker", "backdrop"))
				return in.cx.str(pseudo == "marker" ? "inline-block" : "block");
			if(pseudo == "backdrop" && prop == "position") return in.cx.str("absolute");
			if(prop == "width" || prop == "height") return in.cx.str("auto");

			const element::ptr shown = pseudo == "placeholder" ? tag->find_placeholder() : nullptr;
			el = shown ? shown : tag->pseudo_style(_id(pseudo), false);
		}

		if(prop.size() > 2 && prop[0] == '-' && prop[1] == '-')
		{
			css_token_vector tokens;
			auto tag = el->as_html_tag();
			if(!tag || !tag->get_custom_property(_id(prop), tokens)) return in.cx.str("");
			return in.cx.str(trim(get_repr(tokens)).c_str());
		}

		if(prop == "content")
		{
			auto tag = el->as_html_tag();
			if(el == node) return in.cx.str("normal");

			const auto& content = tag ? tag->get_declared_property(_content_) : property_value();
			if(content.is<std::string>()) return in.cx.str(serialize_content(with_attr_values(content.get<std::string>(), node)).c_str());
			if(content.is<css_token_vector>()) return in.cx.str(trim(get_repr(content.get<css_token_vector>())).c_str());
			return in.cx.str(is_one_of(el->tag(), __tag_before_, __tag_after_) && pseudo != "marker" ? "none" : "normal");
		}

		if(prop == "counter-increment" || prop == "counter-reset") return in.cx.str(counter_computed(el, prop));

		const auto& css = el->css();
		std::string ret;
		auto sv = [](std::string_view s)
		{
			return std::string(s);
		};

		if(const std::string own = own_rule_computed(el, prop); !own.empty() && connected(el)) return in.cx.str(own);
		if(is_one_of(el->tag(), _input_, _textarea_, _option_, _optgroup_))
		{
			if(const std::string own = own_control_computed(el, prop); !own.empty() && connected(el)) return in.cx.str(own);
		}
		if(compat2_computed(css, prop, ret)) return in.cx.str(ret);

		static const char* const size_names[] = {"min-width", "min-height", "max-width", "max-height"};
		for(int i = 0; i < 4; i++)
		{
			const css_length& size = css.calc_size(i + 2);
			if(prop != size_names[i] || !size.is_calc_size()) continue;

			static const char* const bases[] = {"auto", "min-content", "max-content", "fit-content", "stretch"};
			float s = 0;
			float px = 0;
			float percent = 0;
			if(size.size_basis() > 4 || !size.calc()->linear(1, s, px, percent)) break;

			char text[160];
			snprintf(text, sizeof(text), "calc-size(%s, %g%% + %gpx + (%g * size))", bases[size.size_basis()], percent, px, s);
			return in.cx.str(text);
		}

		if(prop == "overlay") return in.cx.str(m->doc->in_top_layer(el.get()) ? "auto" : "none");
		if(prop == "position-visibility")
		{
			const int visibility = css.get_position_visibility();
			if(visibility & position_visibility_anchors_valid) ret = "anchor-valid";
			if(visibility & position_visibility_anchors_visible) ret += ret.empty() ? "anchor-visible" : " anchor-visible";
			if(visibility & position_visibility_no_overflow) ret += ret.empty() ? "no-overflow" : " no-overflow";
			return in.cx.str(ret.empty() ? "always" : ret);
		}

		if(prop == "display")
		{
			ret = !connected(el) ? "" : css.is_flow_root() ? "flow-root" : sv(style_display_strings[css.get_display()]);
			if(ret == "inline-text") ret = "inline";
		}
		else if(prop == "position")
			ret = sv(element_position_strings[css.get_position()]);
		else if(prop == "visibility")
			ret = sv(visibility_strings[css.get_visibility()]);
		else if(prop == "float")
			ret = sv(element_float_strings[css.get_float()]);
		else if(prop == "overflow" || prop == "overflow-x" || prop == "overflow-y")
		{
			// Chrome's user agent sheet has overflow: clip !important on inputs but checkboxes, radios and ranges
			bool input = false;
			if(el->tag() == _input_)
			{
				const char* t = el->get_attr("type", "");
				input = _stricmp(t, "checkbox") != 0 && _stricmp(t, "radio") != 0 && _stricmp(t, "range") != 0;
			}

			std::string x = input || css.overflow_clip_x() || css.overflow_clip_both() ? "clip" : sv(overflow_strings[css.overflow_x()]);
			std::string y = input || css.overflow_clip_y() || css.overflow_clip_both() ? "clip" : sv(overflow_strings[css.overflow_y()]);

			ret = prop == "overflow-x" ? x : prop == "overflow-y" ? y : x == y ? x : x + " " + y;
		}
		else if(prop == "text-align")
			ret = sv(text_align_strings[css.get_text_align_keyword()]);
		else if(prop == "direction")
			ret = sv(direction_strings[css.get_direction()]);
		else if(prop == "white-space")
			ret = sv(white_space_strings[css.get_white_space()]);
		else if(prop == "text-transform")
			ret = sv(text_transform_strings[css.get_text_transform()]);
		else if(prop == "text-shadow")
		{
			// inherited, kept as tokens in the cascade: the engine's parsed list, as Chrome writes it
			for(const auto& sh : css.get_text_shadows())
			{
				if(!ret.empty()) ret += ", ";
				ret += color_string(sh.color) + " " + px_string((float) sh.x.val()) + " " + px_string((float) sh.y.val()) + " " +
				       px_string((float) sh.blur.val());
			}

			if(ret.empty()) ret = "none";
		}
		else if(prop == "box-shadow")
		{
			for(const auto& sh : css.get_box_shadows())
			{
				if(!ret.empty()) ret += ", ";
				ret += color_string(sh.color) + " " + px_string((float) sh.x.val()) + " " + px_string((float) sh.y.val()) + " " +
				       px_string((float) sh.blur.val()) + " " + px_string((float) sh.spread.val());
				if(sh.inset) ret += " inset";
			}

			if(ret.empty()) ret = "none";
		}
		else if(prop == "opacity")
		{
			char buf[32];
			snprintf(buf, sizeof(buf), "%g", css.get_opacity());
			ret = buf;
		}
		else if(prop == "zoom")
		{
			// own zoom only, ancestors' not multiplied in
			char buf[32];
			snprintf(buf, sizeof(buf), "%g", css.get_own_zoom());
			ret = buf;
		}
		else if(prop == "color")
			ret = color_string(css.get_color());
		else if(prop == "text-decoration-line" || prop == "text-decoration" || prop == "text-decoration-style" ||
		        prop == "text-decoration-color" || prop == "text-decoration-thickness")
		{
			ret = m->decoration_computed(el, prop);
		}
		else if(prop == "background-color")
			ret = color_string(css.get_bg().m_color);
		else if(prop == "font-size")
			ret = px_string((float) css.get_font_size());
		else if(prop == "line-height")
		{
			ret = css.line_height().css_value.is_predefined() ? std::string("normal") : px_string((float) css.line_height().computed_value);
		}
		else if(prop == "grid-template-columns" || prop == "grid-template-rows")
		{
			auto grid = declared ? nullptr : std::dynamic_pointer_cast<render_item_grid>(render_of(m, el));
			if(grid) ret = grid->used_tracks(prop == "grid-template-columns");
			if(ret.empty()) ret = m->cascaded_computed(el, prop);
			// subgrid in a grid that is not in another one is none
			if(grid && ret.starts_with("\x01subgrid")) ret = "none";
			if(ret.empty()) return value();
		}
		else if(prop == "order")
			ret = std::to_string(css.get_order());
		else if(prop == "flex-direction")
			ret = sv(flex_direction_strings[css.get_flex_direction()]);
		else if(prop == "flex-wrap")
			ret = sv(flex_wrap_strings[css.get_flex_wrap()]);
		else if(prop == "justify-content")
		{
			ret = sv(flex_justify_content_strings[css.get_flex_justify_content()]);
			// the engine lays a flex box out with flex-start for "normal"; a page sees the initial value
			if(css.get_flex_justify_content() == flex_justify_content_flex_start)
			{
				auto tag = el->as_html_tag();
				const property_value* v = tag ? &tag->cascaded_property(_justify_content_) : nullptr;
				if(v && (v->is<invalid>() || v->is<initial>() || v->is<unset>())) ret = "normal";
			}
			if(css.justify_content_safe()) ret = "safe " + ret;
		}
		else if(prop == "align-items" || prop == "align-self")
		{
			// Keyword in the low byte, flags above it (first/last baseline, safe/unsafe).
			int v = prop == "align-items" ? css.get_flex_align_items() : css.get_flex_align_self();
			int base = v & 0xFF;

			ret = base < (int) flex_align_items_strings.size() ? sv(flex_align_items_strings[base]) : "";
			if(base == flex_align_items_baseline && (v & flex_align_items_last)) ret = "last baseline";

			if(v & flex_align_items_safe)
				ret = "safe " + ret;
			else if(v & flex_align_items_unsafe)
				ret = "unsafe " + ret;
		}
		else if(prop == "flex-grow" || prop == "flex-shrink")
		{
			char buf[32];
			snprintf(buf, sizeof(buf), "%g", prop == "flex-grow" ? css.get_flex_grow() : css.get_flex_shrink());
			ret = buf;
		}
		else if(prop == "flex-basis")
		{
			const css_length& b = css.get_flex_basis();
			if(b.is_predefined())
				ret = "auto";
			else if(b.units() == css_units_percentage)
			{
				char buf[32];
				snprintf(buf, sizeof(buf), "%g%%", b.val());
				ret = buf;
			}
			else
				ret = px_string((float) b.val());
		}
		else if(prop == "transform")
		{
			if(css.get_transform().empty())
				ret = "none";
			else
			{
				float w = 0;
				float hh = 0;
				if(auto ri = render_of(m, el))
				{
					position p = ri->get_placement();
					w = (float) (p.width + ri->get_paddings().width() + ri->get_borders().width());
					hh = (float) (p.height + ri->get_paddings().height() + ri->get_borders().height());
				}
				transform_matrix t = transform_to_matrix(css.get_transform(), pixel_t(w), pixel_t(hh));

				char buf[160];
				snprintf(buf, sizeof(buf), "matrix(%g, %g, %g, %g, %g, %g)", t.a, t.b, t.c, t.d, t.e, t.f);
				ret = buf;
			}
		}
		else if(prop == "transform-origin" || prop == "perspective-origin")
		{
			if(!origin_computed(m, el, prop, ret)) return value();
		}
		else if(prop == "font-family")
			ret = css.get_font_family();
		else if(prop == "font-style")
			ret = css.get_font_style() == font_style_italic ? "italic" : "normal";
		else if(prop == "font-weight")
		{
			const auto& w = css.get_font_weight();
			if(w.is_predefined())
			{
				switch(w.predef())
				{
				case font_weight_bold:
				case font_weight_bolder:
					ret = "700";
					break;
				case font_weight_lighter:
					ret = "100";
					break;
				default:
					ret = "400";
					break;
				}
			}
			else
				ret = std::to_string((int) w.val());
		}
		else if(prop == "letter-spacing")
		{
			const auto& ls = css.get_letter_spacing();
			ret = ls.is_predefined() || ls.val() == 0 ? "normal" : px_string((float) ls.val());
		}
		else if(prop == "z-index")
		{
			ret = css.is_z_index_auto() ? "auto" : std::to_string(css.get_z_index());
		}
		else if(prop == "cursor")
			ret = css.get_cursor().empty() ? "auto" : css.get_cursor();
		else if(prop == "box-sizing")
			ret = css.get_box_sizing() == box_sizing_border_box ? "border-box" : "content-box";
		else if(prop.starts_with("border-image-"))
		{
			ret = m->cascaded_computed(el, prop);
			if(ret.empty()) return value();
		}
		else if(prop == "border-spacing" || prop == "-webkit-border-horizontal-spacing" || prop == "-webkit-border-vertical-spacing")
		{
			// whole pixels, as Chrome keeps them
			const std::string x = px_string((float) (int) (float) css.get_border_spacing_x().val());
			const std::string y = px_string((float) (int) (float) css.get_border_spacing_y().val());
			ret = prop == "border-spacing" ? (x == y ? x : x + " " + y) : prop == "-webkit-border-horizontal-spacing" ? x : y;
		}
		else if(prop == "border-collapse")
			ret = sv(border_collapse_strings[css.get_border_collapse()]);
		// the logical ones (margin-block, padding-inline-start) are put together in 21-cssom.js
		else if(((prop.starts_with("padding") || prop.starts_with("margin")) && !prop.contains("-block") && !prop.contains("-inline") &&
		         prop != "margin-trim") ||
		        prop.starts_with("border") || prop == "top" || prop == "left" || prop == "right" || prop == "bottom")
		{
			if(!box_computed(m, el, prop, ret)) return value();
		}
		else if(prop == "min-width" || prop == "min-height" || prop == "max-width" || prop == "max-height")
		{
			const bool mn = prop[1] == 'i';
			const bool tw = css.turned() != 0; // sizes kept turned
			const bool wd = (prop.contains("width")) != tw;
			const css_length& len =
				mn ? (wd ? css.get_min_width() : css.get_min_height()) : (wd ? css.get_max_width() : css.get_max_height());

			if(len.is_predefined())
			{
				// min-* auto resolves to 0px, but stays auto on a flex or grid item (a display: contents parent
				// passes it on) and with an aspect-ratio; with no box at all it is 0px again (cssom resolved value)
				auto parent = el->parent();
				while(parent && parent->css().get_display() == display_contents)
					parent = parent->parent();

				const int pd = parent ? parent->css().get_display() : display_none;
				bool item =
					is_one_of(pd, display_flex, display_inline_flex, display_grid, display_inline_grid) || css.get_aspect_ratio() > 0;

				for(auto up = el; up && item; up = up->parent())
					if(up->css().get_display() == display_none) item = false;

				const int k = len.predef();
				ret = k == width_min_content     ? "min-content"
				      : k == width_max_content   ? "max-content"
				      : k == width_fit_content   ? "fit-content"
				      : !mn                      ? "none"
				      : k == width_auto && !item ? "0px"
				                                 : "auto";
			}
			else if(len.units() == css_units_percentage)
			{
				char buf[32];
				snprintf(buf, sizeof(buf), "%g%%", len.val());
				ret = buf;
			}
			else
				ret = px_string((float) len.val());
		}
		else if(prop == "text-indent" && css.get_text_indent().val() == 0 && css.get_text_indent().units() != css_units_percentage)
			ret = "0px";
		else if(prop == "word-break" || prop == "overflow-wrap" || prop == "word-wrap" || prop == "pointer-events" || prop == "hyphens" ||
		        prop == "-webkit-hyphens" || prop == "user-select" || prop == "image-rendering" || prop == "table-layout" ||
		        prop == "writing-mode" || prop == "tab-size" || prop == "word-spacing" || prop == "accent-color" ||
		        prop.starts_with("outline-") || prop == "column-rule-width")
		{
			ret = compat_computed(css, prop);
		}
		else if(prop == "width" || prop == "height")
		{
			auto ri = render_of(m, el);
			if(!ri)
			{
				// no box (display: none somewhere above): the value as computed, a percentage stays one
				const css_length& len = prop == "width" ? css.get_width() : css.get_height();

				if(len.is_predefined() || len.is_calc_size()) return in.cx.str("auto");
				if(len.units() == css_units_percentage)
				{
					char buf[32];
					snprintf(buf, sizeof(buf), "%g%%", len.val());
					return in.cx.str(buf);
				}

				return in.cx.str(len.units() == css_units_px ? px_string((float) len.val()).c_str() : "auto");
			}

			if(css.get_display() == display_inline && !el->is_replaced()) return in.cx.str("auto");

			position pos = ri->get_placement();
			float v = (float) (prop == "width" ? pos.width : pos.height);

			// the scrollbars of a fieldset are in a box inside it
			if(el->tag() == _fieldset_) v += (float) (prop == "width" ? ri->scrollbar_v() : ri->scrollbar_h());

			if(css.get_box_sizing() == box_sizing_border_box)
			{
				v += prop == "width" ? (float) (ri->get_paddings().width() + ri->get_borders().width())
				                     : (float) (ri->get_paddings().height() + ri->get_borders().height());
			}
			else if(prop == "height")
				v += (float) ri->legend_room();

			ret = px_string(v);
		}
		else if(prop == "fill" || prop == "stroke" || prop == "stop-color")
		{
			// a colour is given as every other colour is; a gradient or "none" as written
			std::string text = el_svg::paint_value(el, prop.c_str());

			if(text.empty())
				ret = prop == "stroke" ? "none" : "rgb(0, 0, 0)";
			else
			{
				css_token_vector tokens = normalize(text, f_componentize | f_remove_whitespace);
				web_color color;
				if(tokens.size() == 1 && parse_color(tokens[0], color, m->doc->container()))
				{
					ret = color_string(color.is_current_color ? css.get_color() : color.for_scheme(css.is_dark_scheme()));
				}
				else
					ret = text;
			}
		}
		else if(std::string timed;
		        (prop.starts_with("transition-") || prop.starts_with("animation-")) && !(timed = timing_computed(el, prop)).empty())
		{
			ret = timed;
		}
		else if(std::string layered;
		        (prop.starts_with("background-") || prop.starts_with("mask-")) && m->layered_computed(el, prop, layered))
		{
			ret = layered;
		}
		else if(prop == "row-gap" || prop == "column-gap")
		{
			// from the element's own cascade: the engine keeps gaps for flex and grid boxes only. "normal" unless
			// given; a percentage or calc() comes from the declaration as written
			auto tag = el->as_html_tag();
			// while animated the script side has the value (the engine does not animate gaps)
			if(!tag || (tag->animations() && !tag->animations()->empty())) return value();

			const property_value& v = tag->cascaded_property(prop == "row-gap" ? _row_gap_ : _column_gap_);

			if(v.is<invalid>() || v.is<initial>() || v.is<unset>())
				ret = "normal";
			else if(!v.is<css_length>())
				return value();
			else
			{
				css_length l = v.get<css_length>();
				if(l.is_predefined())
					ret = "normal";
				else if(l.has_percentage() || l.units() == css_units_percentage)
					return value();
				else
				{
					// calc() of lengths is one length, not below 0
					if(l.units() != css_units_px) m->doc->cvt_units(l, css.get_font_metrics(), 0_px);
					ret = px_string(std::max(0.0f, l.calc() ? (float) l.calc_percent(0_px) : (float) l.val()));
				}
			}
		}
		else if(prop == "view-timeline-inset")
		{
			// "auto", a length or a percentage per side; one value when both sides are the same
			auto side = [&](const css_length& l) -> std::string
			{
				if(l.is_predefined()) return "auto";
				if(l.units() != css_units_percentage) return px_string((float) l.val());
				char buf[32];
				snprintf(buf, sizeof(buf), "%g%%", l.val());
				return buf;
			};

			std::string start = side(css.get_view_timeline_inset(0));
			std::string end = side(css.get_view_timeline_inset(1));
			ret = start == end ? start : start + " " + end;
		}
		else
		{
			ret = m->cascaded_computed(el, prop);
			if(ret.empty()) return value(); // dom.js uses the declared value
		}

		return in.cx.str(ret);
	}
} // namespace yurba::html::js
