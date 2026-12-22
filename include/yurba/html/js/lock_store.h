#pragma once

// Named locks of an origin, shared by its pages and workers in every tab and process: the scopes of IndexedDB
// transactions and navigator.locks. Nothing here waits: an answer that isn't known at once comes to a listener.

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace yurba::html::js
{
	namespace lock_store
	{
		enum class outcome : uint32_t
		{
			waiting = 0,
			granted,
			unavailable, // if_available, and somebody has it or waits for it
			stolen       // another request took a granted lock away
		};

		struct request
		{
				std::string origin;

				// a scope of the IndexedDB database db, else a navigator.locks name
				bool idb = false;
				std::string db;

				// name -> exclusive; all of them are granted together
				std::map<std::string, bool> items;
				bool if_available = false;
				bool steal = false; // navigator.locks only

				std::string client; // query()'s clientId
		};

		struct answer
		{
				outcome what = outcome::waiting;
				uint64_t generation = 0; // a granted IndexedDB scope: idb_store::generation() with the lock held
		};

		struct lock_info
		{
				std::string name;
				bool exclusive = true;
				bool held = false;
				std::string client;
		};

		// called on any thread, with no lock of the store held
		typedef std::function<void(outcome what, uint64_t generation)> listener;

		// a number for acquire(), unique in this process
		uint64_t new_ticket();

		// Requests are granted in the order they came in: one waits for every earlier one that has or wants one of its
		// names, unless both are shared. on_answer gets what the return value could not say, and a later stolen.
		answer acquire(uint64_t ticket, request r, listener on_answer);

		// gives a lock back or stops waiting for it; an unknown ticket is fine
		void release(uint64_t ticket);

		// the navigator.locks names of an origin, held and waited for, in the order of the requests
		std::vector<lock_info> query(const std::string& origin);

		// The requests of another process, known by any address of its own. Every answer goes to on_answer.
		void serve(const void* process, uint64_t ticket, request r, listener on_answer);
		void serve_release(const void* process, uint64_t ticket);
		// the process is gone: so are its locks
		void forget(const void* process);

		// The locks of another process: every acquire, release and query goes to it, and what it answers comes back
		// through deliver(). Set once, before any engine runs.
		class backend
		{
			public:
				virtual ~backend() = default;
				virtual void acquire(uint64_t ticket, const request& r) = 0;
				virtual void release(uint64_t ticket) = 0;
				virtual std::vector<lock_info> query(const std::string& origin) = 0;
		};

		void set_backend(std::shared_ptr<backend> b);
		void deliver(uint64_t ticket, outcome what, uint64_t generation);
	} // namespace lock_store
} // namespace yurba::html::js
