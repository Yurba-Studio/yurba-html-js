#include <yurba/html/js/web_storage.h>
#include <openssl/sha.h>
#include <cstdio>
#include <cstring>
#include <share.h>
#include <filesystem>
#include <map>
#include <memory>
#include <mutex>
#include <system_error>

namespace fs = std::filesystem;

namespace yurba::html::js
{
	namespace web_storage
	{
		namespace
		{
			// Area file: "YBLS", version, origin, pair count, then the pairs, with 32-bit lengths
			const char magic[4] = {'Y', 'B', 'L', 'S'};
			const uint32_t file_version = 1;

			struct area
			{
					std::map<std::string, std::string> items;
					size_t bytes = 0;
					bool dirty = false;
					bool loaded = false;
			};

			struct state
			{
					std::mutex lock;
					std::wstring dir;
					std::map<std::string, std::unique_ptr<area>> local;       // by origin
					std::map<std::pair<uint64_t, std::string>, area> session; // by tab and origin
					std::shared_ptr<backend> remote;
					std::function<void(const std::string&)> hook;
			};

			state& st()
			{
				static state s;
				return s;
			}

			// a localStorage change: the backend hears it, or the hook once the lock is released
			struct change_note
			{
					std::string origin;
					bool changed = false;

					~change_note()
					{
						if(!changed) return;
						std::function<void(const std::string&)> hook;
						{
							std::lock_guard<std::mutex> guard(st().lock);
							hook = st().hook;
						}
						if(hook) hook(origin);
					}
			};

			fs::path file_of(const std::string& origin)
			{
				unsigned char hash[32];
				SHA256((const uint8_t*) origin.data(), origin.size(), hash);
				char name[40] = {};
				for(int i = 0; i < 16; i++)
					snprintf(name + i * 2, 3, "%02x", hash[i]);
				return fs::path(st().dir) / (std::string(name) + ".ls");
			}

			bool read_u32(FILE* f, uint32_t& v)
			{
				return fread(&v, sizeof(v), 1, f) == 1;
			}

			bool read_str(FILE* f, std::string& s, uint32_t max)
			{
				uint32_t n = 0;
				if(!read_u32(f, n) || n > max) return false;
				s.resize(n);
				return n == 0 || fread(s.data(), 1, n, f) == n;
			}

			void load(const std::string& origin, area& a)
			{
				a.loaded = true;
				if(auto& r = st().remote)
				{
					a.items = r->load(origin);
					for(const auto& it : a.items)
						a.bytes += it.first.size() + it.second.size();
					return;
				}
				if(st().dir.empty()) return;
				FILE* f = _wfsopen(file_of(origin).c_str(), L"rb", _SH_DENYWR);
				if(!f) return;
				char m[4];
				uint32_t version = 0, count = 0;
				std::string stored_origin;
				bool ok = fread(m, 1, 4, f) == 4 && !memcmp(m, magic, 4) && read_u32(f, version) && version == file_version &&
				          read_str(f, stored_origin, 4096) && stored_origin == origin && read_u32(f, count);
				for(uint32_t i = 0; ok && i < count; i++)
				{
					std::string k, v;
					ok = read_str(f, k, (uint32_t) quota) && read_str(f, v, (uint32_t) quota);
					if(ok && a.bytes + k.size() + v.size() <= quota)
					{
						a.bytes += k.size() + v.size();
						a.items.emplace(std::move(k), std::move(v));
					}
				}
				fclose(f);
				if(!ok)
				{
					a.items.clear();
					a.bytes = 0;
				}
			}

			void save(const std::string& origin, area& a)
			{
				if(st().dir.empty() || st().remote)
				{
					a.dirty = false;
					return;
				}
				fs::path path = file_of(origin);
				std::error_code ec;
				if(a.items.empty())
				{
					fs::remove(path, ec);
					a.dirty = false;
					return;
				}
				fs::path tmp = path;
				tmp += L".tmp";
				FILE* f = _wfsopen(tmp.c_str(), L"wb", _SH_DENYWR);
				if(!f) return;
				auto put_u32 = [&](uint32_t v)
				{
					return fwrite(&v, sizeof(v), 1, f) == 1;
				};
				auto put_str = [&](const std::string& s)
				{
					return put_u32((uint32_t) s.size()) && (s.empty() || fwrite(s.data(), 1, s.size(), f) == s.size());
				};
				bool ok = fwrite(magic, 1, 4, f) == 4 && put_u32(file_version) && put_str(origin) && put_u32((uint32_t) a.items.size());
				for(const auto& it : a.items)
				{
					if(!ok) break;
					ok = put_str(it.first) && put_str(it.second);
				}
				ok = fclose(f) == 0 && ok;
				if(ok)
				{
					fs::rename(tmp, path, ec);
					if(!ec) a.dirty = false;
				}
				else
				{
					fs::remove(tmp, ec);
				}
			}

			area& area_of(uint64_t tab, const std::string& origin)
			{
				state& s = st();
				if(tab) return s.session[{tab, origin}];
				auto& p = s.local[origin];
				if(!p)
				{
					p = std::make_unique<area>();
					load(origin, *p);
				}
				return *p;
			}
		} // namespace

		void set_directory(const std::wstring& dir)
		{
			std::lock_guard<std::mutex> guard(st().lock);
			st().dir = dir;
			std::error_code ec;
			if(!dir.empty()) fs::create_directories(dir, ec);
		}

		bool get(uint64_t tab, const std::string& origin, const std::string& key, std::string& value)
		{
			std::lock_guard<std::mutex> guard(st().lock);
			area& a = area_of(tab, origin);
			auto it = a.items.find(key);
			if(it == a.items.end()) return false;
			value = it->second;
			return true;
		}

		bool set(uint64_t tab, const std::string& origin, const std::string& key, const std::string& value)
		{
			change_note note{origin};
			std::lock_guard<std::mutex> guard(st().lock);
			area& a = area_of(tab, origin);
			auto it = a.items.find(key);
			size_t freed = it == a.items.end() ? 0 : key.size() + it->second.size();
			if(a.bytes - freed + key.size() + value.size() > quota) return false;
			if(it != a.items.end() && it->second == value) return true;
			a.bytes = a.bytes - freed + key.size() + value.size();
			a.items[key] = value;
			a.dirty = true;
			if(tab == 0 && st().remote)
				st().remote->set(origin, key, value);
			else
				note.changed = tab == 0;
			return true;
		}

		void remove(uint64_t tab, const std::string& origin, const std::string& key)
		{
			change_note note{origin};
			std::lock_guard<std::mutex> guard(st().lock);
			area& a = area_of(tab, origin);
			auto it = a.items.find(key);
			if(it == a.items.end()) return;
			a.bytes -= key.size() + it->second.size();
			a.items.erase(it);
			a.dirty = true;
			if(tab == 0 && st().remote)
				st().remote->remove(origin, key);
			else
				note.changed = tab == 0;
		}

		void clear(uint64_t tab, const std::string& origin)
		{
			change_note note{origin};
			std::lock_guard<std::mutex> guard(st().lock);
			area& a = area_of(tab, origin);
			if(a.items.empty()) return;
			a.items.clear();
			a.bytes = 0;
			a.dirty = true;
			if(tab == 0 && st().remote)
				st().remote->clear(origin);
			else
				note.changed = tab == 0;
		}

		std::vector<std::string> keys(uint64_t tab, const std::string& origin)
		{
			std::lock_guard<std::mutex> guard(st().lock);
			area& a = area_of(tab, origin);
			std::vector<std::string> ret;
			ret.reserve(a.items.size());
			for(const auto& it : a.items)
				ret.push_back(it.first);
			return ret;
		}

		void drop_tab(uint64_t tab)
		{
			std::lock_guard<std::mutex> guard(st().lock);
			auto& s = st().session;
			for(auto it = s.begin(); it != s.end();)
			{
				if(it->first.first == tab)
					it = s.erase(it);
				else
					++it;
			}
		}

		void set_backend(std::shared_ptr<backend> b)
		{
			std::lock_guard<std::mutex> guard(st().lock);
			st().remote = std::move(b);
		}

		void changed(const std::string& origin)
		{
			std::lock_guard<std::mutex> guard(st().lock);
			st().local.erase(origin);
		}

		void set_change_hook(std::function<void(const std::string& origin)> hook)
		{
			std::lock_guard<std::mutex> guard(st().lock);
			st().hook = std::move(hook);
		}

		void flush()
		{
			std::lock_guard<std::mutex> guard(st().lock);
			for(auto& it : st().local)
			{
				if(it.second->dirty) save(it.first, *it.second);
			}
		}
	} // namespace web_storage
} // namespace yurba::html::js
