#pragma once

// Same-origin policy for script requests, per the Fetch standard.

#include <yurba/html/codec.h>
#include <yurba/html/url.h>
#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

namespace yurba::html::js
{
	namespace cors
	{
		typedef std::vector<std::pair<std::string, std::string>> header_list;

		inline std::string lower(const std::string& s)
		{
			return html::codec::ascii_lower(s);
		}

		inline std::string trim(const std::string& s)
		{
			return std::string(html::codec::trim(s));
		}

		inline bool starts_with_nocase(const std::string& s, const char* prefix)
		{
			return html::codec::istarts_with(s, prefix);
		}

		inline std::string scheme_of(const std::string& url)
		{
			size_t colon = url.find(':');
			if(colon == std::string::npos) return {};

			return lower(url.substr(0, colon));
		}

		// "file://" for local files, "null" for opaque origins; blob: takes its inner URL's origin
		inline std::string origin_of(const std::string& url)
		{
			return html::url_origin(starts_with_nocase(url, "blob:") ? std::string_view(url).substr(5) : std::string_view(url));
		}

		inline std::string host_of(const std::string& url)
		{
			std::string origin = origin_of(url);
			size_t start = origin.find("://");
			if(start == std::string::npos) return {};

			std::string host = origin.substr(start + 3);
			if(!host.empty() && host[0] == '[') return host.substr(0, host.find(']') + 1);
			return host.substr(0, host.find(':'));
		}

		// Loopback hosts count as potentially trustworthy for mixed content.
		inline bool is_local_host(const std::string& host)
		{
			bool loopback_ip = host.starts_with("127.") && host.find_first_not_of("0123456789.") == std::string::npos;

			return host == "localhost" || host == "[::1]" || loopback_ip ||
			       (host.size() > 10 && host.compare(host.size() - 10, 10, ".localhost") == 0);
		}

		inline bool is_mixed_content(const std::string& page_url, const std::string& url)
		{
			std::string page = scheme_of(starts_with_nocase(page_url, "blob:") ? page_url.substr(5) : page_url);
			if(page != "https" && page != "wss") return false;

			std::string scheme = scheme_of(url);
			if(scheme != "http" && scheme != "ws") return false;

			return !is_local_host(host_of(url));
		}

		// all values joined with ", "; name must be lowercase
		inline std::string header_value(const header_list& headers, const char* name, bool* has = nullptr)
		{
			std::string ret;
			bool found = false;

			for(const auto& h : headers)
			{
				if(lower(h.first) != name) continue;
				if(found) ret += ", ";
				ret += h.second;
				found = true;
			}

			if(has) *has = found;
			return ret;
		}

		inline std::vector<std::string> split_list(const std::string& value, bool to_lower)
		{
			std::vector<std::string> ret;
			size_t start = 0;

			while(start <= value.size())
			{
				size_t comma = value.find(',', start);
				std::string item = trim(value.substr(start, comma == std::string::npos ? std::string::npos : comma - start));
				if(!item.empty()) ret.push_back(to_lower ? lower(item) : item);

				if(comma == std::string::npos) break;
				start = comma + 1;
			}

			return ret;
		}

		inline bool is_simple_method(const std::string& method)
		{
			return method == "GET" || method == "HEAD" || method == "POST";
		}

		inline bool is_forbidden_request_header(const std::string& lower_name)
		{
			static const char* names[] = {"accept-charset",
			                              "accept-encoding",
			                              "access-control-request-headers",
			                              "access-control-request-method",
			                              "connection",
			                              "content-length",
			                              "cookie",
			                              "cookie2",
			                              "date",
			                              "dnt",
			                              "expect",
			                              "host",
			                              "keep-alive",
			                              "origin",
			                              "referer",
			                              "set-cookie",
			                              "te",
			                              "trailer",
			                              "transfer-encoding",
			                              "upgrade",
			                              "via"};

			for(const char* n : names)
			{
				if(lower_name == n) return true;
			}

			return lower_name.starts_with("proxy-") || lower_name.starts_with("sec-");
		}

		inline bool has_unsafe_byte(const std::string& value)
		{
			for(unsigned char c : value)
			{
				if((c < 0x20 && c != '\t') || c == 0x7f || strchr("\"():<>?@[\\]{}", c)) return true;
			}

			return false;
		}

		inline bool is_safelisted_request_header(const std::string& lower_name, const std::string& value)
		{
			if(value.size() > 128) return false;
			if(lower_name == "accept") return !has_unsafe_byte(value);

			if(lower_name == "accept-language" || lower_name == "content-language")
			{
				for(unsigned char c : value)
				{
					if(!isalnum(c) && !strchr(" *,-.;=", c)) return false;
				}
				return true;
			}

			if(lower_name == "content-type")
			{
				if(has_unsafe_byte(value)) return false;

				std::string essence = lower(trim(value.substr(0, value.find(';'))));
				return essence == "application/x-www-form-urlencoded" || essence == "multipart/form-data" || essence == "text/plain";
			}

			if(lower_name == "range")
			{
				std::string v = lower(value);
				if(!v.starts_with("bytes=")) return false;

				size_t dash = v.find('-', 6);
				if(dash == std::string::npos || dash == 6) return false;
				if(v.find_first_not_of("0123456789", 6) != dash) return false;

				return v.find_first_not_of("0123456789", dash + 1) == std::string::npos;
			}

			return false;
		}

		// sorted, lowercase, deduplicated
		inline std::vector<std::string> unsafe_request_headers(const header_list& headers, const std::vector<std::string>& exempt = {})
		{
			std::vector<std::string> ret;
			size_t safelisted_size = 0;

			for(const auto& h : headers)
			{
				std::string name = lower(h.first);
				if(std::ranges::contains(exempt, name)) continue;
				if(is_safelisted_request_header(name, h.second))
				{
					safelisted_size += h.second.size();
					continue;
				}
				ret.push_back(name);
			}

			// Safelisted values together can't exceed 1024 bytes.
			if(safelisted_size > 1024)
			{
				for(const auto& h : headers)
					ret.push_back(lower(h.first));
			}

			std::sort(ret.begin(), ret.end());
			ret.erase(std::unique(ret.begin(), ret.end()), ret.end());
			return ret;
		}

		// What an iframe's allow attribute says of a feature for a frame of origin own under a page of origin parent.
		enum class frame_policy
		{
			unnamed, // not in the attribute: the feature's default counts
			allowed,
			refused
		};

		inline frame_policy allow_attribute(const char* allow, std::string_view feature, const std::string& own, const std::string& parent)
		{
			const char* const spaces = " \t\n\r\f";
			std::string_view list = allow ? allow : "";
			bool named = false;

			auto matches = [&](const std::string& entry)
			{
				if(entry == "*" || entry == "'src'") return true;
				if(entry == "'self'") return own == parent;
				if(own == "null" || entry == "'none'") return false;

				// https://*.example.com: its subdomains
				if(size_t star = entry.find("://*."); star != std::string::npos)
				{
					const std::string base = origin_of(entry.substr(0, star + 3) + "x" + entry.substr(star + 4));
					const size_t host = star + 3;
					const std::string tail = base.size() > host + 1 ? base.substr(host + 1) : std::string();
					return !tail.empty() && own.size() > host + tail.size() && own.compare(0, host, base, 0, host) == 0 &&
					       own.ends_with(tail);
				}

				return entry.find("://") != std::string::npos && origin_of(entry) == own;
			};

			while(!list.empty())
			{
				const size_t end = std::min(list.find(';'), list.size());
				std::string_view part = list.substr(0, end);
				list.remove_prefix(std::min(end + 1, list.size()));

				auto next = [&]
				{
					part.remove_prefix(std::min(part.find_first_not_of(spaces), part.size()));
					const size_t n = std::min(part.find_first_of(spaces), part.size());
					std::string word = lower(std::string(part.substr(0, n)));
					part.remove_prefix(n);
					return word;
				};

				if(next() != feature) continue;

				named = true;

				std::string entry = next();
				if(entry.empty()) return frame_policy::allowed; // 'src'

				for(; !entry.empty(); entry = next())
					if(matches(entry)) return frame_policy::allowed;
			}

			return named ? frame_policy::refused : frame_policy::unnamed;
		}

		inline bool check_response(const header_list& headers, const std::string& origin, bool credentials, std::string& reason)
		{
			bool has = false;
			std::string acao = trim(header_value(headers, "access-control-allow-origin", &has));

			if(!has)
			{
				reason = "No 'Access-Control-Allow-Origin' header is present on the requested resource.";
				return false;
			}

			if(acao.contains(','))
			{
				reason = "The 'Access-Control-Allow-Origin' header contains multiple values '" + acao + "', but only one is allowed.";
				return false;
			}

			if(acao == "*")
			{
				if(!credentials) return true;
				reason = "The value of the 'Access-Control-Allow-Origin' header in the response must not be the wildcard "
						 "'*' when the request's credentials mode is 'include'.";
				return false;
			}

			if(acao != origin)
			{
				reason = "The 'Access-Control-Allow-Origin' header has a value '" + acao + "' that is not equal to the supplied origin.";
				return false;
			}

			if(credentials)
			{
				std::string acac = trim(header_value(headers, "access-control-allow-credentials"));
				if(acac != "true")
				{
					reason = "The value of the 'Access-Control-Allow-Credentials' header in the response is '" + acac +
					         "' which must be 'true' when the request's credentials mode is 'include'.";
					return false;
				}
			}

			return true;
		}

		inline header_list exposed_headers(const header_list& headers, bool credentials)
		{
			std::vector<std::string> expose = split_list(header_value(headers, "access-control-expose-headers"), true);
			bool any = !credentials && std::ranges::contains(expose, "*");

			static const char* safelisted[] = {"cache-control", "content-language", "content-length", "content-type",
			                                   "expires",       "last-modified",    "pragma"};

			header_list ret;
			for(const auto& h : headers)
			{
				std::string name = lower(h.first);
				if(name == "set-cookie" || name == "set-cookie2") continue;
				bool keep = any || std::ranges::contains(expose, name);

				for(const char* s : safelisted)
				{
					if(name == s) keep = true;
				}

				if(keep) ret.push_back(h);
			}

			return ret;
		}

		struct preflight_entry
		{
				std::chrono::steady_clock::time_point expires;
				std::vector<std::string> methods; // as sent ("*" = any)
				std::vector<std::string> headers; // lowercase ("*" = any)
		};

		inline std::mutex& preflight_mutex()
		{
			static std::mutex m;
			return m;
		}

		inline std::map<std::string, preflight_entry>& preflight_cache()
		{
			static std::map<std::string, preflight_entry> cache;
			return cache;
		}

		inline std::string preflight_key(const std::string& origin, const std::string& url, bool credentials)
		{
			return origin + ' ' + (credentials ? '1' : '0') + ' ' + url;
		}

		inline bool allowed_by(const std::vector<std::string>& methods, const std::vector<std::string>& headers, bool credentials,
		                       const std::string& method, const std::vector<std::string>& unsafe, std::string& reason)
		{
			bool any_method = !credentials && std::ranges::contains(methods, "*");
			if(!is_simple_method(method) && !any_method && !std::ranges::contains(methods, method))
			{
				reason = "Method " + method + " is not allowed by Access-Control-Allow-Methods in preflight response.";
				return false;
			}

			bool any_header = !credentials && std::ranges::contains(headers, "*");
			for(const auto& name : unsafe)
			{
				// The wildcard doesn't cover Authorization.
				if(any_header && name != "authorization") continue;
				if(std::ranges::contains(headers, name)) continue;
				reason = "Request header field " + name + " is not allowed by Access-Control-Allow-Headers in preflight response.";
				return false;
			}

			return true;
		}

		inline bool preflight_cached(const std::string& origin, const std::string& url, bool credentials, const std::string& method,
		                             const std::vector<std::string>& unsafe)
		{
			std::lock_guard<std::mutex> guard(preflight_mutex());

			auto& cache = preflight_cache();
			auto it = cache.find(preflight_key(origin, url, credentials));
			if(it == cache.end()) return false;

			if(it->second.expires <= std::chrono::steady_clock::now())
			{
				cache.erase(it);
				return false;
			}

			std::string reason;
			return allowed_by(it->second.methods, it->second.headers, credentials, method, unsafe, reason);
		}

		inline header_list preflight_headers(const std::string& origin, const std::string& method, const std::vector<std::string>& unsafe)
		{
			header_list ret;
			ret.emplace_back("Accept", "*/*");
			ret.emplace_back("Origin", origin);
			ret.emplace_back("Access-Control-Request-Method", method);

			if(!unsafe.empty())
			{
				std::string list;
				for(const auto& n : unsafe)
					list += (list.empty() ? "" : ",") + n;
				ret.emplace_back("Access-Control-Request-Headers", list);
			}

			return ret;
		}

		inline bool check_preflight(int status, const header_list& headers, const std::string& origin, const std::string& url,
		                            bool credentials, const std::string& method, const std::vector<std::string>& unsafe,
		                            std::string& reason)
		{
			std::string why;
			if(!check_response(headers, origin, credentials, why))
			{
				reason = "Response to preflight request doesn't pass access control check: " + why;
				return false;
			}

			if(status < 200 || status > 299)
			{
				reason = "Response to preflight request doesn't pass access control check: It does not have HTTP ok status.";
				return false;
			}

			preflight_entry entry;
			entry.methods = split_list(header_value(headers, "access-control-allow-methods"), false);
			entry.headers = split_list(header_value(headers, "access-control-allow-headers"), true);
			if(!allowed_by(entry.methods, entry.headers, credentials, method, unsafe, reason)) return false;

			// max-age: 5 s by default, 2 hours at most; matches Chrome
			std::string max_age = trim(header_value(headers, "access-control-max-age"));
			long long seconds = 5;
			if(!max_age.empty() && max_age.find_first_not_of("0123456789") == std::string::npos)
			{
				seconds = std::min(atoll(max_age.c_str()), 7200LL);
			}

			if(seconds > 0)
			{
				entry.expires = std::chrono::steady_clock::now() + std::chrono::seconds(seconds);
				std::lock_guard<std::mutex> guard(preflight_mutex());
				auto& cache = preflight_cache();
				if(cache.size() > 1000) cache.clear();
				cache[preflight_key(origin, url, credentials)] = std::move(entry);
			}

			return true;
		}
	} // namespace cors
} // namespace yurba::html::js
