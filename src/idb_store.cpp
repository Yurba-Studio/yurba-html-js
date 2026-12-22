#include <yurba/html/js/idb_store.h>
#include <openssl/sha.h>
#include <cstdio>
#include <cstring>
#include <io.h>
#include <windows.h>
#include <atomic>
#include <share.h>
#include <condition_variable>
#include <deque>
#include <filesystem>
#include <functional>
#include <future>
#include <memory>
#include <mutex>
#include <system_error>
#include <thread>

namespace fs = std::filesystem;

namespace yurba::html::js
{
	namespace idb_store
	{
		namespace
		{
			// part file: "YBDB", version, origin, database name, part name, data, with 32-bit lengths
			const char magic[4] = {'Y', 'B', 'D', 'B'};
			const uint32_t file_version = 1;

			// parts are read on first use, not all of an origin's databases at once (YouTube: 18 MB, 290 ms)
			struct database
			{
					std::map<std::string, std::string> parts;
					uint64_t generation = 1;
					bool loaded = true;
					fs::path dir;          // where the files are, until loaded
					ULONGLONG used_ms = 0; // GetTickCount64 of the last load or write
					// file writes of this database still queued or running
					std::shared_ptr<std::atomic<int>> pending = std::make_shared<std::atomic<int>>(0);
			};

			struct origin_dbs
			{
					std::map<std::string, std::unique_ptr<database>> dbs;
					bool loaded = false;
			};

			// Write-behind on one thread, in order: reads use the memory copy, so transactions never wait for the disk.
			// Flushed on exit.
			class disk_writer
			{
				public:
					~disk_writer() { flush_and_stop(); }

					void post(std::function<void()> op)
					{
						std::lock_guard<std::mutex> guard(m_lock);

						if(m_stopped)
						{
							op();
							return;
						}

						m_queue.push_back(std::move(op));
						if(!m_thread.joinable()) m_thread = std::thread([this] { run(); });
						m_cv.notify_one();
					}

					void flush()
					{
						std::promise<void> done;
						post([&done] { done.set_value(); });
						done.get_future().wait();
					}

					void flush_and_stop()
					{
						{
							std::lock_guard<std::mutex> guard(m_lock);
							m_stopped = true;
							m_cv.notify_one();
						}

						if(m_thread.joinable()) m_thread.join();
					}

				private:
					void run()
					{
						std::unique_lock<std::mutex> lock(m_lock);
						for(;;)
						{
							m_cv.wait(lock, [this] { return m_stopped || !m_queue.empty(); });
							if(m_queue.empty()) return; // stopped and drained

							auto op = std::move(m_queue.front());
							m_queue.pop_front();

							lock.unlock();
							op();
							lock.lock();
						}
					}

					std::mutex m_lock;
					std::condition_variable m_cv;
					std::deque<std::function<void()>> m_queue;
					std::thread m_thread;
					bool m_stopped = false;
			};

			struct state
			{
					std::mutex lock;
					std::wstring dir;
					std::map<std::string, origin_dbs> origins;
					uint64_t next_generation = 1;
					disk_writer writer; // last member: destroyed (and flushed) first
			};

			state& st()
			{
				static state s;
				return s;
			}

			std::string hash_name(const std::string& s)
			{
				unsigned char hash[32];
				SHA256((const uint8_t*) s.data(), s.size(), hash);

				char name[40] = {};
				for(int i = 0; i < 16; i++)
					snprintf(name + i * 2, 3, "%02x", hash[i]);

				return name;
			}

			fs::path origin_dir(const std::string& origin)
			{
				return fs::path(st().dir) / hash_name(origin);
			}

			fs::path db_dir(const std::string& origin, const std::string& db)
			{
				return origin_dir(origin) / hash_name(db);
			}

			fs::path part_file(const std::string& origin, const std::string& db, const std::string& part)
			{
				return db_dir(origin, db) / (hash_name(part) + ".part");
			}

			bool read_u32(FILE* f, uint32_t& v)
			{
				return fread(&v, sizeof(v), 1, f) == 1;
			}

			bool read_str(FILE* f, std::string& s, uint32_t max)
			{
				uint32_t n = 0;
				if(!read_u32(f, n) || n > max) return false;

				// a damaged length must not allocate more than the file holds
				if((long long) n > _filelengthi64(_fileno(f)) - _ftelli64(f)) return false;
				s.resize(n);
				return n == 0 || fread(s.data(), 1, n, f) == n;
			}

			void write_str(FILE* f, const std::string& s)
			{
				uint32_t n = (uint32_t) s.size();
				fwrite(&n, sizeof(n), 1, f);
				if(n) fwrite(s.data(), 1, n, f);
			}

			// reads a part file's database name, part and (unless null) data; false for another origin's file
			bool read_part(const fs::path& file, const std::string& origin, std::string& name, std::string& part, std::string* data)
			{
				FILE* f = _wfsopen(file.c_str(), L"rb", _SH_DENYWR);
				if(!f) return false;

				char m[4];
				uint32_t version = 0;
				std::string stored_origin;

				bool ok = fread(m, 1, 4, f) == 4 && !memcmp(m, magic, 4) && read_u32(f, version) && version == file_version &&
				          read_str(f, stored_origin, 4096) && stored_origin == origin && read_str(f, name, 1u << 16) &&
				          read_str(f, part, 1u << 16) && (!data || read_str(f, *data, 1u << 30));

				fclose(f);
				return ok;
			}

			// st().lock held: the origin's database names, from each file's header
			origin_dbs& origin_of(const std::string& origin)
			{
				origin_dbs& o = st().origins[origin];
				if(o.loaded) return o;

				o.loaded = true;
				if(st().dir.empty()) return o;

				std::error_code ec;
				for(const auto& db_entry : fs::directory_iterator(origin_dir(origin), ec))
				{
					if(!db_entry.is_directory(ec)) continue;

					std::error_code pec;
					for(const auto& part_entry : fs::directory_iterator(db_entry.path(), pec))
					{
						if(part_entry.path().extension() != ".part") continue;

						std::string name;
						std::string part;
						if(!read_part(part_entry.path(), origin, name, part, nullptr)) continue;

						auto db = std::make_unique<database>();
						db->loaded = false;
						db->dir = db_entry.path();
						db->generation = st().next_generation++;

						o.dbs[name] = std::move(db);
						break;
					}
				}

				return o;
			}

			// st().lock held: reads the database's parts on first use
			database& loaded(const std::string& origin, const std::string& name, database& db)
			{
				db.used_ms = GetTickCount64();

				if(db.loaded) return db;

				db.loaded = true;

				std::error_code ec;
				for(const auto& part_entry : fs::directory_iterator(db.dir, ec))
				{
					if(part_entry.path().extension() != ".part") continue;

					std::string stored_name;
					std::string part;
					std::string data;
					if(!read_part(part_entry.path(), origin, stored_name, part, &data) || stored_name != name) continue;

					db.parts[part] = std::move(data);
				}

				db.dir.clear();
				return db;
			}

			// st().lock held; the writer thread writes the file later
			void write_part(const std::string& origin, const std::string& db, const std::string& part, const std::string& data,
			                const std::shared_ptr<std::atomic<int>>& pending)
			{
				if(st().dir.empty()) return;

				fs::path dir = db_dir(origin, db);
				fs::path target = part_file(origin, db, part);

				// counted down when the lambda goes, written or not
				++*pending;
				std::shared_ptr<void> done(nullptr, [pending](void*) { --*pending; });

				st().writer.post(
					[dir, target, origin, db, part, data, done]
					{
						std::error_code ec;
						fs::create_directories(dir, ec);

						fs::path tmp = target;
						tmp += L".tmp";

						FILE* f = _wfsopen(tmp.c_str(), L"wb", _SH_DENYWR);
						if(!f) return;

						fwrite(magic, 1, 4, f);
						fwrite(&file_version, sizeof(file_version), 1, f);
						write_str(f, origin);
						write_str(f, db);
						write_str(f, part);
						write_str(f, data);

						bool ok = fflush(f) == 0 && !ferror(f);
						ok = fclose(f) == 0 && ok;

						if(ok) fs::rename(tmp, target, ec);
						if(!ok || ec) fs::remove(tmp, ec);
					});
			}
		} // namespace

		namespace
		{
			std::mutex g_remote_lock;
			std::shared_ptr<backend> g_remote;

			std::shared_ptr<backend> remote()
			{
				std::lock_guard<std::mutex> guard(g_remote_lock);
				return g_remote;
			}
		} // namespace

		void set_backend(std::shared_ptr<backend> b)
		{
			std::lock_guard<std::mutex> guard(g_remote_lock);
			g_remote = std::move(b);
		}

		void set_directory(const std::wstring& dir)
		{
			std::lock_guard<std::mutex> guard(st().lock);

			st().dir = dir;

			if(!dir.empty())
			{
				std::error_code ec;
				fs::create_directories(dir, ec);
			}
		}

		bool load(const std::string& origin, const std::string& db, std::map<std::string, std::string>& parts)
		{
			if(auto b = remote()) return b->load(origin, db, parts);

			std::lock_guard<std::mutex> guard(st().lock);

			auto& o = origin_of(origin);
			auto it = o.dbs.find(db);

			if(it == o.dbs.end()) return false;

			parts = loaded(origin, db, *it->second).parts;
			return true;
		}

		bool load_part(const std::string& origin, const std::string& db, const std::string& part, std::string& data)
		{
			if(auto b = remote()) return b->load_part(origin, db, part, data);

			std::lock_guard<std::mutex> guard(st().lock);

			auto& o = origin_of(origin);
			auto it = o.dbs.find(db);

			if(it == o.dbs.end()) return false;

			database& d = *it->second;

			if(d.loaded)
			{
				auto p = d.parts.find(part);
				if(p == d.parts.end()) return false;

				d.used_ms = GetTickCount64();
				data = p->second;
				return true;
			}

			// not in memory: its files are complete (trim), and one part doesn't bring the others in
			std::string stored_name;
			std::string stored_part;
			return read_part(part_file(origin, db, part), origin, stored_name, stored_part, &data) && stored_name == db &&
			       stored_part == part;
		}

		namespace
		{
			// st().lock held
			uint64_t write_locked(const std::string& origin, const std::string& db, const std::map<std::string, std::string>& parts,
			                      const std::vector<std::string>& removed)
			{
				auto& o = origin_of(origin);
				auto& ptr = o.dbs[db];

				if(!ptr)
				{
					ptr = std::make_unique<database>();
					// the empty part makes the database show up in names()
					ptr->parts[""] = "";
					write_part(origin, db, "", "", ptr->pending);
				}

				// load from disk first: the writes below come after it
				loaded(origin, db, *ptr);

				for(const auto& [name, data] : parts)
				{
					ptr->parts[name] = data;
					write_part(origin, db, name, data, ptr->pending);
				}

				for(const auto& name : removed)
				{
					ptr->parts.erase(name);

					if(!st().dir.empty())
					{
						++*ptr->pending;
						std::shared_ptr<void> done(nullptr, [pending = ptr->pending](void*) { --*pending; });

						st().writer.post(
							[file = part_file(origin, db, name), done]
							{
								std::error_code ec;
								fs::remove(file, ec);
							});
					}
				}

				ptr->generation = st().next_generation++;
				return ptr->generation;
			}
		} // namespace

		void write(const std::string& origin, const std::string& db, const std::map<std::string, std::string>& parts,
		           const std::vector<std::string>& removed)
		{
			if(auto b = remote()) return b->write(origin, db, parts, removed);

			std::lock_guard<std::mutex> guard(st().lock);

			write_locked(origin, db, parts, removed);
		}

		uint64_t write_if(const std::string& origin, const std::string& db, const std::map<std::string, std::string>& parts,
		                  const std::vector<std::string>& removed, uint64_t expected)
		{
			if(auto b = remote()) return b->write_if(origin, db, parts, removed, expected);

			std::lock_guard<std::mutex> guard(st().lock);

			auto& o = origin_of(origin);
			auto it = o.dbs.find(db);
			const uint64_t current = it == o.dbs.end() ? 0 : it->second->generation;

			if(current != expected) return 0;

			return write_locked(origin, db, parts, removed);
		}

		void flush()
		{
			if(!remote()) st().writer.flush();
		}

		// The memory copy of a database is only a cache of its files once they are written: one not read or written
		// for a while goes (YouTube's was 17 MB, held for as long as the browser ran) and is read again when asked for.
		void trim(unsigned idle_ms)
		{
			if(remote()) return;

			std::lock_guard<std::mutex> guard(st().lock);

			if(st().dir.empty()) return;

			const ULONGLONG now = GetTickCount64();

			for(auto& [origin, o] : st().origins)
			{
				for(auto& [name, db] : o.dbs)
				{
					if(!db || !db->loaded || db->pending->load() != 0 || now - db->used_ms < idle_ms) continue;

					db->parts = {};
					db->loaded = false;
					db->dir = db_dir(origin, name);
				}
			}
		}

		void drop(const std::string& origin, const std::string& db)
		{
			if(auto b = remote()) return b->drop(origin, db);

			std::lock_guard<std::mutex> guard(st().lock);

			auto& o = origin_of(origin);
			o.dbs.erase(db);

			if(!st().dir.empty())
			{
				st().writer.post(
					[dir = db_dir(origin, db)]
					{
						std::error_code ec;
						fs::remove_all(dir, ec);
					});
			}
		}

		std::vector<std::string> names(const std::string& origin)
		{
			if(auto b = remote()) return b->names(origin);

			std::lock_guard<std::mutex> guard(st().lock);

			std::vector<std::string> ret;
			for(const auto& [name, db] : origin_of(origin).dbs)
				ret.push_back(name);

			return ret;
		}

		uint64_t generation(const std::string& origin, const std::string& db)
		{
			if(auto b = remote()) return b->generation(origin, db);

			std::lock_guard<std::mutex> guard(st().lock);

			auto& o = origin_of(origin);
			auto it = o.dbs.find(db);
			return it == o.dbs.end() ? 0 : it->second->generation;
		}
	} // namespace idb_store
} // namespace yurba::html::js
