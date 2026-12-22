#include <yurba/html/js/lock_store.h>
#include <yurba/html/js/idb_store.h>
#include <algorithm>
#include <atomic>
#include <list>
#include <mutex>
#include <utility>

namespace yurba::html::js
{
	namespace lock_store
	{
		namespace
		{
			struct entry;

			// a request's place in the queue of one name
			struct place
			{
					entry* who = nullptr;
					bool exclusive = true;
					bool admitted = false;
			};

			// The places in the order of the requests. The admitted ones are always the first: one exclusive, or shared ones.
			struct name_queue
			{
					std::list<place> places;
					std::list<place>::iterator next = places.end(); // the first one not admitted
					size_t admitted = 0;
			};

			struct lock_space
			{
					std::map<std::string, name_queue> names;
			};

			typedef std::map<std::string, lock_space> space_map;
			typedef std::pair<const void*, uint64_t> entry_key; // process (null: this one), ticket

			struct entry
			{
					entry_key key;
					request r;
					listener tell;
					uint64_t serial = 0;
					size_t missing = 0; // names whose queue has not admitted it: granted at 0
					space_map::iterator space;
					std::vector<std::pair<std::map<std::string, name_queue>::iterator, std::list<place>::iterator>> places;
			};

			typedef std::map<entry_key, std::unique_ptr<entry>> entry_map;

			struct table
			{
					std::mutex lock;
					space_map spaces;
					entry_map entries;
					uint64_t next_serial = 1;
			};

			table& tab()
			{
				static table t;
				return t;
			}

			// an answer to give once the table's lock is free
			struct note
			{
					listener tell;
					outcome what = outcome::granted;
					bool idb = false;
					std::string origin;
					std::string db;
			};

			note note_for(const entry& e, outcome what)
			{
				return {e.tell, what, e.r.idb, e.r.origin, e.r.db};
			}

			// Read with the lock granted and before its holder knows: nobody else can write what it covers any more.
			uint64_t generation_of(const note& n)
			{
				return n.idb && n.what == outcome::granted ? idb_store::generation(n.origin, n.db) : 0;
			}

			void tell_all(const std::vector<note>& notes)
			{
				for(const auto& n : notes)
				{
					if(n.tell) n.tell(n.what, generation_of(n));
				}
			}

			// tab().lock held in the functions below

			// lets in who may have the name now; those that miss no other name go to ready
			void admit(name_queue& q, std::vector<entry*>& ready)
			{
				while(q.next != q.places.end())
				{
					place& p = *q.next;
					if(q.admitted && (p.exclusive || q.places.front().exclusive)) break;

					p.admitted = true;
					++q.admitted;
					++q.next;

					if(--p.who->missing == 0) ready.push_back(p.who);
				}
			}

			// Takes a request out of its queues. let_in: the names go on to the next ones.
			void take_out(entry_map::iterator it, bool let_in, std::vector<note>& notes)
			{
				entry& e = *it->second;
				std::vector<entry*> ready;

				for(auto& [name, at] : e.places)
				{
					name_queue& q = name->second;

					if(q.next == at) ++q.next;
					if(at->admitted) --q.admitted;
					q.places.erase(at);

					if(let_in) admit(q, ready);
					if(q.places.empty()) e.space->second.names.erase(name);
				}

				for(const entry* r : ready)
					notes.push_back(note_for(*r, outcome::granted));

				if(e.space->second.names.empty()) tab().spaces.erase(e.space);
				tab().entries.erase(it);
			}

			void break_held(const std::string& space, const std::string& name, std::vector<note>& notes)
			{
				std::vector<entry*> held;

				auto s = tab().spaces.find(space);
				if(s == tab().spaces.end()) return;

				auto q = s->second.names.find(name);
				if(q == s->second.names.end()) return;

				for(const place& p : q->second.places)
				{
					if(p.admitted) held.push_back(p.who);
				}

				for(const entry* e : held)
				{
					notes.push_back(note_for(*e, outcome::stolen));
					take_out(tab().entries.find(e->key), false, notes);
				}
			}

			answer enter(const void* process, uint64_t ticket, request&& r, listener&& tell)
			{
				std::vector<note> notes;
				note mine;
				{
					std::lock_guard<std::mutex> guard(tab().lock);

					const entry_key key(process, ticket);
					if(r.items.empty() || tab().entries.contains(key)) return {outcome::unavailable, 0};

					const std::string space = r.origin + (r.idb ? "\ndb " + r.db : "\nlocks");
					const bool steal = r.steal && !r.idb && r.items.size() == 1 && r.items.begin()->second;

					if(steal) break_held(space, r.items.begin()->first, notes);

					auto made = std::make_unique<entry>();
					entry& e = *made;
					e.key = key;
					e.r = std::move(r);
					e.tell = std::move(tell);
					e.serial = tab().next_serial++;
					e.missing = e.r.items.size();
					e.space = tab().spaces.try_emplace(space).first;

					std::vector<entry*> ready;
					for(const auto& [name, exclusive] : e.r.items)
					{
						auto q = e.space->second.names.try_emplace(name).first;
						auto& places = q->second.places;

						auto at = places.insert(steal ? places.begin() : places.end(), place{&e, exclusive, false});
						if(steal || q->second.next == places.end()) q->second.next = at;

						e.places.emplace_back(q, at);
						admit(q->second, ready);
					}

					mine = note_for(e, outcome::granted);
					if(e.missing) mine.what = e.r.if_available ? outcome::unavailable : outcome::waiting;

					auto it = tab().entries.emplace(key, std::move(made)).first;
					if(mine.what == outcome::unavailable) take_out(it, true, notes);
				}

				tell_all(notes);
				return {mine.what, generation_of(mine)};
			}

			void leave(const void* process, uint64_t ticket)
			{
				std::vector<note> notes;
				{
					std::lock_guard<std::mutex> guard(tab().lock);

					auto it = tab().entries.find(entry_key(process, ticket));
					if(it == tab().entries.end()) return;

					take_out(it, true, notes);
				}

				tell_all(notes);
			}

			std::mutex g_remote_lock;
			std::shared_ptr<backend> g_remote;
			std::map<uint64_t, listener> g_listeners; // the requests the backend has

			std::shared_ptr<backend> remote()
			{
				std::lock_guard<std::mutex> guard(g_remote_lock);
				return g_remote;
			}
		} // namespace

		uint64_t new_ticket()
		{
			static std::atomic<uint64_t> next{1};
			return next++;
		}

		answer acquire(uint64_t ticket, request r, listener on_answer)
		{
			auto b = remote();
			if(!b) return enter(nullptr, ticket, std::move(r), std::move(on_answer));

			{
				std::lock_guard<std::mutex> guard(g_remote_lock);
				g_listeners[ticket] = std::move(on_answer);
			}

			b->acquire(ticket, r);
			return {};
		}

		void release(uint64_t ticket)
		{
			auto b = remote();
			if(!b) return leave(nullptr, ticket);

			{
				std::lock_guard<std::mutex> guard(g_remote_lock);
				g_listeners.erase(ticket);
			}

			b->release(ticket);
		}

		std::vector<lock_info> query(const std::string& origin)
		{
			if(auto b = remote()) return b->query(origin);

			std::vector<std::pair<uint64_t, lock_info>> found;
			{
				std::lock_guard<std::mutex> guard(tab().lock);

				auto s = tab().spaces.find(origin + "\nlocks");
				if(s == tab().spaces.end()) return {};

				for(const auto& [name, q] : s->second.names)
				{
					for(const place& p : q.places)
						found.push_back({p.who->serial, {name, p.exclusive, p.admitted, p.who->r.client}});
				}
			}

			std::sort(found.begin(), found.end(), [](const auto& a, const auto& b) { return a.first < b.first; });

			std::vector<lock_info> ret;
			for(auto& f : found)
				ret.push_back(std::move(f.second));

			return ret;
		}

		void serve(const void* process, uint64_t ticket, request r, listener on_answer)
		{
			const answer a = enter(process, ticket, std::move(r), listener(on_answer));
			if(a.what != outcome::waiting) on_answer(a.what, a.generation);
		}

		void serve_release(const void* process, uint64_t ticket)
		{
			leave(process, ticket);
		}

		void forget(const void* process)
		{
			std::vector<note> notes;
			{
				std::lock_guard<std::mutex> guard(tab().lock);

				for(;;)
				{
					auto it = tab().entries.lower_bound(entry_key(process, 0));
					if(it == tab().entries.end() || it->first.first != process) break;

					take_out(it, true, notes);
				}
			}

			tell_all(notes);
		}

		void set_backend(std::shared_ptr<backend> b)
		{
			std::lock_guard<std::mutex> guard(g_remote_lock);
			g_remote = std::move(b);
		}

		void deliver(uint64_t ticket, outcome what, uint64_t generation)
		{
			listener tell;
			{
				std::lock_guard<std::mutex> guard(g_remote_lock);

				auto it = g_listeners.find(ticket);
				if(it == g_listeners.end()) return;

				tell = it->second;
				if(what != outcome::granted) g_listeners.erase(it);
			}

			if(tell) tell(what, generation);
		}
	} // namespace lock_store
} // namespace yurba::html::js
