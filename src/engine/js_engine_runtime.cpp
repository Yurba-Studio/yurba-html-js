#include "js_engine_impl.h"
#include <bit>
#include <yurba/html/url.h>

namespace yurba::html::js
{
	bool engine::impl::contains_frame(const impl* f) const
	{
		for(; f; f = f->parent_frame)
		{
			if(f == this) return true;
		}
		return false;
	}

	// As Chrome's FocusController: what has the focus in the frame that had it loses it, then that frame's window
	// gets blur and to's window focus.
	void engine::impl::move_frame_focus(impl* to)
	{
		impl* root = root_frame ? root_frame : this;
		impl* old = root->focus_frame;
		if(old == to) return;

		if(old && old->alive() && !old->window_detached && old->doc && old->doc->focused())
		{
			auto scope = old->enter();
			old->script_focus(nullptr);
			if(root->focus_frame != old) return; // a handler moved it
		}

		root->focus_frame = to;
		if(to && to->h) to->h->frame_focused();

		if(!root->view_focused) return;

		if(old) old->frame_window(false);
		if(to) to->frame_window(true);
	}

	void engine::impl::frame_window(bool on)
	{
		if(!alive() || window_detached) return;

		auto scope = enter();
		value arg = cx().boolean(on);
		hook("framewindow", 1, &arg);
	}

	bool engine::impl::sandboxed(int allow) const
	{
		return (sandbox & sb_on) && !(sandbox & allow);
	}

	bool engine::impl::forms_blocked() const
	{
		if(!sandboxed(sb_forms)) return false;

		h->console_message(console_error, "Blocked form submission in '" + url +
		                                      "' because the form's frame is sandboxed and the 'allow-forms' permission is not set.");
		return true;
	}

	int engine::impl::parse_sandbox(const char* attr)
	{
		if(!attr) return 0;

		int flags = sb_on;
		std::string s = attr;
		for(auto& c : s)
			c = (char) tolower((unsigned char) c);

		size_t i = 0;
		while(i < s.size())
		{
			while(i < s.size() && isspace((unsigned char) s[i]))
				i++;

			size_t j = i;
			while(j < s.size() && !isspace((unsigned char) s[j]))
				j++;

			std::string t = s.substr(i, j - i);

			if(t == "allow-same-origin")
				flags |= sb_same_origin;
			else if(t == "allow-scripts")
				flags |= sb_scripts;
			else if(t == "allow-top-navigation" || t == "allow-top-navigation-by-user-activation")
				flags |= sb_top;
			else if(t == "allow-popups")
				flags |= sb_popups;
			else if(t == "allow-forms")
				flags |= sb_forms;
			else if(t == "allow-modals")
				flags |= sb_modals;
			else if(t == "allow-downloads")
				flags |= sb_downloads;

			i = j;
		}
		return flags;
	}

	void engine::impl::taint_canvas(uint_ptr id)
	{
		root_frame->tainted_canvases.emplace(doc->container(), id);
	}

	bool engine::impl::canvas_tainted(uint_ptr id) const
	{
		return root_frame->tainted_canvases.contains({doc->container(), id});
	}

	bool engine::impl::image_clean(const std::string& image_url) const
	{
		if(cors::scheme_of(image_url) == "data") return true;

		const std::string origin = page_origin();
		if(origin == "null" || cors::origin_of(image_url) != origin) return false;

		const std::string from = h->image_final_url(image_url);
		return from.empty() || cors::origin_of(from) == origin;
	}

	const std::pair<const std::string, css_selector::vector>& engine::impl::selector_entry(const std::string& text)
	{
		auto it = selectors.find(text);
		if(it != selectors.end()) return *it;

		if(selectors.size() > 2000)
		{
			// both point at the lists
			forget_query_texts();
			query_cache.clear();
			selectors.clear();
		}
		return *selectors.emplace(text, parse_selector_list(normalize(text, f_componentize), strict_mode, doc->mode())).first;
	}

	auto engine::impl::query_of(const std::string& text) -> query_text
	{
		const auto& entry = selector_entry(text);
		return {&entry.first, &entry.second, !text.contains(':')};
	}

	auto engine::impl::query_of(const context& cx, v8::Local<v8::String> text) -> query_text
	{
		query_slot& slot = query_slots[static_cast<uint32_t>(text->GetIdentityHash()) % query_slots.size()];
		if(!slot.str.IsEmpty() && slot.str == text) return slot.query;

		const query_text q = query_of(cx.to_string(value(text)));
		slot.str.Reset(cx.isolate(), text);
		slot.query = q;
		return q;
	}

	void engine::impl::forget_query_texts()
	{
		for(auto& slot : query_slots)
		{
			slot.str.Reset();
			slot.query = {};
		}
		forget_class_answers();
	}

	bool engine::impl::has_image(const element::ptr& el)
	{
		if(el->tag() == _img_) return true; // only <img> is an el_image
		for(const auto& child : el->children())
		{
			if(has_image(child)) return true;
		}
		return false;
	}

	void engine::impl::attr_of_image(const element::ptr& el, const std::string& name)
	{
		// srcset and sizes choose the URL too (lh.imageCurrent); only <img> is an el_image (document::create_element),
		// so a tag test instead of a cast per attribute write
		if(el->tag() == _img_ && (name == "src" || name == "srcset" || name == "sizes")) img_generation++;
	}

	int engine::impl::utf16_length(const char* s)
	{
		int n = 0;
		for(auto* p = reinterpret_cast<const unsigned char*>(s); *p; p++)
		{
			if((*p & 0xC0) != 0x80) n++;
			if(*p >= 0xF0) n++; // a surrogate pair
		}
		return n;
	}

	bool engine::impl::document_named_length(int length)
	{
		update_named_index();
		return (document_named_lengths & length_bit(length)) != 0;
	}

	auto engine::impl::kept_classes(const element::ptr& root, string_id name) -> class_list*
	{
		if(const uint32_t now = child_generation - noted_children; class_generation != now)
		{
			class_generation = now;
			for(auto& list : class_lists)
				list.end();
		}

		for(auto& list : class_lists)
		{
			if(list.name == name && list.root.lock() == root) return &list;
		}
		return nullptr;
	}

	auto engine::impl::make_class_list(const element::ptr& root, string_id name) -> class_list&
	{
		const size_t max_lists = 8;
		if(class_lists.size() >= max_lists) class_lists.erase(class_lists.begin());
		return class_lists.emplace_back(class_list{.root = root, .name = name});
	}

	static bool is_under(const element* el, const element* root)
	{
		while(el && el != root)
			el = el->parent_ptr();
		return el != nullptr;
	}

	element::ptr engine::impl::home_of(const class_list& list, const element* root)
	{
		element::ptr home = list.home.lock();
		for(const element* up = home.get(); up != root; up = up->parent_ptr())
		{
			if(!up || hidden(up)) return nullptr;
		}
		return home;
	}

	void engine::impl::widen_home(class_list& list, const element* added)
	{
		const element::ptr root = list.root.lock();
		if(!root) return list.end();

		if(is_under(root.get(), added))
		{
			list.home = root;
			return;
		}

		const element* parent = added->parent_ptr();
		if(!is_under(parent, root.get())) return;

		// a home that left the root has no element of it; it is looked through when it comes back
		const element::ptr home = list.home.lock();
		const element* up = is_under(home.get(), root.get()) ? home.get() : parent;
		while(!is_under(parent, up))
			up = up->parent_ptr();
		list.home = std::const_pointer_cast<element>(up->shared_from_this());
	}

	void engine::impl::note_long_walk(const element::ptr& root, string_id name)
	{
		class_list* list = kept_classes(root, name);
		if(!list) list = &make_class_list(root, name);

		// a home that turned out too wide is looked for again, each time after twice as many walks
		if(++list->long_walks < 2 || !std::has_single_bit(list->long_walks)) return;

		list->homed = true;
		list->home.reset();

		auto look = [&](const auto& again, const element* e) -> void
		{
			for(const auto& child : e->children())
			{
				const html_tag* tag = child->as_html_tag();
				if(!tag) continue;

				if(std::ranges::contains(tag->classes(), name))
					widen_home(*list, tag); // with all that is under it
				else
					again(again, tag);
			}
		};
		look(look, root.get());
	}

	void engine::impl::note_classes(const element::ptr& root)
	{
		if(class_lists.empty() || !root->as_html_tag()) return;

		uint32_t open = 0; // the lists that a class in the subtree would change
		for(size_t i = 0; i < class_lists.size(); i++)
		{
			const class_list& list = class_lists[i];
			bool at_home = !list.homed;
			if(!at_home)
			{
				const element::ptr home = list.home.lock();
				at_home = home && is_under(root->parent_ptr(), home.get());
			}
			if(list.fresh || !at_home) open |= 1u << i;
		}
		if(open == 0) return;

		auto look = [&](const auto& again, const element* e) -> void
		{
			const html_tag* tag = e->as_html_tag();
			if(!tag) return;

			for(string_id name : tag->classes())
			{
				for(size_t i = 0; i < class_lists.size(); i++)
				{
					class_list& list = class_lists[i];
					if((open >> i & 1) == 0 || list.name != name) continue;

					open &= ~(1u << i);
					list.stale();
					if(list.homed) widen_home(list, root.get());
				}
			}

			for(const auto& child : e->children())
			{
				if(open == 0) return;
				again(again, child.get());
			}
		};
		look(look, root.get());
	}

	void engine::impl::note_class_change(const element::ptr& el, const id_list& old)
	{
		for(auto& list : class_lists)
		{
			if(!list.fresh && !list.homed) continue;

			const bool has = std::ranges::contains(el->as_html_tag()->classes(), list.name);
			if(has == std::ranges::contains(old, list.name)) continue;

			if(!has)
			{
				list.answer.Reset();
				continue;
			}

			list.stale();
			if(list.homed) widen_home(list, el.get());
		}
	}

	void engine::impl::note_classes_gone(const element::ptr& root)
	{
		auto answered = [](const class_list& list)
		{
			return !list.answer.IsEmpty();
		};
		int left = static_cast<int>(std::ranges::count_if(class_lists, answered));
		if(left == 0) return;

		auto look = [&](const auto& again, const element* e) -> void
		{
			const html_tag* tag = e->as_html_tag();
			if(!tag) return;

			for(string_id name : tag->classes())
			{
				for(auto& list : class_lists)
				{
					if(list.name != name || !answered(list)) continue;
					list.answer.Reset();
					left--;
				}
			}

			for(const auto& child : e->children())
			{
				if(left == 0) return;
				again(again, child.get());
			}
		};
		look(look, root.get());
	}

	void engine::impl::forget_class_answers()
	{
		for(auto& list : class_lists)
			list.answer.Reset();
	}

	auto engine::impl::class_answer(const element::ptr& el, const query_text& q, int32_t scope) -> class_list*
	{
		if(class_lists.empty() || scope >= 0 || q.list->size() != 1 || q.list->front()->has_left() || doc->has_shadow_trees())
			return nullptr;

		const css_element_selector& only = q.list->front()->right();
		if(only.m_tag != star_id || only.m_attrs.size() != 1 || only.m_attrs[0].type != select_class) return nullptr;

		class_list* list = kept_classes(el, only.m_attrs[0].name);
		return list && list->fresh && connected(el) ? list : nullptr;
	}

	void engine::impl::note_tree(const element::ptr& root)
	{
		const size_t max_pending = 512;
		if(!attr_indexes.empty() && !attr_walk && root)
		{
			if(attr_pending.size() < max_pending)
				attr_pending.push_back(root);
			else
				attr_walk = true;
		}

		if(named_generation == UINT32_MAX || named_pending_overflow || !root) return;

		if(named_pending.size() >= max_pending)
		{
			named_pending_overflow = true;
			named_pending.clear();
			return;
		}

		named_pending.push_back(root);
	}

	// tree order without allocating: both sides climb to the same depth, then together to the common parent (raw parents;
	// the id index asks this for every duplicate id it meets)
	bool engine::impl::precedes(const element::ptr& a, const element::ptr& b)
	{
		auto depth = [](const element* e)
		{
			int n = 0;
			for(; e; e = e->parent_ptr())
				n++;
			return n;
		};

		const element* x = a.get();
		const element* y = b.get();
		int dx = depth(x);
		int dy = depth(y);

		if(!dx || !dy) return false;
		for(; dx > dy + 1; dx--)
			x = x->parent_ptr();
		for(; dy > dx + 1; dy--)
			y = y->parent_ptr();

		// one level apart at most: is one an ancestor of the other?
		if(dx == dy + 1)
		{
			if(x->parent_ptr() == y) return false; // b contains a
			x = x->parent_ptr();
			dx--;
		}
		else if(dy == dx + 1)
		{
			if(y->parent_ptr() == x) return true; // a contains b
			y = y->parent_ptr();
			dy--;
		}

		if(x == y) return true; // a == b

		while(x->parent_ptr() != y->parent_ptr())
		{
			x = x->parent_ptr();
			y = y->parent_ptr();
			if(!x || !y) return false; // not in the same tree
		}

		const element* common = x->parent_ptr();
		if(!common) return false;

		for(const auto& c : common->children())
		{
			if(c.get() == x) return true;
			if(c.get() == y) return false;
		}
		return false;
	}

	bool engine::impl::has_key(const element::ptr& el, const std::string& key, bool named)
	{
		if(!el || !connected(el)) return false;

		const char* id = el->get_attr("id");
		if(id && key == id) return true;
		if(!named) return false;

		string_id t = el->tag();
		if(t != _form_ && t != _img_ && t != _embed_ && t != _object_ && t != _iframe_) return false;

		const char* n = el->get_attr("name");
		return n && key == n;
	}

	void engine::impl::index_key(std::unordered_map<std::string, std::weak_ptr<element>>& index, const char* key, const element::ptr& el,
	                             bool incremental, bool named)
	{
		auto ins = index.emplace(key, el);
		if(ins.second) return;

		element::ptr old = ins.first->second.lock();
		if(old == el)
		{
			if(incremental && named_duplicates.contains(key)) named_pending_overflow = true;
			return;
		}

		named_duplicates.insert(key);
		if(incremental && (!has_key(old, key, named) || precedes(el, old))) ins.first->second = el;
	}

	void engine::impl::index_attr(attr_index& index, const element::ptr& el, const std::string& text)
	{
		auto& list = index.by_value[text];
		std::erase_if(list, [](const auto& e) { return e.expired(); });
		if(std::ranges::any_of(list, [&](const auto& e) { return e.lock() == el; })) return;

		list.push_back(el);

		// the entries of dropped elements hold their memory until the next full walk
		if(++attr_added > 4096) attr_walk = true;
	}

	void engine::impl::index_attrs(const element::ptr& root)
	{
		// the tree doesn't change here: the pointers are to its own
		std::vector<const element::ptr*> stack{&root};
		while(!stack.empty())
		{
			const element::ptr& el = *stack.back();
			stack.pop_back();

			const html_tag* tag = el->as_html_tag();
			if(tag && !tag->attrs().empty())
			{
				for(auto& index : attr_indexes)
				{
					if(const char* text = el->get_attr(index.name.c_str())) index_attr(index, el, text);
				}
			}

			for(const auto& child : el->children())
				stack.push_back(&child);
		}
	}

	void engine::impl::update_attr_indexes()
	{
		if(!attr_walk)
		{
			std::vector<std::weak_ptr<element>> pending;
			pending.swap(attr_pending);
			for(const auto& w : pending)
			{
				if(const element::ptr root = w.lock(); root && connected(root)) index_attrs(root);
			}
			if(!attr_walk) return;
		}

		attr_pending.clear();
		for(auto& index : attr_indexes)
			index.by_value.clear();

		index_attrs(doc->root());
		attr_added = 0;
		attr_walk = false;
	}

	bool engine::impl::attr_candidates(const std::string& name, const std::string& text, std::vector<element::ptr>& out)
	{
		auto it = std::ranges::find(attr_indexes, name, &attr_index::name);
		if(it == attr_indexes.end())
		{
			const size_t max_names = 4;
			const int min_asked = 2;
			if(attr_indexes.size() >= max_names) return false;

			auto asked = std::ranges::find(attr_asked, name, &std::pair<std::string, int>::first);
			if(asked == attr_asked.end())
			{
				if(attr_asked.size() < 32) attr_asked.emplace_back(name, 1);
				return false;
			}

			if(++asked->second < min_asked) return false;

			attr_indexes.push_back({name, {}});
			attr_walk = true;
			it = std::prev(attr_indexes.end());
		}

		update_attr_indexes();
		if(auto found = it->by_value.find(text); found != it->by_value.end())
		{
			for(const auto& e : found->second)
			{
				if(auto el = e.lock()) out.push_back(std::move(el));
			}
		}

		return true;
	}

	void engine::impl::index_subtree(const element::ptr& root, bool incremental)
	{
		// the tree doesn't change here: the pointers are to its own
		std::vector<const element::ptr*> stack;
		stack.reserve(32);
		stack.push_back(&root);
		while(!stack.empty())
		{
			const element::ptr& el = *stack.back();
			stack.pop_back();
			if(el->is_text() || el->is_comment()) continue;

			const bool has_attrs = !el->attributes().empty();
			if(has_attrs && !hidden(el))
			{
				if(el->id() != empty_id)
				{
					const char* id = el->get_attr("id", "");
					index_key(named_index, id, el, incremental, true);
					index_key(id_index, id, el, incremental, false);
				}

				string_id t = el->tag();
				if(t == _form_ || t == _img_ || t == _embed_ || t == _object_ || t == _iframe_)
				{
					const char* n = el->get_attr("name");
					const char* id = el->get_attr("id");

					// an object (and an image with a name) is also document.<id>
					if(id && *id && (t == _object_ || (t == _img_ && n && *n))) doc_items_seen.push_back(id);
					if(n && *n)
					{
						index_key(named_index, n, el, incremental, true);
						note_document_named(n);
						doc_items_seen.push_back(n);
					}
					if(id && *id) note_document_named(id);
				}
			}

			const auto& children = el->children();
			for(auto it = children.rbegin(); it != children.rend(); ++it)
				stack.push_back(&*it);
		}
	}

	void engine::impl::update_named_index(bool full)
	{
		if(!full && named_generation == tree_generation) return;

		if(!full && named_generation != UINT32_MAX && !named_pending_overflow)
		{
			std::vector<element::ptr> pending;
			pending.swap(named_pending);
			for(const auto& root : pending)
			{
				if(connected(root)) index_subtree(root, true);
			}
			if(!named_pending_overflow)
			{
				named_generation = tree_generation;
				return;
			}
		}

		named_index.clear();
		id_index.clear();
		named_duplicates.clear();
		document_named_lengths = 0;
		named_pending.clear();
		named_pending_overflow = false;
		named_generation = tree_generation;
		doc_items_check = true;

		index_subtree(doc->root(), false);
		named_pending_overflow = false;
	}

	element::ptr engine::impl::named_lookup(const std::string& key, bool named)
	{
		auto& index = named ? named_index : id_index;

		update_named_index();

		auto it = index.find(key);
		element::ptr el = it != index.end() ? it->second.lock() : nullptr;
		if(it != index.end() && !has_key(el, key, named))
		{
			update_named_index(true);
			it = index.find(key);
			el = it != index.end() ? it->second.lock() : nullptr;
		}

		return el;
	}

	void engine::impl::report_frame_load()
	{
		load_report = false;
		if(!parent_frame || !parent_frame->alive()) return;

		auto el = frame_element.lock();
		if(!el) return;

		context pc = parent_frame->cx();
		post_hook_task(parent_frame, {pc.str("frameloadevent"), parent_frame->wrap(el)});
	}

	double engine::impl::now() const
	{
		if(frozen) return virtual_now;
		return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - origin).count();
	}

	auto engine::impl::self(const context& ctx) -> impl*
	{
		return static_cast<impl*>(ctx.opaque());
	}

	bool engine::impl::hidden(const element* el)
	{
		return el->is_anonymous() || internal_tag(el->tag());
	}

	element::ptr engine::impl::frame_at(uint32_t index)
	{
		if(!doc || !doc->root()) return nullptr;

		element::ptr found;
		std::function<bool(const element::ptr&)> walk = [&](const element::ptr& el)
		{
			for(const auto& c : el->children())
			{
				const char* tag = c->get_tagName();
				if(tag && (!strcmp(tag, "iframe") || !strcmp(tag, "frame")) && index-- == 0)
				{
					found = c;
					return true;
				}

				// the content of a <template> is inert: its iframes are no frames
				if(c->tag() != _template_ && walk(c)) return true;
			}
			return false;
		};

		walk(doc->root());
		return found;
	}

	// document.<name>: a form, an image, an embed, an object or a frame of this name; an object also by its id,
	// an image by its id when it has a name as well
	element::ptr engine::impl::document_named(const std::string& key)
	{
		if(!doc || !doc->root() || key.empty()) return nullptr;

		auto fits = [&](const element::ptr& el)
		{
			string_id t = el->tag();
			if(t != _form_ && t != _img_ && t != _embed_ && t != _object_ && t != _iframe_) return false;

			const char* n = el->get_attr("name");
			if(n && key == n) return true;

			const char* id = el->get_attr("id");
			return id && key == id && (t == _object_ || (t == _img_ && n && *n));
		};

		element::ptr el = named_lookup(key, true);
		if(!el) return nullptr;
		if(fits(el)) return el;

		// the index keeps the first element of a name; a later one may be what the document gives
		if(!named_duplicates.contains(key)) return nullptr;

		std::vector<element::ptr> stack{doc->root()};
		while(!stack.empty())
		{
			el = stack.back();
			stack.pop_back();
			if(el->is_text() || el->is_comment()) continue;
			if(!hidden(el) && fits(el)) return el;

			const auto& children = el->children();
			for(auto it = children.rbegin(); it != children.rend(); ++it)
				stack.push_back(*it);
		}
		return nullptr;
	}

	element::ptr engine::impl::window_named(const char* name)
	{
		if(!doc || !doc->root()) return nullptr;
		return named_lookup(name, true);
	}

	node_data* engine::impl::data_of(const element::ptr& el)
	{
		return static_cast<node_data*>(el->script_data());
	}

	node_data* engine::impl::node_of(const value& v) const
	{
		return static_cast<node_data*>(nodes->data(v));
	}

	element::ptr engine::impl::unwrap(const value& v) const
	{
		auto* nd = node_of(v);
		return nd ? nd->el : nullptr;
	}

	// HTML's valid custom element name: a lowercase ASCII letter first, a hyphen, none of the reserved SVG/MathML names
	bool engine::impl::is_custom_element_name(const char* name)
	{
		if(!name || name[0] < 'a' || name[0] > 'z' || !strchr(name, '-')) return false;

		for(const char* p = name; *p; p++)
			if(*p >= 'A' && *p <= 'Z') return false;

		static const char* const reserved[] = {"annotation-xml", "color-profile",    "font-face",      "font-face-src",
		                                       "font-face-uri",  "font-face-format", "font-face-name", "missing-glyph"};
		for(const char* r : reserved)
			if(!strcmp(name, r)) return false;

		return true;
	}

	value engine::impl::proto_for(const element::ptr& el)
	{
		const char* name = el->is_comment() ? "#comment" : el->is_text() ? "#text" : el->get_tagName();

		auto it = protos.find(name);
		// a valid custom element name is an HTMLElement before (or without) its definition, as in Chrome
		if(it == protos.end() && !el->is_text() && !el->is_comment() && is_custom_element_name(name)) it = protos.find("*-");

		if(it == protos.end())
		{
			it = protos.find(el->is_text() || el->is_comment() ? "#text" : "*");
			if(it == protos.end()) return value();
		}

		return it->second.get(cx());
	}

	v8::Local<v8::ObjectTemplate> engine::impl::ctor_for(const element::ptr& el)
	{
		const int key = el->is_comment() ? -2 : el->is_text() ? -1 : (int) el->tag();
		v8::Isolate* iso = rt->isolate();

		if(key == last_ctor_key && last_ctor) return last_ctor->Get(iso);

		auto it = proto_ctors.find(key);
		if(it != proto_ctors.end())
		{
			last_ctor_key = key;
			last_ctor = &it->second;
			return it->second.Get(iso);
		}

		context c = cx();
		value proto = proto_for(el);

		v8::Local<v8::ObjectTemplate> tmpl;
		for(const auto& [p, t] : ctor_by_proto)
		{
			if(p.get(c).same(proto))
			{
				tmpl = t.Get(iso);
				break;
			}
		}

		if(tmpl.IsEmpty())
		{
			tmpl = nodes->make_instance_template(c, proto);
			if(tmpl.IsEmpty()) return tmpl;
			ctor_by_proto.emplace_back(global(c, proto), v8::Global<v8::ObjectTemplate>(iso, tmpl));
		}

		proto_ctors.emplace(key, v8::Global<v8::ObjectTemplate>(iso, tmpl));
		return tmpl;
	}

	void engine::impl::dom_gc_prologue(v8::Isolate* iso, v8::GCType, v8::GCCallbackFlags, void* data)
	{
		auto* root = static_cast<impl*>(data);
		const int64_t reported = root->dom_reported;

		root->dom_reported = 0;
		root->dom_told = 0;
		root->dom_frame_left = false;
		root->dom_made_at_gc = html::cell_cache::made_bytes();

		if(reported) iso->AdjustAmountOfExternalAllocatedMemory(-reported);
	}

	void engine::impl::report_dom_memory(dom_point at)
	{
		static const bool off = []
		{
			const char* v = getenv("YURBA_HTML_JS_DOM_MEMORY");
			return v && v[0] == '0';
		}();

		const uint64_t made = html::cell_cache::made_bytes();
		if((at == dom_point::script && made - t_dom_seen < (1u << 20)) || off) return;

		impl* root = root_frame ? root_frame : this;
		if(at == dom_point::script)
			t_dom_seen = made;
		else if(!root->dom_gc_hook)
			return;
		if(!root->own_rt) return;

		v8::Isolate* iso = root->own_rt->isolate();

		if(!root->dom_gc_hook)
		{
			root->dom_gc_hook = true;
			root->dom_made_at_gc = made;
			iso->AddGCPrologueCallback(dom_gc_prologue, root, v8::kGCTypeMarkSweepCompact);
			return;
		}

		const int64_t since = (int64_t) (made - root->dom_made_at_gc);
		const int64_t kept = std::max<int64_t>(0, html::cell_cache::live_bytes() - since);

		// MB: in a script, between tasks, in a pause, after a frame left
		static const std::array<int, 4> limits = []
		{
			std::array<int, 4> mb{96, 64, 32, 16};
			if(const char* v = getenv("YURBA_HTML_JS_DOM_BUDGET_MB")) sscanf_s(v, "%d,%d,%d,%d", &mb[0], &mb[1], &mb[2], &mb[3]);
			return mb;
		}();

		int64_t budget = std::max<int64_t>((int64_t) limits[(size_t) at] << 20, kept);
		if(at != dom_point::script && root->dom_frame_left) budget = std::min<int64_t>(budget, (int64_t) limits[3] << 20);

		// once past the budget, and again for each further budget's worth if V8 hasn't collected yet
		if(since < root->dom_told + budget) return;

		// V8 starts marking for no less than this
		const int64_t change = std::max<int64_t>(since - root->dom_told, (int64_t) v8::internal::Internals::kExternalAllocationSoftLimit);

		// the count first: past V8's limit the call itself collects, and gc_prologue takes it back in there
		root->dom_told = since;
		root->dom_reported += change;
		iso->AdjustAmountOfExternalAllocatedMemory(change);
	}

	value engine::impl::wrap(const element::ptr& el)
	{
		if(!el) return value::null();

		context c = cx();
		if(node_data* nd = data_of(el)) return jsb::wrapper_class::object(c, nd);

		report_dom_memory();
		// ancestors first, so the wrapper is reachable from the root
		if(const element* parent = el->parent_ptr(); parent && !parent->script_data()) wrap(el->parent());

		v8::Local<v8::ObjectTemplate> tmpl = ctor_for(el);
		if(tmpl.IsEmpty()) return value::exception();

		value obj;
		auto* nd = nodes->create_with_data<node_data>(c, tmpl, obj, el);
		if(!nd) return value::exception();

		el->set_script_data(nd);
		if(!jsb::wrapper_class::marking(nd)) return obj;

		if(const element* parent = el->parent_ptr(); parent && parent->script_data())
			jsb::wrapper_class::link(c, static_cast<node_data*>(parent->script_data()), nd);

		for(const auto& child : el->children())
		{
			if(child->script_data()) link(el, child);
		}

		return obj;
	}

	void engine::impl::link(const element::ptr& parent, const element::ptr& child)
	{
		if(parent->script_data() && child->script_data()) jsb::wrapper_class::link(cx(), data_of(parent), data_of(child));
	}

	// call after removing the child: a wrapper freed here finalizes and drops existing links
	void engine::impl::unlink(const element::ptr& parent, const element::ptr& child)
	{
		doc->nodes_removed(child.get());
		note_classes_gone(child);
		if(parent->script_data() && child->script_data()) jsb::wrapper_class::unlink(cx(), data_of(parent), data_of(child));
		if(!media.empty()) media_unlinked(child);
		if(!child_frames.empty()) frames_unlinked(child);
	}

	// Chrome detaches a frame as its <iframe> leaves the document, inside removeChild: its window (which scripts
	// may keep) is closed from then on. The host drops the frame itself later.
	void engine::impl::frames_unlinked(const element::ptr& root)
	{
		auto frames = child_frames;
		for(auto* c : frames)
		{
			if(!c->alive() || c->window_detached) continue;

			auto el = c->frame_element.lock();
			element::ptr p = el;
			while(p && p != root)
				p = p->parent();

			if(!p) continue;
			c->detach_window();
		}
	}

	void engine::impl::detach_window()
	{
		if(window_detached || !alive()) return;

		// the page's focus was in here: none has it now (no events, as in Chrome)
		if(root_frame && contains_frame(root_frame->focus_frame)) root_frame->focus_frame = nullptr;

		window_detached = true;
		for(auto* c : child_frames)
			c->detach_window();

		auto scope = enter();
		hook("detach");
	}

	// The collector drops elements by the thousand, long after the processor's cache lost them: each waits here for a few
	// others while its memory is fetched.
	struct dropped_elements
	{
			std::array<element::ptr, 8> items;
			size_t at = 0;
	};

	static thread_local dropped_elements t_dropped;

	void engine::impl::free_dropped_elements()
	{
		for(auto& item : t_dropped.items)
			item.reset();
	}

	void engine::impl::node_finalize(jsb::wrapper_base* d)
	{
		if(d->list) return list_finalize(d);

		auto* nd = static_cast<node_data*>(d);
		nd->el->set_script_data(nullptr);
		if(nd->lists) leave_lists(nd);

		if(nd->el.use_count() == 1)
		{
			const char* memory = reinterpret_cast<const char*>(nd->el.get());
			for(size_t line = 0; line < sizeof(html_tag); line += 64)
				_mm_prefetch(memory + line, _MM_HINT_T0);

			// nd takes the one that has waited longest
			std::swap(nd->el, t_dropped.items[t_dropped.at++ % t_dropped.items.size()]);
		}
	}

	void engine::impl::node_links(jsb::wrapper_base* d, void (*fn)(jsb::wrapper_base* other, void* arg), void* arg)
	{
		if(d->list)
		{
			if(auto* owner = list_owner(d)) fn(owner, arg);
			return;
		}

		const auto* nd = static_cast<node_data*>(d);
		element* el = nd->el.get();
		if(nd->lists) list_links(nd, fn, arg);

		if(auto parent = el->parent())
		{
			if(node_data* p = data_of(parent)) fn(p, arg);
		}

		for(const auto& child : el->children())
		{
			if(node_data* c = data_of(child)) fn(c, arg);
		}
	}

	// A script Text node is the run of pieces from its element to the next piece with a wrapper.
	bool engine::impl::is_piece(const element::ptr& el)
	{
		return el->is_text() && !hidden(el);
	}

	std::vector<element::ptr> engine::impl::child_nodes(const element::ptr& parent)
	{
		std::vector<element::ptr> ret;
		bool in_run = false;

		for(const auto& child : parent->children())
		{
			if(hidden(child))
			{
				in_run = false;
				continue;
			}
			if(is_piece(child))
			{
				if(in_run && !child->script_data()) continue;
				in_run = true;
			}
			else
			{
				in_run = false;
			}

			ret.push_back(child);
		}

		return ret;
	}

	std::vector<element::ptr> engine::impl::run_pieces(const element::ptr& first)
	{
		std::vector<element::ptr> ret{first};
		auto parent = first->parent();
		if(!parent) return ret;

		auto it = find_child(parent->children(), first);
		if(it == parent->children().end()) return ret;

		for(++it; it != parent->children().end(); ++it)
		{
			if(!is_piece(*it) || (*it)->script_data()) break;
			ret.push_back(*it);
		}

		return ret;
	}

	std::string engine::impl::run_text(const element::ptr& first)
	{
		std::string ret;
		for(const auto& piece : run_pieces(first))
		{
			ret += static_cast<el_text*>(piece.get())->text();
		}
		return ret;
	}

	// a script's text is one Text child, as the parser makes it (not word pieces: it is never laid out)
	void engine::impl::set_script_text(const element::ptr& el, el_script* script, const std::string& text)
	{
		items_sync sync{this};

		dom_generation++;
		child_generation++;
		tree_generation++;
		doc_items_check = true;

		remove_all_children(el);
		if(!text.empty()) el->appendChild(make_element<el_text>(text, doc));
		script->text_changed();

		if(connected(el)) doc->child_list_changed(el, nullptr, nullptr);
	}

	// a Text node's engine piece: what document::add_text_children makes (one el_text that lays out in pieces),
	// made here without appending it to a holder element and taking it out again
	element::ptr engine::impl::make_piece(const std::string& text)
	{
		auto piece = make_element<el_text>(text, doc);
		if(!text.empty()) piece->use_pieces();
		return piece;
	}

	void engine::impl::repoint(node_data* nd, const element::ptr& el)
	{
		nd->el->set_script_data(nullptr);
		nd->el = el;
		el->set_script_data(nd);
	}

	// the outermost <svg> drawing el is in. Every attribute change asks: only an svg element can be one, so the
	// tag is tested before the cast, on raw pointers (a cast and two reference counts per ancestor were a fifth
	// of setAttribute).
	std::shared_ptr<el_svg> engine::impl::svg_of(const element::ptr& el)
	{
		element* found = nullptr;
		for(element* e = el.get(); e; e = e->parent_ptr())
		{
			if(e->tag() == _svg_ && dynamic_cast<el_svg*>(e)) found = e;
		}
		return found ? std::static_pointer_cast<el_svg>(found->shared_from_this()) : nullptr;
	}

	void engine::impl::svg_changed(const element::ptr& el, bool itself)
	{
		auto svg = svg_of(el);
		if(!svg) return;

		const bool boxes = itself && svg == el;
		svg->wait_for_update();

		for(auto& d : dirty_svgs)
		{
			if(d.svg.lock() != svg) continue;

			d.boxes |= boxes;
			d.no_html = false;
			return;
		}

		dirty_svgs.push_back({svg, boxes});
		changed(true, true);
	}

	void engine::impl::flush_svgs(bool boxes_only)
	{
		std::vector<dirty_svg> waiting;
		while(!dirty_svgs.empty())
		{
			for(auto& d : std::exchange(dirty_svgs, {}))
			{
				auto svg = d.svg.lock();
				if(!svg) continue;

				if(boxes_only && !d.boxes && (d.no_html || !svg->has_html()))
				{
					d.no_html = true;
					waiting.push_back(d);
				}
				else if(!connected(svg))
				{
					svg->update_source();
				}
				else
				{
					svg->mark_source_dirty();
					if(svg->attributes_changed()) doc->mark_layout_dirty(svg);
					doc->refresh_style(svg, true);
					if(svg->source_dirty()) svg->update_source();
					doc->repaint_element(svg);
					changed(true, true);
				}
			}
		}
		dirty_svgs = std::move(waiting);
	}

	bool engine::impl::connected(const element::ptr& el)
	{
		// raw parents: a shared pointer per level was most of IntersectionObserver's connected checks
		for(element* e = el.get(); e; e = e->parent_ptr())
		{
			if(e->is_root())
			{
				auto doc = e->get_document();
				return !doc || doc->root().get() == e;
			}
		}
		return false;
	}

	static bool has_frame_or_player(const element* el)
	{
		const string_id tag = el->tag();
		if(tag == _iframe_ || tag == _embed_ || tag == _object_ || tag == _video_ || tag == _audio_) return true;

		return std::ranges::any_of(el->children(), [](const auto& c) { return !c->is_text() && has_frame_or_player(c.get()); });
	}

	// Inserted iframes get their about:blank document now; its load event fires at once.
	void engine::impl::connect_frames(const element::ptr& root)
	{
		if(!root || root->is_text()) return;
		if(root->tag() != _source_ && !has_frame_or_player(root.get())) return;

		std::vector<element::ptr> found;
		std::vector<element::ptr> players;
		bool plugins = false;

		std::function<void(const element::ptr&)> walk = [&](const element::ptr& e)
		{
			if(e->tag() == _iframe_)
				found.push_back(e);
			else if(e->tag() == _embed_ || e->tag() == _object_)
				plugins = true;
			else if(e->tag() == _video_ || e->tag() == _audio_)
				players.push_back(e);

			for(const auto& c : e->children())
			{
				if(!c->is_text()) walk(c);
			}
		};

		walk(root);

		// a <source> put into a player that has nothing loaded starts its resource selection (squarespace.com adds
		// the next hero slide's sources seconds before play(): the slide stayed black while it loaded then)
		if(root->tag() == _source_)
		{
			if(auto p = root->parent(); p && (p->tag() == _video_ || p->tag() == _audio_)) players.push_back(p);
		}

		// frames and players expect styled elements with parsed attributes (styling is deferred by queue_inserted)
		if((!found.empty() || !players.empty()) && doc) doc->flush_inserted();

		// an <embed> or <object> may be a frame (a PDF): the host looks at them
		if(plugins) h->frames_changed();

		for(const auto& el : players)
		{
			value node = wrap(el);
			hook("mediaconnected", 1, &node);
		}

		for(const auto& el : found)
		{
			if(frame_of(el)) continue;
			if(h->frame_connected(el)) continue;
			if(!owner || !doc) continue;

			std::erase_if(blank_frames, [&](const auto& b) { return b.first.expired() || b.first.lock() == el; });

			auto blank = document::parse("<html><head></head><body></body></html>", doc->container());
			if(!blank) continue;

			auto e = std::make_unique<engine>(blank, h, "about:blank", *owner, el);
			e->document_loaded();
			blank_frames.emplace_back(el, std::move(e));
			owner->frame_loaded(el);
		}
	}

	void engine::impl::hold_styles()
	{
		if(!root_frame || root_frame->tasks == 0 || !doc || std::ranges::contains(root_frame->held_styles, doc)) return;

		doc->begin_style_cache_task();
		root_frame->held_styles.push_back(doc);
	}

	void engine::impl::begin_task()
	{
		if(depth == 0 && doc_items_generation != tree_generation) sync_document_items();

		if(depth++ == 0)
		{
			if(doc) doc->begin_style_cache_task();
			style_tasks.push_back(doc);

			// counted across frames, so a nested frame task can't stop the watchdog
			bool first = root_frame && root_frame->tasks++ == 0;
			if(first && root_frame->rt) root_frame->rt->task_started();

			if(!first) hold_styles();

			query_cache.clear();
			forget_class_answers();

			if(first || root_frame != this)
			{
				task_start = std::chrono::steady_clock::now();
				interrupt_reported = false;
			}

			if(first && root_frame != this)
			{
				root_frame->task_start = task_start;
				root_frame->interrupt_reported = false;
			}
		}
	}

	void engine::impl::queue_detached_image(const element::ptr& el)
	{
		if(detached_images.empty() || detached_images.back().lock() != el) detached_images.push_back(el);
	}

	void engine::impl::load_detached_images()
	{
		auto list = std::move(detached_images);
		detached_images.clear();

		std::set<element*> seen;
		for(const auto& weak : list)
		{
			auto el = weak.lock();
			if(!el || !seen.insert(el.get()).second || connected(el)) continue;

			el->parse_attributes();
			const std::string& src = std::static_pointer_cast<el_image>(el)->get_src();
			if(!src.empty()) h->preload_image(src);
		}
	}

	void engine::impl::report_changes()
	{
		const bool layout = changed_layout;
		changed_layout = changed_paint = false;

		if(!loading)
		{
			h->content_changed(layout);
		}
		else if(load_pending)
		{
			// the host has shown the page already: it is told when the deferred scripts are done
			changed_loading = true;
			changed_loading_layout |= layout;
		}
	}

	void engine::impl::end_task()
	{
		jsb::finish_late();
		if(--depth > 0) return;

		report_dom_memory();
		run_jobs();
		jsb::finish_late();

		if(!detached_images.empty()) load_detached_images();
		if(!media_removed.empty()) pause_removed_media();

		if(root_frame && --root_frame->tasks == 0 && root_frame->rt) root_frame->rt->task_ended();

		// The next iframes' contexts (~3 MB each) made again once the page is idle (no timer due within 100 ms, no
		// animation frame asked for): what a tab lost while it was hidden, or all with YURBA_HTML_JS_SPARES_REFILL
		if(!loading && !parent_frame && !worker_self && own_rt)
		{
			const size_t wanted = k_spare_refill ? k_spare_contexts : own_rt->dropped_spares();
			if(own_rt->spare_contexts() < wanted && rafs.empty() && (next_timer_due() < 0 || next_timer_due() - now() > 100))
				own_rt->prewarm_context(wanted);
		}

		if(!rejections.empty()) report_rejections();

		flush_canvas_ops();

		// paint-only style writes: before an inline SVG is rebuilt from its styles, and their damage boxes before
		// the host repaints
		if(doc) doc->flush_paint_styles();
		flush_svgs();
		if(!webgl.empty()) flush_webgl();

		if(changed_layout || changed_paint) report_changes();

		if(!loading && !rafs.empty()) h->animation_frames_requested();
		if(!loading && next_timer_due() >= 0 && !frozen) h->schedule(std::max(0.0, next_timer_due() - now()));

		if(root_frame && (!child_frames.empty() || parent_frame)) root_frame->flush_frames(this);

		if(!style_tasks.empty())
		{
			if(style_tasks.back()) style_tasks.back()->end_style_cache_task();
			style_tasks.pop_back();
		}

		if(root_frame && root_frame->tasks == 0)
		{
			for(const auto& held : std::exchange(root_frame->held_styles, {}))
				held->end_style_cache_task();

			free_dropped_elements();

			// a page with animation frames and events only, whose timers don't lead to run_tasks
			if(!root_frame->frozen && std::chrono::steady_clock::now() - root_frame->collected > std::chrono::milliseconds(100))
			{
				root_frame->collected = std::chrono::steady_clock::now();
				root_frame->h->wake();
			}
		}
	}

	void engine::impl::flush_frames(impl* except)
	{
		if(this != except && depth == 0) flush_svgs();

		if(this != except && depth == 0 && (changed_layout || changed_paint)) report_changes();

		for(auto* c : child_frames)
			c->flush_frames(except);
	}

	auto engine::impl::frame_of(const element::ptr& el) const -> impl*
	{
		for(auto* c : child_frames)
		{
			if(c->alive() && c->frame_element.lock() == el) return c;
		}
		return nullptr;
	}

	auto engine::impl::tree_frame_of(const element::ptr& el) const -> impl*
	{
		if(impl* own = frame_of(el)) return own;

		auto find = [&](auto& find, const impl* in_tree) -> impl*
		{
			for(auto* c : in_tree->child_frames)
			{
				if(impl* f = c->frame_of(el)) return f;
				if(impl* f = find(find, c)) return f;
			}
			return nullptr;
		};

		const impl* root = root_frame ? root_frame : this;
		if(impl* f = root->frame_of(el)) return f;
		return find(find, root);
	}

	auto engine::impl::impl_of(const document::ptr& d) -> impl*
	{
		if(doc == d) return this;

		for(auto* c : child_frames)
		{
			if(impl* f = c->impl_of(d)) return f;
		}
		return nullptr;
	}

	auto engine::impl::engine_of(const element::ptr& el) -> impl*
	{
		if((root_frame == this && child_frames.empty()) || el->in_document(doc)) return this;

		const auto d = el->get_document();
		if(!d || d == doc || !root_frame) return this;

		impl* f = root_frame->impl_of(d);
		return f ? f : this;
	}

	void engine::impl::note_children_of(const element::ptr& el)
	{
		impl* m = engine_of(el);
		if(m == this) return;

		m->dom_generation++;
		m->child_generation++;
	}

	auto engine::impl::engine_to_change(const element::ptr& el) -> impl*
	{
		impl* m = engine_of(el);
		if(m != this)
		{
			// this one's cached queries may hold what is in it
			dom_generation++;
			child_generation++;
		}
		return m;
	}

	bool engine::impl::same_origin(const impl* other) const
	{
		return other && page_origin() == other->page_origin() && page_origin() != "null";
	}

	void engine::impl::run_jobs()
	{
		static const bool at_once = getenv("YURBA_HTML_JS_GC_IN_SCRIPTS") != nullptr;
		if(at_once) rt->pump();

		rt->run_microtasks();
	}

	std::string engine::impl::exception_text(const value& exc)
	{
		context c = cx();

		// A throwing toString or stack getter must not leave an exception pending.
		try_catch inner(c);
		std::string msg = c.to_string(exc);

		if(exc.is_object())
		{
			value stack = c.get(exc, "stack");
			if(stack.is_string())
			{
				std::string s = c.to_string(stack);
				if(!s.empty()) msg = s.compare(0, msg.size(), msg) == 0 ? s : msg + "\n" + s;
			}
		}

		return msg;
	}

	void engine::impl::report_exception(const value& exc)
	{
		std::string msg = exception_text(exc);
		h->console_message(console_error, "Uncaught " + msg);

		if(worker_self && !worker_self->terminated)
		{
			net_event e;
			e.kind = net_event::k_worker_error;
			e.data = "Uncaught " + msg.substr(0, msg.find('\n'));
			e.text = url;
			worker_self->post_to_page(std::move(e));
		}
	}

	void engine::impl::report_exception(const try_catch& tc)
	{
		if(tc.terminated() || !tc.has_caught()) return;

		report_exception(tc.exception());
	}

	void engine::impl::call(const value& fn, const value& this_val, int argc, const value* argv)
	{
		begin_task();
		{
			context c = cx();
			try_catch tc(c);
			value ret = c.call(fn, this_val, argc, argv);
			if(ret.is_exception()) report_exception(tc);
		}
		end_task();
	}

	value engine::impl::frame_window(const value& iframe, bool indexed)
	{
		context c = cx();
		value fn = frame_window_fn.get(c);
		if(!c.is_function(fn)) return value();

		value args[2] = {iframe, c.boolean(indexed)};

		try_catch tc(c);
		value w = c.call(fn, value(), 2, args);
		return w.is_exception() ? value() : w;
	}

	value engine::impl::hook(const char* name, int argc, const value* argv)
	{
		context c = cx();
		value fn = hook_fn.get(c);
		if(!c.is_function(fn)) return value();

		std::vector<value> args;
		args.push_back(c.str(name));
		for(int i = 0; i < argc; i++)
			args.push_back(argv[i]);

		begin_task();
		value ret;
		{
			try_catch tc(c);
			ret = c.call(fn, value(), (int) args.size(), args.data());
			if(ret.is_exception())
			{
				report_exception(tc);
				ret = value();
			}
		}
		end_task();
		return ret;
	}

	void engine::impl::bridge_ports(impl* dst, const context& sc, const value& ports, value& dst_ports, value& ids)
	{
		impl* root = root_frame ? root_frame : this;
		context dc = dst->cx();
		int64_t n = sc.length(ports);

		dst_ports = dc.array();
		ids = sc.array();

		for(uint32_t i = 0; i < n && i < 16; i++)
		{
			uint32_t id = root->next_bridge++;
			root->port_bridges[id] = {this, dst};
			dc.set_index(dst_ports, i, dc.num(id));
			sc.set_index(ids, i, sc.num(id));
		}
	}

	bool engine::impl::frame_running(impl* f)
	{
		bool found = false;
		each_frame(root_frame ? root_frame : this, [&](impl* c) { found = found || c == f; });

		return found && f->alive() && !f->detached;
	}

	void engine::impl::post_hook_task(impl* dst, std::vector<value> args)
	{
		context dc = dst->cx();
		timer_entry t;
		t.id = dst->next_task_id--;
		t.due = dst->now();
		t.interval = 0;
		t.repeat = false;
		t.fn.reset(dc, dst->hook_fn.get(dc));

		for(const value& a : args)
			t.args.emplace_back(dc, a);

		dst->timers.push_back(std::move(t));
		dst->h->schedule(0);
	}

	void engine::impl::update_audible()
	{
		impl* root = root_frame ? root_frame : this;
		bool any = false;

		each_frame(root,
		           [&](impl* f)
		           {
					   for(auto& r : f->media)
					   {
						   if(any) return;
						   auto player = r.second.player.lock();
						   if(player && player->audible()) any = true;
					   }

					   for(auto& a : f->audio)
					   {
						   if(a.second.g->audible()) any = true;
					   }
				   });

		if(any == root->audible) return;
		root->audible = any;
		if(root->alive() && !root->detached) root->h->audible_changed(any);
	}

	html::speech_synth* engine::impl::speech_of()
	{
		if(!speech && doc)
		{
			auto link = std::make_shared<speech_link>();
			link->inbox = inbox;
			speech = media::speech_create(link);
		}

		return speech.get();
	}

	void engine::impl::recorder_event(net_event& e)
	{
		context c = cx();
		if(e.code == 2) recorders.erase(e.op);

		value data = e.code == 1 ? c.array_buffer(e.data) : c.str(e.data);
		value args[3] = {c.str(e.code == 1 ? "data" : "end"), c.int32(e.op), data};
		hook("recorder", 3, args);
	}

	void engine::impl::free_timer(timer_entry& t)
	{
		t.fn.reset();
		t.args.clear();
	}

	// called by the runtime's watchdog during scripts
	bool engine::impl::interrupt_check(bool every_call)
	{
		if(g_js_profiler.enabled) g_js_profiler.sample(cx());
		if(h->interrupted()) return true;
		if(!every_call && (++interrupt_counter & 1023) != 0) return false;

		double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - task_start).count();
		if(ms > task_limit_ms && tasks > 0)
		{
			if(!interrupt_reported) h->console_message(console_error, "Script interrupted: it ran for more than 10 seconds");
			interrupt_reported = true;
			return true;
		}

		return false;
	}

	// network wait doesn't count against the task time limit
	fetch_response engine::impl::fetch_blocking(const fetch_request& req)
	{
		auto start = std::chrono::steady_clock::now();
		auto resp = h->fetch(req);

		auto waited = std::chrono::steady_clock::now() - start;

		code_cache::t_timing.wait_ms += std::chrono::duration<double, std::milli>(waited).count();
		task_start += waited;
		if(root_frame && root_frame != this) root_frame->task_start += waited;
		return resp;
	}

	// reported at the end of the task unless a handler was added meanwhile
	void engine::impl::promise_rejected(const value& promise, const value& reason, bool handled)
	{
		context c = cx();

		if(handled)
		{
			for(auto it = rejections.begin(); it != rejections.end(); ++it)
			{
				if(it->first.get(c).same(promise))
				{
					rejections.erase(it);
					break;
				}
			}
			return;
		}

		rejections.emplace_back(global(c, promise), global(c, reason));
	}

	void engine::impl::report_rejections()
	{
		auto list = std::move(rejections);
		rejections.clear();
		context c = cx();

		for(auto& r : list)
		{
			// the page hears of it first: unhandledrejection, which can take the report off the console
			value args[2] = {r.first.get(c), r.second.get(c)};
			if(c.to_bool(hook("rejection", 2, args))) continue;
			h->console_message(console_error, "Uncaught (in promise) " + exception_text(r.second.get(c)));
		}
	}

	std::string engine::impl::resolve_url(const std::string& base, const std::string& name)
	{
		return html::resolve_url(base, name);
	}

	std::string engine::impl::module_resolve(const char* base, const char* name) const
	{
		std::string ret;

		auto mapped = import_map.find(name);
		if(mapped != import_map.end())
		{
			ret = mapped->second;
		}
		else if(!import_map.empty())
		{
			// backwards: of the matching prefixes, the longest comes first
			for(auto entry = import_map.rbegin(); entry != import_map.rend(); ++entry)
			{
				if(!entry->first.empty() && entry->first.back() == '/' && !strncmp(name, entry->first.c_str(), entry->first.size()))
				{
					ret = entry->second + (name + entry->first.size());
					break;
				}
			}
		}

		if(ret.empty()) ret = resolve_url(base ? base : "", name);
		return ret;
	}

	// false: a ReferenceError is pending
	bool engine::impl::module_source(const context& c, const std::string& module_url, std::string& source)
	{
		std::string error;
		if(csp && !csp->allows_script(module_url, "", "", false, &error))
		{
			h->console_message(console_error, error);
			c.throw_reference_error("could not load module '%s'", module_url.c_str());
			return false;
		}

		// a blob: URL names bytes the page holds itself (bing.com imports its cached modules this way)
		if(module_url.starts_with("blob:"))
		{
			value arg = c.str(module_url);
			value ret = hook("blob", 1, &arg);
			value bytes = ret.is_array() ? c.get_index(ret, 0) : value();
			value buffer;
			size_t offset = 0;
			size_t length = 0;
			size_t size = 0;
			uint8_t* p = nullptr;

			if(!ret.is_array() || !c.typed_array_view(bytes, buffer, offset, length) || !c.array_buffer_data(buffer, p, size) ||
			   offset + length > size)
			{
				c.throw_reference_error("could not load module '%s'", module_url.c_str());
				return false;
			}

			source.assign((const char*) p + offset, length);
			return true;
		}

		fetch_request req;
		req.url = module_url;
		req.initiator = "script";

		auto resp = fetch_blocking(req);
		if(!resp.ok())
		{
			c.throw_reference_error("could not load module '%s'", module_url.c_str());
			return false;
		}

		source = std::move(resp.body);
		return true;
	}

	void engine::impl::eval_script(const std::string& code, const std::string& filename, bool module, int line, int column)
	{
		begin_task();
		{
			context c = cx();
			try_catch tc(c);
			if(!rt->run_script(c, code, filename, module, line, column)) report_exception(tc);
		}
		end_task();
	}
} // namespace yurba::html::js
