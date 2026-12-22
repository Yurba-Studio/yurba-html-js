#pragma once

// The key hashes the URL and source too, so a page can't get its bytecode run for another script.

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <utility>

namespace yurba::html::js
{
	namespace code_cache
	{
		// shorter scripts parse about as fast as bytecode loads
		const size_t min_source_size = 4096;

		// empty dir disables the cache; call once, before any engine runs
		void set_directory(const std::wstring& dir, uint64_t max_bytes = 96ull << 20);
		// instead of set_directory, in a private window's process: the same cache in memory, nothing on disk
		void set_in_memory(uint64_t max_bytes = 32ull << 20);
		bool enabled();
		// deletes what is stored; bytecode already loaded stays in use
		void clear();
		// what set_in_memory's cache holds (0 for one on disk)
		uint64_t memory_bytes();

		// kind: "script", "module" or "dom"
		std::string key(const char* kind, const std::string& url, const std::string& source);
		bool load(const std::string& key, std::string& bytecode);

		// a stored entry as a read-only view, for one that stays in use: its pages are the file's, shared by every
		// process that maps it
		class mapping
		{
			public:
				virtual ~mapping() = default;
				virtual std::string_view bytes() const = 0;
		};

		// null if there is none
		std::shared_ptr<const mapping> map(const std::string& key);
		// The entry's file as a read-only section (a HANDLE the caller closes) and its size, for map() in another
		// process; null if there is none. set_in_memory's cache has a section with a copy.
		void* section(const std::string& key, uint64_t& size);

		// The entry made with the build: <program>.snapshot.bin next to the exe or dll this code is linked into. map()
		// and section() look there first, also when the cache is off.
		bool write_shipped(const std::wstring& file, const std::string& key, std::string_view bytes);
		// Any thread: a cache was stored or used for the URL (a marker file; the content may have changed since).
		bool url_cached(const char* kind, const std::string& url);
		void mark_url(const char* kind, const std::string& url);
		void store(const std::string& key, std::string&& bytecode);
		// store only on the second sighting, so scripts that change every load don't fill the disk
		bool seen(const std::string& key);

		struct stats_t
		{
				unsigned hits = 0;
				unsigned misses = 0;
				unsigned stored = 0;
		};

		stats_t stats();

		// this thread's classic script time since the last call: top-level compile (or cache load) and run
		struct timing_t
		{
				double compile_ms = 0;
				double run_ms = 0;
				double fetch_ms = 0;          // synchronous fetches (script loads), including the JS response object
				double wait_ms = 0;           // part of fetch_ms spent waiting for the host
				double module_compile_ms = 0; // module scripts (static and dynamic imports), compile or cache load
				unsigned fetches = 0;
				// slowest parser scripts in run_scripts, end to end (fetch, compile, run, waits)
				std::pair<double, std::string> slowest[3];
				unsigned scripts = 0;
				unsigned modules = 0;
				unsigned streamed = 0; // classic scripts compiled or deserialized on a worker thread (jsb::runtime::stream_script)
				size_t bytes = 0;
		};

		timing_t take_timing();

		// The cache of another process: load, store, seen, url_cached, mark_url and clear go to it, and enabled() is
		// true. Instead of set_directory, once, before any engine runs.
		class backend
		{
			public:
				virtual ~backend() = default;
				virtual bool load(const std::string& key, std::string& bytecode) = 0;
				// section() of the other process, a handle in this one
				virtual void* section(const std::string& key, uint64_t& size) = 0;
				virtual void store(const std::string& key, std::string&& bytecode) = 0;
				virtual bool seen(const std::string& key) = 0;
				virtual bool url_cached(const char* kind, const std::string& url) = 0;
				virtual void mark_url(const char* kind, const std::string& url) = 0;
				virtual void clear() = 0;
		};

		void set_backend(std::shared_ptr<backend> b);
		extern thread_local timing_t t_timing;
	} // namespace code_cache
} // namespace yurba::html::js
