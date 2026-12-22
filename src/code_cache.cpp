#include <yurba/html/js/code_cache.h>
#include <v8-version-string.h>
#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <filesystem>
#include <io.h>
#include <mutex>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

namespace fs = std::filesystem;

// the exe or dll this code is linked into
extern "C" IMAGE_DOS_HEADER __ImageBase;

namespace yurba::html::js
{
	namespace code_cache
	{
		namespace
		{
			// bump format_version when the file layout changes
			const char magic[4] = {'L', 'H', 'B', 'C'};
			const uint32_t format_version = 2;
			const size_t key_size = 32; // key()'s hex digits

			struct header
			{
					char magic[4];
					uint32_t version;
					uint64_t size;
					uint64_t checksum; // xxh64 of the bytecode, to reject damaged files
			};

			// XXH64: key and checksum hash megabytes per page load (SHA-256 took ~50 ms on YouTube). Not cryptographic,
			// but the key includes the URL, so only that server could make its own sources collide.
			constexpr uint64_t P1 = 0x9E3779B185EBCA87ull;
			constexpr uint64_t P2 = 0xC2B2AE3D27D4EB4Full;
			constexpr uint64_t P3 = 0x165667B19E3779F9ull;
			constexpr uint64_t P4 = 0x85EBCA77C2B2AE63ull;
			constexpr uint64_t P5 = 0x27D4EB2F165667C5ull;

			inline uint64_t rotl(uint64_t x, int r)
			{
				return (x << r) | (x >> (64 - r));
			}

			inline uint64_t read64(const unsigned char* p)
			{
				uint64_t v;
				memcpy(&v, p, 8);
				return v;
			}

			inline uint32_t read32(const unsigned char* p)
			{
				uint32_t v;
				memcpy(&v, p, 4);
				return v;
			}

			inline uint64_t xround(uint64_t acc, uint64_t input)
			{
				return rotl(acc + input * P2, 31) * P1;
			}

			inline uint64_t xmerge(uint64_t acc, uint64_t v)
			{
				return (acc ^ xround(0, v)) * P1 + P4;
			}

			uint64_t xxh64(const void* data, size_t len, uint64_t seed)
			{
				const unsigned char* p = (const unsigned char*) data;
				const unsigned char* end = p + len;
				uint64_t h;

				if(len >= 32)
				{
					uint64_t v1 = seed + P1 + P2;
					uint64_t v2 = seed + P2;
					uint64_t v3 = seed;
					uint64_t v4 = seed - P1;

					for(const unsigned char* limit = end - 32; p <= limit; p += 32)
					{
						v1 = xround(v1, read64(p));
						v2 = xround(v2, read64(p + 8));
						v3 = xround(v3, read64(p + 16));
						v4 = xround(v4, read64(p + 24));
					}

					h = rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18);
					h = xmerge(xmerge(xmerge(xmerge(h, v1), v2), v3), v4);
				}
				else
				{
					h = seed + P5;
				}

				h += (uint64_t) len;
				for(; p + 8 <= end; p += 8)
					h = rotl(h ^ xround(0, read64(p)), 27) * P1 + P4;

				if(p + 4 <= end)
				{
					h = rotl(h ^ ((uint64_t) read32(p) * P1), 23) * P2 + P3;
					p += 4;
				}

				for(; p < end; p++)
					h = rotl(h ^ (*p * P5), 11) * P1;

				h ^= h >> 33;
				h *= P2;
				h ^= h >> 29;
				h *= P3;
				h ^= h >> 32;

				return h;
			}

			struct state
			{
					std::mutex mutex;
					std::condition_variable cv;
					fs::path dir;
					uint64_t max_bytes = 0;
					uint64_t total = 0; // approximate
					bool worker = false;
					std::deque<std::pair<std::string, std::string>> queue; // key, bytecode
					std::atomic<bool> enabled{false};
					std::atomic<unsigned> hits{0};
					std::atomic<unsigned> misses{0};
					std::atomic<unsigned> stored{0};
					// set_in_memory: the files' contents by name (key + extension), oldest use first when trimming
					bool memory = false;

					struct memory_entry
					{
							std::string bytes;
							uint64_t use = 0;
					};

					std::unordered_map<std::string, memory_entry> mem;
					std::unordered_set<std::string> mem_marks; // the .seen and .url markers
					uint64_t mem_use = 0;
			};

			state& st()
			{
				static state s;
				return s;
			}

			uint64_t checksum(std::string_view data)
			{
				return xxh64(data.data(), data.size(), 0);
			}

			// caller holds s.mutex
			void trim_memory(state& s)
			{
				if(s.total <= s.max_bytes) return;

				std::vector<std::pair<uint64_t, std::string>> order;
				order.reserve(s.mem.size());
				for(const auto& [key, e] : s.mem)
					order.emplace_back(e.use, key);
				std::sort(order.begin(), order.end());

				for(const auto& o : order)
				{
					if(s.total <= s.max_bytes / 4 * 3) break;

					auto it = s.mem.find(o.second);
					s.total -= std::min<uint64_t>(s.total, it->second.bytes.size());
					s.mem.erase(it);
				}
			}

			fs::path file_of(const fs::path& dir, const std::string& key)
			{
				return dir / (key + ".qbc");
			}

			void trim(state& s, const fs::path& dir, uint64_t max_bytes)
			{
				std::error_code ec;

				struct entry
				{
						fs::path path;
						fs::file_time_type time;
						uint64_t size;
				};

				std::vector<entry> files;
				uint64_t total = 0;

				for(auto it = fs::directory_iterator(dir, ec); !ec && it != fs::directory_iterator(); it.increment(ec))
				{
					if(it->path().extension() != ".qbc" && it->path().extension() != ".seen") continue;

					std::error_code e2;
					uint64_t size = it->file_size(e2);
					auto time = it->last_write_time(e2);
					if(e2) continue;

					files.push_back({it->path(), time, size});
					total += size;
				}

				if(total > max_bytes)
				{
					std::sort(files.begin(), files.end(), [](const entry& a, const entry& b) { return a.time < b.time; });
					for(const auto& f : files)
					{
						if(total <= max_bytes / 4 * 3) break;
						if(fs::remove(f.path, ec)) total -= f.size;
					}
				}

				std::lock_guard<std::mutex> guard(s.mutex);
				s.total = total;
			}

			void writer()
			{
				state& s = st();
				fs::path start_dir;
				uint64_t start_max;
				{
					std::lock_guard<std::mutex> guard(s.mutex);
					start_dir = s.dir;
					start_max = s.max_bytes;
				}

				trim(s, start_dir, start_max);

				for(;;)
				{
					std::pair<std::string, std::string> item;
					fs::path dir;
					uint64_t max_bytes;
					{
						std::unique_lock<std::mutex> lock(s.mutex);
						s.cv.wait(lock, [&] { return !s.queue.empty(); });
						item = std::move(s.queue.front());
						s.queue.pop_front();
						dir = s.dir;
						max_bytes = s.max_bytes;
					}

					header h;
					memcpy(h.magic, magic, 4);
					h.version = format_version;
					h.size = item.second.size();
					h.checksum = checksum(item.second);

					// temp file and rename, so readers never see a partial file
					fs::path path = file_of(dir, item.first);
					fs::path temp = path;
					temp += ".tmp";

					FILE* f = nullptr;
					if(_wfopen_s(&f, temp.c_str(), L"wb") != 0 || !f) continue;

					bool ok =
						fwrite(&h, sizeof(h), 1, f) == 1 && fwrite(item.second.data(), 1, item.second.size(), f) == item.second.size();
					ok = fclose(f) == 0 && ok;

					std::error_code ec;
					if(!ok)
					{
						fs::remove(temp, ec);
						continue;
					}

					fs::rename(temp, path, ec);
					if(ec)
					{
						fs::remove(temp, ec);
						continue;
					}

					s.stored++;

					bool over;
					{
						std::lock_guard<std::mutex> guard(s.mutex);
						s.total += sizeof(h) + item.second.size();
						over = s.total > max_bytes;
					}

					if(over) trim(s, dir, max_bytes);
				}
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
			st().enabled = b != nullptr;

			std::lock_guard<std::mutex> guard(g_remote_lock);
			g_remote = std::move(b);
		}

		void set_directory(const std::wstring& dir, uint64_t max_bytes)
		{
			state& s = st();
			if(dir.empty())
			{
				s.enabled = false;
				return;
			}

			std::error_code ec;
			fs::create_directories(dir, ec);
			if(!fs::is_directory(dir, ec)) return;

			{
				std::lock_guard<std::mutex> guard(s.mutex);
				s.dir = dir;
				s.max_bytes = max_bytes;
				if(!s.worker)
				{
					s.worker = true;
					std::thread(writer).detach();
				}
			}

			s.enabled = true;
		}

		void set_in_memory(uint64_t max_bytes)
		{
			state& s = st();
			std::lock_guard<std::mutex> guard(s.mutex);

			s.memory = true;
			s.max_bytes = max_bytes;
			s.enabled = true;
		}

		bool enabled()
		{
			return st().enabled;
		}

		uint64_t memory_bytes()
		{
			state& s = st();
			std::lock_guard<std::mutex> guard(s.mutex);

			return s.memory ? s.total : 0;
		}

		void clear()
		{
			if(auto b = remote()) return b->clear();

			state& s = st();
			if(!s.enabled) return;

			if(s.memory)
			{
				std::lock_guard<std::mutex> guard(s.mutex);
				s.mem.clear();
				s.mem_marks.clear();
				s.total = 0;
				return;
			}

			fs::path dir;
			uint64_t max_bytes;
			{
				std::lock_guard<std::mutex> guard(s.mutex);
				dir = s.dir;
				max_bytes = s.max_bytes;
				s.queue.clear();
			}

			std::vector<fs::path> files;
			std::error_code ec;
			for(auto it = fs::directory_iterator(dir, ec); !ec && it != fs::directory_iterator(); it.increment(ec))
			{
				const fs::path ext = it->path().extension();
				if(ext == ".qbc" || ext == ".seen" || ext == ".url" || ext == ".tmp") files.push_back(it->path());
			}

			for(const auto& file : files)
				fs::remove(file, ec);

			// counts again: a file being read right now stays
			trim(s, dir, max_bytes);
		}

		std::string key(const char* kind, const std::string& url, const std::string& source)
		{
			char version[96];
			snprintf(version, sizeof(version), "v8 %s f%u p%u %s", V8_VERSION_STRING, format_version, (unsigned) sizeof(void*), kind);

			// the prefix (length-prefixed version and URL) seeds two passes over the source: 128 bits
			std::string prefix;
			auto part = [&](const char* data, size_t len)
			{
				uint64_t n = len;
				prefix.append((const char*) &n, sizeof(n));
				prefix.append(data, len);
			};

			part(version, strlen(version));
			part(url.data(), url.size());

			uint64_t seed = xxh64(prefix.data(), prefix.size(), source.size());
			uint64_t h[2] = {xxh64(source.data(), source.size(), seed), xxh64(source.data(), source.size(), seed ^ P3)};

			static const char hex[] = "0123456789abcdef";
			std::string ret;

			for(uint64_t v : h)
			{
				for(int i = 60; i >= 0; i -= 4)
					ret += hex[(v >> i) & 15];
			}

			return ret;
		}

		static fs::path url_marker(const char* kind, const std::string& url)
		{
			state& s = st();
			if(!s.enabled) return {};

			std::string k = key((std::string(kind) + " url").c_str(), url, std::string());
			std::lock_guard<std::mutex> guard(s.mutex);

			return s.dir / (k + ".url");
		}

		// set_in_memory: the marker's name, or "" when the cache is off
		static std::string memory_marker(const char* kind, const std::string& url)
		{
			state& s = st();
			return s.enabled ? key((std::string(kind) + " url").c_str(), url, std::string()) + ".url" : std::string();
		}

		bool url_cached(const char* kind, const std::string& url)
		{
			if(auto b = remote()) return b->url_cached(kind, url);

			state& s = st();
			if(s.memory)
			{
				std::string name = memory_marker(kind, url);
				std::lock_guard<std::mutex> guard(s.mutex);

				return !name.empty() && s.mem_marks.contains(name);
			}

			fs::path path = url_marker(kind, url);
			std::error_code ec;
			return !path.empty() && fs::exists(path, ec);
		}

		void mark_url(const char* kind, const std::string& url)
		{
			if(auto b = remote()) return b->mark_url(kind, url);

			state& s = st();
			if(s.memory)
			{
				std::string name = memory_marker(kind, url);
				std::lock_guard<std::mutex> guard(s.mutex);

				if(!name.empty()) s.mem_marks.insert(name);
				return;
			}

			fs::path path = url_marker(kind, url);
			std::error_code ec;
			if(path.empty() || fs::exists(path, ec)) return;

			FILE* f = nullptr;
			if(_wfopen_s(&f, path.c_str(), L"wb") == 0 && f) fclose(f);
		}

		bool load(const std::string& key, std::string& bytecode)
		{
			if(auto b = remote()) return b->load(key, bytecode);

			state& s = st();
			if(!s.enabled) return false;

			if(s.memory)
			{
				std::lock_guard<std::mutex> guard(s.mutex);

				auto it = s.mem.find(key);

				if(it == s.mem.end())
				{
					s.misses++;
					return false;
				}

				it->second.use = ++s.mem_use;
				bytecode = it->second.bytes;
				s.hits++;
				return true;
			}

			fs::path path;
			{
				std::lock_guard<std::mutex> guard(s.mutex);
				path = file_of(s.dir, key);
			}

			FILE* f = nullptr;
			if(_wfopen_s(&f, path.c_str(), L"rb") != 0 || !f)
			{
				s.misses++;
				return false;
			}

			header h;
			bool ok = fread(&h, sizeof(h), 1, f) == 1 && !memcmp(h.magic, magic, 4) && h.version == format_version &&
			          h.size < (1ull << 31) && (long long) h.size == _filelengthi64(_fileno(f)) - (long long) sizeof(h);

			if(ok)
			{
				bytecode.resize((size_t) h.size);
				ok = fread(&bytecode[0], 1, bytecode.size(), f) == bytecode.size() && checksum(bytecode) == h.checksum;
			}

			fclose(f);

			if(!ok)
			{
				std::error_code ec;
				fs::remove(path, ec);
				bytecode.clear();
				s.misses++;
				return false;
			}

			std::error_code ec;
			fs::last_write_time(path, fs::file_time_type::clock::now(), ec);
			s.hits++;
			return true;
		}

		namespace
		{
			class file_view : public mapping
			{
				public:
					file_view(const char* view, size_t size) : m_view(view), m_size(size) {}

					~file_view() override { UnmapViewOfFile(m_view); }

					file_view(const file_view&) = delete;
					file_view& operator=(const file_view&) = delete;

					std::string_view bytes() const override { return {m_view + sizeof(header), m_size - sizeof(header)}; }

					bool valid() const
					{
						header h;
						memcpy(&h, m_view, sizeof(h));

						return !memcmp(h.magic, magic, 4) && h.version == format_version && h.size == bytes().size() &&
						       h.checksum == checksum(bytes());
					}

				private:
					const char* m_view;
					size_t m_size;
			};

			HANDLE memory_section(state& s, const std::string& key, uint64_t& size)
			{
				std::lock_guard<std::mutex> guard(s.mutex);

				auto it = s.mem.find(key);
				if(it == s.mem.end()) return nullptr;

				const std::string& bytes = it->second.bytes;
				it->second.use = ++s.mem_use;
				size = sizeof(header) + bytes.size();

				HANDLE section =
					CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, (DWORD) (size >> 32), (DWORD) size, nullptr);
				if(!section) return nullptr;

				void* view = MapViewOfFile(section, FILE_MAP_WRITE, 0, 0, 0);
				if(!view)
				{
					CloseHandle(section);
					return nullptr;
				}

				header h;
				memcpy(h.magic, magic, 4);
				h.version = format_version;
				h.size = bytes.size();
				h.checksum = checksum(bytes);

				memcpy(view, &h, sizeof(h));
				memcpy(static_cast<char*>(view) + sizeof(h), bytes.data(), bytes.size());
				UnmapViewOfFile(view);

				return section;
			}

			// <program>.snapshot.bin: an entry's file followed by its key
			struct shipped_file
			{
					HANDLE section = nullptr;
					uint64_t size = 0; // without the key
					std::string key;

					shipped_file()
					{
						wchar_t module[MAX_PATH] = {};
						const DWORD length = GetModuleFileNameW(reinterpret_cast<HMODULE>(&__ImageBase), module, MAX_PATH);
						if(!length || length == MAX_PATH) return;

						const fs::path path = fs::path(module).replace_extension(L".snapshot.bin");
						HANDLE file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
						                          FILE_ATTRIBUTE_NORMAL, nullptr);
						if(file == INVALID_HANDLE_VALUE) return;

						read(file);
						CloseHandle(file);
					}

					void read(HANDLE file)
					{
						LARGE_INTEGER length = {};
						if(!GetFileSizeEx(file, &length) || length.QuadPart >= (1ll << 31)) return;
						if(length.QuadPart <= (LONGLONG) (sizeof(header) + key_size)) return;

						LARGE_INTEGER at;
						at.QuadPart = length.QuadPart - (LONGLONG) key_size;

						char text[key_size];
						DWORD got = 0;
						if(!SetFilePointerEx(file, at, nullptr, FILE_BEGIN)) return;
						if(!ReadFile(file, text, (DWORD) key_size, &got, nullptr) || got != key_size) return;

						section = CreateFileMappingW(file, nullptr, PAGE_READONLY, 0, 0, nullptr);
						size = (uint64_t) at.QuadPart;
						key.assign(text, key_size);
					}
			};

			HANDLE shipped_section(const std::string& key, uint64_t& size)
			{
				static const shipped_file file;
				if(!file.section || file.key != key) return nullptr;

				HANDLE copy = nullptr;
				if(!DuplicateHandle(GetCurrentProcess(), file.section, GetCurrentProcess(), &copy, 0, FALSE, DUPLICATE_SAME_ACCESS))
					return nullptr;

				size = file.size;
				return copy;
			}
		} // namespace

		bool write_shipped(const std::wstring& file, const std::string& key, std::string_view bytes)
		{
			if(key.size() != key_size || bytes.empty()) return false;

			header h;
			memcpy(h.magic, magic, 4);
			h.version = format_version;
			h.size = bytes.size();
			h.checksum = checksum(bytes);

			FILE* f = nullptr;
			if(_wfopen_s(&f, file.c_str(), L"wb") != 0 || !f) return false;

			bool ok = fwrite(&h, sizeof(h), 1, f) == 1 && fwrite(bytes.data(), 1, bytes.size(), f) == bytes.size() &&
			          fwrite(key.data(), 1, key.size(), f) == key.size();
			ok = fclose(f) == 0 && ok;

			if(!ok) _wremove(file.c_str());
			return ok;
		}

		void* section(const std::string& key, uint64_t& size)
		{
			if(auto b = remote()) return b->section(key, size);
			if(HANDLE shipped = shipped_section(key, size)) return shipped;

			state& s = st();
			if(!s.enabled) return nullptr;
			if(s.memory) return memory_section(s, key, size);

			fs::path path;
			{
				std::lock_guard<std::mutex> guard(s.mutex);
				path = file_of(s.dir, key);
			}

			HANDLE file =
				CreateFileW(path.c_str(), GENERIC_READ | FILE_WRITE_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
			                nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
			if(file == INVALID_HANDLE_VALUE) return nullptr;

			// trim() drops the files unused the longest
			FILETIME now;
			GetSystemTimeAsFileTime(&now);
			SetFileTime(file, nullptr, nullptr, &now);

			LARGE_INTEGER length = {};
			HANDLE found = nullptr;
			if(GetFileSizeEx(file, &length) && length.QuadPart > (LONGLONG) sizeof(header) && length.QuadPart < (1ll << 31))
			{
				size = (uint64_t) length.QuadPart;
				found = CreateFileMappingW(file, nullptr, PAGE_READONLY, 0, 0, nullptr);
			}

			// the section keeps the file open
			CloseHandle(file);
			return found;
		}

		std::shared_ptr<const mapping> map(const std::string& key)
		{
			uint64_t size = 0;
			HANDLE from = section(key, size);
			if(!from) return nullptr;

			const char* view = size > sizeof(header) && size < (1ull << 31)
			                       ? (const char*) MapViewOfFile(from, FILE_MAP_READ, 0, 0, (size_t) size)
			                       : nullptr;
			CloseHandle(from);
			if(!view) return nullptr;

			auto file = std::make_shared<file_view>(view, (size_t) size);
			return file->valid() ? file : nullptr;
		}

		void store(const std::string& key, std::string&& bytecode)
		{
			if(auto b = remote()) return b->store(key, std::move(bytecode));

			state& s = st();
			if(!s.enabled) return;

			{
				std::lock_guard<std::mutex> guard(s.mutex);
				// a huge bytecode would evict the rest of the cache
				if(s.queue.size() > 64 || bytecode.size() > s.max_bytes / 3) return;

				if(s.memory)
				{
					auto& e = s.mem[key];
					s.total -= std::min<uint64_t>(s.total, e.bytes.size());
					e.bytes = std::move(bytecode);
					e.use = ++s.mem_use;
					s.total += e.bytes.size();
					s.stored++;
					trim_memory(s);
					return;
				}

				s.queue.emplace_back(key, std::move(bytecode));
			}

			s.cv.notify_one();
		}

		bool seen(const std::string& key)
		{
			if(auto b = remote()) return b->seen(key);

			state& s = st();
			if(!s.enabled) return false;

			if(s.memory)
			{
				std::lock_guard<std::mutex> guard(s.mutex);

				// markers are small, but a site that changes its scripts every load makes new ones each time
				if(s.mem_marks.size() > 20000) s.mem_marks.clear();

				auto [it, added] = s.mem_marks.insert(key + ".seen");
				if(added) return false;
				s.mem_marks.erase(it);
				return true;
			}

			fs::path path;
			{
				std::lock_guard<std::mutex> guard(s.mutex);
				path = s.dir / (key + ".seen");
			}

			std::error_code ec;
			if(fs::exists(path, ec))
			{
				fs::remove(path, ec);
				return true;
			}

			FILE* f = nullptr;
			if(_wfopen_s(&f, path.c_str(), L"wb") == 0 && f) fclose(f);

			return false;
		}

		stats_t stats()
		{
			state& s = st();
			stats_t ret;
			ret.hits = s.hits;
			ret.misses = s.misses;
			ret.stored = s.stored;
			return ret;
		}

		thread_local timing_t t_timing;

		timing_t take_timing()
		{
			timing_t ret = t_timing;
			t_timing = timing_t();
			return ret;
		}
	} // namespace code_cache
} // namespace yurba::html::js
