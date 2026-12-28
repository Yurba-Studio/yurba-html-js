#include "js_engine_impl.h"

namespace yurba::html::js
{
	// The live lists: childNodes, children, getElementsBy*. One is an object with V8's interceptors for its indices and names,
	// and keeps the elements found until the tree changes. Their wrappers are made as a script takes them.
	struct detail::list_data : jsb::wrapper_base
	{
			node_data* owner = nullptr; // holds the list; null once its wrapper is gone, and for a script's own
			list_data* next = nullptr;  // of the owner's
			list_kind kind;
			bool any_tag = false;
			bool by_script; // dom.js finds the elements
			std::string key;
			std::vector<string_id> ids; // the tag, or the classes

			const void* seen_by = nullptr; // the engine whose tree found is from, null for none yet
			uint32_t seen = 0;
			int seen_watch = 0;
			std::vector<element::ptr> found;

			// quirks: the document's elements have the names of their classes in lower case
			list_data(list_kind k, std::string text, bool quirks) : kind(k), by_script(k >= list_kind::script), key(std::move(text))
			{
				list = true;

				if(of_tags())
					read_tag();
				else if(of_classes())
					read_classes(quirks);
			}

			bool of_tags() const { return kind == list_kind::tag || kind == list_kind::document_tag; }

			bool of_classes() const { return kind == list_kind::class_name || kind == list_kind::document_class; }

			bool of_document() const { return kind == list_kind::document_tag || kind == list_kind::document_class; }

			void read_tag()
			{
				any_tag = key == "*";
				if(any_tag) return;

				std::string name = key;
				bool plain = !name.empty();
				for(char& ch : name)
				{
					if(ch >= 'A' && ch <= 'Z') ch += 32;
					plain = plain && ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-');
				}

				// tagSelector() in 01-core.js: other names are looked for among all elements
				if(plain && name[0] >= 'a')
					ids.push_back(_id(name));
				else
					by_script = true;
			}

			void read_classes(bool quirks)
			{
				static constexpr std::string_view spaces = " \t\n\f\r";
				std::string names = key;
				if(quirks) lcase(names);

				for(size_t at = names.find_first_not_of(spaces); at != std::string::npos;)
				{
					const size_t end = std::min(names.find_first_of(spaces, at), names.size());
					ids.push_back(_id(names.substr(at, end - at)));
					at = names.find_first_not_of(spaces, end);
				}
			}

			bool matches(const html_tag* el, string_id tag) const
			{
				if(any_tag) return true;
				if(of_tags()) return tag == ids.front();

				return std::ranges::all_of(ids, [&](string_id id) { return std::ranges::contains(el->classes(), id); });
			}
	};

	void engine::impl::list_finalize(jsb::wrapper_base* d)
	{
		auto* l = static_cast<list_data*>(d);
		if(l->owner)
		{
			list_data** at = &l->owner->lists;
			while(*at != l)
				at = &(*at)->next;
			*at = l->next;
		}

		delete l;
	}

	void engine::impl::leave_lists(node_data* nd)
	{
		for(list_data* l = nd->lists; l; l = l->next)
			l->owner = nullptr;
		nd->lists = nullptr;
	}

	void engine::impl::list_links(const node_data* nd, void (*fn)(jsb::wrapper_base* other, void* arg), void* arg)
	{
		for(list_data* l = nd->lists; l; l = l->next)
			fn(l, arg);
	}

	jsb::wrapper_base* engine::impl::list_owner(jsb::wrapper_base* d)
	{
		return static_cast<list_data*>(d)->owner;
	}

	auto engine::impl::list_of(v8::Isolate* iso, const v8::Local<v8::Value>& v) -> list_data*
	{
		if(!v->IsObject()) return nullptr;

		auto* data = jsb::wrapper_class::unwrap(iso, v.As<v8::Object>());
		return data && data->list ? static_cast<list_data*>(data) : nullptr;
	}

	// the engine of the window the list was made in
	auto engine::impl::list_home(v8::Isolate* iso, const v8::Local<v8::Object>& obj) -> impl*
	{
		v8::Local<v8::Context> c;
		return obj->GetCreationContext(iso).ToLocal(&c) ? self(context(iso, c)) : nullptr;
	}

	void engine::impl::collect_list(const list_data* l, element* root, bool shadows, std::vector<element::ptr>& found)
	{
		if(l->kind == list_kind::child_nodes)
		{
			if(!root->is_text() && !root->is_comment()) found = child_nodes(root->shared_from_this());
			return;
		}

		if(l->kind == list_kind::children)
		{
			for(const auto& child : root->children())
			{
				if(!hidden(child) && node_type(child.get()) == node_element) found.push_back(child);
			}
			return;
		}

		if(l->of_classes() && l->ids.empty()) return;

		const int scope = !shadows || l->of_document() ? 0 : root->tree_scope();

		if(l->of_document())
		{
			const html_tag* tag = root->as_html_tag();
			if(tag && l->matches(tag, tag->tag())) found.push_back(root->shared_from_this());
			if(l->of_tags() && !l->any_tag && l->ids.front() == _html_) return;
		}

		uint64_t bits = 0;
		if(l->of_classes())
		{
			for(string_id name : l->ids)
				bits |= element::class_bit(name);
		}

		auto walk = std::move(query_walk);
		walk.clear();
		walk.emplace_back(root, root->children().begin());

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
			if((child->class_bits() & bits) != bits) continue;

			const html_tag* el = child->as_html_tag();
			if(!el) continue;

			const string_id tag = el->tag();
			if(el->html_tag::is_anonymous() || internal_tag(tag)) continue;

			if(l->matches(el, tag) && (!shadows || child->tree_scope() == scope)) found.push_back(child);
			if(!child->children().empty()) walk.emplace_back(child.get(), child->children().begin());
		}

		query_walk = std::move(walk);
	}

	// listNodes() in 01-core.js; false: an exception is pending
	bool engine::impl::ask_list(const v8::Local<v8::Object>& obj, const list_data* l, std::vector<element::ptr>& found)
	{
		context c = cx();
		v8::Isolate* iso = c.isolate();
		value fn = c.get(list_parts.get(c), "find");
		if(!c.is_function(fn)) return true;

		v8::Local<v8::Value> args[4] = {obj, v8::Integer::New(iso, (int) l->kind), v8::Null(iso), c.str(l->key).local()};
		if(l->owner) args[2] = jsb::wrapper_class::object(c, l->owner).local();

		v8::Local<v8::Value> r;
		if(!fn.local().As<v8::Function>()->Call(c.raw(), v8::Undefined(iso), 4, args).ToLocal(&r)) return false;
		if(!r->IsObject()) return true;

		const auto items = r.As<v8::Object>();
		v8::Local<v8::Value> length;
		if(!items->Get(c.raw(), v8::String::NewFromUtf8Literal(iso, "length")).ToLocal(&length)) return false;

		const uint32_t count = length->IsUint32() ? length.As<v8::Uint32>()->Value() : 0;
		for(uint32_t i = 0; i < count; i++)
		{
			v8::Local<v8::Value> item;
			if(!items->Get(c.raw(), i).ToLocal(&item)) return false;
			if(const node_data* nd = node_of(value(item))) found.push_back(nd->el);
		}
		return true;
	}

	// the list's elements as the tree is now; null when dom.js threw
	auto engine::impl::list_items(const v8::Local<v8::Object>& obj, list_data* l) -> const std::vector<element::ptr>*
	{
		impl* m = l->owner && !l->of_document() ? engine_of(l->owner->el) : this;
		element* root = l->of_document() ? m->doc->root().get() : l->owner ? l->owner->el.get() : nullptr;

		const bool child_list = l->kind == list_kind::child_nodes || l->kind == list_kind::children;
		const int watch = (tree_watch | m->tree_watch) & (child_list ? 0 : watch_shadow | (l->of_tags() ? watch_names : 0));

		bool by_script = l->by_script || !root || ((watch & watch_names) && !l->any_tag);
		// the children script sees of a host or a slot aren't the engine's
		if(child_list && !by_script) by_script = root->shadow_scope() != 0 || root->tag() == _slot_;

		const bool attributes = by_script || l->of_classes() || (watch & watch_shadow);
		const uint32_t now = attributes ? m->dom_generation : m->child_generation;
		const int state = watch << 1 | (int) by_script;
		if(l->seen_by == m && l->seen == now && l->seen_watch == state) return &l->found;

		std::vector<element::ptr> found;
		found.reserve(l->found.size());
		if(!by_script)
			m->collect_list(l, root, (watch & watch_shadow) != 0, found);
		else if(!ask_list(obj, l, found))
			return nullptr;

		l->found = std::move(found);
		l->seen_by = m;
		l->seen = now;
		l->seen_watch = state;
		return &l->found;
	}

	element* engine::impl::list_named(const std::vector<element::ptr>& items, std::string_view name)
	{
		if(name.empty()) return nullptr;

		for(const auto& el : items)
		{
			const char* id = attr_of(el.get(), "id");
			const char* text = id && id == name ? id : attr_of(el.get(), "name");
			if(text && text == name) return el.get();
		}
		return nullptr;
	}

	template<class T, class F>
	v8::Intercepted engine::impl::ask(const v8::PropertyCallbackInfo<T>& info, F&& answer)
	{
		jsb::finish_late();

		v8::Isolate* iso = info.GetIsolate();
		const v8::Local<v8::Object> obj = info.Holder();
		list_data* l = list_of(iso, obj);
		impl* m = l ? list_home(iso, obj) : nullptr;
		if(!m || !m->doc) return v8::Intercepted::kNo;

		const auto* items = m->list_items(obj, l);
		return !items || answer(*m, *items) ? v8::Intercepted::kYes : v8::Intercepted::kNo;
	}

	void engine::impl::ret_node(impl* m, v8::ReturnValue<v8::Value> ret, element* el)
	{
		if(auto* nd = static_cast<node_data*>(el->script_data())) return ret.Set(static_cast<jsb::wrapper_shim*>(nd->shim)->self);

		value w = m->wrap(el->shared_from_this());
		if(!w.is_exception() && !w.local().IsEmpty()) ret.Set(w.local());
	}

	v8::Local<v8::ObjectTemplate> engine::impl::list_template(const context& c, bool named)
	{
		auto& kept = list_templates[named];
		v8::Isolate* iso = c.isolate();
		if(!kept.IsEmpty()) return kept.Get(iso);

		value proto = c.get(list_parts.get(c), named ? "collection" : "nodes");
		if(!proto.is_object()) return {};

		v8::Local<v8::FunctionTemplate> ft = v8::FunctionTemplate::New(iso);
		v8::Local<v8::ObjectTemplate> tmpl = ft->InstanceTemplate();

		tmpl->SetHandler(v8::IndexedPropertyHandlerConfiguration(
			[](uint32_t i, const v8::PropertyCallbackInfo<v8::Value>& info)
			{
				return ask(info,
			               [&](impl& m, const auto& items)
			               {
							   if(i >= items.size()) return false;
							   ret_node(&m, info.GetReturnValue(), items[i].get());
							   return true;
						   });
			},
			nullptr,
			[](uint32_t i, const v8::PropertyCallbackInfo<v8::Integer>& info)
			{
				return ask(info,
			               [&](impl&, const auto& items)
			               {
							   if(i >= items.size()) return false;
							   info.GetReturnValue().Set(static_cast<int32_t>(v8::ReadOnly));
							   return true;
						   });
			},
			nullptr,
			[](const v8::PropertyCallbackInfo<v8::Array>& info)
			{
				ask(info,
			        [&](impl&, const auto& items)
			        {
						v8::Isolate* iso = info.GetIsolate();
						v8::LocalVector<v8::Value> keys(iso);
						for(size_t i = 0; i < items.size(); i++)
							keys.push_back(v8::Integer::NewFromUnsigned(iso, (uint32_t) i));
						info.GetReturnValue().Set(v8::Array::New(iso, keys.data(), keys.size()));
						return true;
					});
			}));

		if(named)
		{
			constexpr auto flags = static_cast<v8::PropertyHandlerFlags>(static_cast<int>(v8::PropertyHandlerFlags::kNonMasking) |
			                                                             static_cast<int>(v8::PropertyHandlerFlags::kOnlyInterceptStrings));

			tmpl->SetHandler(v8::NamedPropertyHandlerConfiguration(
				[](v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Value>& info)
				{
					return ask(info,
				               [&](impl& m, const auto& items)
				               {
								   element* el = list_named(items, *v8::String::Utf8Value(info.GetIsolate(), name));
								   if(el) ret_node(&m, info.GetReturnValue(), el);
								   return el != nullptr;
							   });
				},
				nullptr,
				[](v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Integer>& info)
				{
					return ask(info,
				               [&](impl&, const auto& items)
				               {
								   if(!list_named(items, *v8::String::Utf8Value(info.GetIsolate(), name))) return false;
								   info.GetReturnValue().Set(static_cast<int32_t>(v8::ReadOnly | v8::DontEnum));
								   return true;
							   });
				},
				nullptr, [](const v8::PropertyCallbackInfo<v8::Array>& info)
				{ ask(info, [&](impl& m, const auto& items) { return m.list_names(info, items); }); }, v8::Local<v8::Value>(), flags));
		}

		v8::Local<v8::Function> fn;
		if(!ft->GetFunction(c.raw()).ToLocal(&fn) ||
		   !fn->Set(c.raw(), v8::String::NewFromUtf8Literal(iso, "prototype"), proto.local()).FromMaybe(false))
			return {};

		kept.Reset(iso, tmpl);
		return tmpl;
	}

	bool engine::impl::list_names(const v8::PropertyCallbackInfo<v8::Array>& info, const std::vector<element::ptr>& items) const
	{
		context c = cx();
		v8::LocalVector<v8::Value> keys(c.isolate());
		std::set<std::string_view> had;

		for(const auto& el : items)
		{
			for(const char* attr : {"id", "name"})
			{
				const char* text = attr_of(el.get(), attr);
				if(!text || !*text) continue;

				const std::string_view name = text;
				const bool index = std::ranges::all_of(name, [](char ch) { return ch >= '0' && ch <= '9'; });
				if(!index && had.insert(name).second) keys.push_back(c.str(text).local());
			}
		}

		info.GetReturnValue().Set(v8::Array::New(c.isolate(), keys.data(), keys.size()));
		return true;
	}

	value engine::impl::live_list(const context& c, node_data* owner, list_kind kind, std::string key)
	{
		if(owner)
		{
			for(list_data* l = owner->lists; l; l = l->next)
			{
				if(l->kind == kind && l->key == key) return jsb::wrapper_class::object(c, l);
			}
		}

		v8::Local<v8::ObjectTemplate> tmpl = list_template(c, kind != list_kind::child_nodes && kind != list_kind::script);
		if(tmpl.IsEmpty()) return value();

		auto l = std::make_unique<list_data>(kind, std::move(key), doc && doc->mode() == quirks_mode);
		value obj = nodes->create_from(c, tmpl, l.get());
		if(obj.is_exception()) return obj;

		list_data* made = l.release();
		if(owner)
		{
			made->owner = owner;
			made->next = std::exchange(owner->lists, made);
			jsb::wrapper_class::link(c, owner, made);
		}
		return obj;
	}

	// (owner, kind, key): the owner's list of that kind, null for one of a script's own (list_kind::script)
	value engine::impl::n_live_list(const args& in)
	{
		impl* m = self(in.cx);
		const int kind = in.argc > 1 ? in.cx.to_int32(in[1]) : -1;
		if(kind < 0 || kind > (int) list_kind::script_named) return value();

		node_data* owner = m->node_of(in[0]);
		if(!owner && kind < (int) list_kind::script) return in.cx.throw_type_error("Illegal invocation");
		return m->live_list(in.cx, owner, (list_kind) kind, in.argc > 2 ? in.cx.to_string(in[2]) : "");
	}

	// document.all is an object of its own over its list
	template<class F>
	void engine::impl::list_member(const v8::FunctionCallbackInfo<v8::Value>& info, F&& answer)
	{
		jsb::finish_late();

		v8::Isolate* iso = info.GetIsolate();
		v8::Local<v8::Value> obj = info.This();
		if(!list_of(iso, obj)) obj = info.This()->GetPrototype();

		list_data* l = list_of(iso, obj);
		impl* m = l ? list_home(iso, obj.As<v8::Object>()) : nullptr;
		if(!m || !m->doc) return fast_fallback(info);

		if(const auto* items = m->list_items(obj.As<v8::Object>(), l)) answer(m, *items);
	}

	void engine::impl::list_length(const v8::FunctionCallbackInfo<v8::Value>& info)
	{
		list_member(info, [&](impl*, const auto& items) { info.GetReturnValue().Set((uint32_t) items.size()); });
	}

	void engine::impl::list_item(const v8::FunctionCallbackInfo<v8::Value>& info)
	{
		if(info.Length() < 1 || !info[0]->IsUint32()) return fast_fallback(info);

		list_member(info,
		            [&](impl* m, const auto& items)
		            {
						const uint32_t i = info[0].As<v8::Uint32>()->Value();
						if(i >= items.size()) return info.GetReturnValue().SetNull();
						ret_node(m, info.GetReturnValue(), items[i].get());
					});
	}

	template<list_kind Kind>
	bool engine::impl::fast_list(const fast_call& c, node_data* nd)
	{
		const int type = node_type(nd->el.get());
		std::string key;

		if constexpr(Kind == list_kind::tag || Kind == list_kind::class_name)
		{
			if(type != node_element || c.info.Length() < 1 || !c.info[0]->IsString()) return false;
			key = c.cx().to_string(value(c.info[0]));
		}
		else if(Kind == list_kind::children && type != node_element && type != node_fragment)
		{
			return false;
		}

		value l = c.m()->live_list(c.cx(), nd, Kind, std::move(key));
		if(!l.is_exception() && !l.local().IsEmpty()) c.info.GetReturnValue().Set(l.local());
		return true;
	}

	template bool engine::impl::fast_list<list_kind::child_nodes>(const fast_call& c, node_data* nd);
	template bool engine::impl::fast_list<list_kind::children>(const fast_call& c, node_data* nd);
	template bool engine::impl::fast_list<list_kind::tag>(const fast_call& c, node_data* nd);
	template bool engine::impl::fast_list<list_kind::class_name>(const fast_call& c, node_data* nd);
} // namespace yurba::html::js
