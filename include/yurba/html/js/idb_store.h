#pragma once

// Shared by all tab threads; the generation tells a tab that another one changed the database.

#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace yurba::html::js
{
	namespace idb_store
	{
		// empty = in memory only
		void set_directory(const std::wstring& dir);

		bool load(const std::string& origin, const std::string& db, std::map<std::string, std::string>& parts);
		// one part of a database, without loading the rest
		bool load_part(const std::string& origin, const std::string& db, const std::string& part, std::string& data);
		void write(const std::string& origin, const std::string& db, const std::map<std::string, std::string>& parts,
		           const std::vector<std::string>& removed);
		// Writes only if the generation is still the one the caller read: the new generation, or 0 if somebody else has
		// written since.
		uint64_t write_if(const std::string& origin, const std::string& db, const std::map<std::string, std::string>& parts,
		                  const std::vector<std::string>& removed, uint64_t expected);
		void drop(const std::string& origin, const std::string& db);
		// drops the memory copies of databases whose files are written and that nobody used for idle_ms
		void trim(unsigned idle_ms);

		// waits until every write is on the disk; at exit, before the process ends without its destructors
		void flush();
		std::vector<std::string> names(const std::string& origin);
		uint64_t generation(const std::string& origin, const std::string& db);

		// The databases of another process: every call above goes to it. Set once, before any engine runs.
		class backend
		{
			public:
				virtual ~backend() = default;
				virtual bool load(const std::string& origin, const std::string& db, std::map<std::string, std::string>& parts) = 0;
				virtual bool load_part(const std::string& origin, const std::string& db, const std::string& part, std::string& data) = 0;
				virtual void write(const std::string& origin, const std::string& db, const std::map<std::string, std::string>& parts,
				                   const std::vector<std::string>& removed) = 0;
				virtual void drop(const std::string& origin, const std::string& db) = 0;

				// not atomic by default: another process may write between the calls
				virtual uint64_t write_if(const std::string& origin, const std::string& db, const std::map<std::string, std::string>& parts,
				                          const std::vector<std::string>& removed, uint64_t expected)
				{
					if(generation(origin, db) != expected) return 0;

					write(origin, db, parts, removed);
					return generation(origin, db);
				}

				virtual std::vector<std::string> names(const std::string& origin) = 0;
				virtual uint64_t generation(const std::string& origin, const std::string& db) = 0;
		};

		void set_backend(std::shared_ptr<backend> b);
	} // namespace idb_store
} // namespace yurba::html::js
