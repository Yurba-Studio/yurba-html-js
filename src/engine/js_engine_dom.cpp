#include "js_engine_impl.h"

namespace yurba::html::js
{
	element::ptr engine::impl::arg_node(const context& ctx, const value& v)
	{
		auto* nd = self(ctx)->node_of(v);
		return nd ? nd->el : nullptr;
	}

	// the wrapper's own pointer, no copy: the argument keeps the wrapper alive for the call, and a copy costs two
	// atomic writes per DOM call
	const element::ptr& engine::impl::arg_node_ref(const context& ctx, const value& v)
	{
		static const element::ptr none;
		auto* nd = self(ctx)->node_of(v);
		return nd ? nd->el : none;
	}

	const element::ptr& engine::impl::no_node()
	{
		static const element::ptr none;
		return none;
	}

	value engine::impl::n_root(const args& in)
	{
		const element::ptr root = self(in.cx)->doc->root();
		return wrap_fast(in, root.get());
	}

	value engine::impl::n_set_protos(const args& in)
	{
		impl* m = self(in.cx);
		if(in.argc < 1 || !in[0].is_object()) return value();

		value obj = in[0];
		std::vector<std::string> keys;
		if(!in.cx.own_keys(obj, keys)) return value::exception();

		m->proto_ctors.clear();
		m->last_ctor = nullptr;
		m->ctor_by_proto.clear();

		for(const auto& key : keys)
		{
			value proto = in.cx.get(obj, key.c_str());
			if(proto.is_exception()) return proto;
			m->protos[key] = global(in.cx, proto);
		}

		return value();
	}

	// brand check across the page's windows; instanceof Node covers only one
	value engine::impl::n_is_node(const args& in)
	{
		return in.cx.boolean(in.argc > 0 && arg_node(in.cx, in[0]) != nullptr);
	}

	int engine::impl::node_type(const element* el)
	{
		if(el->is_comment()) return node_comment;
		if(el->is_text()) return node_text;
		if(el->get_tagName()[0] == '#') return node_fragment;
		return node_element;
	}

	value engine::impl::n_node_type(const args& in)
	{
		node_data* nd = in.argc > 0 ? self(in.cx)->node_of(in[0]) : nullptr;
		if(!nd || !nd->el) return in.cx.throw_type_error("Illegal invocation");

		return in.cx.int32(node_type(nd->el.get()));
	}

	// nodeType, or 0 for non-nodes: lets insertBefore() check and read it in one call
	value engine::impl::n_node_type_of(const args& in)
	{
		node_data* nd = in.argc > 0 ? self(in.cx)->node_of(in[0]) : nullptr;
		return in.cx.int32(nd && nd->el ? node_type(nd->el.get()) : 0);
	}

	value engine::impl::n_tag_name(const args& in)
	{
		NODE_ARG(el, 0);
		return in.cx.str(el->get_tagName());
	}

	// the node's existing wrapper from the call's context; wrap() makes one if missing
	value engine::impl::wrap_fast(const args& in, element* e)
	{
		if(!e) return value::null();
		if(auto* nd = static_cast<node_data*>(e->script_data())) return jsb::wrapper_class::object(in.cx, nd);
		return self(in.cx)->wrap(e->shared_from_this());
	}

	value engine::impl::n_parent(const args& in)
	{
		NODE_ARG(el, 0);

		element* p = el->parent_ptr();
		while(p && hidden(p))
			p = p->parent_ptr();

		return wrap_fast(in, p);
	}

	value engine::impl::nodes_array(impl* m, const std::vector<element::ptr>& nodes)
	{
		return m->cx().array_of(nodes.size(), [&](size_t i) { return m->wrap(nodes[i]); });
	}

	value engine::impl::n_child_nodes(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		if(el->is_text() || el->is_comment()) return in.cx.array();

		return nodes_array(m, m->child_nodes(el));
	}

	child_list::const_iterator engine::impl::run_start(const child_list& children, child_list::const_iterator it)
	{
		while(it != children.begin() && !(*it)->script_data())
		{
			auto prev = std::prev(it);
			if(!is_piece(*prev)) break;
			it = prev;
		}
		return it;
	}

	value engine::impl::n_sibling(const args& in)
	{
		NODE_ARG(el, 0);

		int32_t dir = 1;
		if(in.argc > 1) in.cx.to_int32(dir, in[1]);

		// nextElementSibling / previousElementSibling: skip non-elements in one call
		const bool elements = in.argc > 2 && in.cx.to_bool(in[2]);

		return wrap_fast(in, sibling_of(self(in.cx), el, dir, elements));
	}

	// the sibling script sees (a text run is one node), nullptr for none
	element* engine::impl::sibling_of(impl* /*m*/, const element::ptr& el, int32_t dir, bool elements)
	{
		element* parent = el->parent_ptr();
		if(!parent) return nullptr;

		// the child list links through its children: the position is found without a search
		const auto& list = parent->children();
		auto it = find_child(list, el);
		if(it == list.end()) return nullptr;

		if(elements)
		{
			if(dir > 0)
			{
				for(++it; it != list.end(); ++it)
				{
					if(!hidden(*it) && !(*it)->is_text() && !(*it)->is_comment()) return it->get();
				}
			}
			else
			{
				while(it != list.begin())
				{
					--it;
					if(!hidden(*it) && !(*it)->is_text() && !(*it)->is_comment()) return it->get();
				}
			}

			return nullptr;
		}

		if(dir > 0)
		{
			bool in_run = is_piece(el);
			for(++it; it != list.end(); ++it)
			{
				if(hidden(*it))
				{
					in_run = false;
					continue;
				}

				if(in_run && is_piece(*it) && !(*it)->script_data()) continue;
				return it->get();
			}
			return nullptr;
		}

		while(it != list.begin())
		{
			--it;
			if(hidden(*it)) continue;
			if(is_piece(*it)) it = run_start(list, it);
			return it->get();
		}

		return nullptr;
	}

	// document.head (which 0) and document.body (1: the first body or frameset child) of a root in one call
	value engine::impl::n_section_child(const args& in)
	{
		NODE_ARG(el, 0);
		const bool body = in.argc > 1 && in.cx.to_bool(in[1]);

		if(el->is_text() || el->is_comment()) return value::null();

		for(const auto& child : el->children())
		{
			if(hidden(child) || node_type(child.get()) != node_element) continue;

			const string_id tag = child->tag();
			if(body ? tag == _body_ || tag == _frameset_ : tag == _head_) return wrap_fast(in, child.get());
		}

		return value::null();
	}

	value engine::impl::n_edge_child(const args& in)
	{
		NODE_ARG(el, 0);
		bool last = in.argc > 1 && in.cx.to_bool(in[1]);
		return wrap_fast(in, edge_child_of(el.get(), last));
	}

	// the first or last child script sees, nullptr for none
	element* engine::impl::edge_child_of(element* el, bool last)
	{
		if(el->is_text() || el->is_comment()) return nullptr;

		const auto& children = el->children();

		if(!last)
		{
			for(auto it = children.begin(); it != children.end(); ++it)
			{
				if(!hidden(*it)) return it->get();
			}
			return nullptr;
		}

		for(auto it = children.end(); it != children.begin();)
		{
			--it;
			if(hidden(*it)) continue;
			if(is_piece(*it)) it = run_start(children, it);
			return it->get();
		}

		return nullptr;
	}

	// native DOM members (dom/30-fast.js)
	// The members pages use in hot loops (tree walks, attributes) are native functions on the prototypes, with no
	// JavaScript between the member and the engine: a conform dispatcher, a binding guard and an arity wrapper sat
	// on each, and they were most of the 4-12x of Chrome's time per call. Each answers for an engine node in a
	// plain light tree and otherwise calls the JavaScript version it replaced (its function data), so every other
	// case (shadow trees, other receivers, odd arguments, errors) behaves as before.
	// The function each native member replaced is found by its index (the native's data) in this context's table
	// (__yhFastFallbacks, read as the context starts): data that is a function would make the startup snapshot
	// keep a copy of it, and of its context, apart from the page's.
	void engine::impl::fast_fallback(const v8::FunctionCallbackInfo<v8::Value>& info)
	{
		v8::Local<v8::Value> data = info.Data();
		if(!data->IsInt32()) return;

		v8::Isolate* iso = info.GetIsolate();
		v8::Local<v8::Context> ctx = iso->GetCurrentContext();
		context c(iso, ctx);
		impl* m = self(c);
		if(!m) return;

		value table = m->fast_fallbacks.get(c);
		if(!table.is_object()) return;

		v8::Local<v8::Value> fn;
		if(!table.local().As<v8::Object>()->Get(ctx, static_cast<uint32_t>(data.As<v8::Int32>()->Value())).ToLocal(&fn) ||
		   !fn->IsFunction())
			return;

		const int n = info.Length();
		v8::Local<v8::Value> stack_args[4];
		std::vector<v8::Local<v8::Value>> heap_args;
		v8::Local<v8::Value>* argv = stack_args;

		if(n > 4)
		{
			heap_args.resize(n);
			argv = heap_args.data();
		}

		for(int i = 0; i < n; i++)
			argv[i] = info[i];

		v8::Local<v8::Value> r;
		if(fn.As<v8::Function>()->Call(ctx, info.This(), n, argv).ToLocal(&r)) info.GetReturnValue().Set(r);
	}

	// The light tree is the engine's around el (p: its parent script sees): no shadow host, slotted node or slot.
	// Each is marked in the engine as the script makes it (shadowHost, shadowMark), so this is a superset of
	// what dom.js's lightSensitive() tests.
	bool engine::impl::light_plain(const element* el, const element* p)
	{
		return el->shadow_scope() == 0 && !el->is_slotted() && !(p && (p->shadow_scope() != 0 || p->tag() == _slot_));
	}

	element* engine::impl::shown_parent(const element* el)
	{
		element* p = el->parent_ptr();
		while(p && hidden(p))
			p = p->parent_ptr();
		return p;
	}

	bool engine::impl::fast_node_type(const fast_call& c, node_data* nd)
	{
		const int type = node_type(nd->el.get());
		if(c.m()->data_kinds && (type == node_text || type == node_comment)) return false;

		c.info.GetReturnValue().Set(static_cast<int32_t>(type));
		return true;
	}

	bool engine::impl::fast_is_connected(const fast_call& c, node_data* nd)
	{
		const bool in_page = connected(nd->el);
		if(!in_page)
		{
			// in a document made by a script, maybe: dom.js knows
			element* top = nd->el.get();
			while(element* p = top->parent_ptr())
				top = p;

			const auto* data = static_cast<const node_data*>(top->script_data());
			if(data && (data->heard & node_data::k_foreign)) return false;
		}

		c.info.GetReturnValue().Set(in_page);
		return true;
	}

	bool engine::impl::fast_parent_node(const fast_call& c, node_data* nd)
	{
		element* el = nd->el.get();
		element* p = shown_parent(el);
		if(!light_plain(el, p)) return false;

		// an XML document keeps its nodes in a fragment
		if(p && node_type(p) == node_fragment) return false;

		// the root element's parent is the document, a script object
		if(!p && el == c.m()->doc->root().get())
		{
			value d = c.m()->document_obj.get(c.cx());
			if(!d.is_object()) return false;
			c.info.GetReturnValue().Set(d.local());
			return true;
		}

		// the root of a document made by a script
		if(!p && (nd->heard & node_data::k_foreign)) return false;

		c.ret(p);
		return true;
	}

	bool engine::impl::fast_parent_element(const fast_call& c, node_data* nd)
	{
		element* el = nd->el.get();
		element* p = shown_parent(el);
		if(!light_plain(el, p)) return false;

		c.ret(p && node_type(p) == node_element ? p : nullptr);
		return true;
	}

	// an element's attribute, as get_attr() without a std::string made of the name for each look-up
	const char* engine::impl::attr_of(const element* el, std::string_view name)
	{
		for(const auto& [k, v] : el->attributes())
		{
			if(k == name) return v.c_str();
		}

		return nullptr;
	}

	// getAttribute()'s name: its argument ASCII-lowercased. Anything else (no argument, not a string, non-ASCII,
	// which toLowerCase() maps further) is the JavaScript version's.
	bool engine::impl::attr_name_arg(const fast_call& c, char (&buf)[64], bool& lowered)
	{
		if(c.info.Length() < 1) return false;

		v8::Local<v8::Value> v = c.info[0];
		if(!v->IsString()) return false;

		v8::Local<v8::String> s = v.As<v8::String>();
		const int n = s->Length();
		if(n <= 0 || n >= (int) sizeof(buf)) return false;

		uint16_t wide[64];
		s->Write(c.iso, 0, (uint32_t) n, wide);
		for(int i = 0; i < n; i++)
		{
			uint16_t ch = wide[i];
			if(ch >= 0x80) return false;

			const bool upper = ch >= 'A' && ch <= 'Z';
			lowered = lowered || upper;
			buf[i] = (char) (upper ? ch + 32 : ch);
		}

		buf[n] = 0;
		return true;
	}

	bool engine::impl::find_attribute(const fast_call& c, const element* el, const char*& text)
	{
		char name[64];
		bool lowered = false;
		if(node_type(el) != node_element || !attr_name_arg(c, name, lowered)) return false;

		const auto* attr = attr_key::find_qualified(el->attributes(), name);
		text = attr ? attr->second.c_str() : nullptr;
		if(!lowered) return true;

		// the name with its capitals may be there as well, which only a key of attr_key.h can hold
		return !std::ranges::any_of(el->attributes(), [&](const auto& a)
		                            { return attr_key::encoded(a.first) && (!text || a.first[1] == attr_key::k_cased); });
	}

	bool engine::impl::fast_get_attribute(const fast_call& c, node_data* nd)
	{
		const char* text = nullptr;
		if(!find_attribute(c, nd->el.get(), text)) return false;
		c.ret_text(text, true);
		return true;
	}

	bool engine::impl::fast_has_attribute(const fast_call& c, node_data* nd)
	{
		const char* text = nullptr;
		if(!find_attribute(c, nd->el.get(), text)) return false;
		c.info.GetReturnValue().Set(text != nullptr);
		return true;
	}

	// createElement(tag) with a plain ASCII name and no options. A custom element's name has a hyphen, so a name
	// without one is never upgraded; one with, options, a non-ASCII or invalid name are the JavaScript version's.
	bool engine::impl::fast_create_element(const fast_call& c, node_data*)
	{
		const int argc = c.info.Length();
		if(argc < 1 || (argc > 1 && !c.info[1]->IsNullOrUndefined())) return false;

		// an XML document makes elements of its own
		if(c.m()->tree_watch & watch_names)
		{
			value d = c.m()->document_obj.get(c.cx());
			if(!d.is_object() || c.info.This() != d.local()) return false;
		}

		v8::Local<v8::Value> v = c.info[0];
		if(!v->IsString()) return false;

		v8::Local<v8::String> s = v.As<v8::String>();
		const int n = s->Length();
		if(n <= 0 || n >= 64) return false;

		uint16_t wide[64];
		char tag[64];
		s->Write(c.iso, 0, (uint32_t) n, wide);

		for(int i = 0; i < n; i++)
		{
			const uint16_t ch = wide[i];
			const bool letter = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
			// the name dom.js checks for: [a-zA-Z_:][a-zA-Z0-9:_.-]*, the hyphen left to it
			if(!letter && ch != '_' && ch != ':' && (i == 0 || !((ch >= '0' && ch <= '9') || ch == '.'))) return false;
			tag[i] = (char) (ch >= 'A' && ch <= 'Z' ? ch + 32 : ch);
		}
		tag[n] = 0;

		impl* m = c.m();
		string_map attrs;
		auto el = m->doc->create_element(tag, attrs);
		if(!el)
		{
			c.info.GetReturnValue().SetNull();
			return true;
		}

		value w = m->wrap(el);
		if(!w.is_exception() && !w.local().IsEmpty()) c.info.GetReturnValue().Set(w.local());
		return true;
	}

	value engine::impl::n_tree_watch(const args& in)
	{
		impl* m = self(in.cx);
		const int bit = in.cx.to_int32(in[0]);
		m->tree_watch = in.cx.to_bool(in[1]) ? m->tree_watch | bit : m->tree_watch & ~bit;
		return value();
	}

	auto engine::impl::node_arg(const fast_call& c, int i) -> node_data*
	{
		if(i >= c.info.Length()) return nullptr;

		v8::Local<v8::Value> v = c.info[i];
		return v->IsObject() ? static_cast<node_data*>(jsb::wrapper_class::unwrap_node(c.iso, v.As<v8::Object>())) : nullptr;
	}

	// the text to set, null for none; false when its conversion may run script
	bool engine::impl::text_arg(const fast_call& c, std::string& text)
	{
		if(c.info.Length() < 1) return false;

		v8::Local<v8::Value> v = c.info[0];
		if(v->IsNull()) return true;
		if(!v->IsString() && !v->IsNumber() && !v->IsBoolean()) return false;

		text = c.cx().to_string(value(v));
		return true;
	}

	bool engine::impl::custom_candidate(const element* el)
	{
		const html_tag* t = el->as_html_tag();
		if(!t) return false;

		// the engine's own boxes (::before, a field's text) have names that start with a hyphen
		const char* name = _s(t->tag()).c_str();
		return (*name != '-' && std::strchr(name, '-') != nullptr) || t->get_attr("is") != nullptr;
	}

	// el and what is in it: no script, link or style (scripts), no custom element (custom), and not too many to look at
	bool engine::impl::plain_subtree(const element* el, bool scripts, bool custom, int& budget, std::vector<element*>* styles)
	{
		if(el->is_text() || el->is_comment()) return true;
		if(--budget < 0) return false;

		const auto tag = el->tag();
		if(tag == _style_ && styles && !el->get_attr("type"))
			styles->push_back(const_cast<element*>(el));
		else if(scripts && (tag == _script_ || tag == _link_ || tag == _style_))
			return false;
		if(custom && custom_candidate(el)) return false;

		// a sheet of a template or a drawing is dom.js's
		if(tag == _template_ || tag == _svg_) styles = nullptr;

		return std::ranges::all_of(el->children(), [&](const auto& e) { return plain_subtree(e.get(), scripts, custom, budget, styles); });
	}

	bool engine::impl::plain_insert(const element* parent, const element* node, std::vector<element*>& styles, bool custom) const
	{
		int budget = 256;
		const bool loads = (tree_watch & (watch_loaded | watch_names)) == watch_loaded;
		const bool refuse_custom = !custom && (tree_watch & watch_custom);
		if(!plain_subtree(node, true, refuse_custom, budget, loads ? &styles : nullptr)) return false;
		if(styles.empty()) return true;

		for(const element* p = parent; p; p = p->parent_ptr())
		{
			if(p->tag() == _template_ || p->tag() == _svg_) return false;
		}
		return true;
	}

	void engine::impl::queue_style_loads(const std::vector<element*>& styles)
	{
		if(styles.empty()) return;
		if(style_loads.empty()) post_hook_task(this, {cx().str("styleloads")});

		for(element* el : styles)
			style_loads.push_back(el->shared_from_this());
	}

	// (heard): the elements to fire load at. Without heard, no listener for load anywhere, those with an onload attribute.
	value engine::impl::n_take_style_loads(const args& in)
	{
		impl* m = self(in.cx);
		const bool heard = in.argc > 0 && in.cx.to_bool(in[0]);
		const auto list = std::exchange(m->style_loads, {});

		std::vector<element::ptr> found;
		for(const auto& w : list)
		{
			auto el = w.lock();
			if(el && (heard || el->get_attr("onload"))) found.push_back(std::move(el));
		}
		return nodes_array(m, found);
	}

	// el in the document may have a custom element in it, whose disconnectedCallback dom.js calls
	bool engine::impl::custom_inside(const element::ptr& el) const
	{
		int budget = 256;
		return (tree_watch & watch_custom) && connected(el) && !plain_subtree(el.get(), false, true, budget);
	}

	bool engine::impl::focus_inside(const element* el)
	{
		const impl* f = root_frame->focus_frame;
		if(f && f != this) return true;

		for(const element* e = doc->focused().get(); e; e = e->parent_ptr())
		{
			if(e == el) return true;
		}
		return false;
	}

	// Whether light children are in a slot of the shadow tree with this scope, el's own or one under it; out gets them
	static bool slotted_in(const element* el, int scope, std::vector<element::ptr>* out)
	{
		const bool slot = el->tag() == _slot_ && el->tree_scope() == scope;
		bool found = false;

		for(const auto& child : el->children())
		{
			if(slot && child->is_slotted())
			{
				// a further piece of a text has no node of its own
				if(!child->script_data()) continue;
				found = true;
				if(out) out->push_back(child);
			}
			else if(slotted_in(child.get(), scope, out))
				found = true;

			if(found && !out) return true;
		}
		return found;
	}

	// remove() (Self) and removeChild(node)
	template<bool Self>
	bool engine::impl::fast_remove(const fast_call& c, node_data* nd)
	{
		impl* m = c.m();
		node_data* child = Self ? nd : node_arg(c, 0);
		if(!child || !m->tree_quiet()) return false;

		const element::ptr node = child->el;
		element* p = node->parent_ptr();
		if(!p || hidden(p) || (!Self && p != nd->el.get()) || node_type(p) != node_element || !light_plain(node.get(), p)) return false;
		if(m->focus_inside(node.get()) || m->custom_inside(node)) return false;

		// those stay in the host (freeSlotted)
		if(const int scope = (m->tree_watch & watch_shadow) ? node->tree_scope() : 0; scope != 0 && slotted_in(node.get(), scope, nullptr))
			return false;

		m->remove_node(p->shared_from_this(), node);
		if constexpr(!Self) c.info.GetReturnValue().Set(c.info[0]);
		return true;
	}

	// textContent of an element or a text; a script's, and a host's or a slot's light children are dom.js's
	bool engine::impl::fast_set_text_content(const fast_call& c, node_data* nd)
	{
		const element::ptr el = nd->el;
		const int type = node_type(el.get());
		if(type == node_text) return fast_set_data(c, nd);

		impl* m = c.m();
		if(type != node_element || !m->tree_quiet() || el->shadow_scope() != 0 || el->tag() == _slot_ || el->tag() == _script_)
			return false;
		if(m->focus_inside(el.get()) || m->custom_inside(el)) return false;
		if(const int scope = (m->tree_watch & watch_shadow) ? el->tree_scope() : 0; scope != 0 && slotted_in(el.get(), scope, nullptr))
			return false;

		std::string text;
		if(!text_arg(c, text)) return false;

		m->set_text_now(nd, text);
		return true;
	}

	bool engine::impl::fast_set_data(const fast_call& c, node_data* nd)
	{
		impl* m = c.m();
		std::string text;
		if(node_type(nd->el.get()) != node_text || !m->tree_quiet() || !text_arg(c, text)) return false;

		m->set_data_now(nd, text);
		return true;
	}

	// an attribute dom.js's attributeChanged() does something for
	static bool scripted_attr(std::string_view name)
	{
		static constexpr std::string_view names[] = {"style",     "disabled", "tabindex", "contenteditable", "hidden", "open",
		                                             "popover",   "src",      "loop",     "preload",         "type",   "popovertarget",
		                                             "commandfor"};
		return name.starts_with("on") || name.starts_with("aria-") || std::ranges::find(names, name) != std::end(names);
	}

	bool engine::impl::fast_remove_attribute(const fast_call& c, node_data* nd)
	{
		impl* m = c.m();
		const element::ptr el = nd->el;
		char name[64];
		bool lowered = false;
		if(node_type(el.get()) != node_element || (m->tree_watch & (watch_observers | watch_attr_nodes))) return false;
		if(!attr_name_arg(c, name, lowered) || lowered || scripted_attr(name)) return false;
		if((m->tree_watch & watch_custom) && custom_candidate(el.get())) return false;

		const auto* attr = attr_key::find_qualified(el->attributes(), name);
		if(!attr) return true;
		if(attr_key::encoded(attr->first)) return false;

		const std::string old = attr->second.c_str();
		m->remove_attr_now(c.cx(), el, name);
		attr_changed_now(c.cx(), el, name, old, "");
		return true;
	}

	// (name, names): what the custom element observes
	value engine::impl::n_custom_observed(const args& in)
	{
		if(in.argc < 2) return value();

		std::vector<std::string> names;
		for(int64_t at = 0, n = in.cx.length(in[1]); at < n; at++)
			names.push_back(in.cx.to_string(in.cx.get_index(in[1], (uint32_t) at)));

		self(in.cx)->custom_observed[_id(in.cx.to_string(in[0]))] = std::move(names);
		return value();
	}

	// setAttribute(name, value) where attributeChanged() of dom.js has nothing to do but tell a custom element
	bool engine::impl::fast_set_attribute(const fast_call& c, node_data* nd)
	{
		impl* m = c.m();
		const element::ptr el = nd->el;
		char name[64];
		bool lowered = false;
		if(c.info.Length() < 2 || node_type(el.get()) != node_element || (m->tree_watch & (watch_observers | watch_attr_nodes)))
			return false;
		if(!attr_name_arg(c, name, lowered) || lowered || scripted_attr(name)) return false;

		// anything else runs script for its text
		v8::Local<v8::Value> given = c.info[1];
		if(!given->IsString() && !given->IsNumber() && !given->IsBoolean() && !given->IsNullOrUndefined()) return false;

		bool observed = false;
		if((m->tree_watch & watch_custom) && custom_candidate(el.get()))
		{
			// a customized built-in, and what dom.js does for form-associated elements
			if(el->get_attr("is") || name_in(name, {"is", "form"})) return false;

			const auto it = m->custom_observed.find(el->tag());
			observed = it != m->custom_observed.end() && std::ranges::contains(it->second, name);
		}

		const auto* attr = attr_key::find_qualified(el->attributes(), name);
		if(attr ? attr_key::encoded(attr->first) : !attr_key::valid_name(name)) return false;

		const context cx = c.cx();
		const std::string text = cx.to_string(value(given));
		const std::string old = attr ? attr->second.c_str() : "";

		v8::Local<v8::Value> old_value = v8::Null(c.iso);
		if(observed && attr) old_value = m->attr_strings.get(c.iso, old.c_str());

		if(!attr || old != text)
		{
			set_attr_now(cx, el, name, text);
			attr_changed_now(cx, el, name, old, text);
		}
		if(!observed) return true;

		value fn = m->custom_changed.get(cx);
		if(!fn.is_object() || old_value.IsEmpty()) return true;

		v8::Local<v8::Value> new_value = given;
		if(!given->IsString()) new_value = m->attr_strings.get(c.iso, text.c_str());
		if(new_value.IsEmpty()) return true;

		// it reports what the callback throws; an exception that is left (a stopped script) goes on to the caller
		v8::Local<v8::Value> argv[] = {c.info.This(), c.info[0], old_value, new_value};
		(void) fn.local().As<v8::Function>()->Call(cx.raw(), v8::Undefined(c.iso), 4, argv);
		return true;
	}

	bool engine::impl::fast_checked(const fast_call& c, node_data* nd)
	{
		const html_tag* tag = nd->el->as_html_tag();
		if(!tag || tag->tag() != _input_) return false;

		c.info.GetReturnValue().Set(tag->checked());
		return true;
	}

	bool engine::impl::fast_set_checked(const fast_call& c, node_data* nd)
	{
		if(nd->el->tag() != _input_ || c.info.Length() < 1 || !c.info[0]->IsBoolean()) return false;

		auto ctl = control_of(nd->el);
		if(!ctl) return false;

		for(const auto& changed : ctl->change_checked(c.info[0]->IsTrue()))
			attr_changed_now(c.cx(), changed, "checked", "", "");
		return true;
	}

	// (element, token, want): DOMTokenList's changeClass() in 01-core.js
	value engine::impl::n_change_class(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		if(m->tree_watch & (watch_observers | watch_attr_nodes)) return in.cx.int32(-1);
		if((m->tree_watch & watch_custom) && custom_candidate(el.get())) return in.cx.int32(-1);

		static constexpr std::string_view spaces = " \t\n\f\r";
		const std::string token = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		if(token.empty() || token.find_first_of(spaces) != std::string::npos) return in.cx.int32(-1);

		const auto attr = el->attributes().find("class");
		const std::string old = attr != el->attributes().end() ? attr->second.c_str() : "";

		bool has = false;
		std::vector<std::string_view> others;
		for(size_t at = old.find_first_not_of(spaces); at != std::string::npos;)
		{
			const size_t end = std::min(old.find_first_of(spaces, at), old.size());
			const std::string_view one = std::string_view(old).substr(at, end - at);
			if(one == token)
				has = true;
			else if(!std::ranges::contains(others, one))
				others.push_back(one);
			at = old.find_first_not_of(spaces, end);
		}

		const int want = in.argc > 2 ? in.cx.to_int32(in[2]) : -1;
		const bool on = want < 0 ? !has : want == 1;
		if(on == has) return in.cx.int32(on);

		if(on) others.push_back(token);
		std::string text;
		for(const auto one : others)
		{
			if(!text.empty()) text += ' ';
			text += one;
		}

		set_attr_now(in.cx, el, "class", text);
		attr_changed_now(in.cx, el, "class", old, text);
		return in.cx.int32(on);
	}

	bool engine::impl::plain_move(const element::ptr& node)
	{
		const element* p = node->parent_ptr();
		if(!p) return true;

		const int type = node_type(p);
		if(type != node_element && (type != node_fragment || (tree_watch & watch_names))) return false;
		if(hidden(p) || !node->in_document(doc) || !light_plain(node.get(), p) || focus_inside(node.get())) return false;
		if((tree_watch & watch_shadow) && node->tree_scope() != 0) return false;

		int budget = 256;
		return !(tree_watch & watch_custom) || plain_subtree(node.get(), false, true, budget);
	}

	// appendChild(node), insertBefore(node, ref). What dom.js does around an insert is for observers, ranges, the focus, a
	// host's children and, in the document, for scripts, sheets and custom elements: all those are the JavaScript version's.
	template<bool WithRef>
	bool engine::impl::fast_insert(const fast_call& c, node_data* nd)
	{
		impl* m = c.m();
		if(!m->tree_quiet() || c.info.Length() < (WithRef ? 2 : 1)) return false;

		node_data* child = node_arg(c, 0);
		if(!child || child == nd) return false;

		// copies: the insert can give a text's wrapper another element
		const element::ptr parent = nd->el;
		const element::ptr node = child->el;

		element::ptr ref;
		if constexpr(WithRef)
		{
			if(!c.info[1]->IsNull())
			{
				node_data* at = node_arg(c, 1);
				if(!at || at->el->parent_ptr() != parent.get()) return false;
				ref = at->el;
			}
		}

		value r;
		if(!m->insert_plain(c.cx(), parent, node, ref, value(c.info[0]), false, r)) return false;
		if(!r.is_exception()) c.info.GetReturnValue().Set(c.info[0]);
		return true;
	}

	bool engine::impl::insert_plain(const context& cx, const element::ptr& parent, const element::ptr& node, const element::ptr& ref,
	                                const value& wrapper, bool custom, value& result)
	{
		const int type = node_type(node.get());
		if(node_type(parent.get()) != node_element || (type != node_element && type != node_text && type != node_fragment)) return false;

		const bool moves = node->parent_ptr() != nullptr;
		if(moves && (custom || !plain_move(node))) return false;

		const bool shadows = (tree_watch & watch_shadow) != 0;
		if(shadows && (parent->shadow_scope() != 0 || parent->tag() == _slot_)) return false;

		std::vector<element*> styles;
		if(type != node_text && connected(parent) && !plain_insert(parent.get(), node.get(), styles, custom)) return false;
		if(moves && !styles.empty()) return false;

		// it may have been in a shadow tree or a slot
		if(shadows && type == node_fragment)
		{
			for(const auto& e : node->children())
				e->set_scope_mark(0, false);
		}
		else if(shadows)
		{
			node->set_scope_mark(0, false);
		}

		result = insert_node(cx, parent, node, ref, wrapper, false);
		if(!result.is_exception()) queue_style_loads(styles);
		return true;
	}

	// (parent, element): insert_plain() at the end of parent. False when it is dom.js's; else the elements that can be custom
	// ones, or null when the parent is outside the document.
	value engine::impl::n_insert_custom(const args& in)
	{
		impl* m = self(in.cx);
		const element::ptr parent = in.argc > 0 ? arg_node(in.cx, in[0]) : nullptr;
		const element::ptr node = in.argc > 1 ? arg_node(in.cx, in[1]) : nullptr;
		if(!parent || !node || parent == node || !m->tree_quiet()) return value::boolean(false);

		value r;
		if(!m->insert_plain(in.cx, parent, node, nullptr, in[1], true, r)) return value::boolean(false);
		if(r.is_exception()) return r;

		return connected(parent) ? nodes_array(m, custom_candidates(node)) : value::null();
	}

	void engine::impl::take_node(const context& cx, const element::ptr& to, const element::ptr& node, const value& wrapper)
	{
		const element::ptr from = node->parent();

		// a text that was styled is made again, as is one of several pieces
		const bool text = node->is_text();
		if((from && connected(from)) || (text && (!from || from->initialized() || run_pieces(node).size() != 1)))
		{
			insert_node(cx, to, node, nullptr, wrapper, false);
			return;
		}

		if(from)
		{
			from->removeChild(node);
			unlink(from, node);
		}
		to->appendChild(node);
	}

	bool engine::impl::put_nodes(const fast_call& c, node_data* nd, bool replace)
	{
		impl* m = c.m();
		const element::ptr parent = nd->el;
		const int count = c.info.Length();
		const bool shadows = (m->tree_watch & watch_shadow) != 0;

		if(node_type(parent.get()) != node_element || !m->tree_quiet() || !parent->in_document(m->doc)) return false;
		if(parent->shadow_scope() != 0 || parent->tag() == _slot_ || parent->tag() == _script_) return false;

		if(replace)
		{
			if(m->focus_inside(parent.get()) || m->custom_inside(parent)) return false;
			if(const int scope = shadows ? parent->tree_scope() : 0; scope != 0 && slotted_in(parent.get(), scope, nullptr)) return false;
		}

		const bool in_page = connected(parent);
		std::vector<element::ptr> nodes;
		nodes.reserve(count);

		for(int i = 0; i < count; i++)
		{
			node_data* child = node_arg(c, i);
			if(!child || child == nd) return false;

			const element::ptr& node = child->el;
			const int type = node_type(node.get());
			if((type != node_element && type != node_text) || !node->in_document(m->doc) || !m->plain_move(node)) return false;

			std::vector<element*> styles;
			if(type == node_element && in_page && (!m->plain_insert(parent.get(), node.get(), styles) || !styles.empty())) return false;

			// the JavaScript version throws
			for(const element* p = node->children().empty() ? nullptr : parent.get(); p; p = p->parent_ptr())
			{
				if(p == node.get()) return false;
			}
			nodes.push_back(node);
		}

		// a node given twice
		std::vector<const element*> sorted;
		sorted.reserve(nodes.size());
		for(const auto& node : nodes)
			sorted.push_back(node.get());

		std::ranges::sort(sorted);
		if(std::ranges::adjacent_find(sorted) != sorted.end()) return false;

		const context cx = c.cx();
		element::ptr put;
		if(count == 1)
		{
			put = nodes.front();
			if(shadows) put->set_scope_mark(0, false);
		}
		else if(count > 1)
		{
			items_sync sync{m};
			put = m->doc->create_element("#fragment", string_map());

			element::ptr last;
			auto left = [m](const element::ptr& from)
			{
				if(!from) return;
				m->doc->children_changed(from);
				m->svg_changed(from);
			};

			for(int i = 0; i < count; i++)
			{
				const element::ptr from = nodes[i]->parent();
				if(from != last)
				{
					left(last);
					last = from;
				}

				if(shadows) nodes[i]->set_scope_mark(0, false);
				m->take_node(cx, put, nodes[i], value(c.info[i]));
			}
			left(last);

			m->dom_generation++;
			m->child_generation++;
			m->noted_children++;
		}

		if(replace) m->remove_children(parent);
		if(put) m->insert_node(cx, parent, put, nullptr, value(c.info[0]), false);

		c.info.GetReturnValue().SetUndefined();
		return true;
	}

	// append(...nodes) and replaceChildren(...nodes); strings are the JavaScript version's
	bool engine::impl::fast_append(const fast_call& c, node_data* nd)
	{
		if(c.info.Length() != 1) return put_nodes(c, nd, false);
		if(!fast_insert<false>(c, nd)) return false;

		c.info.GetReturnValue().SetUndefined();
		return true;
	}

	bool engine::impl::fast_replace_children(const fast_call& c, node_data* nd)
	{
		return put_nodes(c, nd, true);
	}

	// HTML elements by their name alone, wherever they are
	static constexpr std::string_view k_html_tags =
		"div span p li ul ol img button input section article header footer nav main table tr td th tbody thead label select option "
		"textarea form h1 h2 h3 h4 h5 h6 strong em b i small code pre iframe video canvas br hr body html head meta link template slot "
		"dialog details summary figure picture source aside blockquote dl dt dd";

	static bool html_tag_name(std::string_view tag)
	{
		static const std::set<std::string_view> names = []
		{
			std::set<std::string_view> ret;
			for(size_t at = 0; at < k_html_tags.size();)
			{
				const size_t end = std::min(k_html_tags.find(' ', at), k_html_tags.size());
				ret.insert(k_html_tags.substr(at, end - at));
				at = end + 1;
			}
			return ret;
		}();
		return names.contains(tag);
	}

	value engine::impl::n_html_tags(const args& in)
	{
		return in.cx.str(std::string(k_html_tags));
	}

	// An element of the HTML namespace for certain. False for SVG's and MathML's, and for a name that means one thing or
	// the other with nothing around it to say which: the script knows those (01-core.js namespaceOf).
	bool engine::impl::surely_html(const element* el)
	{
		if(html_tag_name(el->get_tagName())) return true;

		for(const element* e = el; e && node_type(e) == node_element; e = shown_parent(e))
		{
			const std::string_view tag = e->get_tagName();
			if(tag == "svg" || tag == "math") return false;
			if(tag == "foreignobject" || tag == "foreignObject") return e != el;
			if(e != el && html_tag_name(tag)) return true;
		}

		return false;
	}

	void engine::impl::ret_string(const fast_call& c, const std::string& text)
	{
		if(text.size() <= string_cache::k_max && text.find('\0') == std::string::npos) return c.ret_text(text.c_str(), false);
		c.info.GetReturnValue().Set(c.cx().str(text).local());
	}

	bool engine::impl::fast_owner_document(const fast_call& c, node_data* nd)
	{
		// one outside the tree may be of a page made by a script: dom.js knows, unless it came here from another page
		impl* m = c.m()->engine_of(nd->el);
		if(m == c.m() && !connected(nd->el)) return false;

		value d = m->document_obj.get(c.cx());
		if(!d.is_object()) return false;

		c.info.GetReturnValue().Set(d.local());
		return true;
	}

	bool engine::impl::fast_data(const fast_call& c, node_data* nd)
	{
		const int type = node_type(nd->el.get());
		if(type != node_text && type != node_comment) return false;

		std::string text;
		if(type == node_comment)
			nd->el->get_text(text);
		else
			text = c.m()->run_text(nd->el);

		ret_string(c, text);
		return true;
	}

	bool engine::impl::fast_node_value(const fast_call& c, node_data* nd)
	{
		if(!fast_data(c, nd)) c.info.GetReturnValue().SetNull();
		return true;
	}

	// no shadow host or slot in it
	bool engine::impl::plain_tree(const element* el)
	{
		if(el->shadow_scope() != 0 || el->tag() == _slot_) return false;

		for(const auto& child : el->children())
		{
			if(!plain_tree(child.get())) return false;
		}
		return true;
	}

	bool engine::impl::fast_text_content(const fast_call& c, node_data* nd)
	{
		if(fast_data(c, nd)) return true;
		if((c.m()->tree_watch & watch_shadow) && !plain_tree(nd->el.get())) return false;

		std::string text;
		collect_text(nd->el, text);
		ret_string(c, text);
		return true;
	}

	bool engine::impl::fast_has_child_nodes(const fast_call& c, node_data* nd)
	{
		element* el = nd->el.get();
		if(el->shadow_scope() != 0 || el->tag() == _slot_) return false;

		c.info.GetReturnValue().Set(edge_child_of(el, false) != nullptr);
		return true;
	}

	bool engine::impl::fast_contains(const fast_call& c, node_data* nd)
	{
		node_data* other = node_arg(c, 0);
		if(!other) return false;

		bool found = false;
		for(const element* e = other->el.get(); e && !found;)
		{
			found = e == nd->el.get();

			const element* p = shown_parent(e);
			if(!found && !light_plain(e, p)) return false;
			e = p;
		}

		c.info.GetReturnValue().Set(found);
		return true;
	}

	auto engine::impl::native_members(size_t& count) -> const native_member*
	{
		static const native_member list[] = {
			{"Node", "nodeType", getter, fast_member<fast_node_type, true>},
			{"Node", "isConnected", getter, fast_member<fast_is_connected, true>},
			{"Node", "parentNode", getter, fast_member<fast_parent_node, true>},
			{"Node", "parentElement", getter, fast_member<fast_parent_element>},
			{"Node", "nextSibling", getter, fast_member<fast_sibling<1, false>>},
			{"Node", "previousSibling", getter, fast_member<fast_sibling<-1, false>>},
			{"Node", "firstChild", getter, fast_member<fast_edge_child<false>>},
			{"Node", "lastChild", getter, fast_member<fast_edge_child<true>>},
			{"Node", "appendChild", method, fast_member<fast_insert<false>>},
			{"Node", "insertBefore", method, fast_member<fast_insert<true>>},
			{"Node", "removeChild", method, fast_member<fast_remove<false>>},
			{"Node", "textContent", setter, fast_member<fast_set_text_content>, every_subclass},
			{"Node", "nodeValue", setter, fast_member<fast_set_data>, every_subclass},
			{"Node", "nodeName", getter, fast_member<fast_name<true, true>, true>, every_subclass},
			{"Node", "ownerDocument", getter, fast_member<fast_owner_document>},
			{"Node", "nodeValue", getter, fast_member<fast_node_value>, every_subclass},
			{"Node", "textContent", getter, fast_member<fast_text_content>, every_subclass},
			{"Node", "hasChildNodes", method, fast_member<fast_has_child_nodes>},
			{"Node", "contains", method, fast_member<fast_contains>},
			{"Node", "childNodes", getter, fast_member<fast_list<list_kind::child_nodes>>},
			{"CharacterData", "nextElementSibling", getter, fast_member<fast_sibling<1, true>>},
			{"CharacterData", "previousElementSibling", getter, fast_member<fast_sibling<-1, true>>},
			{"CharacterData", "remove", method, fast_member<fast_remove<true>>},
			{"CharacterData", "data", setter, fast_member<fast_set_data>},
			{"CharacterData", "data", getter, fast_member<fast_data>},
			{"DocumentFragment", "querySelector", method, fast_member<fast_query_selector>},
			{"DocumentFragment", "children", getter, fast_member<fast_list<list_kind::children>>},
			{"DocumentFragment", "firstElementChild", getter, fast_member<fast_edge_element<false>>},
			{"DocumentFragment", "lastElementChild", getter, fast_member<fast_edge_element<true>>},
			{"Element", "nextElementSibling", getter, fast_member<fast_sibling<1, true>>},
			{"Element", "previousElementSibling", getter, fast_member<fast_sibling<-1, true>>},
			{"Element", "children", getter, fast_member<fast_list<list_kind::children>>},
			{"Element", "getElementsByTagName", method, fast_member<fast_list<list_kind::tag>>},
			{"Element", "getElementsByClassName", method, fast_member<fast_list<list_kind::class_name>>},
			{"Element", "firstElementChild", getter, fast_member<fast_edge_element<false>>},
			{"Element", "lastElementChild", getter, fast_member<fast_edge_element<true>>},
			{"Element", "id", getter, fast_member<fast_attr_text<false>>},
			{"Element", "className", getter, fast_member<fast_attr_text<true>>},
			{"Element", "removeAttribute", method, fast_member<fast_remove_attribute>},
			{"Element", "setAttribute", method, fast_member<fast_set_attribute>},
			{"Element", "append", method, fast_member<fast_append>},
			{"Element", "replaceChildren", method, fast_member<fast_replace_children>},
			{"Element", "querySelector", method, fast_member<fast_query_selector>},
			{"Element", "remove", method, fast_member<fast_remove<true>>},
			{"Element", "getAttribute", method, fast_member<fast_get_attribute, true>},
			{"Element", "hasAttribute", method, fast_member<fast_has_attribute>},
			{"Element", "tagName", getter, fast_member<fast_name<true, false>, true>},
			{"Element", "localName", getter, fast_member<fast_name<false, false>, true>},
			{"HTMLInputElement", "checked", getter, fast_member<fast_checked, true>},
			{"HTMLInputElement", "checked", setter, fast_member<fast_set_checked, true>},
			{"Document", "createElement", method, fast_any<fast_create_element>, any_receiver},
			{"NodeList", "length", getter, list_length},
			{"NodeList", "item", method, list_item},
			{"HTMLCollection", "length", getter, list_length},
			{"HTMLCollection", "item", method, list_item},
		};
		count = sizeof(list) / sizeof(list[0]);
		return list;
	}

	// The table for 30-fast.js: "interface member kind flags" of each row, a line each
	value engine::impl::n_native_members(const args& in)
	{
		static constexpr const char* kinds[] = {"get", "set", "method"};

		size_t n = 0;
		const native_member* e = native_members(n);

		std::string ret;
		for(size_t i = 0; i < n; i++, e++)
			ret += std::string(e->iface) + ' ' + e->name + ' ' + kinds[e->kind] + ' ' + std::to_string((int) e->flags) + '\n';
		return in.cx.str(ret);
	}

	// (row, fallback, name, length): the native of that row, which calls fallback for what it doesn't answer
	value engine::impl::n_fast_member(const args& in)
	{
		if(in.argc < 4 || !in[1].local()->IsInt32()) return value();

		size_t n = 0;
		const native_member* list = native_members(n);
		const int row = in.cx.to_int32(in[0]);
		if(row < 0 || row >= (int) n) return value();

		v8::Local<v8::Function> fn;
		if(!v8::Function::New(in.cx.raw(), list[row].callback, in[1].local(), in.cx.to_int32(in[3]), v8::ConstructorBehavior::kThrow)
		        .ToLocal(&fn))
			return value::exception();

		if(in[2].is_string()) fn->SetName(in[2].local().As<v8::String>());
		return value(fn);
	}

	value engine::impl::n_data_kinds(const args& in)
	{
		self(in.cx)->data_kinds = true;
		return value();
	}

	value engine::impl::n_data(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);

		if(el->is_comment())
		{
			std::string text;
			el->get_text(text);
			return in.cx.str(text);
		}

		if(el->is_text()) return in.cx.str(m->run_text(el));
		if(auto script = dynamic_cast<el_script*>(el.get())) return in.cx.str(script->text());
		return in.cx.str("");
	}

	bool engine::impl::name_in(const char* name, std::initializer_list<std::string_view> names)
	{
		for(auto n : names)
		{
			if(n == name) return true;
		}

		return false;
	}

	void engine::impl::escape_html(const std::string& s, std::string& out, bool attr)
	{
		for(size_t i = 0; i < s.size(); i++)
		{
			char c = s[i];
			if(c == '&')
				out += "&amp;";
			else if(c == '<')
				out += "&lt;";
			else if(c == '>')
				out += "&gt;";
			else if(c == '"' && attr)
				out += "&quot;";
			else if(c == '\xc2' && i + 1 < s.size() && s[i + 1] == '\xa0')
			{
				out += "&nbsp;";
				i++;
			}
			else
				out += c;
		}
	}

	// innerHTML in one native call instead of the JS serializer's per-node lists and strings. Same output as
	// serialize() in 01-core.js; returns false where that one knows more (SVG/MathML names, templates, unusual
	// nodes) and the caller falls back to it.
	bool engine::impl::serialize_children(const element::ptr& el, std::string& out)
	{
		const bool raw = name_in(el->get_tagName(), {"script", "style", "xmp", "iframe", "noembed", "noframes", "plaintext", "noscript"});

		for(const auto& c : el->children())
		{
			if(hidden(c)) continue;

			if(c->is_comment())
			{
				std::string text;
				c->get_text(text);
				const std::string& target = static_cast<const el_comment&>(*c).target();
				out += target.empty() ? "<!--" + text + "-->" : "<?" + target + " " + text + "?>";
				continue;
			}

			if(c->is_text())
			{
				auto t = dynamic_cast<el_text*>(c.get());
				if(!t) return false;

				if(raw)
					out += t->text();
				else
					escape_html(t->text(), out, false);
				continue;
			}

			if(!serialize_element(c, out)) return false;
		}

		return true;
	}

	bool engine::impl::serialize_element(const element::ptr& c, std::string& out)
	{
		if(!c->as_html_tag() || dynamic_cast<el_cdata*>(c.get())) return false;

		const char* name = c->get_tagName();
		if(c->tag() == _svg_ || c->tag() == _template_ || !strcmp(name, "math")) return false;

		out += '<';
		out += name;

		std::string name_buf;
		for(const auto& a : c->attributes())
		{
			out += ' ';
			out += attr_key::markup_name(a.first, name_buf);
			out += "=\"";
			escape_html(a.second, out, true);
			out += '"';
		}

		out += '>';
		if(name_in(name, {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}))
			return true;

		if(auto script = dynamic_cast<el_script*>(c.get()))
			out += script->text();
		else if(!serialize_children(c, out))
			return false;

		out += "</";
		out += name;
		out += '>';
		return true;
	}

	// (el, outer): the caller ensures there are no shadow roots; undefined means use the JS serializer
	value engine::impl::n_inner_html(const args& in)
	{
		NODE_ARG(el, 0);
		bool outer = in.argc > 1 && in.cx.to_bool(in[1]);

		for(auto a = el; a; a = a->parent())
		{
			if(a->tag() == _svg_ || a->tag() == _template_ || !strcmp(a->get_tagName(), "math")) return value();
		}

		std::string out;
		if(outer ? !serialize_element(el, out) : !serialize_children(el, out)) return value();

		return in.cx.str(out);
	}

	void engine::impl::collect_text(const element::ptr& el, std::string& out)
	{
		if(el->is_comment()) return;

		if(el->is_text())
		{
			out += static_cast<el_text*>(el.get())->text();
			return;
		}

		if(auto script = dynamic_cast<el_script*>(el.get()))
		{
			out += script->text();
			return;
		}

		if(hidden(el)) return; // what a field shows is not its text

		for(const auto& child : el->children())
		{
			collect_text(child, out);
		}
	}

	value engine::impl::n_text(const args& in)
	{
		NODE_ARG(el, 0);
		std::string text;
		collect_text(el, text);
		return in.cx.str(text);
	}

	value engine::impl::n_set_data(const args& in)
	{
		NODE_ARG_COPY(el, 0);
		impl* m = self(in.cx);
		m->set_data_now(m->node_of(in[0]), in.argc > 1 ? in.cx.to_string(in[1]) : "");
		return value();
	}

	// texts put into el: unless text_sensitive_styles(), its matched rules don't depend on them, and they only take its
	// text style
	template<class Texts>
	void engine::impl::style_new_texts(const element::ptr& el, const Texts& texts)
	{
		auto tag = el->as_html_tag();
		if(!tag || !tag->styles_computed() || !el->initialized() || tag->text_sensitive_styles()) return doc->refresh_style(el, true);

		for(const auto& text : texts)
			text->compute_styles(false);
	}

	void engine::impl::set_data_now(node_data* nd, const std::string& text)
	{
		const element::ptr el = nd->el;
		impl* m = engine_to_change(el);

		if(auto script = dynamic_cast<el_script*>(el.get())) return m->set_script_text(el, script, text);
		if(!el->is_text()) return;

		auto parent = el->parent();
		if(!parent) return static_cast<el_text*>(el.get())->set_text(text);

		m->child_generation++; // the pieces move within the parent (sibling_snapshot)
		m->noted_children++;
		auto pieces = m->run_pieces(el);
		auto new_pieces = m->make_pieces(text);

		for(const auto& piece : new_pieces)
		{
			piece->set_scope_mark(el->scope_root(), el->is_slotted());
			parent->insertBefore(piece, el);
		}
		for(const auto& piece : pieces)
		{
			parent->removeChild(piece);
		}

		m->unlink(parent, el);
		m->repoint(nd, new_pieces.front());
		m->link(parent, nd->el);

		m->style_new_texts(parent, new_pieces);
		m->doc->children_changed(parent);
		m->svg_changed(parent);
		m->changed(true, true);
		m->noted_children++; // changed() counts it too
	}

	void engine::impl::remove_all_children(const element::ptr& el)
	{
		// all at once: removing one by one searched the list each time (textContent = '' was quadratic)
		elements_list children(el->children().begin(), el->children().end());
		el->remove_all_children();

		for(const auto& child : children)
		{
			if(child->script_data())
				unlink(el, child);
			else
				doc->nodes_removed(child.get());
		}
	}

	value engine::impl::n_set_text(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		m->set_text_now(m->node_of(in[0]), in.argc > 1 ? in.cx.to_string(in[1]) : "");
		return value();
	}

	void engine::impl::set_text_now(node_data* nd, const std::string& text)
	{
		const element::ptr el = nd->el;
		impl* m = engine_to_change(el);
		items_sync sync{m};

		m->dom_generation++;
		m->child_generation++;
		m->noted_children++;
		if(connected(el)) m->tree_generation++; // the named index holds only the document's nodes
		m->doc_items_check = true;

		if(auto script = dynamic_cast<el_script*>(el.get())) return m->set_script_text(el, script, text);
		if(el->is_text()) return m->set_data_now(nd, text);

		const bool pseudo = el->may_have_pseudo_children(); // removed below; restyle_element makes them again
		m->remove_all_children(el);
		m->doc->focus_removed(el);

		if(!text.empty())
		{
			for(const auto& piece : m->make_pieces(text))
			{
				el->appendChild(piece);
			}
		}

		if(connected(el))
		{
			m->style_new_texts(el, el->children());
			if(pseudo) m->doc->restyle_element(el);
			m->doc->child_list_changed(el, nullptr, nullptr);
			m->doc->children_changed(el);
			m->svg_changed(el);
			m->changed(true, true);
			m->noted_children++; // changed() counts it too
		}
	}

	value engine::impl::n_attr_count(const args& in)
	{
		NODE_ARG(el, 0);
		return in.cx.int32(static_cast<int32_t>(el->attributes().size()));
	}

	value engine::impl::n_attrs(const args& in)
	{
		NODE_ARG(el, 0);
		value arr = in.cx.array();
		uint32_t i = 0;

		for(const auto& attr : el->attributes())
		{
			in.cx.set_index(arr, i++, in.cx.str(attr.first));
			in.cx.set_index(arr, i++, in.cx.str(attr.second));
		}

		return arr;
	}

	value engine::impl::n_get_attr(const args& in)
	{
		NODE_ARG(el, 0);
		std::string name = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		const char* attr = el->get_attr(name.c_str());
		if(!attr) return value::null();

		// dom.js reads class, style and other attributes to see whether they changed since it last looked: one
		// string per text makes that a pointer compare, and no new string
		v8::Local<v8::String> s = self(in.cx)->attr_strings.get(in.cx.isolate(), attr);
		return s.IsEmpty() ? value::exception() : value(s);
	}

	value engine::impl::n_set_attr(const args& in)
	{
		NODE_ARG(el, 0);
		std::string name = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		std::string text = in.argc > 2 ? in.cx.to_string(in[2]) : "";

		set_attr_now(in.cx, el, name, text);
		return value();
	}

	value engine::impl::attr_text(const args& in, const string_map::value_type* attr, bool want_key)
	{
		if(!attr) return value::null();
		if(want_key) return in.cx.str(attr->first);

		v8::Local<v8::String> s = self(in.cx)->attr_strings.get(in.cx.isolate(), attr->second.c_str());
		return s.IsEmpty() ? value::exception() : value(s);
	}

	// (el, name, key): the first attribute with this qualified name in any namespace: its value, or its key (attr_key.h),
	// by which the other natives take it; null: none
	value engine::impl::n_qualified_attr(const args& in)
	{
		NODE_ARG(el, 0);
		const std::string name = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		return attr_text(in, attr_key::find_qualified(el->attributes(), name), in.argc > 2 && in.cx.to_bool(in[2]));
	}

	// (el, namespace, local name, key): as qualifiedAttr. With a null namespace the name is a key itself.
	value engine::impl::n_attr_ns(const args& in)
	{
		NODE_ARG(el, 0);
		const std::string name = in.argc > 2 ? in.cx.to_string(in[2]) : "";
		const bool want_key = in.argc > 3 && in.cx.to_bool(in[3]);
		const string_map& attrs = el->attributes();

		if(in.argc < 2 || in[1].is_nullish())
		{
			auto it = attrs.find(name);
			return attr_text(in, it == attrs.end() ? nullptr : &*it, want_key);
		}

		return attr_text(in, attr_key::find_local(attrs, in.cx.to_string(in[1]), name), want_key);
	}

	// whether an attribute of the element or of one inside it has a namespace: markup doesn't tell two of them apart
	value engine::impl::n_has_namespaced_attrs(const args& in)
	{
		NODE_ARG(el, 0);
		std::vector<const element*> left{el.get()};
		while(!left.empty())
		{
			const element* e = left.back();
			left.pop_back();

			if(std::ranges::any_of(e->attributes(), [](const auto& a) { return attr_key::encoded(a.first); })) return value::boolean(true);

			for(const auto& child : e->children())
				left.push_back(child.get());
		}

		return value::boolean(false);
	}

	// (el, key, new key): an Attr with another prefix takes the place of the one that was there
	value engine::impl::n_rename_attr(const args& in)
	{
		NODE_ARG(el, 0);
		auto tag = el->as_html_tag();
		if(tag && in.argc > 2) tag->rename_attr(in.cx.to_string(in[1]), in.cx.to_string(in[2]));
		return value();
	}

	// setAttribute()'s engine half in one call (el, name, value, by_name): what getAttr, setAttr and attrChanged did,
	// with the strings converted once. Returns the old value (null: none); one equal to the new value changed nothing.
	// The document is told as attrChanged told it, except of style (the caller's styleChanged does that).
	// by_name: the name is the page's, not a key: undefined, with nothing done, when it is of an attribute with a
	// namespace.
	value engine::impl::n_set_attribute(const args& in)
	{
		NODE_ARG(el, 0);
		const std::string name = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		const std::string text = in.argc > 2 ? in.cx.to_string(in[2]) : "";
		const char* cur;
		if(in.argc > 3 && in.cx.to_bool(in[3]))
		{
			const auto* attr = attr_key::find_qualified(el->attributes(), name);
			if(attr && attr_key::encoded(attr->first)) return value();

			if(!attr && !attr_key::valid_name(name))
			{
				return in.cx.throw_dom("InvalidCharacterError",
				                       "Failed to execute 'setAttribute' on 'Element': '%s' is not a valid attribute name.", name.c_str());
			}

			cur = attr ? attr->second.c_str() : nullptr;
		}
		else
		{
			// not get_attr(): xlink:href there is the attribute with the namespace too
			auto it = el->attributes().find(name);
			cur = it == el->attributes().end() ? nullptr : it->second.c_str();
		}

		if(!cur)
		{
			set_attr_now(in.cx, el, name, text);
			if(name != "style") attr_changed_now(in.cx, el, name, "", text);
			return value::null();
		}

		// the old text is usually one dom.js read before (classList, style): the same string again, not a new one
		v8::Local<v8::String> old_str = self(in.cx)->attr_strings.get(in.cx.isolate(), cur);
		if(old_str.IsEmpty()) return value::exception();

		value old(old_str);
		if(text == cur) return old;

		const std::string old_text = cur;
		set_attr_now(in.cx, el, name, text);
		if(name != "style") attr_changed_now(in.cx, el, name, old_text, text);

		return old;
	}

	void engine::impl::set_attr_now(const context& cx, const element::ptr& el, const std::string& name, const std::string& text)
	{
		impl* m = self(cx);
		m->dom_generation++;
		items_sync sync{m};

		if(name == "id" || name == "name")
		{
			m->tree_generation++;
			m->doc_items_check = true;
			m->note_tree(el);
		}

		m->attr_of_image(el, name);

		const html_tag* classed = name == "class" && !m->class_lists.empty() ? el->as_html_tag() : nullptr;
		const id_list old_classes = classed ? classed->classes() : id_list();
		el->set_attr(name.c_str(), text.c_str());
		if(classed) m->note_class_change(el, old_classes);

		for(auto& index : m->attr_indexes)
		{
			if(index.name == name) m->index_attr(index, el, text);
		}

		// only these names matter to an image: the cast is left out for the others (it ran on every setAttribute)
		const bool image = (name == "src" || name == "srcset" || name == "sizes") && dynamic_cast<el_image*>(el.get()) != nullptr;

		// detached images aren't styled, which is what loads images in the tree: load at the end of the task, from
		// all attributes set by then (src before srcset would also fetch the full-size src)
		if(image && (name == "src" || name == "srcset" || name == "sizes") && !connected(el))
		{
			el->parse_attributes();
			m->queue_detached_image(el);
		}
		else if(image && name == "src")
		{
			el->parse_attributes();
			if(!text.empty())
			{
				std::static_pointer_cast<el_image>(el)->request_image();

				// same size: layout sees no change, but the box must repaint. Only the box: YouTube sets the src of
				// each thumbnail that scrolls into view, and each one repainted the whole page.
				if(el->get_render_item())
				{
					m->doc->mark_layout_dirty(el);
					m->doc->repaint_element(el);
				}

				m->changed(true, true, false);
			}
		}

		frame_attr_changed(cx, el, name);

		if(name == "media")
		{
			if(auto link = dynamic_cast<el_link*>(el.get())) link->media_changed();
		}

		// A link becomes a style sheet, or another one, after it was inserted: bing.com has the styles of its
		// suggestions as rel=prefetch and sets rel=stylesheet when the search box is first used.
		if((name == "rel" || name == "href") && el->tag() == _link_ && connected(el) && el->initialized())
		{
			if(auto link = dynamic_cast<el_link*>(el.get()))
			{
				link->source_changed();
				m->changed(true);
			}
		}
	}

	bool engine::impl::clone_unsupported(const element::ptr& el)
	{
		string_id tag = el->tag();
		// a host's children include its shadow tree, which a clone doesn't copy
		return tag == _script_ || tag == _template_ || el->shadow_scope() != 0;
	}

	element::ptr engine::impl::clone_element(const element::ptr& src, bool deep, clone_state& st)
	{
		if(clone_unsupported(src))
		{
			st.unsupported = true;
			return nullptr;
		}

		const html_tag* from = src->as_html_tag();
		if(!from)
		{
			st.unsupported = true;
			return nullptr;
		}

		element::ptr el = doc->copy_element(*from);

		// create_element makes an el_image of every <img> (a tag test, not a cast per element)
		const bool image = el->tag() == _img_;
		if(image)
		{
			for(const auto& attr : el->attributes())
				attr_of_image(el, attr.first);
		}

		// detached: nothing else would load it
		if(image && el->get_attr("src")) st.images.push_back(el);

		// the value a script or the user gave the field (copyFieldValues in 01-core.js did this by a selector
		// walk of the source after every deep clone)
		if(el->tag() == _input_ || el->tag() == _textarea_) st.fields.emplace_back(src, el);

		if(!deep) return el;

		// the children as child_nodes() gives them, in one pass: a run of text pieces is one Text node (run_text
		// looked each run up in the list again). A Text node right after another one gets its wrapper, which
		// keeps it a node of its own: unwrapped, the two would read as one (Chrome's clone keeps both).
		std::string run;

		bool in_run = false;
		bool after_run = false;

		auto flush = [&]
		{
			if(!in_run) return;

			auto piece = make_piece(run);
			el->appendChild(piece);

			if(after_run) st.wraps.push_back(piece);
			after_run = true;
			run.clear();
			in_run = false;
		};

		for(const auto& c : src->children())
		{
			if(hidden(c))
			{
				flush();
				after_run = false;
				continue;
			}

			if(is_piece(c))
			{
				if(c->script_data()) flush();
				in_run = true;
				run += static_cast<el_text*>(c.get())->text();
				continue;
			}

			flush();
			after_run = false;

			if(c->is_comment())
			{
				std::string text;
				c->get_text(text);
				auto copy = make_element<el_comment>(doc);
				copy->set_data(text.c_str());
				copy->set_target(static_cast<const el_comment&>(*c).target());
				el->appendChild(copy);
			}
			else if(auto copy = clone_element(c, true, st))
			{
				el->appendChild(copy);
			}
			else if(st.unsupported)
			{
				return nullptr;
			}
		}

		flush();
		return el;
	}

	value engine::impl::n_clone_tree(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		bool deep = in.argc > 1 && in.cx.to_bool(in[1]);

		const bool fragment = el->get_tagName()[0] == '#';
		if(el->is_text() || el->is_comment() || (fragment && !deep)) return value::null();

		clone_state st;
		auto copy = m->clone_element(el, deep, st);
		if(!copy || st.unsupported) return value::null();

		m->dom_generation++;
		for(const auto& img : st.images)
		{
			img->parse_attributes();
			m->queue_detached_image(img);
		}

		for(const auto& [from, to] : st.fields)
		{
			el_control* a = control_of(from);
			el_control* b = control_of(to);
			if(!a || !b) continue;

			b->copy_checked(*a);

			// the copied attribute has given it its value
			if(from->tag() == _input_ && !a->value_dirty() && a->value() == b->value()) continue;
			b->set_value(a->value(), false);
		}

		// a text at the start would join one it is put after: its wrapper keeps it a node of its own
		if(fragment && !copy->children().empty() && is_piece(copy->children().front())) st.wraps.push_back(copy->children().front());

		value ret = m->wrap(copy);
		for(const auto& piece : st.wraps)
			m->wrap(piece);
		return ret;
	}

	// (el, name, by_name): the old value. by_name as in setAttribute, and an attribute that isn't there is no change
	value engine::impl::n_remove_attr(const args& in)
	{
		NODE_ARG(el, 0);
		std::string name = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		const bool by_name = in.argc > 2 && in.cx.to_bool(in[2]);

		auto it = el->attributes().find(name);
		const string_map::value_type* attr = it == el->attributes().end() ? nullptr : &*it;
		if(by_name)
		{
			attr = attr_key::find_qualified(el->attributes(), name);
			if(!attr) return value::null();
			if(attr_key::encoded(attr->first)) return value();
		}

		value old = attr_text(in, attr, false);
		if(old.is_exception()) return old;

		self(in.cx)->remove_attr_now(in.cx, el, name);
		return old;
	}

	void engine::impl::remove_attr_now(const context& cx, const element::ptr& el, const std::string& name)
	{
		dom_generation++;
		items_sync sync{this};
		if(name == "id" || name == "name")
		{
			tree_generation++;
			doc_items_check = true;
			note_tree(el);
		}

		attr_of_image(el, name);
		el->remove_attr(name.c_str());
		if(name == "class") forget_class_answers();
		frame_attr_changed(cx, el, name);
	}

	void engine::impl::frame_attr_changed(const context& ctx, const element::ptr& el, const std::string& name)
	{
		if(el->tag() == _iframe_ && (name == "src" || name == "srcdoc"))
			self(ctx)->h->frames_changed();
		else if((el->tag() == _embed_ && (name == "src" || name == "type")) ||
		        (el->tag() == _object_ && (name == "data" || name == "type")))
		{
			self(ctx)->h->frames_changed();
		}
	}

	value engine::impl::n_create_element(const args& in)
	{
		impl* m = self(in.cx);
		std::string tag = in.argc > 0 ? in.cx.to_string(in[0]) : "div";
		string_map attrs;
		auto el = m->doc->create_element(lowcase(tag).c_str(), attrs);
		if(!el) return value::null();

		return m->wrap(el);
	}

	value engine::impl::n_create_text(const args& in)
	{
		impl* m = self(in.cx);
		std::string text = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		return m->wrap(make_element<el_text>(text, m->doc));
	}

	value engine::impl::n_create_comment(const args& in)
	{
		impl* m = self(in.cx);
		std::string text = in.argc > 0 ? in.cx.to_string(in[0]) : "";

		auto el = make_element<el_comment>(m->doc);
		el->set_data(text.c_str());
		if(in.argc > 1) el->set_target(in.cx.to_string(in[1]));
		return m->wrap(el);
	}

	value engine::impl::n_parse_html(const args& in)
	{
		impl* m = self(in.cx);
		element::ptr context = in.argc > 0 ? arg_node(in.cx, in[0]) : nullptr;
		std::string html = in.argc > 1 ? in.cx.to_string(in[1]) : "";

		return nodes_array(m, m->doc->parse_fragment(context, html).nodes);
	}

	// true, or the flags of insert_flags: whether the parent is in its document now and what the scripts need to
	// look for in what came in
	value engine::impl::n_insert_before(const args& in)
	{
		NODE_ARG(parent, 0);
		NODE_ARG_COPY(node, 1);
		impl* m = self(in.cx);
		return m->insert_node(in.cx, parent, node, in.argc > 2 ? arg_node(in.cx, in[2]) : nullptr, in[1],
		                      in.argc > 3 && in.cx.to_bool(in[3]));
	}

	// the ::after of parent, which stays its last child; a <table> checks what is appended to it
	static element::ptr after_box(const element::ptr& parent)
	{
		if(!parent->may_have_pseudo_children() || parent->children().empty() || parent->tag() == _table_) return nullptr;

		const auto& last = parent->children().back();
		return last->tag() == __tag_after_ ? last : nullptr;
	}

	// node_value: node's wrapper, which moves to its first piece if it is a text; slot_move: node goes into its slot
	value engine::impl::insert_node(const context& cx, const element::ptr& parent, const element::ptr& node, const element::ptr& ref,
	                                const value& node_value, bool slot_move)
	{
		impl* m = this;
		if(parent->is_text() || parent->is_comment())
			return cx.throw_dom("HierarchyRequestError", "This node type does not support this method.");

		items_sync sync{m};

		m->dom_generation++;
		m->child_generation++;
		m->noted_children++;
		m->stat_inserts++;
		if(impl::has_image(node)) m->img_generation++;
		note_children_of(parent);

		if(node == parent) return value::boolean(false);

		for(const element* p = parent.get(); p; p = p->parent_ptr())
		{
			if(p == node.get()) return cx.throw_dom("HierarchyRequestError", "The new child element contains the parent");
		}

		std::string moved_text = node->is_text() ? m->run_text(node) : std::string();
		const element::ptr old = node->parent();
		if(old) note_children_of(old);

		// the named index (document.x, getElementById) holds only what is in the document: a tree built outside it
		// leaves it alone
		const bool parent_connected = connected(parent);
		const bool old_connected = old && connected(old);
		if(parent_connected || old_connected) m->tree_generation++;

		if(old)
		{
			if(old == parent && ref == node) return value::boolean(true);

			std::vector<element::ptr> pieces;
			if(node->is_text()) pieces = m->run_pieces(node);

			auto odoc = old->get_document();
			if(!odoc) odoc = m->doc;
			if(old_connected) odoc->child_list_changed(old, node, pieces.empty() ? node : pieces.back());

			if(pieces.empty()) old->removeChild(node);
			for(const auto& piece : pieces)
				old->removeChild(piece);

			m->unlink(old, node);
			odoc->children_changed(old);
			if(odoc == m->doc) m->svg_changed(old);
		}

		// parent may be in another frame's document; t is the engine showing it
		auto tdoc = parent->get_document();
		if(!tdoc) tdoc = m->doc;

		impl* t = m->root_frame ? m->root_frame->impl_of(tdoc) : nullptr;
		if(!t) t = m;

		// each element keeps the scope it was last asked for, and the marks alone don't say that it changed trees
		if((m->tree_watch & watch_shadow) && !node->is_text() && node->tree_scope() != parent->tree_scope())
			document::bump_shadow_generation();

		if(node->get_document() && node->get_document() != tdoc)
		{
			node->adopt(tdoc);
		}

		const element::ptr before = ref ? ref : after_box(parent);
		bool is_fragment = node->get_tagName()[0] == '#';
		elements_list inserted;
		if(is_fragment)
		{
			// none of them has the focus: a fragment is in no document
			elements_list children(node->children().begin(), node->children().end());
			node->remove_all_children();

			for(const auto& child : children)
			{
				if(child->script_data()) m->unlink(node, child);
				if(!parent->insertBefore(child, before)) continue;

				m->link(parent, child);
				inserted.push_back(child);
			}
		}
		else if(node->is_text())
		{
			// a detached text node is one element
			auto* nd = m->node_of(node_value);
			auto pieces = t->make_pieces(moved_text);
			for(const auto& piece : pieces)
			{
				// The script marked the node as a shadow tree's top node or a slotted child; the pieces are new
				// elements. Without the mark a text node of a shadow root counted as the host's own child.
				piece->set_scope_mark(node->scope_root(), node->is_slotted());
				parent->insertBefore(piece, before);
				inserted.push_back(piece);
			}

			m->repoint(nd, pieces.front());
			m->link(parent, nd->el);
		}
		else
		{
			if(!parent->insertBefore(node, before))
			{
				return cx.throw_type_error("insertBefore: <%s> does not accept <%s>%s", parent->get_tagName(), node->get_tagName(),
				                           ref ? " before the reference node" : "");
			}

			m->link(parent, node);
		}

		if(!parent_connected)
		{
		}
		else if(is_fragment)
		{
			for(const auto& child : inserted)
			{
				t->note_tree(child);
				t->note_classes(child);
			}
		}
		else if(!node->is_text())
		{
			t->note_tree(node);
			t->note_classes(node);
		}

		t->svg_changed(is_fragment ? parent : node, !is_fragment);
		if(old_connected) m->doc->focus_removed(old); // moved out of the document

		int flags = insert_ok;
		if(parent_connected)
		{
			flags |= insert_connected;
			if(is_fragment)
				flags |= insert_has_elements;
			else if(!node->is_text())
			{
				const int tag = node->tag();
				bool any = tag == _script_ || tag == _link_ || tag == _style_;

				for(const auto& c : node->children())
				{
					if(any) break;
					any = !c->is_text();
				}

				if(any) flags |= insert_has_elements;
			}

			if(tdoc->sheets_used())
			{
				if(is_fragment)
				{
					for(const auto& el : inserted)
						reactivate_styles(el);
				}
				else if(!node->is_text())
				{
					reactivate_styles(node);
				}
			}

			// styled at the next style read or render (document::queue_inserted)
			if(is_fragment || node->is_text())
			{
				std::vector<element::ptr> roots;
				for(const auto& el : inserted)
				{
					if(el->is_text())
						el->compute_styles(false);
					else
						roots.push_back(el);
				}
				tdoc->queue_inserted(roots);
			}
			else if(slot_move && node->initialized())
			{
				tdoc->queue_slotted(node);
			}
			else
			{
				tdoc->queue_inserted({node});
			}

			if(is_fragment || node->is_text())
			{
				if(!inserted.empty()) tdoc->child_list_changed(parent, inserted.front(), inserted.back());
			}
			else
			{
				tdoc->child_list_changed(parent, node, node);
			}

			tdoc->children_changed(parent);
			t->changed(true, true);
			t->noted_children++; // changed() counts it too

			if(is_fragment)
			{
				for(const auto& el : inserted)
					t->connect_frames(el);
			}
			else
			{
				t->connect_frames(node);
			}
		}

		return cx.int32(flags);
	}

	// Elements that load nothing, run nothing and change nothing outside them as they come. Sorted
	static constexpr std::string_view k_harmless_tags[] = {
		"a",      "abbr",       "article", "aside",  "b",     "blockquote", "br",    "button", "code",  "dd",   "div",     "dl",    "dt",
		"em",     "figcaption", "figure",  "footer", "h1",    "h2",         "h3",    "h4",     "h5",    "h6",   "header",  "hr",    "i",
		"input",  "label",      "li",      "main",   "mark",  "nav",        "ol",    "p",      "pre",   "s",    "section", "small", "span",
		"strong", "sub",        "sup",     "table",  "tbody", "td",         "tfoot", "th",     "thead", "time", "tr",      "u",     "ul"};

	// a script finds the elements by these from outside, or they load
	static constexpr std::string_view k_noticed_attrs[] = {"background", "data", "id", "is", "name", "slot", "src", "srcset"};

	static_assert(std::ranges::is_sorted(k_harmless_tags) && std::ranges::is_sorted(k_noticed_attrs));

	// false when in doubt; '=' in a text counts as an attribute's
	template<class Char>
	static bool harmless_markup(const Char* text, size_t n)
	{
		auto letter = [](Char c)
		{
			return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
		};
		auto in_name = [&](Char c)
		{
			return letter(c) || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == ':';
		};
		auto space = [](Char c)
		{
			return c == ' ' || (c >= '\t' && c <= '\r');
		};
		// [from, to) in lower case is one of names
		auto one_of = [&](std::span<const std::string_view> names, size_t from, size_t to)
		{
			char name[16];
			const size_t size = to - from;
			if(size > sizeof(name)) return false;

			for(size_t i = 0; i < size; i++)
				name[i] = static_cast<char>(letter(text[from + i]) ? text[from + i] | 0x20 : text[from + i]);
			return std::ranges::binary_search(names, std::string_view(name, size));
		};

		for(size_t i = 0; i < n; i++)
		{
			if(text[i] == '<')
			{
				const size_t from = i + 1;
				if(from < n && text[from] == '/') continue;

				size_t to = from;
				while(to < n && in_name(text[to]))
					to++;
				if(!one_of(k_harmless_tags, from, to)) return false;
			}
			else if(text[i] == '=')
			{
				size_t to = i;
				while(to > 0 && space(text[to - 1]))
					to--;

				size_t from = to;
				while(from > 0 && in_name(text[from - 1]))
					from--;
				if(one_of(k_noticed_attrs, from, to)) return false;
			}
		}

		return true;
	}

	static bool harmless_markup(v8::Isolate* iso, v8::Local<v8::String> html)
	{
		const v8::String::ValueView chars(iso, html);
		return chars.is_one_byte() ? harmless_markup(chars.data8(), chars.length()) : harmless_markup(chars.data16(), chars.length());
	}

	bool engine::impl::put_off_markup(const context& cx, const element::ptr& parent, const value& html)
	{
		// only a running task ends with end_task()
		if(!root_frame || root_frame->tasks == 0)
		{
			jsb::finish_late();
			return false;
		}

		auto& writes = root_frame->late_writes;
		const auto again = std::ranges::find(writes, parent, &late_markup::parent);
		if(again == writes.end())
		{
			// an element that waits goes now, with what it should have had
			const bool above = std::ranges::any_of(writes,
			                                       [&](const late_markup& w)
			                                       {
													   const element* e = w.html.IsEmpty() ? nullptr : w.parent.get();
													   while(e && e != parent.get())
														   e = e->parent_ptr();
													   return e != nullptr;
												   });
			if(above) jsb::finish_late();

			const size_t max_writes = 8;
			if(writes.size() < max_writes && std::ranges::binary_search(k_harmless_tags, std::string_view(parent->get_tagName())) &&
			   engine_of(parent) == this && connected(parent))
			{
				writes.push_back({.home = this, .parent = parent});
				jsb::t_late = {land_markup, root_frame};
			}
			return false;
		}

		const v8::Local<v8::Value> text = html.local();
		if(!tree_quiet() || (tree_watch & (watch_shadow | watch_custom | watch_names)) || text.IsEmpty() || !text->IsString() ||
		   !harmless_markup(cx.isolate(), text.As<v8::String>()))
		{
			again->html.Reset();
			return false;
		}

		if(again->html.IsEmpty()) remove_children(parent);
		again->html.Reset(cx.isolate(), text.As<v8::String>());
		return true;
	}

	extern "C" const char __ImageBase; // the linker's: where the program is loaded

	void engine::impl::land_markup(void* root)
	{
		auto* r = static_cast<impl*>(root);
		const std::vector<late_markup> writes = std::exchange(r->late_writes, {});
		const bool waited = !std::ranges::all_of(writes, [](const late_markup& w) { return w.html.IsEmpty(); });

		static const bool log = getenv("YURBA_HTML_MARKUP_LOG") != nullptr;
		if(log)
		{
			const auto at = reinterpret_cast<intptr_t>(_ReturnAddress()) - reinterpret_cast<intptr_t>(&__ImageBase);
			fprintf(stderr, "markup that %s is asked for at +0x%llx\n", waited ? "waited" : "was written",
			        static_cast<unsigned long long>(at));
		}
		if(!waited) return;

		auto scope = r->enter();
		for(const auto& w : writes)
		{
			if(w.html.IsEmpty() || !w.home->doc) continue;

			const context cx = w.home->cx();
			w.home->write_markup(w.parent, cx.to_string(value(w.html.Get(cx.isolate()))));
		}
	}

	value engine::impl::n_set_inner_html(const args& in)
	{
		NODE_ARG(parent, 0);
		impl* m = self(in.cx);
		if(in.argc > 1 && m->put_off_markup(in.cx, parent, in[1])) return value();

		m->engine_to_change(parent)->write_markup(parent, in.argc > 1 ? in.cx.to_string(in[1]) : "");
		return value();
	}

	void engine::impl::write_markup(const element::ptr& parent, const std::string& html)
	{
		impl* m = this;
		items_sync sync{m};

		m->dom_generation++;
		m->child_generation++;
		m->noted_children++;
		if(connected(parent)) m->tree_generation++; // the named index holds only the document's nodes
		m->doc_items_check = true;
		m->img_generation++;

		// ::before/::after stay, unless the parent's own style depends on its text: then the restyle below recreates them
		const auto ptag = parent->as_html_tag();
		const bool pseudo = parent->may_have_pseudo_children() && (!ptag || ptag->text_sensitive_styles());

		{
			const std::vector<element::ptr> old(parent->children().begin(), parent->children().end());
			if(pseudo)
				parent->remove_all_children();
			else
				parent->remove_content_children();

			for(const auto& child : old)
			{
				if(child->parent_ptr() != parent.get()) m->unlink(parent, child);
			}
		}

		const element::ptr after = after_box(parent);
		m->doc->focus_removed(parent);

		auto [inserted, names, players] = m->doc->parse_fragment(parent, html);
		m->stat_inserts += static_cast<int>(inserted.size());
		std::erase_if(inserted, [&](const element::ptr& node) { return !parent->insertBefore(node, after); });

		if(names || !m->attr_indexes.empty())
		{
			for(const auto& el : inserted)
			{
				if(!el->is_text()) m->note_tree(el);
			}
		}

		m->svg_changed(parent);
		if(connected(parent))
		{
			std::vector<element::ptr> roots;
			for(const auto& el : inserted)
			{
				m->note_classes(el);
				if(el->is_text())
					el->compute_styles(false);
				else
					roots.push_back(el);
			}

			m->doc->queue_inserted(roots);

			if(pseudo) m->doc->restyle_element(parent);
			m->doc->child_list_changed(parent, nullptr, nullptr);
			m->doc->children_changed(parent);
			m->changed(true, true);
			m->noted_children++; // changed() counts it too

			if(players)
			{
				for(const auto& el : inserted)
					m->connect_frames(el);
			}
		}
	}

	value engine::impl::n_remove_children(const args& in)
	{
		NODE_ARG(parent, 0);
		self(in.cx)->engine_to_change(parent)->remove_children(parent);
		return value();
	}

	void engine::impl::remove_children(const element::ptr& parent)
	{
		impl* m = this;
		if(parent->children().empty()) return;

		items_sync sync{m};

		m->dom_generation++;
		m->child_generation++;
		m->noted_children++;
		if(connected(parent)) m->tree_generation++; // the named index holds only the document's nodes
		m->doc_items_check = true;

		const bool pseudo = parent->may_have_pseudo_children(); // removed too; the restyle makes them again

		elements_list children(parent->children().begin(), parent->children().end());
		parent->remove_all_children();
		for(const auto& child : children)
		{
			m->unlink(parent, child);
		}

		m->doc->focus_removed(parent);
		if(connected(parent))
		{
			if(pseudo) m->doc->restyle_element(parent);
			m->doc->child_list_changed(parent, nullptr, nullptr);
			m->doc->children_changed(parent);
			m->svg_changed(parent);
			m->changed(true, true);
			m->noted_children++; // changed() counts it too
		}
	}

	value engine::impl::n_remove_child(const args& in)
	{
		NODE_ARG(parent, 0);
		NODE_ARG(node, 1);
		impl* m = self(in.cx);
		if(node->parent() != parent) return value::boolean(false);

		m->remove_node(parent, node);
		return value::boolean(true);
	}

	void engine::impl::remove_node(const element::ptr& parent, const element::ptr& node)
	{
		// another frame's nodes are that frame's to update; this one's cached queries may hold them too
		impl* m = engine_of(parent);
		if(m != this)
		{
			dom_generation++;
			child_generation++;
		}

		items_sync sync{m};

		m->dom_generation++;
		m->child_generation++;
		m->noted_children++;
		if(connected(parent)) m->tree_generation++; // the named index holds only the document's nodes
		m->doc_items_check = true;

		elements_list pieces;
		if(node->is_text())
		{
			for(const auto& piece : m->run_pieces(node))
				pieces.push_back(piece);
		}
		else
		{
			pieces.push_back(node);
		}

		if(connected(parent)) m->doc->child_list_changed(parent, pieces.front(), pieces.back());
		for(const auto& piece : pieces)
		{
			parent->removeChild(piece);
		}

		m->unlink(parent, node);
		m->doc->focus_removed(parent);

		if(connected(parent))
		{
			m->doc->children_changed(parent);
			m->svg_changed(parent);
			m->changed(true, true);
			m->noted_children++; // changed() counts it too
		}
	}

	value engine::impl::n_connected(const args& in)
	{
		NODE_ARG(el, 0);
		return in.cx.boolean(connected(el));
	}

	// Nothing in the host is in another tree than its shadow tree (or one nested in it): it has no light children
	bool engine::impl::shadow_only(const element* host)
	{
		const int scope = host->shadow_scope();
		const auto* data = static_cast<const node_data*>(host->script_data());
		if(scope == 0 || !data || (data->heard & node_data::k_slotting)) return false;

		return std::ranges::all_of(host->children(), [&](const auto& e) { return e->scope_root() == scope; });
	}

	// The first match in tree order, or null; all: every match, into it. scope: the tree the results must be in, -1 any
	element::ptr engine::impl::query(const element::ptr& el, const query_text& q, int32_t scope, std::vector<element::ptr>* all)
	{
		stat_queries++;
		const css_selector::vector& list = *q.list;

		struct timed
		{
				const std::string& sel;
				bool on = g_query_log.enabled;
				std::chrono::steady_clock::time_point t0 = on ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point();
				bool kept = false;

				~timed()
				{
					if(!on) return;

					const std::chrono::duration<double, std::milli> spent = std::chrono::steady_clock::now() - t0;
					g_query_log.add(sel, spent.count(), kept);
				}
		} timing{*q.text};

		if(q.cacheable)
		{
			const uint32_t shadow = document::shadow_generation();
			if(query_cache_dom != dom_generation || query_cache_shadow != shadow)
			{
				query_cache.clear();
				query_cache_dom = dom_generation;
				query_cache_shadow = shadow;
			}

			for(const auto& c : query_cache)
			{
				if(c.list != q.list || c.scope != scope || c.all != (all != nullptr) || c.root.lock() != el) continue;
				if(all) *all = c.found;
				return c.found.empty() ? nullptr : c.found.front();
			}
		}

		std::vector<element::ptr> found;
		element::ptr first_match;

		// :scope is the element asked, also one that is in no document; for the document it is the root
		query_scope qscope(el->parent() || el != doc->root() ? el.get() : nullptr);
		// light parents: `host > slotted` and descendant combinators past a slot match as in Chrome
		tree_query tquery(scope);

		const bool lone = list.size() == 1 && !list[0]->has_left();
		const css_element_selector first = list[0]->right();
		const bool tag_only = lone && first.m_attrs.empty() && first.m_tag != star_id;
		const string_id tag = tag_only ? first.m_tag : empty_id;
		// "*": every element, skipping selector matching
		const bool any_element = lone && first.m_attrs.empty() && first.m_tag == star_id;

		string_id only_class = empty_id;
		string_id only_id = empty_id;
		if(lone && first.m_tag == star_id && first.m_attrs.size() == 1)
		{
			const auto& a = first.m_attrs[0];
			if(a.type == select_class)
				only_class = a.name;
			else if(a.type == select_id)
				only_id = a.name;
		}

		// document.querySelector('#x') without shadow trees: use the id index instead of walking the document
		if(!all && only_id != empty_id && scope < 0 && el == doc->root())
		{
			element::ptr named = named_lookup(_s(only_id), false);
			if(!named || (named != el && !hidden(named))) return named;
		}

		// '.list .toggle', '[data-id="5"]': only elements with the class or the attribute are asked
		string_id last_class = only_class;
		const std::string* last_attr = nullptr;
		if(list.size() == 1 && last_class == empty_id)
		{
			for(const auto& a : first.m_attrs)
			{
				if(a.type == select_class)
					last_class = a.name;
				else if(a.type == select_attr)
					last_attr = &_s(a.name);
			}
		}

		// a name with a namespace is left to select()
		auto may_have_attr = [&](const html_tag* t)
		{
			return std::ranges::any_of(t->attrs(), [&](const auto& a) { return a.first == *last_attr || attr_key::encoded(a.first); });
		};

		// '[data-id="5"]' over and over: from the index of the attribute's values
		bool indexed = false;
		if(q.cacheable && lone && first.m_attrs.size() == 1 && !doc->has_shadow_trees() && connected(el))
		{
			const auto& a = first.m_attrs[0];
			const std::string& name = _s(a.name);
			if(a.type == select_attr && a.matcher == attribute_equals && !a.caseless_match && a.prefix == empty_id &&
			   name.starts_with("data-"))
			{
				std::vector<element::ptr> maybe;
				indexed = attr_candidates(name, a.value(), maybe);
				for(auto& e : maybe)
				{
					const element* up = e->parent_ptr();
					while(up && up != el.get() && !hidden(up))
						up = up->parent_ptr();

					if(up == el.get() && !hidden(e) && e->select(list, true) != select_no_match) found.push_back(std::move(e));
				}

				std::ranges::sort(found, [](const element::ptr& x, const element::ptr& y) { return x != y && precedes(x, y); });
				if(!all && !found.empty()) first_match = found.front();
			}
		}

		std::optional<ancestor_memo> memo;
		if(q.cacheable && !lone) memo.emplace();

		// '.toggle' over and over: the elements found before are asked
		class_list* keep = nullptr;
		bool kept = false;
		const bool by_class = !indexed && last_class != empty_id && !doc->has_shadow_trees() && connected(el);
		if(by_class)
		{
			keep = kept_classes(el, last_class);
			kept = keep && keep->fresh;
			if(kept)
			{
				timing.kept = true;
				keep->wasted = 0;
				if(all) found.reserve(keep->found.size());

				for(const auto& w : keep->found)
				{
					element::ptr e = w.lock();
					if(!e || !std::ranges::contains(e->as_html_tag()->classes(), last_class)) continue;

					const element* up = e->parent_ptr();
					while(up && up != el.get())
						up = up->parent_ptr();
					if(!up || (only_class == empty_id && e->select(list, true) == select_no_match)) continue;

					if(!all)
					{
						first_match = std::move(e);
						break;
					}
					found.push_back(std::move(e));
				}
				keep = nullptr;
			}
			else if(!all)
			{
				keep = nullptr; // the walk ends at the first
			}
			else
			{
				if(!keep) keep = &make_class_list(el, last_class);

				// made in vain: only now and then
				if(++keep->wasted > 4 && keep->wasted % 32 != 0) keep = nullptr;
				if(keep) keep->found.clear();
			}
		}

		// raw pointers avoid atomic refcounting per node
		auto walk = std::move(query_walk);
		walk.clear();

		size_t looked = 0;
		const uint64_t bits = last_class != empty_id ? element::class_bit(last_class) : 0;
		if(!indexed && !kept) walk.emplace_back(el.get(), el->children().begin());
		while(!walk.empty())
		{
			auto& top = walk.back();
			if(top.second == top.first->children().end())
			{
				walk.pop_back();
				continue;
			}

			const element::ptr& child = *top.second;
			++top.second;
			looked++;
			if((child->class_bits() & bits) != bits) continue;

			bool candidate = true;
			if(last_class != empty_id || last_attr)
			{
				const html_tag* t = child->as_html_tag();
				candidate = t && (last_class != empty_id ? std::ranges::contains(t->classes(), last_class) : may_have_attr(t));
				if(!candidate && child->children().empty()) continue;
			}

			if(child->is_text() || child->is_comment() || hidden(child)) continue;
			if(keep && candidate) keep->found.push_back(child);

			bool match;
			if(!candidate)
				match = false;
			else if(any_element)
				match = child->as_html_tag() != nullptr;
			else if(tag_only)
				match = child->tag() == tag;
			else if(only_class != empty_id)
				match = true;
			else if(only_id != empty_id)
				match = child->id() == only_id;
			else
				match = child->select(list, true) != select_no_match;

			if(match && scope >= 0 && child->tree_scope() != scope) match = false;
			if(match)
			{
				if(!all)
				{
					first_match = child;
					break;
				}
				found.push_back(child);
			}

			if(child->children().empty()) continue;
			if(scope >= 0 && child->shadow_scope() != scope && shadow_only(child.get())) continue;
			walk.emplace_back(child.get(), child->children().begin());
		}

		query_walk = std::move(walk);
		if(keep)
		{
			keep->fresh = keep->found.size() <= 2048;
			if(!keep->fresh) keep->stale();
		}

		if(all && !found.empty()) first_match = found.front();

		// a small tree is searched again faster than the answer is kept
		if(q.cacheable && (indexed || looked > 24))
		{
			if(query_cache.size() >= 32) query_cache.erase(query_cache.begin());

			if(!all) found.assign(first_match ? 1 : 0, first_match);
			query_cache.push_back({el, q.list, scope, all != nullptr, found});
		}

		if(all) *all = std::move(found);
		return first_match;
	}

	value engine::impl::n_query_all(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx)->engine_of(el);
		const bool one = in.argc > 2 && in.cx.to_bool(in[2]);

		// tree scope the results must be in; -1 = any
		int32_t scope = -1;
		if(in.argc > 3 && in[3].is_number()) in.cx.to_int32(scope, in[3]);

		const bool text = in.argc > 1 && in[1].local()->IsString();
		const query_text q =
			text ? m->query_of(in.cx, in[1].local().As<v8::String>()) : m->query_of(in.argc > 1 ? in.cx.to_string(in[1]) : std::string());
		if(q.list->empty())
		{
			const std::string sel = in.argc > 1 ? in.cx.to_string(in[1]) : "";
			return in.cx.throw_dom("SyntaxError", "'%s' is not a valid selector.", sel.c_str());
		}
		if(one) return self(in.cx)->wrap(m->query(el, q, scope, nullptr));

		// the script changes the array it gets
		const bool own = m == self(in.cx);
		if(const class_list* list = own ? m->class_answer(el, q, scope) : nullptr; list && !list->answer.IsEmpty())
		{
			m->stat_queries++;
			if(g_query_log.enabled) g_query_log.add(*q.text, 0, true);
			return value(list->answer.Get(in.cx.isolate())->Clone());
		}

		std::vector<element::ptr> found;
		m->query(el, q, scope, &found);

		value ret = nodes_array(self(in.cx), found);
		if(class_list* list = own ? m->class_answer(el, q, scope) : nullptr)
			list->answer.Reset(in.cx.isolate(), ret.local().As<v8::Object>()->Clone().As<v8::Array>());
		return ret;
	}

	// querySelector(text) of an element or a fragment; an invalid selector is the JavaScript version's, which throws
	bool engine::impl::fast_query_selector(const fast_call& c, node_data* nd)
	{
		const int type = node_type(nd->el.get());
		if((type != node_element && type != node_fragment) || c.info.Length() < 1 || !c.info[0]->IsString()) return false;

		const element::ptr el = nd->el;
		impl* m = c.m()->engine_of(el);
		const query_text q = m->query_of(c.cx(), c.info[0].As<v8::String>());
		if(q.list->empty()) return false;

		c.ret(m->query(el, q, (m->tree_watch & watch_shadow) != 0 ? el->tree_scope() : -1, nullptr).get());
		return true;
	}

	std::vector<element::ptr> engine::impl::custom_candidates(const element::ptr& el)
	{
		std::vector<element::ptr> found;

		auto look = [&found](const auto& again, const element::ptr& e) -> void
		{
			if(e->is_text() || e->is_comment() || hidden(e)) return;
			if(custom_candidate(e.get())) found.push_back(e);

			for(const auto& child : e->children())
				again(again, child);
		};
		look(look, el);
		return found;
	}

	// the node and descendants that can be custom elements (hyphenated name or an is attribute), without wrapping
	// every element of the subtree
	value engine::impl::n_custom_candidates(const args& in)
	{
		NODE_ARG(el, 0);
		return nodes_array(self(in.cx), custom_candidates(el));
	}

	value engine::impl::n_matches(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx)->engine_of(el);
		std::string sel = in.argc > 1 ? in.cx.to_string(in[1]) : "";

		const css_selector::vector& list = m->selector(sel);
		if(list.empty()) return in.cx.throw_dom("SyntaxError", "'%s' is not a valid selector.", sel.c_str());
		if(el->is_text() || el->is_comment()) return value::boolean(false);

		element::ptr scope_el = in.argc > 2 && !in[2].is_nullish() ? arg_node(in.cx, in[2]) : el;
		query_scope qscope(scope_el.get());
		tree_query tquery(m->doc->has_shadow_trees() ? el->tree_scope() : -1);

		return in.cx.boolean(el->select(list, true) != select_no_match);
	}

	// Element.closest() in one call instead of one per ancestor
	value engine::impl::n_closest(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx)->engine_of(el);
		std::string sel = in.argc > 1 ? in.cx.to_string(in[1]) : "";

		const css_selector::vector& list = m->selector(sel);
		if(list.empty()) return in.cx.throw_dom("SyntaxError", "'%s' is not a valid selector.", sel.c_str());

		query_scope qscope(el.get());
		// up the light tree: not into a slot or past the shadow root
		tree_query tquery(m->doc->has_shadow_trees() ? el->tree_scope() : -1);

		for(element::ptr n = el; n; n = tree_query_parent(n.get()))
		{
			// elements only (nodeType === 1)
			if(n->is_text() || n->is_comment() || n->get_tagName()[0] == '#') break;
			if(n->select(list, true) != select_no_match) return self(in.cx)->wrap(n);
		}

		return value::null();
	}

	value engine::impl::n_attr_changed(const args& in)
	{
		NODE_ARG(el, 0);
		std::string name = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		std::string old_value = in.argc > 2 && !in[2].is_null() && !in[2].is_undefined() ? in.cx.to_string(in[2]) : "";
		std::string new_value = in.argc > 3 && !in[3].is_null() && !in[3].is_undefined() ? in.cx.to_string(in[3]) : "";

		return in.cx.int32(attr_changed_now(in.cx, el, name, old_value, new_value));
	}

	// can make the focused element, or a control in it, one that can't have the focus. Styles are looked at after the layout.
	static bool focus_attr(std::string_view name)
	{
		static constexpr std::string_view names[] = {"disabled",        "inert", "href",   "tabindex",
		                                             "contenteditable", "type",  "hidden", "controls"};
		return attr_key::encoded(name) || std::ranges::find(names, name) != std::end(names);
	}

	int engine::impl::attr_changed_now(const context& cx, const element::ptr& el, const std::string& name, const std::string& old_value,
	                                   const std::string& new_value)
	{
		impl* m = self(cx)->engine_of(el);
		m->dom_generation++;
		m->stat_attrs++;
		items_sync sync{m};

		if(name == "id" || name == "name")
		{
			m->tree_generation++;
			m->doc_items_check = true;
			m->note_tree(el);
		}

		int level = 0;
		if(connected(el))
		{
			if(!attr_key::encoded(name))
				level = m->doc->attribute_changed(el, name, old_value, new_value);
			else
			{
				std::string buf;
				const std::string known(attr_key::style_name(name, buf));
				if(!known.empty()) level = m->doc->attribute_changed(el, known, old_value, new_value);
			}

			m->svg_changed(el, true);
			if(level) m->changed(true, true, false);
			// disabled, inert, a removed href or tabindex: no restyle may follow to find it (focus fixup)
			if(focus_attr(name) && m->doc->focused()) m->doc->check_focus();
		}

		return level;
	}

	value engine::impl::n_set_pseudo_class(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		std::string name = in.argc > 1 ? in.cx.to_string(in[1]) : "";
		bool on = in.argc > 2 && in.cx.to_bool(in[2]);

		if(name == "user-interacted")
		{
			if(auto ctl = control_of(el)) ctl->mark_user_changed();
			return value::boolean(true);
		}

		if(name.empty() || !el->set_pseudo_class(_id(name), on)) return value::boolean(false);

		if(name == "modal") m->doc->modal_changed(el, on);

		// a message of setCustomValidity(): the control became invalid, or stopped being
		if(name == "custom-invalid" && connected(el) && m->doc->validity_changed(el)) m->changed(true, true, false);

		m->dom_generation++;
		if(connected(el) && m->doc->pseudo_class_changed(el, _id(name))) m->changed(true, true, false);
		return value::boolean(true);
	}

	value engine::impl::n_set_backdrop(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		bool on = in.argc > 1 && in.cx.to_bool(in[1]);

		auto par = el->parent();
		if(!par) return value::boolean(false);

		element::ptr prev;
		for(const auto& c : par->children())
		{
			if(c == el) break;
			prev = c;
		}

		bool has = prev && prev->tag() == __tag_backdrop_;
		if(on == has) return value::boolean(true);

		m->dom_generation++;
		m->child_generation++;

		if(on)
		{
			auto box = std::make_shared<html_tag>(m->doc);
			box->set_tag_id(__tag_backdrop_);
			if(!par->insertBefore(box, el)) return value::boolean(false);
			if(int scope = el->tree_scope()) box->set_scope_mark(scope, false);
			if(connected(par)) m->doc->restyle(box);
		}
		else
		{
			par->removeChild(prev);
		}

		if(connected(par))
		{
			m->doc->children_changed(par);
			m->changed(true);
		}

		return value::boolean(true);
	}

	value engine::impl::n_top_layer(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		bool on = in.argc > 1 && in.cx.to_bool(in[1]);

		if(!el->parent() || el == m->doc->root()) return value();

		element::ptr backdrop;
		if(auto par = el->parent())
		{
			element::ptr prev;
			for(const auto& c : par->children())
			{
				if(c == el) break;
				prev = c;
			}

			if(prev && prev->tag() == __tag_backdrop_) backdrop = prev;
		}

		m->dom_generation++;
		if(backdrop) m->doc->top_layer_set(backdrop, on);
		m->doc->top_layer_set(el, on);
		m->changed(true, false, false);
		return value();
	}

	value engine::impl::n_style_changed(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		bool layout = in.argc < 2 || in.cx.to_bool(in[1]);
		bool layer_only = !layout && in.argc > 2 && in.cx.to_bool(in[2]);
		bool at_once = !layout && in.argc > 3 && in.cx.to_bool(in[3]);

		style_changed_now(m, el, layout, layer_only, at_once);
		return value();
	}

	// element.style's write in one call (el, text, layout, layerOnly, atOnce): setAttr(el, 'style', text) and then
	// styleChanged(el, layout, layerOnly, atOnce). Returns the style attribute generation right after the write
	// (lh.styleGenerations()[0]), before anything the restyle may run.
	value engine::impl::n_set_style_attr(const args& in)
	{
		impl* m = self(in.cx);
		node_data* nd = in.argc > 0 ? m->node_of(in[0]) : nullptr;
		if(!nd || !nd->el) return in.cx.throw_type_error("Illegal invocation");

		const element::ptr& el = nd->el;
		const std::string text = in.argc > 1 ? in.cx.to_string(in[1]) : "";

		// what set_attr_now does for "style": the attribute (no image, frame, link or name bookkeeping)
		m->dom_generation++;
		el->set_attr("style", text.c_str());
		const uint32_t gen = html::attr_generations[0].load(std::memory_order_relaxed);

		const bool layout = in.argc < 3 || in.cx.to_bool(in[2]);
		const bool layer_only = !layout && in.argc > 3 && in.cx.to_bool(in[3]);
		const bool at_once = !layout && in.argc > 4 && in.cx.to_bool(in[4]);

		style_changed_now(m, el, layout, layer_only, at_once);
		return value(v8::Local<v8::Value>(v8::Integer::NewFromUnsigned(in.cx.isolate(), gen)));
	}

	void engine::impl::style_changed_now(impl* m, const element::ptr& el, bool layout, bool layer_only, bool at_once)
	{
		m = m->engine_of(el);
		m->dom_generation++;

		if(connected(el))
		{
			// layout changes wait for the next style read or render, paint-only ones for the end of the task (or a
			// read): each element restyles once however many of its properties the script wrote
			if(layout)
				m->doc->queue_inline_style(el);
			else if(at_once)
				m->doc->refresh_style(el, false, layer_only, true);
			else
				m->doc->queue_paint_style(el, layer_only);

			m->svg_changed(el, true);
			m->changed(layout, true, false);
		}
	}

	value engine::impl::n_add_stylesheet(const args& in)
	{
		impl* m = self(in.cx);
		std::string text = in.argc > 0 ? in.cx.to_string(in[0]) : "";
		std::string media = in.argc > 1 && !in[1].is_undefined() ? in.cx.to_string(in[1]) : "";

		int32_t scope = 0;
		if(in.argc > 2) in.cx.to_int32(scope, in[2]);

		// 0 = permanent
		int32_t sheet = 0;
		if(in.argc > 3) in.cx.to_int32(sheet, in[3]);

		// an empty media list would match nothing
		m->doc->add_stylesheet(text.c_str(), nullptr, media.empty() ? nullptr : media.c_str(), scope, sheet);
		m->changed(true);
		return value();
	}

	// (scope, sheet...): document::add_sheets_like()
	value engine::impl::n_sheets_like(const args& in)
	{
		impl* m = self(in.cx);
		const int scope = in.argc > 0 ? in.cx.to_int32(in[0]) : 0;

		std::vector<int> sheets;
		for(int i = 1; i < in.argc; i++)
			sheets.push_back(in.cx.to_int32(in[i]));

		const int first = m->doc->add_sheets_like(scope, sheets);
		if(first)
		{
			// nothing of a tree outside the document is drawn
			const auto host = m->doc->shadow_host(scope);
			m->changed(true, !host || !connected(host));
		}
		return in.cx.int32(first);
	}

	value engine::impl::n_adopt_again(const args& in)
	{
		int32_t scope = 0;
		int32_t sheet = 0;
		int32_t count = 0;
		if(in.argc > 0) in.cx.to_int32(scope, in[0]);
		if(in.argc > 1) in.cx.to_int32(sheet, in[1]);
		if(in.argc > 2) in.cx.to_int32(count, in[2]);

		impl* m = self(in.cx);
		const int first = m->doc->add_sheets_of_tree(scope, sheet, (size_t) std::max(count, 0));
		if(first)
		{
			const auto host = m->doc->shadow_host(scope);
			m->changed(true, !host || !connected(host));
		}

		return in.cx.int32(first);
	}

	value engine::impl::n_remove_stylesheet(const args& in)
	{
		int32_t sheet = 0;
		if(in.argc > 0) in.cx.to_int32(sheet, in[0]);

		self(in.cx)->doc->remove_stylesheet(sheet);
		self(in.cx)->changed(true);
		return value();
	}

	// reset rebuilds the sheet from the text, dropping CSSOM-inserted rules
	value engine::impl::n_style_sheet_id(const args& in)
	{
		NODE_ARG(el, 0);
		auto* style = dynamic_cast<el_style*>(el.get());
		if(!style) return in.cx.int32(0);

		if(in.argc > 1 && in.cx.to_bool(in[1]))
		{
			style->sheet_removed();
			if(connected(el)) el->parse_attributes();
			self(in.cx)->changed(true);
		}

		return in.cx.int32(style->m_sheet);
	}

	// may the page read the rules of this link's sheet: its own origin, a file or data, or another origin that allows it
	bool engine::impl::sheet_readable(el_link* link)
	{
		if(!link->m_sheet) return true;

		std::string scheme = cors::scheme_of(link->css_baseurl());
		if(scheme != "http" && scheme != "https") return true;

		return cors::origin_of(link->css_baseurl()) == page_origin() || h->stylesheet_shared(link->shared_from_this());
	}

	// sheetText(el): [text, base URL, sheet id], null for no sheet or one the page may not read; sheetText(el, 1): the id;
	// sheetText(el, 2): may the page read it
	value engine::impl::n_sheet_text(const args& in)
	{
		NODE_ARG(el, 0);
		int32_t mode = 0;
		if(in.argc > 1) in.cx.to_int32(mode, in[1]);
		if(mode == 2)
		{
			auto* link = dynamic_cast<el_link*>(el.get());
			return value::boolean(!link || self(in.cx)->sheet_readable(link));
		}

		bool id_only = mode != 0;
		value arr = in.cx.array();
		if(auto* style = dynamic_cast<el_style*>(el.get()))
		{
			if(!style->m_sheet && connected(el)) style->parse_attributes();
			if(id_only) return in.cx.int32(style->m_sheet);
			if(!style->m_sheet) return value::null();

			in.cx.set_index(arr, 0, in.cx.str(style->m_added_text));
			in.cx.set_index(arr, 1, in.cx.str(""));
			in.cx.set_index(arr, 2, in.cx.int32(style->m_sheet));
			return arr;
		}

		if(auto* link = dynamic_cast<el_link*>(el.get()))
		{
			if(id_only) return in.cx.int32(link->m_sheet);
			if(!link->m_sheet || !self(in.cx)->sheet_readable(link)) return value::null();

			in.cx.set_index(arr, 0, in.cx.str(link->css_text()));
			in.cx.set_index(arr, 1, in.cx.str(link->css_baseurl()));
			in.cx.set_index(arr, 2, in.cx.int32(link->m_sheet));
			return arr;
		}

		return id_only ? in.cx.int32(0) : value::null();
	}

	// sheetReplace(el, text): null gives the sheet the rules it was loaded with
	value engine::impl::n_sheet_replace(const args& in)
	{
		NODE_ARG(el, 0);
		bool loaded = in.argc > 1 && in[1].is_nullish();
		std::string text = in.argc > 1 && !loaded ? in.cx.to_string(in[1]) : "";
		int id = 0;

		if(auto* style = dynamic_cast<el_style*>(el.get()))
		{
			style->replace_rules(text);
			id = style->m_sheet;
		}
		else if(auto* link = dynamic_cast<el_link*>(el.get()))
		{
			if(link->m_sheet) link->replace_rules(loaded ? link->css_text() : text);
			id = link->m_sheet;
		}

		self(in.cx)->changed(true);
		return in.cx.int32(id);
	}

	value engine::impl::n_custom_props(const args& in)
	{
		NODE_ARG(el, 0);

		self(in.cx)->ensure_layout();
		value arr = in.cx.array();

		auto tag = el->as_html_tag();
		if(!tag) return arr;

		// registered properties first; matches Chrome
		std::vector<string_id> ids;
		tag->custom_property_names(ids);

		std::vector<std::string> registered;
		std::vector<std::string> names;
		css_token_vector tokens;
		if(auto doc = tag->get_document())
		{
			for(const auto& [id, reg] : doc->registered_properties())
			{
				tokens.clear();
				if(tag->get_custom_property(id, tokens) && !tokens.empty()) registered.push_back(_s(id));
			}
		}

		for(auto id : ids)
		{
			const std::string& n = _s(id);
			if(std::ranges::contains(registered, n)) continue;
			tokens.clear();
			if(tag->get_custom_property(id, tokens) && !tokens.empty()) names.push_back(n);
		}

		std::sort(registered.begin(), registered.end());
		std::sort(names.begin(), names.end());

		uint32_t i = 0;
		for(const auto& n : registered)
			in.cx.set_index(arr, i++, in.cx.str(n));
		for(const auto& n : names)
			in.cx.set_index(arr, i++, in.cx.str(n));

		return arr;
	}

	// [now, then per animation: transition?, name, start, duration, delay, iterations, direction, fill, paused,
	// finished]; without an element, the animated elements
	// the element's ::before or ::after, null if it has none; the element itself for no name
	static element::ptr animated_part(const args& in, int arg, const element::ptr& el)
	{
		if(in.argc <= arg || !in[arg].is_string()) return el;

		const std::string name = in.cx.to_string(in[arg]);
		if(name.empty()) return el;

		const string_id tag = name == "::before" ? __tag_before_ : __tag_after_;
		for(const auto& child : el->children())
		{
			if(child->tag() == tag) return child;
		}

		return nullptr;
	}

	// (): the elements with animations of their own or of their pseudo-elements; one may come twice
	// (element, "", "::before" or "::after"): the time now, then ten values for each animation
	value engine::impl::n_css_animations(const args& in)
	{
		impl* m = self(in.cx);
		value arr = in.cx.array();

		if(in.argc < 1 || in[0].is_undefined() || in[0].is_null())
		{
			m->ensure_layout();
			std::vector<std::shared_ptr<html_tag>> els;
			m->doc->animated_elements(els);
			uint32_t i = 0;
			for(const auto& el : els)
			{
				const bool pseudo = el->tag() == __tag_before_ || el->tag() == __tag_after_;
				const element::ptr owner = pseudo ? el->parent() : el;
				if(owner) in.cx.set_index(arr, i++, m->wrap(owner));
			}

			return arr;
		}

		NODE_ARG(el, 0);
		m->ensure_style(el);

		double now = m->doc->animation_time();
		in.cx.set_index(arr, 0, in.cx.num(now));

		const element::ptr part = animated_part(in, 1, el);
		auto tag = part ? part->as_html_tag() : nullptr;
		if(!tag || !tag->animations()) return arr;

		std::vector<element_animations::info> list;
		tag->animations()->describe(list, now);

		uint32_t i = 1;
		for(const auto& a : list)
		{
			in.cx.set_index(arr, i++, in.cx.boolean(a.transition));
			in.cx.set_index(arr, i++, in.cx.str(a.name));
			in.cx.set_index(arr, i++, in.cx.num(a.start));
			in.cx.set_index(arr, i++, in.cx.num(a.duration));
			in.cx.set_index(arr, i++, in.cx.num(a.delay));
			in.cx.set_index(arr, i++, in.cx.num(a.iterations));
			in.cx.set_index(arr, i++, in.cx.int32(a.direction));
			in.cx.set_index(arr, i++, in.cx.int32(a.fill));
			in.cx.set_index(arr, i++, in.cx.boolean(a.paused));
			in.cx.set_index(arr, i++, in.cx.boolean(a.finished));
		}

		return arr;
	}

	// (element, name, is a transition, element_animations::script_action, value, pseudo-element)
	value engine::impl::n_css_animation_control(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		auto tag = std::dynamic_pointer_cast<html_tag>(animated_part(in, 5, el));
		if(!tag || !tag->animations() || in.argc < 5) return value();

		double number = 0;
		in.cx.to_number(number, in[4]);
		tag->scripted_animations()->script_control(in.cx.to_string(in[1]), in.cx.to_bool(in[2]),
		                                           static_cast<element_animations::script_action>(int_arg(in, 3)), number,
		                                           m->doc->animation_time());
		m->doc->add_animated(tag);
		m->script_animated = true;
		if(m->h) m->h->animation_frames_requested();
		return value();
	}

	// the element, the property and the pseudo-element: [from, to]
	value engine::impl::n_css_transition_ends(const args& in)
	{
		NODE_ARG(el, 0);
		const element::ptr part = animated_part(in, 2, el);
		auto tag = part ? part->as_html_tag() : nullptr;

		std::string from;
		std::string to;
		if(!tag || !tag->animations() || !tag->animations()->transition_ends(in.cx.to_string(in[1]), from, to)) return in.cx.null();

		value arr = in.cx.array();
		in.cx.set_index(arr, 0, in.cx.str(from));
		in.cx.set_index(arr, 1, in.cx.str(to));
		return arr;
	}

	// Element.animate(); keyframes come as an @keyframes body, progress NaN = not in effect
	value engine::impl::n_wa_set(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		double id = 0;
		auto tag = std::dynamic_pointer_cast<html_tag>(el);
		if(!tag || in.argc < 3) return value();

		in.cx.to_number(id, in[1]);

		auto rule = parse_keyframes(normalize(in.cx.to_string(in[2]), f_componentize), "", m->doc->container());
		if(!rule) return value();

		tag->scripted_animations()->script_set(tag.get(), int_of<int>(id), rule);
		m->doc->add_animated(tag);
		m->script_animated = true;
		return value();
	}

	value engine::impl::n_wa_progress(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		double id = 0;
		double progress = 0;
		auto tag = std::dynamic_pointer_cast<html_tag>(el);
		if(!tag || in.argc < 3) return value();

		in.cx.to_number(id, in[1]);
		in.cx.to_number(progress, in[2]);

		tag->scripted_animations()->script_progress(int_of<int>(id), progress);
		m->doc->add_animated(tag);
		m->script_animated = true;
		if(m->h) m->h->animation_frames_requested();
		return value();
	}

	value engine::impl::n_wa_drop(const args& in)
	{
		NODE_ARG(el, 0);
		impl* m = self(in.cx);
		double id = 0;
		auto tag = std::dynamic_pointer_cast<html_tag>(el);
		if(!tag || in.argc < 2) return value();

		in.cx.to_number(id, in[1]);
		tag->scripted_animations()->script_remove(int_of<int>(id));
		m->doc->add_animated(tag);
		m->script_animated = true;
		if(m->h) m->h->animation_frames_requested();
		return value();
	}

	value engine::impl::n_popover_invoker(const args& in)
	{
		NODE_ARG(popover, 0);
		element::ptr invoker;
		if(in.argc > 1 && !in[1].is_null() && !in[1].is_undefined()) invoker = arg_node(in.cx, in[1]);

		self(in.cx)->doc->set_popover_invoker(popover, invoker);
		return value();
	}

	value engine::impl::n_test_input(const args& in)
	{
		impl* m = self(in.cx);
		if(!m->test_input || in.argc < 6) return value();

		double x = 0;
		double y = 0;
		double button = 0;
		double modifiers = 0;
		in.cx.to_number(x, in[1]);
		in.cx.to_number(y, in[2]);
		in.cx.to_number(button, in[3]);
		in.cx.to_number(modifiers, in[5]);

		m->test_input(in.cx.to_string(in[0]), x, y, int_of<int>(button), in.cx.to_string(in[4]), int_of<int>(modifiers));
		return value();
	}

	value engine::impl::n_wa_ease(const args& in)
	{
		double t = 0;
		if(in.argc > 1) in.cx.to_number(t, in[1]);

		auto tokens = normalize(in.cx.to_string(in[0]), f_componentize | f_remove_whitespace);
		easing_function easing;
		if(tokens.size() != 1 || !parse_easing_function(tokens[0], easing)) return in.cx.num(std::numeric_limits<double>::quiet_NaN());
		return in.cx.num(easing.apply(t));
	}

	value engine::impl::n_shadow_host(const args& in)
	{
		NODE_ARG(el, 0);
		int32_t scope = 0;
		if(in.argc > 1) in.cx.to_int32(scope, in[1]);

		el->set_shadow_scope(scope);
		self(in.cx)->changed(true, !connected(el));
		return value();
	}

	value engine::impl::n_tree_host(const args& in)
	{
		int32_t scope = 0;
		if(in.argc > 0) in.cx.to_int32(scope, in[0]);

		impl* m = self(in.cx);
		return m->wrap(m->doc->shadow_host(scope));
	}

	void engine::impl::activate_styles(const element::ptr& el)
	{
		if(el->tag() == _style_) el->parse_attributes();

		for(const auto& child : el->children())
			activate_styles(child);
	}

	void engine::impl::reactivate_styles(const element::ptr& el)
	{
		if(el->tag() == _style_)
		{
			if(auto style = dynamic_cast<el_style*>(el.get()); style && !style->m_sheet && el->initialized()) el->parse_attributes();
			return;
		}

		if(el->tag() == _link_)
		{
			if(auto link = dynamic_cast<el_link*>(el.get()); link && !link->m_sheet && !link->sheet_pending() && el->initialized())
				el->parse_attributes();
			return;
		}

		for(const auto& child : el->children())
			reactivate_styles(child);
	}

	// a <link> whose sheet the host is still loading (import_css_async) fires load later
	value engine::impl::n_sheet_pending(const args& in)
	{
		NODE_ARG(el, 0);
		auto link = dynamic_cast<el_link*>(el.get());
		return in.cx.boolean(link && link->sheet_pending());
	}

	// a <link rel=preload as=style> the parser made, once the document is there: the host could not fetch it in
	// the background yet. True when it is loading now (its load event comes from the sheetload hook).
	value engine::impl::n_restart_preload(const args& in)
	{
		NODE_ARG(el, 0);
		auto link = dynamic_cast<el_link*>(el.get());
		if(!link || !connected(el) || link->sheet_pending()) return in.cx.boolean(link && link->sheet_pending());

		link->source_changed();
		return in.cx.boolean(link->sheet_pending());
	}

	value engine::impl::n_activate_styles(const args& in)
	{
		NODE_ARG(el, 0);
		activate_styles(el);
		self(in.cx)->changed(true);
		return value();
	}

	value engine::impl::n_tree_scope(const args& in)
	{
		NODE_ARG(el, 0);
		return in.cx.int32(el->tree_scope());
	}

	// the light children in the slots of the node's shadow tree, its own and those under it; null without any
	value engine::impl::n_slotted_in(const args& in)
	{
		NODE_ARG(el, 0);
		const int scope = el->tree_scope();
		std::vector<element::ptr> found;
		if(scope == 0 || !slotted_in(el.get(), scope, &found)) return value::null();

		impl* m = self(in.cx);
		v8::Isolate* iso = in.cx.isolate();
		v8::LocalVector<v8::Value> items(iso);
		for(const auto& e : found)
		{
			value w = m->wrap(e);
			if(w.is_exception() || w.local().IsEmpty()) return value::null();
			items.push_back(w.local());
		}
		return value(v8::Array::New(iso, items.data(), items.size()));
	}

	value engine::impl::n_shadow_mark(const args& in)
	{
		NODE_ARG(el, 0);
		int32_t scope = 0;
		if(in.argc > 1) in.cx.to_int32(scope, in[1]);
		bool slotted = in.argc > 2 && in.cx.to_bool(in[2]);

		el->set_scope_mark(scope, slotted);
		return value();
	}

	// (host, node, scope): node, which has no parent, becomes the last of the host's shadow tree. False when dom.js has
	// something to do around the insert (fast_insert); it has seen that the host has no light children
	value engine::impl::n_shadow_append(const args& in)
	{
		NODE_ARG(host, 0);
		NODE_ARG_COPY(node, 1);
		impl* m = self(in.cx);
		const int type = node_type(node.get());
		if(!m->tree_quiet() || node->parent_ptr() || (type != node_element && type != node_text && type != node_fragment))
			return value::boolean(false);

		std::vector<element*> styles;
		if(type != node_text && connected(host) && !m->plain_insert(host.get(), node.get(), styles)) return value::boolean(false);

		int32_t scope = 0;
		if(in.argc > 2) in.cx.to_int32(scope, in[2]);

		std::vector<element::ptr> added;
		if(type == node_fragment)
			added.assign(node->children().begin(), node->children().end());
		else
			added.push_back(node);

		for(const auto& e : added)
			e->set_scope_mark(scope, false);

		const value r = m->insert_node(in.cx, host, node, nullptr, in[1], false);
		if(r.is_exception()) return r;

		if(type != node_text)
		{
			for(const auto& e : added)
				activate_styles(e);
			m->changed(true, !connected(host)); // nothing of a tree outside the document is drawn
			m->queue_style_loads(styles);
		}
		return value::boolean(true);
	}

	void engine::impl::ensure_style(const element::ptr& el)
	{
		if(depth == 0) hold_styles();

		doc->flush_paint_styles();

		const auto svg = dirty_svgs.empty() ? nullptr : svg_of(el);
		const bool outside = !svg || svg == el;
		flush_svgs(outside);

		flush_script_animations();
		if(!doc->ensure_style(el)) ensure_layout(false, outside);
		doc->apply_animated_vars();
		doc->ensure_hidden_style(el);
	}
} // namespace yurba::html::js
