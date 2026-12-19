#pragma once

// Process-wide, shared by all tab threads.

#include <functional>
#include <map>
#include <memory>
#include <cstdint>
#include <string>
#include <vector>

namespace yurba::html::js
{
	namespace web_storage
	{
		// per origin, UTF-8 bytes of keys plus values
		const size_t quota = 5u << 20;

		// empty = in memory only; call once, before any engine runs
		void set_directory(const std::wstring& dir);

		// tab 0 = localStorage
		bool get(uint64_t tab, const std::string& origin, const std::string& key, std::string& value);
		// false: over quota
		bool set(uint64_t tab, const std::string& origin, const std::string& key, const std::string& value);
		void remove(uint64_t tab, const std::string& origin, const std::string& key);
		void clear(uint64_t tab, const std::string& origin);
		std::vector<std::string> keys(uint64_t tab, const std::string& origin);

		void drop_tab(uint64_t tab);
		void flush();

		// localStorage kept by another process (sessionStorage stays here). This process keeps a copy of each area it
		// uses: reads are local, writes change the copy and go to the backend, which stores them and tells the other
		// processes (changed). Set once, before any engine runs.
		class backend
		{
			public:
				virtual ~backend() = default;
				virtual std::map<std::string, std::string> load(const std::string& origin) = 0;
				virtual void set(const std::string& origin, const std::string& key, const std::string& value) = 0;
				virtual void remove(const std::string& origin, const std::string& key) = 0;
				virtual void clear(const std::string& origin) = 0;
		};

		void set_backend(std::shared_ptr<backend> b);
		// with a backend: another process changed the origin's area, the next use loads it again
		void changed(const std::string& origin);
		// without one: called after each change to an origin's localStorage, outside the store's lock
		void set_change_hook(std::function<void(const std::string& origin)> hook);
	} // namespace web_storage
} // namespace yurba::html::js
