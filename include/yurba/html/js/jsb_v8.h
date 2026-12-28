// C++ objects are marked only on the script thread; links made during marking go through a write barrier.
#pragma once

#include <v8.h>
#include <v8-cppgc.h>
#include <cppgc/allocation.h>
#include <cppgc/garbage-collected.h>
#include <cppgc/heap-consistency.h>
#include <cppgc/visitor.h>
#include <algorithm>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <emmintrin.h>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace yurba::html::js
{
	namespace jsb
	{
		class context;
		class runtime;

		// work put off until something may look at what it does: a native that isn't quiet, C++ after a script
		struct late_work
		{
				void (*run)(void* arg) = nullptr;
				void* arg = nullptr;
		};

		inline constinit thread_local late_work t_late;

		__forceinline void finish_late()
		{
			if(!t_late.run) return;

			const late_work work = std::exchange(t_late, {});
			work.run(work.arg);
		}

		// slot 0 belongs to the debugger
		constexpr int k_context_opaque_slot = 1;
		constexpr v8::EmbedderDataTypeTag k_context_opaque_tag = 1; // 0..V8_EMBEDDER_DATA_TAG_COUNT-1
		constexpr v8::CppHeapPointerTag k_wrapper_tag = v8::CppHeapPointerTag::kDefaultTag;

		// A handle in the current scope; empty means undefined.
		class value
		{
				v8::Local<v8::Value> m_v;
				bool m_exc = false;

			public:
				value() = default;

				value(v8::Local<v8::Value> v) : m_v(v) {}

				template<class T>
				value(v8::Local<T> v) : m_v(v.template As<v8::Value>())
				{
				}

				template<class T>
				value(v8::MaybeLocal<T> v)
				{
					v8::Local<T> l;
					if(v.ToLocal(&l))
						m_v = l.template As<v8::Value>();
					else
						m_exc = true;
				}

				static value exception()
				{
					value r;
					r.m_exc = true;
					return r;
				}

				static value null() { return value(v8::Null(v8::Isolate::GetCurrent())); }

				static value boolean(bool b) { return value(v8::Boolean::New(v8::Isolate::GetCurrent(), b)); }

				v8::Local<v8::Value> raw(v8::Isolate* iso) const { return m_v.IsEmpty() ? v8::Undefined(iso).As<v8::Value>() : m_v; }

				v8::Local<v8::Value> local() const { return m_v; }

				bool is_exception() const { return m_exc; }

				bool is_undefined() const { return !m_exc && (m_v.IsEmpty() || m_v->IsUndefined()); }

				bool is_null() const { return !m_v.IsEmpty() && m_v->IsNull(); }

				bool is_nullish() const { return !m_exc && (m_v.IsEmpty() || m_v->IsNullOrUndefined()); }

				bool is_bool() const { return !m_v.IsEmpty() && m_v->IsBoolean(); }

				bool is_number() const { return !m_v.IsEmpty() && m_v->IsNumber(); }

				bool is_string() const { return !m_v.IsEmpty() && m_v->IsString(); }

				bool is_object() const { return !m_v.IsEmpty() && m_v->IsObject(); }

				bool is_array() const { return !m_v.IsEmpty() && m_v->IsArray(); }

				bool is_array_buffer() const { return !m_v.IsEmpty() && m_v->IsArrayBuffer(); }

				bool is_typed_array() const { return !m_v.IsEmpty() && m_v->IsTypedArray(); }

				bool is_promise() const { return !m_v.IsEmpty() && m_v->IsPromise(); }

				// These two run no script code: no proxy traps, no getters.
				bool is_proxy() const { return !m_v.IsEmpty() && m_v->IsProxy(); }

				bool is_native_error() const { return !m_v.IsEmpty() && m_v->IsNativeError(); }

				bool same(const value& o) const
				{
					if(m_v.IsEmpty() || o.m_v.IsEmpty()) return is_undefined() && o.is_undefined();
					return m_v->StrictEquals(o.m_v);
				}
		};

		class global
		{
				v8::Global<v8::Value> m_g;

			public:
				global() = default;

				global(const context& cx, const value& v) { reset(cx, v); }

				global(const global&) = delete;
				global& operator=(const global&) = delete;
				global(global&& o) noexcept = default;
				global& operator=(global&& o) noexcept = default;
				inline void reset(const context& cx, const value& v);

				void reset() { m_g.Reset(); }

				bool empty() const { return m_g.IsEmpty(); }

				inline value get(const context& cx) const;

				// empty once nothing else holds the value
				void weaken() { m_g.SetWeak(); }
		};

		class context
		{
				v8::Isolate* m_iso = nullptr;
				v8::Local<v8::Context> m_ctx;

				v8::Local<v8::String> v8str(const char* s, size_t len) const
				{
					return v8::String::NewFromUtf8(m_iso, s, v8::NewStringType::kNormal, (int) len).FromMaybe(v8::String::Empty(m_iso));
				}

				v8::Local<v8::String> v8str(const char* s) const { return v8str(s ? s : "", s ? strlen(s) : 0); }

				v8::Local<v8::Value> v(const value& x) const { return x.raw(m_iso); }

				static value from(v8::Maybe<bool> m) { return m.IsNothing() ? value::exception() : value(); }

			public:
				context() = default;

				context(v8::Isolate* iso, v8::Local<v8::Context> ctx) : m_iso(iso), m_ctx(ctx) {}

				v8::Isolate* isolate() const { return m_iso; }

				v8::Local<v8::Context> raw() const { return m_ctx; }

				explicit operator bool() const { return !m_ctx.IsEmpty(); }

				bool operator==(const context& o) const { return m_ctx == o.m_ctx; }

				bool operator!=(const context& o) const { return !(m_ctx == o.m_ctx); }

				void* opaque() const
				{
					return m_ctx->GetAlignedPointerFromEmbedderData(m_iso, k_context_opaque_slot, k_context_opaque_tag);
				}

				value undefined() const { return value(); }

				value null() const { return value(v8::Null(m_iso)); }

				value boolean(bool b) const { return value(v8::Boolean::New(m_iso, b)); }

				value int32(int32_t i) const { return value(v8::Integer::New(m_iso, i)); }

				value num(double d) const { return value(v8::Number::New(m_iso, d)); }

				value int64(int64_t i) const { return value(v8::Number::New(m_iso, (double) i)); }

				value str(const char* s) const { return value(v8str(s)); }

				value str(const char* s, size_t len) const { return value(v8str(s, len)); }

				value str(const std::string& s) const { return value(v8str(s.data(), s.size())); }

				value object() const { return value(v8::Object::New(m_iso)); }

				// like document.all; calling it calls proto.item
				value undetectable(const value& proto) const;
				// functions from the script named builtin print as native code
				value function_to_string(const value& self, const char* builtin) const;
				// V8's own Function.prototype.toString, kept before function_to_string replaces it
				void keep_builtin_to_string(const value& fn) const;
				// the isolate's heap: used, total, limit (bytes)
				void heap_sizes(double out[3]) const;
				void set_function_name(const value& fn, const value& name) const;
				// the proxy prints as its target does
				void mark_native(const value& proxy) const;
				// a V8 private symbol: as a property key it is own-only and invisible to Reflect.ownKeys,
				// getOwnPropertySymbols and proxy traps (Chrome's objects show no internal keys); shared ones are the
				// same in every frame of the isolate
				value private_symbol(const value& name, bool shared) const;
				// the script name of the JS frame `depth` frames up (0: the innermost), empty without one
				std::string frame_script(int depth) const;

				value array() const { return value(v8::Array::New(m_iso)); }

				// builds a filled array in one call (a keyed store per item dominated querySelectorAll())
				template<class F>
				value array_of(size_t n, F&& item) const
				{
					std::vector<v8::Local<v8::Value>> items;
					items.reserve(n);
					for(size_t i = 0; i < n; i++)
						items.push_back(item(i).raw(m_iso));

					return value(v8::Array::New(m_iso, items.data(), n));
				}

				value array_buffer(const void* data, size_t size) const
				{
					auto ab = v8::ArrayBuffer::New(m_iso, size);
					if(size) memcpy(ab->Data(), data, size);

					return value(ab);
				}

				value array_buffer(const std::string& bytes) const { return array_buffer(bytes.data(), bytes.size()); }

				value json_parse(const std::string& json, const char* /*filename*/ = "<json>") const
				{
					return value(v8::JSON::Parse(m_ctx, v8str(json.data(), json.size())));
				}

				value global_object() const { return value(m_ctx->Global()); }

				// all of text against a pattern attribute (ECMAScript, the v flag): 1, 0, or -1 if it doesn't compile
				int pattern_match(const std::string& pattern, const std::string& text) const
				{
					v8::TryCatch tc(m_iso);
					const std::string source = "^(?:" + pattern + ")$";
					v8::Local<v8::RegExp> re;
					v8::Local<v8::Value> result;

					if(!v8::RegExp::NewWithBacktrackLimit(m_ctx, v8str(source.data(), source.size()), v8::RegExp::kUnicodeSets, 100000)
					        .ToLocal(&re) ||
					   !re->Exec(m_ctx, v8str(text.data(), text.size())).ToLocal(&result))
						return -1;

					return result->IsNull() ? 0 : 1;
				}

				// Latin-1 to UTF-8 in place, from the end: a byte above 0x7f becomes two
				static void widen_latin1(std::string& text)
				{
					size_t from = text.size();
					size_t more = 0;
					for(const char ch : text)
						more += static_cast<unsigned char>(ch) >> 7;

					text.resize(from + more);

					for(size_t to = text.size(); from != to;)
					{
						const auto ch = static_cast<unsigned char>(text[--from]);
						if(ch < 0x80)
						{
							text[--to] = static_cast<char>(ch);
							continue;
						}

						text[--to] = static_cast<char>(0x80 | (ch & 0x3f));
						text[--to] = static_cast<char>(0xc0 | (ch >> 6));
					}
				}

				// room for from[0, n) in UTF-8: exact but for surrogate pairs, which take two bytes less
				static size_t utf8_room(const uint16_t* from, size_t n)
				{
					size_t more = 0;
					for(size_t i = 0; i < n; i++)
						more += static_cast<size_t>(from[i] >= 0x80) + static_cast<size_t>(from[i] >= 0x800);

					return n + more;
				}

				// a surrogate without its pair becomes U+FFFD; returns the length written
				static size_t write_utf8(const uint16_t* from, size_t n, char* to)
				{
					char* const start = to;
					const __m128i above_ascii = _mm_set1_epi16(static_cast<short>(0xFF80));

					for(size_t i = 0; i < n;)
					{
						if(from[i] < 0x80 && n - i >= 8)
						{
							const __m128i eight = _mm_loadu_si128(reinterpret_cast<const __m128i*>(from + i));
							if(_mm_movemask_epi8(_mm_cmpeq_epi16(_mm_and_si128(eight, above_ascii), _mm_setzero_si128())) == 0xFFFF)
							{
								_mm_storel_epi64(reinterpret_cast<__m128i*>(to), _mm_packus_epi16(eight, eight));
								to += 8;
								i += 8;
								continue;
							}
						}

						uint32_t c = from[i++];
						if(c < 0x80)
						{
							*to++ = static_cast<char>(c);
							continue;
						}

						if(c < 0x800)
						{
							*to++ = static_cast<char>(0xC0 | (c >> 6));
							*to++ = static_cast<char>(0x80 | (c & 0x3F));
							continue;
						}

						if(c >= 0xD800 && c < 0xE000)
						{
							if(c < 0xDC00 && i < n && from[i] >= 0xDC00 && from[i] < 0xE000)
							{
								c = 0x10000 + ((c - 0xD800) << 10) + (from[i++] - 0xDC00);
								*to++ = static_cast<char>(0xF0 | (c >> 18));
								*to++ = static_cast<char>(0x80 | ((c >> 12) & 0x3F));
								*to++ = static_cast<char>(0x80 | ((c >> 6) & 0x3F));
								*to++ = static_cast<char>(0x80 | (c & 0x3F));
								continue;
							}
							c = 0xFFFD;
						}

						*to++ = static_cast<char>(0xE0 | (c >> 12));
						*to++ = static_cast<char>(0x80 | ((c >> 6) & 0x3F));
						*to++ = static_cast<char>(0x80 | (c & 0x3F));
					}

					return static_cast<size_t>(to - start);
				}

				// Conversions leave exceptions pending.
				std::string to_string(const value& x) const
				{
					v8::Local<v8::Value> val = v(x);
					v8::Local<v8::String> s;
					if(val->IsString())
						s = val.As<v8::String>();
					else if(!val->ToString(m_ctx).ToLocal(&s))
						return {};

					// one-byte text (names, selectors, markup): one copy, no pass to measure its UTF-8 length first
					if(s->IsOneByte())
					{
						std::string ret;
						ret.resize_and_overwrite(static_cast<size_t>(s->Length()),
						                         [&](char* to, size_t len)
						                         {
													 if(len)
														 s->WriteOneByte(m_iso, 0, static_cast<uint32_t>(len),
								                                         reinterpret_cast<uint8_t*>(to));
													 return len;
												 });

						unsigned char all = 0;
						for(const char ch : ret)
							all |= static_cast<unsigned char>(ch);

						if(all >= 0x80) widen_latin1(ret);
						return ret;
					}

					std::string ret;
					const v8::String::ValueView chars(m_iso, s);
					// flat, it may turn out to be a one-byte string
					if(chars.is_one_byte())
					{
						ret.assign(reinterpret_cast<const char*>(chars.data8()), chars.length());
						widen_latin1(ret);
						return ret;
					}

					const uint16_t* const from = chars.data16();
					const size_t n = chars.length();
					ret.resize_and_overwrite(utf8_room(from, n), [&](char* to, size_t) { return write_utf8(from, n, to); });
					return ret;
				}

				bool to_int32(int32_t& out, const value& x) const { return x.raw(m_iso)->Int32Value(m_ctx).To(&out); }

				bool to_int64(int64_t& out, const value& x) const
				{
					double d = 0;
					if(!x.raw(m_iso)->NumberValue(m_ctx).To(&d)) return false;

					// NaN becomes 0; out-of-range values saturate.
					out = d != d ? 0 : d >= 9.2233720368547758e18 ? INT64_MAX : d <= -9.2233720368547758e18 ? INT64_MIN : (int64_t) d;

					return true;
				}

				bool to_number(double& out, const value& x) const { return x.raw(m_iso)->NumberValue(m_ctx).To(&out); }

				int32_t to_int32(const value& x, int32_t def = 0) const
				{
					int32_t r = def;
					to_int32(r, x);
					return r;
				}

				double to_number(const value& x, double def = 0) const
				{
					double r = def;
					to_number(r, x);
					return r;
				}

				std::u16string to_u16(const value& x) const
				{
					v8::Local<v8::Value> val = v(x);
					v8::Local<v8::String> s;
					if(val->IsString())
						s = val.As<v8::String>();
					else if(!val->ToString(m_ctx).ToLocal(&s))
						return {};

					std::u16string ret(size_t(s->Length()), u'\0');
					if(!ret.empty()) s->Write(m_iso, 0, (uint32_t) ret.size(), reinterpret_cast<uint16_t*>(ret.data()));

					return ret;
				}

				// copies only if it fits; returns the length either way
				size_t write_u16(const value& x, char16_t* buf, size_t cap) const
				{
					v8::Local<v8::Value> val = v(x);
					v8::Local<v8::String> s;
					if(val->IsString())
						s = val.As<v8::String>();
					else if(!val->ToString(m_ctx).ToLocal(&s))
						return 0;

					size_t n = size_t(s->Length());
					if(n <= cap && n) s->Write(m_iso, 0, (uint32_t) n, reinterpret_cast<uint16_t*>(buf));

					return n;
				}

				value str16(const char16_t* s, size_t len) const
				{
					return value(
						v8::String::NewFromTwoByte(m_iso, reinterpret_cast<const uint16_t*>(s), v8::NewStringType::kNormal, (int) len)
							.FromMaybe(v8::String::Empty(m_iso)));
				}

				value str16(const std::u16string& s) const { return str16(s.data(), s.size()); }

				bool to_bool(const value& x) const { return x.raw(m_iso)->BooleanValue(m_iso); }

				bool is_function(const value& x) const { return !x.local().IsEmpty() && x.local()->IsFunction(); }

				bool same_value(const value& a, const value& b) const { return v(a)->SameValue(v(b)); }

				value get(const value& obj, const char* key) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject())
						return o->IsNullOrUndefined()
						           ? throw_type_error("cannot read property '%s' of %s", key, o->IsNull() ? "null" : "undefined")
						           : get_primitive(o, v8str(key));

					return value(o.As<v8::Object>()->Get(m_ctx, v8str(key)));
				}

				// an array's first max elements as numbers; how many there are
				int numbers(const value& array, double* out, int max) const
				{
					v8::Local<v8::Array> a = v(array).As<v8::Array>();
					const int count = (int) std::min<uint32_t>(a->Length(), (uint32_t) max);

					struct state
					{
							double* out;
							uint32_t count;
							uint32_t done = 0;
					} st{out, (uint32_t) count};

					// runs no script, so it stops at anything but a number
					(void) a->Iterate(
						m_ctx,
						[](uint32_t index, v8::Local<v8::Value> element, void* data)
						{
							auto& s = *static_cast<state*>(data);
							if(index >= s.count || !element->IsNumber()) return v8::Array::CallbackResult::kBreak;
							s.out[index] = element.As<v8::Number>()->Value();
							s.done = index + 1;
							return v8::Array::CallbackResult::kContinue;
						},
						&st);

					for(uint32_t i = st.done; i < st.count; i++)
						to_number(out[i], get_index(array, i));
					return count;
				}

				value get_index(const value& obj, uint32_t index) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return get_primitive(o, v8::Integer::NewFromUnsigned(m_iso, index));
					return value(o.As<v8::Object>()->Get(m_ctx, index));
				}

				value get(const value& obj, const value& key) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return get_primitive(o, v(key));
					return value(o.As<v8::Object>()->Get(m_ctx, v(key)));
				}

				bool set(const value& obj, const char* key, const value& x) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return false;
					return o.As<v8::Object>()->Set(m_ctx, v8str(key), v(x)).FromMaybe(false);
				}

				bool set_index(const value& obj, uint32_t index, const value& x) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return false;
					return o.As<v8::Object>()->Set(m_ctx, index, v(x)).FromMaybe(false);
				}

				bool set(const value& obj, const value& key, const value& x) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return false;
					return o.As<v8::Object>()->Set(m_ctx, v(key), v(x)).FromMaybe(false);
				}

				// no prototype setter runs
				bool define(const value& obj, const char* key, const value& x) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return false;
					return o.As<v8::Object>()->CreateDataProperty(m_ctx, v8str(key), v(x)).FromMaybe(false);
				}

				bool del(const value& obj, const char* key) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return false;
					return o.As<v8::Object>()->Delete(m_ctx, v8str(key)).FromMaybe(false);
				}

				bool own_keys(const value& obj, std::vector<std::string>& keys, bool enumerable = true) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return false;

					auto filter = enumerable ? static_cast<v8::PropertyFilter>(v8::ONLY_ENUMERABLE | v8::SKIP_SYMBOLS) : v8::SKIP_SYMBOLS;
					v8::Local<v8::Array> names;
					if(!o.As<v8::Object>()->GetOwnPropertyNames(m_ctx, filter, v8::KeyConversionMode::kConvertToString).ToLocal(&names))
						return false;

					uint32_t n = names->Length();
					keys.reserve(keys.size() + n);
					for(uint32_t i = 0; i < n; i++)
					{
						v8::Local<v8::Value> k;
						if(!names->Get(m_ctx, i).ToLocal(&k)) return false;
						keys.push_back(to_string(value(k)));
					}

					return true;
				}

				int64_t length(const value& obj) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(o->IsArray()) return o.As<v8::Array>()->Length();

					int64_t n = 0;
					value l = get(obj, "length");
					if(l.is_exception() || !to_int64(n, l)) return 0;
					return n;
				}

				value prototype(const value& obj) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return value::null();
					return value(o.As<v8::Object>()->GetPrototype());
				}

				bool set_prototype(const value& obj, const value& proto) const
				{
					v8::Local<v8::Value> o = v(obj);
					if(!o->IsObject()) return false;
					return o.As<v8::Object>()->SetPrototype(m_ctx, v(proto)).FromMaybe(false);
				}

				value call(const value& fn, const value& this_val, int argc = 0, const value* argv = nullptr) const
				{
					v8::Local<v8::Value> f = v(fn);
					if(!f->IsFunction()) return throw_type_error("not a function");

					v8::Local<v8::Value> stack_args[8];
					std::vector<v8::Local<v8::Value>> heap_args;
					v8::Local<v8::Value>* raw = stack_args;
					if(argc > 8)
					{
						heap_args.resize(argc);
						raw = heap_args.data();
					}

					for(int i = 0; i < argc; i++)
						raw[i] = v(argv[i]);

					value ret(f.As<v8::Function>()->Call(m_ctx, v(this_val), argc, raw));
					finish_late();
					return ret;
				}

				value throw_type_error(const char* fmt, ...) const
				{
					char buf[512];
					va_list ap;
					va_start(ap, fmt);
					vsnprintf(buf, sizeof(buf), fmt, ap);
					va_end(ap);

					m_iso->ThrowException(v8::Exception::TypeError(v8str(buf)));
					return value::exception();
				}

				value throw_range_error(const char* fmt, ...) const
				{
					char buf[512];
					va_list ap;
					va_start(ap, fmt);
					vsnprintf(buf, sizeof(buf), fmt, ap);
					va_end(ap);

					m_iso->ThrowException(v8::Exception::RangeError(v8str(buf)));
					return value::exception();
				}

				value throw_reference_error(const char* fmt, ...) const
				{
					char buf[512];
					va_list ap;
					va_start(ap, fmt);
					vsnprintf(buf, sizeof(buf), fmt, ap);
					va_end(ap);

					m_iso->ThrowException(v8::Exception::ReferenceError(v8str(buf)));
					return value::exception();
				}

				value throw_value(const value& x) const
				{
					m_iso->ThrowException(v(x));
					return value::exception();
				}

				// throws new DOMException(message, name); a TypeError where the page has no such class
				value throw_dom(const char* name, const char* fmt, ...) const
				{
					char buf[512];
					va_list ap;
					va_start(ap, fmt);
					vsnprintf(buf, sizeof(buf), fmt, ap);
					va_end(ap);

					v8::Local<v8::Value> ctor;
					v8::Local<v8::Value> error;
					if(m_ctx->Global()->Get(m_ctx, v8str("DOMException")).ToLocal(&ctor) && ctor->IsFunction())
					{
						v8::Local<v8::Value> argv[2] = {v8str(buf), v8str(name)};
						if(ctor.As<v8::Function>()->NewInstance(m_ctx, 2, argv).ToLocal(&error))
						{
							m_iso->ThrowException(error);
							return value::exception();
						}
					}

					m_iso->ThrowException(v8::Exception::TypeError(v8str(buf)));
					return value::exception();
				}

				// no-op: dropping an exception takes a try_catch on V8
				void clear_exception() const {}

				bool array_buffer_data(const value& x, uint8_t*& data, size_t& size) const
				{
					data = nullptr;
					size = 0;
					if(!x.is_array_buffer()) return false;

					auto ab = x.local().As<v8::ArrayBuffer>();
					data = static_cast<uint8_t*>(ab->Data());
					size = ab->ByteLength();

					return true;
				}

				bool typed_array_view(const value& x, value& buffer, size_t& offset, size_t& length) const
				{
					if(!x.is_typed_array()) return false;

					auto view = x.local().As<v8::TypedArray>();
					buffer = value(view->Buffer());
					offset = view->ByteOffset();
					length = view->ByteLength();

					return true;
				}

				bool serialize(const value& x, std::string& out) const;
				value deserialize(const std::string& bytes) const;

				bool compiles(const std::string& code, const char* filename) const;

				void* caller_opaque() const
				{
					// the DOM API is JS too, so the incumbent realm is often this one; then the entered realm is the caller
					v8::Local<v8::Context> c = m_iso->GetIncumbentContext();
					if(c.IsEmpty() || c == m_ctx) c = m_iso->GetEnteredOrMicrotaskContext();

					if(c.IsEmpty()) return nullptr;
					return c->GetAlignedPointerFromEmbedderData(m_iso, k_context_opaque_slot, k_context_opaque_tag);
				}

				// promise_state: 0 pending, 1 fulfilled, 2 rejected
				int promise_state(const value& p) const
				{
					if(!p.is_promise()) return 0;
					return (int) p.local().As<v8::Promise>()->State();
				}

				value promise_result(const value& p) const
				{
					if(!p.is_promise()) return value();
					return value(p.local().As<v8::Promise>()->Result());
				}

			private:
				value get_primitive(v8::Local<v8::Value> o, v8::Local<v8::Value> key) const
				{
					v8::Local<v8::Object> obj;
					if(!o->ToObject(m_ctx).ToLocal(&obj)) return value::exception();
					return value(obj->Get(m_ctx, key));
				}
		};

		inline void global::reset(const context& cx, const value& x)
		{
			if(x.local().IsEmpty())
				m_g.Reset();
			else
				m_g.Reset(cx.isolate(), x.local());
		}

		inline value global::get(const context& cx) const
		{
			if(m_g.IsEmpty()) return value();
			return value(m_g.Get(cx.isolate()));
		}

		struct args
		{
				context cx;
				int argc;
				const v8::FunctionCallbackInfo<v8::Value>* info;

				int size() const { return argc; }

				value operator[](int i) const { return i < argc ? value((*info)[i]) : value(); }

				value this_value() const { return value(info->This()); }

				bool has(int i) const { return i < argc; }

				bool is_nullish(int i) const { return i >= argc || (*info)[i]->IsNullOrUndefined(); }
		};

		using native_fn = value (*)(const args&);

		// Quiet: it neither shows a script what is in an element nor depends on it
		template<native_fn F, bool Quiet = false>
		void native_trampoline(const v8::FunctionCallbackInfo<v8::Value>& info)
		{
			if constexpr(!Quiet) finish_late();

			v8::Isolate* iso = info.GetIsolate();
			args a{context(iso, iso->GetCurrentContext()), info.Length(), &info};

			value r = F(a);
			if(!r.is_exception() && !r.local().IsEmpty()) info.GetReturnValue().Set(r.local());
		}

		template<native_fn F, bool Quiet = false>
		value new_function(const context& cx, const char* name, int length)
		{
			v8::Local<v8::Function> fn;
			if(!v8::Function::New(cx.raw(), native_trampoline<F, Quiet>, v8::Local<v8::Value>(), length, v8::ConstructorBehavior::kThrow)
			        .ToLocal(&fn))
				return value::exception();

			fn->SetName(v8::String::NewFromUtf8(cx.isolate(), name).ToLocalChecked());
			return value(fn);
		}

		class try_catch
		{
				v8::TryCatch m_tc;

			public:
				explicit try_catch(const context& cx) : m_tc(cx.isolate()) {}

				bool has_caught() const { return m_tc.HasCaught(); }

				value exception() const { return value(m_tc.Exception()); }

				void reset() { m_tc.Reset(); }

				bool terminated() const { return m_tc.HasTerminated(); }
		};

		// for C++ code entering the engine; without a runtime it enters nothing
		class scope
		{
				struct parts
				{
						// the isolate may later move to another thread
						v8::Locker lock;
						v8::Isolate::Scope is;
						v8::HandleScope hs;
						v8::Local<v8::Context> ctx;
						std::optional<v8::Context::Scope> cs;

						parts(v8::Isolate* iso, const v8::Global<v8::Context>& g) : lock(iso), is(iso), hs(iso)
						{
							if(!g.IsEmpty())
							{
								ctx = g.Get(iso);
								cs.emplace(ctx);
							}
						}
				};

				std::optional<parts> m_parts;

			public:
				inline scope(runtime* rt, const v8::Global<v8::Context>& g);
				scope(const scope&) = delete;
				scope& operator=(const scope&) = delete;
		};

		void set_jit_enabled(bool on);
		bool jit_available();
		bool jit_active();
		void collect_garbage(const context& cx);
		size_t heap_used(const context& cx);
		size_t heap_committed(const context& cx);
		std::string heap_report(const context& cx);
		int live_runtimes();
		// resets the stack limit for the calling thread
		void attach_thread(const context& cx);
		// "name file:line\n" per frame, innermost first
		int sample_stack(const context& cx, char* buf, size_t size, int max_frames);

		// owned by the wrapped C++ object
		struct wrapper_base
		{
				void* shim = nullptr; // the wrapper object's wrapper_shim
				bool list = false;    // a live list, not a node
				uint8_t heard = 0;    // a node's marks (node_data)
		};

		struct wrapper_hooks
		{
				// the embedder frees the data, unless it was made by create_with_data()
				void (*finalize)(wrapper_base* data) = nullptr;
				void (*for_each_link)(wrapper_base* data, void (*fn)(wrapper_base* other, void* arg), void* arg) = nullptr;
		};

		class wrapper_shim : public v8::Object::Wrappable
		{
			public:
				wrapper_base* data;
				v8::TracedReference<v8::Object> self;
				static inline wrapper_hooks s_hooks;

				explicit wrapper_shim(wrapper_base* d) : data(d) {}

				~wrapper_shim() { finalize(); }

				void finalize()
				{
					wrapper_base* d = std::exchange(data, nullptr);
					if(!d) return;

					d->shim = nullptr;
					if(s_hooks.finalize) s_hooks.finalize(d);
				}

				const char* GetHumanReadableName() const override { return "Node"; }

				void Trace(cppgc::Visitor* visitor) const override
				{
					auto* jv = static_cast<v8::JSVisitor*>(visitor);
					jv->Trace(self);
					if(data && s_hooks.for_each_link)
					{
						s_hooks.for_each_link(
							data,
							[](wrapper_base* other, void* arg)
							{
								if(auto* s = static_cast<wrapper_shim*>(other->shim)) static_cast<v8::JSVisitor*>(arg)->Trace(s->self);
							},
							jv);
					}
				}
		};

		// with the data in it: one block instead of two
		template<class T>
		class wrapper_with_data final : public wrapper_shim
		{
			public:
				T held;

				template<class... A>
				explicit wrapper_with_data(A&&... args) : wrapper_shim(nullptr), held(std::forward<A>(args)...)
				{
					data = &held;
				}

				~wrapper_with_data() { finalize(); }
		};

		class wrapper_class
		{
				v8::Global<v8::ObjectTemplate> m_tmpl;
				v8::Isolate* m_iso = nullptr;

				static void barrier(const wrapper_base* d)
				{
					if(!d->shim) return;

					cppgc::subtle::HeapConsistency::WriteBarrierParams params;
					if(cppgc::subtle::HeapConsistency::GetWriteBarrierType(d->shim, params) ==
					   cppgc::subtle::HeapConsistency::WriteBarrierType::kMarking)
						cppgc::subtle::HeapConsistency::DijkstraWriteBarrier(params, d->shim);
				}

			public:
				// once per runtime; the hooks are process-wide
				inline void init(runtime& rt, const char* name, const wrapper_hooks& hooks);

				value create(const context& cx, const value& proto, wrapper_base* data) const
				{
					v8::Local<v8::Object> obj;
					if(!m_tmpl.Get(m_iso)->NewInstance(cx.raw()).ToLocal(&obj)) return value::exception();
					if(proto.is_object() && !obj->SetPrototype(cx.raw(), proto.local()).FromMaybe(false)) return value::exception();

					auto* shim = cppgc::MakeGarbageCollected<wrapper_shim>(m_iso->GetCppHeap()->GetAllocationHandle(), data);
					shim->self.Reset(m_iso, obj);
					data->shim = shim;
					v8::Object::Wrap<k_wrapper_tag>(m_iso, obj, shim);

					return value(obj);
				}

				// A function whose instances start with proto as their prototype: create_with() then skips create()'s
				// per-object SetPrototype (a slow-path map change, most of createElement's cost).
				value make_ctor(const context& cx, const value& proto) const
				{
					v8::Local<v8::Function> fn;
					if(!v8::FunctionTemplate::New(m_iso)->GetFunction(cx.raw()).ToLocal(&fn)) return value::exception();

					if(proto.is_object() &&
					   !fn->Set(cx.raw(), v8::String::NewFromUtf8Literal(m_iso, "prototype"), proto.local()).FromMaybe(false))
						return value::exception();

					return value(fn);
				}

				// The same as make_ctor(), as the template of its instances: create_from() makes one with no call into
				// the function (Function::NewInstance enters JavaScript to run the empty constructor; a template makes the
				// object directly, from the function's initial map).
				v8::Local<v8::ObjectTemplate> make_instance_template(const context& cx, const value& proto) const
				{
					v8::Local<v8::FunctionTemplate> ft = v8::FunctionTemplate::New(m_iso);
					v8::Local<v8::Function> fn;
					if(!ft->GetFunction(cx.raw()).ToLocal(&fn)) return {};

					if(proto.is_object() &&
					   !fn->Set(cx.raw(), v8::String::NewFromUtf8Literal(m_iso, "prototype"), proto.local()).FromMaybe(false))
						return {};

					return ft->InstanceTemplate();
				}

				value create_from(const context& cx, v8::Local<v8::ObjectTemplate> tmpl, wrapper_base* data) const
				{
					v8::Local<v8::Object> obj;
					if(!tmpl->NewInstance(cx.raw()).ToLocal(&obj)) return value::exception();

					auto* shim = cppgc::MakeGarbageCollected<wrapper_shim>(m_iso->GetCppHeap()->GetAllocationHandle(), data);
					shim->self.Reset(m_iso, obj);
					data->shim = shim;
					v8::Object::Wrap<k_wrapper_tag>(m_iso, obj, shim);

					return value(obj);
				}

				// null: an exception is pending
				template<class T, class... A>
				T* create_with_data(const context& cx, v8::Local<v8::ObjectTemplate> tmpl, value& ret, A&&... args) const
				{
					v8::Local<v8::Object> obj;
					if(!tmpl->NewInstance(cx.raw()).ToLocal(&obj)) return nullptr;

					auto* made = cppgc::MakeGarbageCollected<wrapper_with_data<T>>(m_iso->GetCppHeap()->GetAllocationHandle(),
					                                                               std::forward<A>(args)...);
					wrapper_shim* shim = made;
					shim->self.Reset(m_iso, obj);
					made->held.shim = shim;
					v8::Object::Wrap<k_wrapper_tag>(m_iso, obj, shim);

					ret = value(obj);
					return &made->held;
				}

				value create_with(const context& cx, const value& ctor, wrapper_base* data) const
				{
					v8::Local<v8::Object> obj;
					if(!ctor.local().As<v8::Function>()->NewInstance(cx.raw()).ToLocal(&obj)) return value::exception();

					auto* shim = cppgc::MakeGarbageCollected<wrapper_shim>(m_iso->GetCppHeap()->GetAllocationHandle(), data);
					shim->self.Reset(m_iso, obj);
					data->shim = shim;
					v8::Object::Wrap<k_wrapper_tag>(m_iso, obj, shim);

					return value(obj);
				}

				// a node's or a list's
				static wrapper_base* unwrap(v8::Isolate* iso, const v8::Local<v8::Object>& obj)
				{
					if(!obj->IsApiWrapper()) return nullptr;

					auto* shim = v8::Object::Unwrap<k_wrapper_tag, wrapper_shim>(iso, obj);
					return shim ? shim->data : nullptr;
				}

				static wrapper_base* unwrap_node(v8::Isolate* iso, const v8::Local<v8::Object>& obj)
				{
					wrapper_base* d = unwrap(iso, obj);
					return d && !d->list ? d : nullptr;
				}

				wrapper_base* data(const value& x) const
				{
					v8::Local<v8::Value> l = x.local();
					if(l.IsEmpty() || !l->IsObject()) return nullptr;
					return unwrap_node(m_iso, l.As<v8::Object>());
				}

				static value object(const context& cx, const wrapper_base* d)
				{
					return value(static_cast<wrapper_shim*>(d->shim)->self.Get(cx.isolate()));
				}

				// whether link() has anything to do
				static bool marking(const wrapper_base* d)
				{
					cppgc::subtle::HeapConsistency::WriteBarrierParams params;
					return d->shim && cppgc::subtle::HeapConsistency::GetWriteBarrierType(d->shim, params) ==
					                      cppgc::subtle::HeapConsistency::WriteBarrierType::kMarking;
				}

				// tracing finds the links; this only covers links made during marking
				static void link(const context&, wrapper_base* a, wrapper_base* b)
				{
					barrier(a);
					barrier(b);
				}

				static void unlink(const context&, wrapper_base*, wrapper_base*) {}
		};

		struct runtime_hooks
		{
				// true stops the script; gets the runtime's opaque, the others the context's
				bool (*interrupt)(void* opaque) = nullptr;
				void (*promise_rejected)(void* opaque, const value& promise, const value& reason, bool handled) = nullptr;
				// what the document gives by this name (document.formName); false when it has nothing of that name
				bool (*document_named)(void* opaque, const std::string& name, value& out) = nullptr;
				// false when no name of this length (in UTF-16 units) can be one of the document's: every property read on
				// the document asks, and most are answered without converting the name
				bool (*document_named_length)(void* opaque, int length) = nullptr;
				std::string (*module_resolve)(void* opaque, const std::string& base, const std::string& name) = nullptr;
				// false: an exception is pending
				bool (*module_source)(void* opaque, const context& c, const std::string& url, std::string& source) = nullptr;
				// a freshly compiled module imports url: start downloading before module_source asks for it
				void (*module_prefetch)(void* opaque, const std::string& url) = nullptr;
				bool (*named_property)(void* opaque, const std::string& name, value& out) = nullptr;
				bool (*indexed_property)(void* opaque, uint32_t index, value& out) = nullptr;
				void (*uncaught)(void* opaque, const value& exception) = nullptr;
				bool (*allow_wasm)(void* opaque) = nullptr;
				// the IANA time zone Temporal.Now takes as the system's, "" for UTC (Intl's default zone)
				std::string (*time_zone)(void* opaque) = nullptr;
				// any thread, runtime's opaque; the event loop should call pump() soon
				void (*wake)(void* opaque) = nullptr;
		};

		class runtime
		{
				struct impl;
				std::unique_ptr<impl> m;

			public:
				// snapshot: which of the snapshot's contexts, 0 a page's, 1 a worker's
				runtime(const runtime_hooks& hooks, void* opaque, size_t heap_limit_mb, bool use_snapshot = false, int snapshot = 0);
				~runtime();
				runtime(const runtime&) = delete;
				runtime& operator=(const runtime&) = delete;

				v8::Isolate* isolate() const;
				const runtime_hooks& hooks() const;
				// a runtime made ahead gets its owner's opaque when the owner takes it
				void set_opaque(void* opaque);
				// a snapshot runtime returns the snapshot's context
				v8::Global<v8::Context> new_context(void* opaque);
				// Scripts alone hold the context from now on, and the context holds these values. When it is collected, ctx is
				// empty and gone is set.
				void let_go(v8::Global<v8::Context>& ctx, const std::vector<global*>& values, bool* gone);
				// a context deserialized ahead, for the next frame: an iframe costs ~2 ms in Chrome (its interfaces are
				// made lazily) and a whole snapshot context here; bot checks time iframes they create (Google's BotGuard)
				void prewarm_context(size_t count);
				size_t spare_contexts() const;
				// how many set_background(true) dropped (~3 MB each), for prewarm_context once the tab is shown and idle
				size_t dropped_spares() const;
				// the heap the snapshot's contexts take (each frame's and spare one, as made: dom.js's own objects), which
				// Chrome's heap has none of; 0 without the snapshot
				double snapshot_heap() const;
				bool from_snapshot() const;
				static void rebind_profiler(v8::Isolate* iso);

				context local(const v8::Global<v8::Context>& g) const
				{
					if(g.IsEmpty()) return context();
					return context(isolate(), g.Get(isolate()));
				}

				void install_named_properties(const context& c);
				// A plain object: what the page's document is made of. Its named elements are own properties, as Chrome's
				// are (define_document_item); named_object_ref() is an old interceptor's, still a snapshot reference.
				static value named_object(const context& c);
				// the document's own property for its named elements of that name (hooks.document_named), and its removal
				static bool define_document_item(const context& c, const value& doc, const std::string& name);
				static bool delete_own(const context& c, const value& obj, const std::string& name);
				static intptr_t named_object_ref();
				// define_document_item()'s getter (0) and setter (1)
				static intptr_t document_item_ref(int which);
				// hidden tab: V8 favors memory and the heap is shrunk now and while it runs
				void set_background(bool background);
				void run_microtasks();
				// Runs V8's own tasks (sweeping, marking, finished compiles) until budget_ms is used up, 0: all of them. True if
				// one ran.
				bool pump(double budget_ms = 0);
				// ms until pump() has something to do, -1: nothing known
				double next_pump() const;
				// any thread: V8 posted a task for later
				static void note_delayed(v8::Isolate* iso, double seconds);
				// any thread
				static void wake(v8::Isolate* iso);
				// the watchdog watches scripts between these
				void task_started();
				void task_ended();
				// false: the exception is in the caller's try_catch. line, column: where a classic script starts in its
				// file (an inline script's place in the page), 0-based
				bool run_script(const context& c, const std::string& code, const std::string& filename, bool module, int line = 0,
				                int column = 0);
				// Script thread: url will reach run_script later; it compiles on a worker as its body arrives through
				// script_data.
				void stream_script(const std::string& url);
				// an object eval and Function take as code (V8's code-like), with proto and the code text
				value make_code_like(const context& c, const value& proto, const std::string& text);
				// a function compiled from a body as Chrome compiles an event handler attribute: named, with params, the scopes
				// (outermost first) on its scope chain and its source named url
				value compile_function(const context& c, const std::string& code, const std::string& name,
				                       const std::vector<std::string>& params, const std::vector<value>& scopes, const std::string& url);
				// source: see run_plain; id: names its text in the code cache
				bool run_builtin(const context& c, std::string_view source, const char* id, const char* name);
				// async returns a promise of {value}
				value eval_console(const context& c, const std::string& code, bool async);

			private:
				bool context_from_snapshot(v8::Local<v8::Context>& out);
		};

		// Process-wide, built once. refs: native callbacks the context uses, the same for every isolate.
		// setup_source: what setup runs with run_plain (dom.js), setup_id: its part of the blob's code cache key. worker_setup: a second context, for
		// workers' runtimes (dom.js takes other branches in a worker). One blob for both: isolates made from two blobs
		// broke V8's shared string table (crashes in Isolate::New).
		bool build_snapshot(const std::vector<intptr_t>& refs, bool (*setup)(const context& c), std::string_view setup_source,
		                    const char* setup_id, bool (*worker_setup)(const context& c) = nullptr);
		// once it is made: as the file next to the program that build_snapshot takes (code_cache::write_shipped)
		bool write_snapshot(const std::wstring& file);
		// Network thread: chunks of a preloaded script body for stream_script, then its end. run_script uses the
		// worker's compile only if its code is exactly these bytes.
		void script_data(const std::string& url, const char* data, size_t len);
		void script_done(const std::string& url, bool ok);
		// any thread, periodically: drops bodies no page took
		void trim_script_bodies();
		// any thread, periodically: quiet isolates run a memory-reducing GC
		void reduce_idle_memory();
		// A script thread of its own (a worker) is about to wait: the worker task hook runs, at most every two
		// seconds, so the allocator gives back what the thread freed (blocks freed for it by other threads too).
		void thread_idle();
		// which: 0 the snapshot, 1 its workers' context
		bool has_snapshot(int which = 0);
		// For snapshot setup; false: the exception is in the caller's try_catch. source is ASCII that lives as long as the
		// process, always the same: V8 reads it in place, in every isolate.
		bool run_plain(const context& c, std::string_view source, const char* name);

		inline scope::scope(runtime* rt, const v8::Global<v8::Context>& g)
		{
			if(rt) m_parts.emplace(rt->isolate(), g);
		}

		inline void wrapper_class::init(runtime& rt, const char* /*name*/, const wrapper_hooks& hooks)
		{
			m_iso = rt.isolate();
			wrapper_shim::s_hooks = hooks;

			v8::Locker lock(m_iso);
			v8::Isolate::Scope is(m_iso);
			v8::HandleScope hs(m_iso);

			// Wrap() accepts only instances of a function template's instance template
			m_tmpl.Reset(m_iso, v8::FunctionTemplate::New(m_iso)->InstanceTemplate());
		}
	} // namespace jsb
} // namespace yurba::html::js
