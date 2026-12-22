#pragma once

// CSP Level 3. TODO: reporting, frame-ancestors, sandbox, Trusted Types, hashes of external scripts.

#include <yurba/html/codec.h>
#include <cctype>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace yurba::html::js
{
	namespace csp
	{
		inline std::string lower(const std::string& s)
		{
			return html::codec::ascii_lower(s);
		}

		struct url_parts
		{
				std::string scheme; // lowercase, without ':'
				std::string host;   // lowercase; empty for data:, blob: etc.
				std::string port;   // empty = scheme's default port
				std::string path;
		};

		inline const char* default_port(const std::string& scheme)
		{
			if(scheme == "http" || scheme == "ws") return "80";
			if(scheme == "https" || scheme == "wss") return "443";
			return "";
		}

		inline url_parts parse_url(const std::string& url)
		{
			url_parts p;
			size_t colon = url.find(':');
			if(colon == std::string::npos) return p;

			p.scheme = lower(url.substr(0, colon));
			if(url.compare(colon + 1, 2, "//") != 0) return p;

			size_t start = colon + 3;
			size_t end = url.find_first_of("/?#", start);
			std::string auth = url.substr(start, end == std::string::npos ? std::string::npos : end - start);

			size_t at = auth.rfind('@');
			if(at != std::string::npos) auth.erase(0, at + 1);

			size_t port = auth.rfind(':');
			if(port != std::string::npos && auth.find(']', port) == std::string::npos)
			{
				p.port = auth.substr(port + 1);
				auth.erase(port);
			}

			if(p.port == default_port(p.scheme)) p.port.clear();
			p.host = lower(auth);

			if(end != std::string::npos && url[end] == '/')
			{
				size_t path_end = url.find_first_of("?#", end);
				p.path = url.substr(end, path_end == std::string::npos ? std::string::npos : path_end - end);
			}
			else
			{
				p.path = "/";
			}

			return p;
		}

		inline bool scheme_matches(const std::string& expr, const std::string& scheme)
		{
			if(expr == scheme) return true;
			if(expr == "http") return scheme == "https";
			if(expr == "ws") return scheme == "wss" || scheme == "http" || scheme == "https";
			if(expr == "wss") return scheme == "https";
			return false;
		}

		struct host_source
		{
				std::string scheme; // empty = page's scheme
				std::string host;   // "*", "*.example.com" or a host
				std::string port;   // empty = default port, "*" = any
				std::string path;   // empty = any
		};

		struct source_list
		{
				std::string text; // e.g. "img-src 'self' data:", for messages
				bool none = false;
				bool self = false;
				bool star = false;
				bool unsafe_inline = false;
				bool unsafe_eval = false;
				bool unsafe_hashes = false;
				bool strict_dynamic = false;
				bool wasm_unsafe_eval = false;
				std::vector<std::string> nonces;
				std::vector<std::pair<std::string, std::string>> hashes; // md name ("SHA256"), base64 value
				std::vector<std::string> schemes;
				std::vector<host_source> hosts;

				bool has_nonces_or_hashes() const { return !nonces.empty() || !hashes.empty(); }
		};

		inline bool is_scheme_source(const std::string& token)
		{
			if(token.size() < 2 || token.back() != ':' || !isalpha((unsigned char) token[0])) return false;
			for(size_t i = 1; i + 1 < token.size(); i++)
			{
				char c = token[i];
				if(!isalnum((unsigned char) c) && c != '+' && c != '-' && c != '.') return false;
			}
			return true;
		}

		inline source_list parse_source_list(const std::string& name, const std::vector<std::string>& tokens)
		{
			source_list list;
			list.text = name;

			for(const auto& token : tokens)
			{
				list.text += " " + token;
				std::string t = lower(token);

				if(t == "'none'")
					list.none = true;
				else if(t == "'self'")
					list.self = true;
				else if(t == "*")
					list.star = true;
				else if(t == "'unsafe-inline'")
					list.unsafe_inline = true;
				else if(t == "'unsafe-eval'")
					list.unsafe_eval = true;
				else if(t == "'unsafe-hashes'")
					list.unsafe_hashes = true;
				else if(t == "'strict-dynamic'")
					list.strict_dynamic = true;
				else if(t == "'wasm-unsafe-eval'")
					list.wasm_unsafe_eval = true;
				else if(t.starts_with("'nonce-") && t.size() > 8 && t.back() == '\'')
					list.nonces.push_back(token.substr(7, token.size() - 8));
				else if(t.size() > 9 && t.back() == '\'' &&
				        (t.starts_with("'sha256-") || t.starts_with("'sha384-") || t.starts_with("'sha512-")))
				{
					std::string value = token.substr(8, token.size() - 9);

					// base64url is accepted too
					for(auto& c : value)
					{
						if(c == '-')
							c = '+';
						else if(c == '_')
							c = '/';
					}

					while(value.size() % 4)
						value += '=';

					list.hashes.emplace_back("SHA" + t.substr(4, 3), value);
				}
				else if(t[0] == '\'')
				{
				}
				else if(is_scheme_source(t))
				{
					list.schemes.push_back(t.substr(0, t.size() - 1));
				}
				else
				{
					host_source h;
					std::string rest = t;

					size_t sep = rest.find("://");
					if(sep != std::string::npos)
					{
						h.scheme = rest.substr(0, sep);
						rest.erase(0, sep + 3);
					}

					size_t slash = rest.find('/');
					if(slash != std::string::npos)
					{
						h.path = token.substr(token.size() - (rest.size() - slash));
						rest.erase(slash);
					}

					size_t colon = rest.rfind(':');
					if(colon != std::string::npos && rest.find(']', colon) == std::string::npos)
					{
						h.port = rest.substr(colon + 1);
						rest.erase(colon);
					}

					h.host = rest;
					if(h.host.empty()) continue;

					list.hosts.push_back(std::move(h));
				}
			}

			return list;
		}

		// only the first directive of each name counts
		struct policy
		{
				std::map<std::string, source_list> directives;
				bool upgrade_insecure = false;

				const source_list* find(const char* name) const
				{
					auto it = directives.find(name);
					return it == directives.end() ? nullptr : &it->second;
				}
		};

		// a <meta> policy can't use frame-ancestors, report-uri or sandbox
		inline std::vector<policy> parse_policies(const std::string& value, bool meta)
		{
			std::vector<policy> ret;
			size_t start = 0;

			while(start <= value.size())
			{
				size_t comma = value.find(',', start);
				std::string text = value.substr(start, comma == std::string::npos ? std::string::npos : comma - start);

				policy p;
				size_t d = 0;
				while(d <= text.size())
				{
					size_t semi = text.find(';', d);
					std::string dir = text.substr(d, semi == std::string::npos ? std::string::npos : semi - d);

					std::vector<std::string> tokens;
					size_t i = 0;
					while(i < dir.size())
					{
						while(i < dir.size() && isspace((unsigned char) dir[i]))
							i++;
						size_t b = i;
						while(i < dir.size() && !isspace((unsigned char) dir[i]))
							i++;

						if(i > b) tokens.push_back(dir.substr(b, i - b));
					}

					if(!tokens.empty())
					{
						std::string name = lower(tokens[0]);
						tokens.erase(tokens.begin());
						if(name == "upgrade-insecure-requests")
							p.upgrade_insecure = true;
						else if(meta && (name == "frame-ancestors" || name == "report-uri" || name == "sandbox"))
						{
						}
						else if(!p.directives.contains(name))
							p.directives[name] = parse_source_list(name, tokens);
					}

					if(semi == std::string::npos) break;
					d = semi + 1;
				}

				if(!p.directives.empty() || p.upgrade_insecure) ret.push_back(std::move(p));
				if(comma == std::string::npos) break;
				start = comma + 1;
			}

			return ret;
		}

		// md_name: SHA256, SHA384 or SHA512 (js_crypto.cpp)
		std::string digest_base64(const std::string& md_name, const std::string& text);

		inline const source_list* effective(const policy& p, const std::string& directive)
		{
			static const std::map<std::string, std::vector<const char*>> chains = {
				{"script-src-elem", {"script-src-elem", "script-src", "default-src"}},
				{"script-src-attr", {"script-src-attr", "script-src", "default-src"}},
				{"script-src", {"script-src", "default-src"}},
				{"style-src-elem", {"style-src-elem", "style-src", "default-src"}},
				{"style-src-attr", {"style-src-attr", "style-src", "default-src"}},
				{"worker-src", {"worker-src", "child-src", "script-src", "default-src"}},
				{"frame-src", {"frame-src", "child-src", "default-src"}},
				{"base-uri", {"base-uri"}},
				{"form-action", {"form-action"}},
			};

			auto it = chains.find(directive);
			if(it == chains.end())
			{
				if(const source_list* l = p.find(directive.c_str())) return l;
				return p.find("default-src");
			}

			for(const char* name : it->second)
			{
				if(const source_list* l = p.find(name)) return l;
			}

			return nullptr;
		}

		// read-only once the document runs, so any thread may read it
		class policy_set
		{
			public:
				explicit policy_set(const std::string& url) : m_self(parse_url(url)) {}

				void add(const std::string& value, bool meta)
				{
					for(auto& p : parse_policies(value, meta))
						m_policies.push_back(std::move(p));
				}

				bool empty() const { return m_policies.empty(); }

				bool upgrade_insecure() const
				{
					for(const auto& p : m_policies)
					{
						if(p.upgrade_insecure) return true;
					}
					return false;
				}

				std::string upgrade(const std::string& url) const
				{
					if(!upgrade_insecure()) return url;

					std::string scheme = lower(url.substr(0, 5));
					if(scheme == "http:") return "https:" + url.substr(5);
					if(scheme.starts_with("ws:")) return "wss:" + url.substr(3);

					return url;
				}

				// what: the verb phrase for the message
				bool allows_url(const char* directive, const std::string& url, bool redirected, const char* what,
				                std::string* message) const
				{
					for(const auto& p : m_policies)
					{
						const source_list* list = effective(p, directive);
						if(!list || url_matches(*list, url, redirected)) continue;
						if(message) *message = refused(std::string("Refused to ") + what + " '" + url + "'", directive, *list);
						return false;
					}
					return true;
				}

				// empty url = inline script; 'strict-dynamic' allows scripts not parser-inserted
				bool allows_script(const std::string& url, const std::string& nonce, const std::string& text, bool parser_inserted,
				                   std::string* message) const
				{
					for(const auto& p : m_policies)
					{
						const source_list* list = effective(p, "script-src-elem");
						if(!list) continue;
						if(!nonce.empty() && has_nonce(*list, nonce)) continue;

						if(url.empty())
						{
							// a script made by a trusted script is trusted with its text too, as Chrome does (bing.com
							// runs its deferred scripts this way, without a nonce)
							if(list->strict_dynamic && !parser_inserted) continue;
							if(inline_allowed(*list, text, false, true)) continue;
							if(message)
							{
								*message = refused("Refused to execute inline script", "script-src-elem", *list) +
								           " Either the 'unsafe-inline' keyword, a hash ('sha256-" + digest_base64("SHA256", text) +
								           "'), or a nonce ('nonce-...') is required to enable inline execution.";
							}
							return false;
						}

						if(list->strict_dynamic)
						{
							if(!parser_inserted) continue;
						}
						else if(url_matches(*list, url, false))
						{
							continue;
						}

						if(message) *message = refused("Refused to load the script '" + url + "'", "script-src-elem", *list);
						return false;
					}

					return true;
				}

				bool allows_inline(const char* directive, const std::string& nonce, const std::string& text, const char* what,
				                   std::string* message) const
				{
					bool attr = strcmp(directive, "style-src-elem") != 0 || !strcmp(what, "run the JavaScript URL");
					bool script = !strncmp(directive, "script", 6);

					for(const auto& p : m_policies)
					{
						const source_list* list = effective(p, directive);
						if(!list) continue;
						if(!attr && !nonce.empty() && has_nonce(*list, nonce)) continue;
						if(inline_allowed(*list, text, attr, script)) continue;

						if(message)
						{
							*message = refused(std::string("Refused to ") + what, directive, *list) +
							           " Either the 'unsafe-inline' keyword, a hash ('sha256-" + digest_base64("SHA256", text) + "')" +
							           (attr ? " with 'unsafe-hashes'" : ", or a nonce ('nonce-...')") +
							           " is required to enable inline execution.";
						}

						return false;
					}
					return true;
				}

				bool allows_eval(std::string* message) const
				{
					for(const auto& p : m_policies)
					{
						const source_list* list = effective(p, "script-src");
						if(!list || list->unsafe_eval) continue;

						if(message)
						{
							*message = "Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of "
							           "script in the following Content Security Policy directive: \"" +
							           list->text + "\".";
						}

						return false;
					}

					return true;
				}

				bool allows_wasm(std::string* message) const
				{
					for(const auto& p : m_policies)
					{
						const source_list* list = effective(p, "script-src");
						if(!list || list->unsafe_eval || list->wasm_unsafe_eval) continue;

						if(message)
						{
							*message = "Refused to compile or instantiate WebAssembly module because neither 'wasm-eval' nor 'unsafe-eval' "
							           "is an allowed source of script in the following Content Security Policy directive: \"" +
							           list->text + "\".";
						}

						return false;
					}

					return true;
				}

			private:
				std::vector<policy> m_policies;
				url_parts m_self;

				static std::string refused(const std::string& start, const char* directive, const source_list& list)
				{
					std::string used = list.text.substr(0, list.text.find(' '));
					std::string ret =
						start + " because it violates the following Content Security Policy directive: \"" + list.text + "\".";

					if(used != directive)
					{
						ret +=
							std::string(" Note that '") + directive + "' was not explicitly set, so '" + used + "' is used as a fallback.";
					}

					return ret;
				}

				static bool has_nonce(const source_list& list, const std::string& nonce)
				{
					for(const auto& n : list.nonces)
					{
						if(n == nonce) return true;
					}

					return false;
				}

				// 'unsafe-inline' is ignored with a nonce or hash, and for scripts with 'strict-dynamic'
				static bool inline_allowed(const source_list& list, const std::string& text, bool attr, bool script)
				{
					if(list.unsafe_inline && !list.has_nonces_or_hashes() && !(script && list.strict_dynamic)) return true;
					if(list.hashes.empty() || (attr && !list.unsafe_hashes)) return false;

					std::map<std::string, std::string> digests;
					for(const auto& h : list.hashes)
					{
						auto it = digests.find(h.first);
						if(it == digests.end()) it = digests.emplace(h.first, digest_base64(h.first, text)).first;
						if(it->second == h.second) return true;
					}

					return false;
				}

				bool url_matches(const source_list& list, const std::string& url, bool redirected) const
				{
					url_parts u = parse_url(url);
					if(list.none && !list.self && !list.star && list.schemes.empty() && list.hosts.empty()) return false;

					if(list.star)
					{
						// * doesn't cover data:, blob: or filesystem:
						if(u.scheme == "http" || u.scheme == "https" || u.scheme == "ws" || u.scheme == "wss" || u.scheme == m_self.scheme)
							return true;
					}

					for(const auto& s : list.schemes)
					{
						if(scheme_matches(s, u.scheme)) return true;
					}

					if(u.host.empty()) return false;
					if(list.self && !m_self.host.empty() && u.host == m_self.host)
					{
						if(u.scheme == m_self.scheme && u.port == m_self.port) return true;

						bool upgrade = (m_self.scheme == "http" && (u.scheme == "https" || u.scheme == "ws" || u.scheme == "wss")) ||
						               (m_self.scheme == "https" && u.scheme == "wss");
						if(upgrade && (u.port.empty() || u.port == m_self.port)) return true;
					}

					for(const auto& h : list.hosts)
					{
						if(!h.scheme.empty())
						{
							if(!scheme_matches(h.scheme, u.scheme)) continue;
						}
						else if(!scheme_matches(m_self.scheme, u.scheme) &&
						        !(m_self.scheme != "http" && m_self.scheme != "https" && (u.scheme == "http" || u.scheme == "https")))
						{
							continue;
						}

						if(h.host != "*")
						{
							if(h.host.starts_with("*."))
							{
								std::string tail = h.host.substr(1);
								if(u.host.size() <= tail.size() || u.host.compare(u.host.size() - tail.size(), tail.size(), tail) != 0)
									continue;
							}
							else if(h.host != u.host)
							{
								continue;
							}
						}

						if(h.port != "*")
						{
							// a default port counts as empty, so http: also covers https: on its default port
							std::string port = h.port == default_port(h.scheme.empty() ? u.scheme : h.scheme) ? "" : h.port;
							if(port != u.port) continue;
						}

						if(!redirected && !h.path.empty() && h.path != "/")
						{
							if(h.path.back() == '/')
							{
								if(u.path.compare(0, h.path.size(), h.path) != 0) continue;
							}
							else if(u.path != h.path)
							{
								continue;
							}
						}

						return true;
					}

					return false;
				}
		};
	} // namespace csp
} // namespace yurba::html::js
