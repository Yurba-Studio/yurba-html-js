#include "js_engine_impl.h"

namespace yurba::html::js
{
	void engine::impl::flush_script_animations()
	{
		if(!script_animated) return;
		script_animated = false;
		doc->flush_script_animations();
	}

	void engine::impl::ensure_layout(bool read, bool boxes_only)
	{
		jsb::finish_late();
		if(depth == 0) hold_styles();

		doc->flush_paint_styles();
		flush_svgs(boxes_only);
		flush_script_animations();

		if(doc->needs_layout()) stat_layouts++;
		doc->ensure_layout();
		if(read) doc->note_layout_read();

		pixel_t adj = doc->take_scroll_anchor_adjustment();

		if(adj != 0_px && h)
		{
			double x = 0;
			double y = 0;
			h->get_scroll(x, y);
			h->scroll_to(x, y + (double) (float) adj);
		}
	}

	void engine::impl::note_box_read(const element::ptr& el)
	{
		for(const element* e = el.get(); e; e = e->parent_ptr())
		{
			if(!e->is_text() && e->css().get_display() == display_none) return;
		}

		for(element* e = el.get(); e; e = e->parent_ptr())
		{
			if(auto tag = e->as_html_tag()) tag->note_style_read();
		}
	}

	std::shared_ptr<render_item> engine::impl::render_of(impl* m, const element::ptr& el)
	{
		m = m->engine_of(el);
		m->ensure_layout();
		if(!m->doc->drawn()) note_box_read(el);
		return el->get_render_item();
	}

	bool engine::impl::transform_of(const element::ptr& el, transform_matrix& out)
	{
		bool found = false;

		// a top-layer element isn't transformed by its ancestors
		const element* stop = nullptr;
		auto doc = el->get_document();
		if(doc && doc->has_top_layer())
		{
			for(element* e = el.get(); e; e = e->parent_ptr())
			{
				if(doc->in_top_layer(e))
				{
					stop = e->parent_ptr();
					break;
				}
			}
		}

		// raw parents, and the tag compared in place: a shared pointer and a lowercased copy of the tag name per
		// ancestor were most of the call, which IntersectionObserver makes per target and frame
		for(element* e = el.get(); e && e != stop; e = e->parent_ptr())
		{
			// the HTML in a foreignObject is laid out in its units: the SVG maps them to its own box
			const char* tag_name = e->is_text() ? nullptr : e->get_tagName();
			if(tag_name && _stricmp(tag_name, "foreignobject") == 0)
			{
				element* svg = e->parent_ptr();
				std::shared_ptr<render_item_svg> svg_ri;
				for(; svg && !svg_ri; svg = svg_ri ? svg : svg->parent_ptr())
					svg_ri = std::dynamic_pointer_cast<render_item_svg>(svg->get_render_item());

				transform_matrix m;
				if(svg_ri && svg_ri->foreign_matrix(e, m))
				{
					out = found ? m * out : m;
					found = true;
					e = svg;
				}
			}

			const auto& transform = e->css().get_transform();
			if(transform.empty() || e->is_text() || e->css().get_display() == display_inline) continue;

			auto ri = e->get_render_item();
			if(!ri) continue;

			position box = ri->border_box_placement();
			double ox = (double) (box.x + e->css().get_transform_origin_x().calc_percent(box.width));
			double oy = (double) (box.y + e->css().get_transform_origin_y().calc_percent(box.height));
			transform_matrix m = transform_matrix::translate(ox, oy) * transform_to_matrix(transform, box.width, box.height) *
			                     transform_matrix::translate(-ox, -oy);

			out = found ? m * out : m;
			found = true;
		}

		return found;
	}

	void engine::impl::transform_rect(const transform_matrix& m, double r[4])
	{
		double xs[4] = {r[0], r[0] + r[2], r[0] + r[2], r[0]};
		double ys[4] = {r[1], r[1], r[1] + r[3], r[1] + r[3]};

		double min_x = 0;
		double min_y = 0;
		double max_x = 0;
		double max_y = 0;

		for(int i = 0; i < 4; i++)
		{
			double tx = m.a * xs[i] + m.c * ys[i] + m.e;
			double ty = m.b * xs[i] + m.d * ys[i] + m.f;
			if(i == 0 || tx < min_x) min_x = tx;
			if(i == 0 || ty < min_y) min_y = ty;
			if(i == 0 || tx > max_x) max_x = tx;
			if(i == 0 || ty > max_y) max_y = ty;
		}

		r[0] = min_x;
		r[1] = min_y;
		r[2] = max_x - min_x;
		r[3] = max_y - min_y;
	}

	value engine::impl::n_image_size(const args& in)
	{
		impl* m = self(in.cx);
		std::string url = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		html::size sz;
		if(!url.empty() && m->doc && m->doc->container()) m->doc->container()->get_image_size(url.c_str(), "", sz);

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.num((double) (float) sz.width));
		in.cx.set_index(arr, 1, in.cx.num((double) (float) sz.height));
		return arr;
	}

	// lh.imageCurrent(img): [url, density] the image loads, chosen from srcset and <picture> by the device pixel
	// ratio (unresolved, as written); null for no <img> or none chosen
	value engine::impl::n_image_current(const args& in)
	{
		NODE_ARG(el, 0);

		auto img = dynamic_cast<el_image*>(el.get());
		if(!img || img->get_src().empty()) return in.cx.null();

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.str(img->get_src()));
		in.cx.set_index(arr, 1, in.cx.num(img->src_density()));
		return arr;
	}

	static void check_shape(const element* el, const float* quick, const float* whole, int count, bool found)
	{
		const bool same = found && std::equal(quick, quick + count, whole);
		std::fprintf(stderr, "svg check: %s %s\n", el->get_tagName(), same ? "same" : "DIFFERENT");
		if(same) return;

		for(const float* v : {quick, whole})
		{
			std::fprintf(stderr, v == quick ? "  quick" : "  whole");
			for(int i = 0; i < count; i++)
				std::fprintf(stderr, " %g", v[i]);
			std::fprintf(stderr, "\n");
		}
	}

	// lh.svgShape(el, matrixOnly): a descendant of an inline <svg> as it is drawn, see el_svg::shape_geometry. Fourteen
	// numbers: the paint box, the box without the stroke, the matrix to the corner of the SVG's content box; or only the
	// six of the matrix. An empty array if the element is not drawn.
	value engine::impl::n_svg_shape(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		value arr = in.cx.array();

		auto svg = svg_of(el);
		if(!svg || svg == el) return arr;

		static const bool check = std::getenv("YURBA_HTML_SVG_CHECK") != nullptr;
		const bool matrix_only = in.argc > 1 && in.cx.to_bool(in[1]);
		const int first = matrix_only ? 8 : 0;

		float v[14];
		m = m->engine_of(el);
		m->ensure_layout(true, true);
		const bool quick = svg->quick_geometry(el, matrix_only, v);

		if(!quick || check)
		{
			float whole[14] = {};
			m->ensure_layout();
			const bool found = svg->shape_geometry(el, whole);

			if(quick) check_shape(el.get(), v + first, whole + first, 14 - first, found);
			if(!found) return arr;
			std::ranges::copy(whole, v);
		}

		for(int i = first; i < 14; i++)
			in.cx.set_index(arr, i - first, in.cx.num((double) v[i]));

		return arr;
	}

	// getBoundingClientRect's box (with transformed) in layout coordinates, the scrolling not taken off
	void engine::impl::element_rect(impl* m, const element::ptr& el, bool transformed, double r[4])
	{
		m = m->engine_of(el);
		m->ensure_layout(true, true);
		if(!m->doc->drawn()) note_box_read(el);
		float v[4] = {0, 0, 0, 0};
		bool first = true;

		auto add_box = [&](float l, float t, float w, float hh)
		{
			if(first)
			{
				v[0] = l;
				v[1] = t;
				v[2] = w;
				v[3] = hh;
				first = false;
			}
			else
			{
				float r2 = std::max(v[0] + v[2], l + w);
				float b2 = std::max(v[1] + v[3], t + hh);

				v[0] = std::min(v[0], l);
				v[1] = std::min(v[1], t);
				v[2] = r2 - v[0];
				v[3] = b2 - v[1];
			}
		};

		auto add_render = [&](const std::shared_ptr<render_item>& r)
		{
			position p = r->border_box_placement();
			add_box((float) p.x, (float) p.y, (float) p.width, (float) p.height);
			return true;
		};

		// replaced elements get a box even with display: none
		bool done = !el->is_text() && el->css().get_display() == display_none;

		if(!el->is_text() && el->css().get_display() == display_inline)
		{
			// empty fragments count only when all are empty
			auto boxes = inline_fragments(el);
			for(const auto& b : boxes)
			{
				if(b.width <= 0_px || b.height <= 0_px) continue;
				add_box((float) b.x, (float) b.y, (float) b.width, (float) b.height);
			}

			if(first && !boxes.empty()) add_box((float) boxes[0].x, (float) boxes[0].y, (float) boxes[0].width, (float) boxes[0].height);
			done = !first;
		}

		if(done)
		{
		}
		else if(el->is_text() || el->css().get_display() == display_inline)
		{
			std::function<void(const element::ptr&)> visit = [&](const element::ptr& e)
			{
				e->run_on_renderers(add_render);

				// in-flow content only; a block child counts with its border box, not its overflow
				for(const auto& child : e->children())
				{
					if(child->is_text())
					{
						visit(child);
						continue;
					}

					auto pos = child->css().get_position();
					if(pos == element_position_absolute || pos == element_position_fixed) continue;
					if(child->css().get_display() == display_none) continue;

					if(child->css().get_display() == display_inline || child->css().get_display() == display_contents)
					{
						visit(child);
						continue;
					}
					child->run_on_renderers(add_render);
				}
			};

			visit(el);
		}
		else if(is_one_of(el->css().get_display(), display_table_row, display_table_row_group, display_table_header_group,
		                  display_table_footer_group))
		{
			// rows have no layout box; use the table grid's rows so rowspan cells don't stretch them
			m->ensure_layout();

			std::function<void(const element::ptr&)> visit = [&](const element::ptr& e)
			{
				if(e->css().get_display() == display_table_row)
				{
					// without a table element, the cells give the box
					position box;
					std::shared_ptr<render_item_table> table;
					for(auto te = e->parent(); te && !table; te = te->parent())
					{
						if(is_one_of(te->css().get_display(), display_table, display_inline_table))
							table = std::dynamic_pointer_cast<render_item_table>(te->get_render_item());
					}
					bool found = table && table->row_box(e.get(), box);
					if(!found)
					{
						bool any = false;
						for(const auto& cell : e->children())
						{
							auto r = cell->get_render_item();
							if(!r || cell->css().get_display() != display_table_cell) continue;

							position p = r->get_placement();
							position b(p.x - r->get_paddings().left - r->get_borders().left,
							           p.y - r->get_paddings().top - r->get_borders().top,
							           p.width + r->get_paddings().width() + r->get_borders().width(),
							           p.height + r->get_paddings().height() + r->get_borders().height());

							if(!any)
								box = b;
							else
							{
								pixel_t r2 = std::max(box.right(), b.right());
								pixel_t b2 = std::max(box.bottom(), b.bottom());

								box.x = std::min(box.x, b.x);
								box.y = std::min(box.y, b.y);
								box.width = r2 - box.x;
								box.height = b2 - box.y;
							}
							any = true;
						}
						if(!any) return;
					}

					position tp = found ? table->get_placement() : position();

					add_box((float) (tp.x + box.x), (float) (tp.y + box.y), (float) box.width, (float) box.height);
					return;
				}

				for(const auto& child : e->children())
				{
					if(!child->is_text()) visit(child);
				}
			};

			visit(el);
		}
		else if(auto ri = render_of(m, el))
		{
			position pos = ri->border_box_placement();
			v[0] = (float) pos.x;
			v[1] = (float) pos.y;
			v[2] = (float) pos.width;
			v[3] = (float) pos.height;
		}

		for(int i = 0; i < 4; i++)
			r[i] = v[i];

		transform_matrix tm;
		if(transformed && (v[2] != 0 || v[3] != 0) && transform_of(el, tm))
			transform_rect(tm, r);
		else
		{
			// Blink lays out in LayoutUnits: 1/64 px, toward zero
			for(int i = 0; i < 4; i++)
			{
				double& x = r[i];
				double q = x * 64;
				x = (q >= 0 ? std::floor(q + 1e-3) : std::ceil(q - 1e-3)) / 64;
			}
		}
	}

	value engine::impl::n_rect(const args& in)
	{
		NODE_ARG(el, 0);
		const bool transformed = in.argc > 1 && in.cx.to_bool(in[1]);

		double r[4];
		element_rect(self(in.cx), el, transformed, r);

		value arr = in.cx.array();
		for(uint32_t i = 0; i < 4; i++)
			in.cx.set_index(arr, i, in.cx.num(r[i]));

		return arr;
	}

	// overflow-x and overflow-y as getComputedStyle gives them aren't visible
	void engine::impl::overflow_clips(const element::ptr& el, bool& x, bool& y)
	{
		const auto& css = el->css();
		bool input = false;
		if(el->tag() == _input_)
		{
			const char* t = el->get_attr("type", "");
			input = _stricmp(t, "checkbox") != 0 && _stricmp(t, "radio") != 0 && _stricmp(t, "range") != 0;
		}

		x = input || css.overflow_clip_x() || css.overflow_clip_both() || css.overflow_x() != overflow_visible;
		y = input || css.overflow_clip_y() || css.overflow_clip_both() || css.overflow_y() != overflow_visible;
	}

	// An IntersectionObserver target, in layout coordinates: [has client rects, x, y, width, height of its bounding
	// rect, left, top, right, bottom of that rect cut by the ancestors up to `root` (not it, <html> or <body>) whose
	// overflow isn't visible, each by its border box less its borders, clientWidth/clientHeight wide]. What
	// IntersectionObserver._check read through getComputedStyle, getBoundingClientRect and clientWidth for every
	// ancestor of every target each frame (YouTube: most of its script time while a video plays). The parent chain
	// is parentElement's only without shadow roots, so the script asks only then.
	value engine::impl::n_io_geometry(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		element::ptr root_el = in.argc > 1 && !in[1].is_null() && !in[1].is_undefined() ? m->unwrap(in[1]) : nullptr;

		// [9]: in the document; a detached target is all zeros
		uint8_t* buffer = nullptr;
		if(in.argc > 2 && in[2].is_array_buffer())
		{
			size_t length = 0;
			if(!in.cx.array_buffer_data(in[2], buffer, length) || length < 10 * sizeof(double)) buffer = nullptr;
		}

		if(buffer && !connected(el))
		{
			memset(buffer, 0, 10 * sizeof(double));
			return value();
		}

		double r[4];
		element_rect(m, el, true, r);

		// getClientRects().length > 0
		bool boxes = r[2] != 0 || r[3] != 0;
		if(!boxes && !el->is_text() && el->css().get_display() == display_inline) boxes = !inline_fragments(el).empty();

		if(!boxes && !el->is_text() && el->css().get_display() != display_none)
		{
			for(const auto& ri : el->render_items())
			{
				if(!ri.expired()) boxes = true;
			}
		}

		double il = r[0];
		double it = r[1];
		double ir = r[0] + r[2];
		double ib = r[1] + r[3];

		if(boxes)
		{
			// the styles of the ancestors deferred with a hidden subtree, all at once: per ancestor, each call
			// walked the chain again
			m->ensure_style(el);

			for(element::ptr a = el->parent(); a && a != root_el; a = a->parent())
			{
				if(a->is_root() || (a->tag() == _body_ && a->parent() && a->parent()->is_root())) continue;

				bool cx = false;
				bool cy = false;
				overflow_clips(a, cx, cy);
				if(!cx && !cy) continue;

				double b[4];
				element_rect(m, a, true, b);

				double bl = 0;
				double bt = 0;
				double br = 0;
				double bb = 0;
				double cw = 0;
				double ch = 0;
				if(auto ri = a->get_render_item())
				{
					const auto& bor = ri->get_borders();
					const auto& pad = ri->get_paddings();
					bl = (double) (float) bor.left;
					bt = (double) (float) bor.top;
					br = (double) (float) bor.right;
					bb = (double) (float) bor.bottom;
					cw = std::round((float) (ri->pos().width + pad.width() - ri->scrollbar_v()));
					ch = std::round((float) (ri->pos().height + pad.height() - ri->scrollbar_h()));
				}

				const double left = b[0] + bl;
				const double top = b[1] + bt;

				if(cx)
				{
					il = std::max(il, left);
					ir = std::min(ir, std::min(b[0] + b[2] - br, left + cw));
				}
				if(cy)
				{
					it = std::max(it, top);
					ib = std::min(ib, std::min(b[1] + b[3] - bb, top + ch));
				}
			}
		}

		const double out[9] = {boxes ? 1.0 : 0.0, r[0], r[1], r[2], r[3], il, it, ir, ib};

		// into the caller's buffer: an array per target and frame was a quarter of the call
		if(buffer)
		{
			memcpy(buffer, out, sizeof(out));
			reinterpret_cast<double*>(buffer)[9] = 1;
			return value();
		}

		value arr = in.cx.array();
		for(uint32_t i = 0; i < 9; i++)
			in.cx.set_index(arr, i, in.cx.num(out[i]));
		return arr;
	}

	// A block inside the inline is a fragment as wide as its line.
	std::vector<position> engine::impl::inline_fragments(const element::ptr& el)
	{
		std::vector<position> out;

		auto holder = [](std::shared_ptr<render_item> ri)
		{
			for(ri = ri->parent(); ri && ri->src_el()->css().get_display() == display_inline; ri = ri->parent())
			{
			}
			return ri;
		};

		bool blocks = false;
		std::function<void(const element::ptr&)> find_blocks = [&](const element::ptr& parent)
		{
			for(const auto& child : parent->children())
			{
				const auto& cc = child->css();
				if(child->is_text()) continue;

				if(cc.get_display() == display_inline)
					find_blocks(child);
				else if(child->is_inline() || cc.get_display() == display_none || cc.get_float() != float_none ||
				        cc.get_position() == element_position_absolute || cc.get_position() == element_position_fixed)
					continue;
				else if(auto ri = child->get_render_item())
				{
					blocks = true;

					position box = ri->get_placement();
					box += ri->get_paddings();
					box += ri->get_borders();

					if(auto line = holder(ri))
					{
						box.x = line->get_placement().x;
						box.width = line->pos().width;
					}

					out.push_back(box);
				}
			}
		};

		find_blocks(el);
		el->run_on_renderers(
			[&](const std::shared_ptr<render_item>& r)
			{
				auto block = blocks ? holder(r) : nullptr;
				const bool lines = !blocks || (block && block->pos().height > 0_px);

				r->for_inline_boxes(
					[&](const position& b, bool, bool)
					{
						if(!lines && b.width <= 0_px) return true;

						// per fragment: multicol lines span columns; in vertical text placement_of also turns the box
						// (its width and height were the logical ones: a span in vertical-rl came out 26.7x44, Chrome 44x26.7)
						out.push_back(r->placement_of(b));
						return true;
					});

				return true;
			});

		if(blocks)
		{
			std::stable_sort(out.begin(), out.end(), [](const position& a, const position& b) { return a.y < b.y; });
		}

		return out;
	}

	value engine::impl::n_calc_size_text(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx)->engine_of(el);

		m->ensure_style(el);
		static const char* const names[] = {"width", "height", "min-width", "min-height", "max-width", "max-height"};
		static const char* const bases[] = {"auto", "min-content", "max-content", "fit-content", "stretch"};
		const std::string prop = in.argc > 1 ? in.cx.to_string(in[1]) : "";

		for(int i = 0; i < 6; i++)
		{
			const css_length& size = el->css().calc_size(i);
			if(prop != names[i] || !size.is_calc_size() || size.size_basis() > 4) continue;

			float s = 0;
			float px = 0;
			float percent = 0;
			if(!size.calc()->linear(1, s, px, percent)) break;

			std::string terms;
			char text[64];

			auto add = [&](const char* term)
			{
				terms += (terms.empty() ? "" : " + ") + std::string(term);
			};

			if(percent != 0)
			{
				snprintf(text, sizeof(text), "%g%%", percent);
				add(text);
			}
			if(px != 0)
			{
				snprintf(text, sizeof(text), "%gpx", px);
				add(text);
			}

			if(s == 1)
				add("size");
			else if(s != 0)
			{
				snprintf(text, sizeof(text), !terms.empty() || s != std::floor(s) ? "(%g * size)" : "%g * size", s);
				add(text);
			}

			if(terms.empty()) terms = "0px";

			return in.cx.str("calc-size(" + std::string(bases[size.size_basis()]) + ", " + terms + ")");
		}

		return in.cx.str("");
	}

	value engine::impl::n_pseudo_node(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);

		m->engine_of(el)->ensure_style(el);
		const std::string name = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		const string_id tag = name == "::before" ? __tag_before_ : name == "::after" ? __tag_after_ : empty_id;

		for(const auto& child : el->children())
		{
			if(tag != empty_id && child->tag() == tag) return m->wrap(child);
		}

		return value::null();
	}

	value engine::impl::n_has_box(const args& in)
	{
		NODE_ARG(el, 0);
		self(in.cx)->engine_of(el)->ensure_layout();
		if(el->css().get_display() == display_none) return in.cx.boolean(false);

		for(const auto& ri : el->render_items())
		{
			if(!ri.expired()) return in.cx.boolean(true);
		}

		return in.cx.boolean(false);
	}

	// empty for non-inline elements, whose one box is the bounding rect
	value engine::impl::n_client_rects(const args& in)
	{
		NODE_ARG(el, 0);
		self(in.cx)->engine_of(el)->ensure_layout();

		value arr = in.cx.array();
		uint32_t n = 0;

		if(el->is_text() || el->css().get_display() != display_inline) return arr;

		transform_matrix tm;
		bool transformed = transform_of(el, tm);

		for(const auto& b : inline_fragments(el))
		{
			double rc[4] = {(double) b.x, (double) b.y, (double) b.width, (double) b.height};
			if(transformed) transform_rect(tm, rc);

			for(double c : rc)
				in.cx.set_index(arr, n++, in.cx.num(c));
		}

		return arr;
	}

	// [content w, h, padding left, top, border box w, h, vertical]
	value engine::impl::n_box_sizes(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);

		float v[7] = {0, 0, 0, 0, 0, 0, 0};
		if(!el->is_text()) v[6] = el->css().vertical_direction() != 0 ? 1.0f : 0.0f;

		auto ri = render_of(m, el);
		if(ri && !el->is_text() && (el->css().get_display() != display_inline || el->is_replaced()))
		{
			const auto& pad = ri->get_paddings();
			const auto& bor = ri->get_borders();

			v[0] = (float) ri->pos().width;
			v[1] = (float) ri->pos().height;
			v[2] = (float) pad.left;
			v[3] = (float) pad.top;
			v[4] = (float) (ri->pos().width + pad.width() + bor.width());
			v[5] = (float) (ri->pos().height + pad.height() + bor.height());
		}

		value arr = in.cx.array();
		for(uint32_t i = 0; i < 7; i++)
			in.cx.set_index(arr, i, in.cx.num(v[i]));
		return arr;
	}

	// [scrollLeft, scrollTop, scrollWidth, scrollHeight, clientWidth, clientHeight]
	value engine::impl::n_scroll_info(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);

		float v[6] = {0, 0, 0, 0, 0, 0};
		if(auto ri = render_of(m, el))
		{
			const auto& pad = ri->get_paddings();

			v[4] = (float) (ri->pos().width + pad.width() - ri->scrollbar_v());
			v[5] = (float) (ri->pos().height + pad.height() - ri->scrollbar_h());
			v[2] = v[4];
			v[3] = v[5];

			// client sizes only: the content size walks the subtree
			const bool client_only = in.argc > 1 && in.cx.to_bool(in[1]);
			if(!client_only && !ri->get_scroll_view() && ri->src_el()->css().get_display() != display_inline)
			{
				// walks the subtree; Google's scroll handlers read the root's scrollHeight on every event
				auto doc = el->get_document();
				unsigned pass = doc ? doc->layout_pass() : 0;

				if(m->content_sizes.size() > 256) m->content_sizes.clear();
				auto& cached = m->content_sizes[el.get()];
				if(!pass || cached.pass != pass || cached.el.lock() != el)
				{
					cached.el = el;
					cached.pass = pass;
					cached.size = ri->scrollable_content_size();
				}

				html::size content = cached.size;
				v[2] = std::max(v[2], (float) (content.width + pad.width()));
				v[3] = std::max(v[3], (float) (content.height + pad.height()));
			}

			if(const auto& sv = ri->get_scroll_view())
			{
				const float dpr = (float) el->device_pixel_ratio();
				v[0] = std::round((float) sv->get_left() * dpr) / dpr;
				v[1] = std::round((float) sv->get_top() * dpr) / dpr;
				v[2] = v[4] + (float) (sv->get_max_h_scroll() - sv->get_min_h_scroll());
				v[3] += (float) sv->get_max_v_scroll();
			}

			// what scrolls in a fieldset is a box inside it: the client size has the scrollbars and the room of the legend
			if(el->tag() == _fieldset_)
			{
				v[4] += (float) ri->scrollbar_v();
				v[5] += (float) (ri->scrollbar_h() + ri->legend_room());
			}
		}

		value arr = in.cx.array();
		for(uint32_t i = 0; i < 6; i++)
			in.cx.set_index(arr, i, in.cx.num(v[i]));
		return arr;
	}

	// How far the boxes around an element are scrolled, from its parent up to `last` (or to <body>): what
	// offsetLeft/offsetTop take back from the scrolled place n_rect gives. [x, y]
	value engine::impl::n_scroll_shift(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);

		element::ptr last = in.argc > 1 ? m->unwrap(in[1]) : nullptr;
		float x = 0;
		float y = 0;

		for(element::ptr n = el->parent(); n; n = n->parent())
		{
			if(n->tag() == _body_ || n->tag() == _html_) break;

			if(auto ri = n->get_render_item())
			{
				if(const auto& sv = ri->get_scroll_view())
				{
					x += (float) sv->get_left();
					y += (float) sv->get_top();
				}
			}

			if(n == last) break;
		}

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.num(x));
		in.cx.set_index(arr, 1, in.cx.num(y));
		return arr;
	}
} // namespace yurba::html::js
