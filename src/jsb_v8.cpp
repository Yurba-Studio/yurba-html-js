#include <yurba/html/js/jsb.h>
#include <yurba/html/js/code_cache.h>
#include <libplatform/libplatform.h>
#include <v8-profiler.h>
#include <algorithm>
#include <cstdio>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <map>
#include <set>
#include <mutex>
#include <thread>
#include <unordered_map>
#define WIN32_LEAN_AND_MEAN
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

// by name: the yurba-html-js target gives the linker the V8 variant's folder (an SDK has its own copy)
#pragma comment(lib, "v8_monolith.lib")
#pragma comment(lib, "winmm.lib")
#pragma comment(lib, "dbghelp.lib")
#pragma comment(lib, "advapi32.lib")
// the Rust standard library in v8_monolith.lib (Temporal; tools/v8/finish-lib.ps1)
#pragma comment(lib, "ntdll.lib")
#pragma comment(lib, "userenv.lib")
#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "synchronization.lib")

// the exe or dll this code is linked into
extern "C" IMAGE_DOS_HEADER __ImageBase;

// V8 has no ICU: regex \p{...} comes from YurbaHTML via a patch to regexp-parser.cc
#include <yurba/html/unicode.h>
extern "C" void v8_yb_set_unicode_property(int (*fn)(const char* name, const char* value,
                                                     void (*add)(void* opaque, uint32_t from, uint32_t to), void* opaque));
// and Temporal's system time zone from the embedder, via a patch to js-temporal-objects.cc
extern "C" void v8_yb_set_time_zone(int (*fn)(v8::Isolate* isolate, char* out, int capacity));

namespace
{
	int unicode_property(const char* name, const char* value, void (*add)(void* opaque, uint32_t from, uint32_t to), void* opaque)
	{
		return yurba::html::unicode::property(name, value, add, opaque);
	}
} // namespace

namespace yurba::html::js
{
	namespace jsb
	{
		namespace
		{
			void wake_isolate(v8::Isolate* iso);
			void note_delayed_task(v8::Isolate* iso, double seconds);

			// wakes the page's event loop, or an idle page would never run new tasks
			class waking_runner : public v8::TaskRunner
			{
					std::shared_ptr<v8::TaskRunner> m_inner;
					v8::Isolate* m_iso;

				public:
					waking_runner(std::shared_ptr<v8::TaskRunner> inner, v8::Isolate* iso) : m_inner(std::move(inner)), m_iso(iso) {}

					bool IdleTasksEnabled() override { return m_inner->IdleTasksEnabled(); }

					bool NonNestableTasksEnabled() const override { return m_inner->NonNestableTasksEnabled(); }

					bool NonNestableDelayedTasksEnabled() const override { return m_inner->NonNestableDelayedTasksEnabled(); }

				protected:
					void PostTaskImpl(std::unique_ptr<v8::Task> task, const v8::SourceLocation& location) override
					{
						m_inner->PostTask(std::move(task), location);
						wake_isolate(m_iso);
					}

					void PostNonNestableTaskImpl(std::unique_ptr<v8::Task> task, const v8::SourceLocation& location) override
					{
						m_inner->PostNonNestableTask(std::move(task), location);
						wake_isolate(m_iso);
					}

					void PostDelayedTaskImpl(std::unique_ptr<v8::Task> task, double delay, const v8::SourceLocation& location) override
					{
						m_inner->PostDelayedTask(std::move(task), delay, location);
						note_delayed_task(m_iso, delay);
					}

					void PostNonNestableDelayedTaskImpl(std::unique_ptr<v8::Task> task, double delay,
					                                    const v8::SourceLocation& location) override
					{
						m_inner->PostNonNestableDelayedTask(std::move(task), delay, location);
						note_delayed_task(m_iso, delay);
					}

					void PostIdleTaskImpl(std::unique_ptr<v8::IdleTask> task, const v8::SourceLocation& location) override
					{
						m_inner->PostIdleTask(std::move(task), location);
					}
			};

			std::atomic<void (*)()> g_worker_task_hook{nullptr};

			void worker_task_done()
			{
				auto hook = g_worker_task_hook.load(std::memory_order_relaxed);
				if(!hook) return;

				thread_local ULONGLONG last = 0;
				ULONGLONG now = GetTickCount64();
				if(now - last < 250) return;

				last = now;
				hook();
			}

			class hooked_task final : public v8::Task
			{
					std::unique_ptr<v8::Task> m_inner;

				public:
					explicit hooked_task(std::unique_ptr<v8::Task> inner) : m_inner(std::move(inner)) {}

					void Run() override
					{
						m_inner->Run();
						m_inner.reset();
						worker_task_done();
					}
			};

			class hooked_job final : public v8::JobTask
			{
					std::unique_ptr<v8::JobTask> m_inner;

				public:
					explicit hooked_job(std::unique_ptr<v8::JobTask> inner) : m_inner(std::move(inner)) {}

					void Run(v8::JobDelegate* delegate) override
					{
						m_inner->Run(delegate);
						// the joining thread is the isolate's own, which collects as it allocates
						if(!delegate->IsJoiningThread()) worker_task_done();
					}

					size_t GetMaxConcurrency(size_t worker_count) const override { return m_inner->GetMaxConcurrency(worker_count); }
			};

			class waking_platform : public v8::Platform
			{
					std::unique_ptr<v8::Platform> m_inner;
					std::mutex m_lock;
					std::map<std::pair<v8::Isolate*, int>, std::shared_ptr<waking_runner>> m_runners;

				public:
					explicit waking_platform(std::unique_ptr<v8::Platform> inner) : m_inner(std::move(inner)) {}

					v8::Platform* inner() const { return m_inner.get(); }

					void forget(v8::Isolate* iso)
					{
						std::lock_guard<std::mutex> g(m_lock);
						for(auto it = m_runners.begin(); it != m_runners.end();)
						{
							if(it->first.first == iso)
								it = m_runners.erase(it);
							else
								++it;
						}
					}

					v8::PageAllocator* GetPageAllocator() override { return m_inner->GetPageAllocator(); }

					v8::ThreadIsolatedAllocator* GetThreadIsolatedAllocator() override { return m_inner->GetThreadIsolatedAllocator(); }

					size_t GetZeroSegmentSize() override { return m_inner->GetZeroSegmentSize(); }

					void OnCriticalMemoryPressure() override { m_inner->OnCriticalMemoryPressure(); }

					int NumberOfWorkerThreads() override { return m_inner->NumberOfWorkerThreads(); }

					std::shared_ptr<v8::TaskRunner> GetForegroundTaskRunner(v8::Isolate* iso, v8::TaskPriority priority) override
					{
						std::lock_guard<std::mutex> g(m_lock);
						auto& r = m_runners[{iso, (int) priority}];
						if(!r) r = std::make_shared<waking_runner>(m_inner->GetForegroundTaskRunner(iso, priority), iso);

						return r;
					}

					bool IdleTasksEnabled(v8::Isolate* iso) override { return m_inner->IdleTasksEnabled(iso); }

					std::unique_ptr<v8::ScopedBoostablePriority> CreateBoostablePriorityScope() override
					{
						return m_inner->CreateBoostablePriorityScope();
					}

					std::unique_ptr<v8::ScopedBlockingCall> CreateBlockingScope(v8::BlockingType type) override
					{
						return m_inner->CreateBlockingScope(type);
					}

					double MonotonicallyIncreasingTime() override { return m_inner->MonotonicallyIncreasingTime(); }

					int64_t CurrentClockTimeMilliseconds() override { return m_inner->CurrentClockTimeMilliseconds(); }

					double CurrentClockTimeMillis() override { return m_inner->CurrentClockTimeMillis(); }

					double CurrentClockTimeMillisecondsHighResolution() override
					{
						return m_inner->CurrentClockTimeMillisecondsHighResolution();
					}

					StackTracePrinter GetStackTracePrinter() override { return m_inner->GetStackTracePrinter(); }

					v8::TracingController* GetTracingController() override { return m_inner->GetTracingController(); }

				protected:
					std::unique_ptr<v8::JobHandle> CreateJobImpl(v8::TaskPriority priority, std::unique_ptr<v8::JobTask> job,
					                                             const v8::SourceLocation& location) override
					{
						return m_inner->CreateJob(priority, std::make_unique<hooked_job>(std::move(job)), location);
					}

					void PostTaskOnWorkerThreadImpl(v8::TaskPriority priority, std::unique_ptr<v8::Task> task,
					                                const v8::SourceLocation& location) override
					{
						m_inner->PostTaskOnWorkerThread(priority, std::make_unique<hooked_task>(std::move(task)), location);
					}

					void PostDelayedTaskOnWorkerThreadImpl(v8::TaskPriority priority, std::unique_ptr<v8::Task> task, double delay,
					                                       const v8::SourceLocation& location) override
					{
						m_inner->PostDelayedTaskOnWorkerThread(priority, std::make_unique<hooked_task>(std::move(task)), delay, location);
					}
			};

			std::once_flag g_init_once;
			std::unique_ptr<waking_platform> g_platform;
			std::atomic<bool> g_jit_wanted{true};
			std::atomic<bool> g_jit_active{false};
			std::atomic<bool> g_initialized{false};

			void init_v8()
			{
				std::call_once(g_init_once,
				               []
				               {
#if defined(YURBA_HTML_JS_V8_LITE)
								   g_jit_active = false;
#else
                    // before the first isolate, when the flags freeze
                    if(!g_jit_wanted) v8::V8::SetFlagsFromString("--jitless");
                    g_jit_active = g_jit_wanted.load();
#endif
								   char flags[512] = {};
								   if(GetEnvironmentVariableA("YURBA_HTML_JS_V8_FLAGS", flags, sizeof(flags)) && flags[0])
									   v8::V8::SetFlagsFromString(flags);

								   g_initialized = true;
								   v8_yb_set_unicode_property(unicode_property);

								   g_platform = std::make_unique<waking_platform>(v8::platform::NewDefaultPlatform());
								   v8::V8::InitializePlatform(g_platform.get());
								   v8::V8::Initialize();
							   });
			}

			// ids are even so they pass as aligned pointers
			constexpr int k_context_id_slot = 2;
			// what a context let go keeps alive (runtime::let_go)
			constexpr int k_context_kept_slot = 3;

			v8::Local<v8::String> v8str(v8::Isolate* iso, const std::string& s)
			{
				return v8::String::NewFromUtf8(iso, s.data(), v8::NewStringType::kNormal, (int) s.size()).FromMaybe(v8::String::Empty(iso));
			}

			// the embedded script (run_plain), never freed; the snapshot refers to it by its place in g_snap_refs
			class embedded_source : public v8::String::ExternalOneByteStringResource
			{
				public:
					explicit embedded_source(std::string_view text) : m_text(text) {}

					const char* data() const override { return m_text.data(); }

					size_t length() const override { return m_text.size(); }

					size_t EstimateMemoryUsage() const override { return 0; }

				protected:
					void Dispose() override {}

				private:
					std::string_view m_text;
			};

			embedded_source* embedded(std::string_view text)
			{
				static embedded_source* const source = new embedded_source(text);
				return source;
			}

			v8::Local<v8::String> embedded_str(v8::Isolate* iso, std::string_view text)
			{
				return v8::String::NewExternalOneByte(iso, embedded(text)).FromMaybe(v8::String::Empty(iso));
			}

			std::string utf8(v8::Isolate* iso, v8::Local<v8::Value> v)
			{
				if(v.IsEmpty() || !v->IsString()) return {};

				auto s = v.As<v8::String>();
				size_t n = s->Utf8Length(iso);

				std::string ret(n, '\0');
				if(n) s->WriteUtf8(iso, ret.data(), n, v8::String::WriteFlags::kReplaceInvalidUtf8);

				return ret;
			}

			void* opaque_of(v8::Isolate* iso, v8::Local<v8::Context> c)
			{
				if(c.IsEmpty()) return nullptr;
				return c->GetAlignedPointerFromEmbedderData(iso, k_context_opaque_slot, k_context_opaque_tag);
			}

			uintptr_t context_id(v8::Isolate* iso, v8::Local<v8::Context> c)
			{
				return reinterpret_cast<uintptr_t>(c->GetAlignedPointerFromEmbedderData(iso, k_context_id_slot, k_context_opaque_tag));
			}

			std::mutex g_builtin_lock;
			std::string g_builtin_cache;
		} // namespace

		// committed memory in 4 GB reservations: V8's pointer compression cage
		static size_t cage_committed()
		{
			MEMORY_BASIC_INFORMATION mbi;
			char* addr = nullptr;
			char* base = nullptr;
			size_t reserved = 0;
			size_t committed = 0;
			size_t total = 0;

			auto flush = [&]
			{
				if(reserved >= (4ull << 30) && reserved < (8ull << 30)) total += committed;
			};

			while(VirtualQuery(addr, &mbi, sizeof mbi) == sizeof mbi)
			{
				if(mbi.State != MEM_FREE)
				{
					if((char*) mbi.AllocationBase != base)
					{
						flush();
						base = (char*) mbi.AllocationBase;
						reserved = 0;
						committed = 0;
					}

					reserved += mbi.RegionSize;
					if(mbi.State == MEM_COMMIT) committed += mbi.RegionSize;
				}

				addr = (char*) mbi.BaseAddress + mbi.RegionSize;
			}

			flush();
			return total;
		}

		static std::atomic<int> g_live_runtimes{0};

		// Idle pages give memory back. V8 resizes the young generation only during a GC, so a page that went quiet after
		// loading kept the 16-26 MB it grew to. Like Chrome's memory reducer, reduce_idle_memory periodically asks
		// isolates that stopped scavenging for an incremental memory-reducing GC; busy pages are left to V8.
		struct idle_gc
		{
				v8::Isolate* iso = nullptr;
				std::chrono::steady_clock::time_point created = std::chrono::steady_clock::now();
				std::chrono::steady_clock::time_point last_reduce;
				bool reduced = false;
				std::atomic<uint32_t> scavenges{0};
				uint32_t scavenges_seen = 0;         // count at the last reduce_idle_memory
				uint32_t scavenges_reduce = 0;       // count at the last reduce
				std::atomic<bool> background{false}; // hidden tab: reduce even while busy
		};

		static std::mutex g_idle_lock;
		static std::vector<idle_gc*> g_idle;

		// Off-thread compile of classic scripts while they download. The script thread starts a V8 streaming task per
		// parser script (stream_script), the network thread feeds the body (script_data, script_done), a worker runs
		// the task, and run_script only finishes the compile. A script with a code cache gets a consume entry instead:
		// once its body has arrived the worker loads the cache and deserializes it.
		namespace
		{
			// a script body as it downloads; the network thread appends to it
			struct growing_body
			{
					std::mutex lock;
					std::condition_variable cv;
					std::string data;
					bool finished = false;
					bool failed = false;
					ULONGLONG time = GetTickCount64();
			};

			struct body_stream : v8::ScriptCompiler::ExternalSourceStream
			{
					std::shared_ptr<growing_body> body;
					std::atomic<bool>* cancel = nullptr;
					size_t pos = 0;

					// V8 can't join a UTF-8 character split across chunks, so chunks end on character boundaries
					static size_t whole_chars(const std::string& s, size_t from, size_t end)
					{
						for(size_t i = end; i > from && end - i < 4;)
						{
							unsigned char c = (unsigned char) s[--i];
							if((c & 0xC0) == 0x80) continue;

							size_t len = c < 0x80 ? 1 : (c & 0xE0) == 0xC0 ? 2 : (c & 0xF0) == 0xE0 ? 3 : (c & 0xF8) == 0xF0 ? 4 : 1;
							return i + len <= end ? end : i;
						}

						return end;
					}

					size_t GetMoreData(const uint8_t** src) override
					{
						*src = nullptr;
						if(!body) return 0;

						std::unique_lock<std::mutex> g(body->lock);

						for(;;)
						{
							body->cv.wait(g, [&] { return cancel->load() || body->finished || body->data.size() > pos; });
							if(cancel->load() || body->failed) return 0;

							size_t end = body->finished ? body->data.size() : whole_chars(body->data, pos, body->data.size());

							if(end > pos)
							{
								size_t n = end - pos;
								auto buf = new uint8_t[n];
								memcpy(buf, body->data.data() + pos, n);
								pos += n;
								*src = buf;
								return n;
							}

							if(body->finished) return 0;

							// partial character: wait for the rest
							body->cv.wait(g, [&] { return cancel->load() || body->finished || body->data.size() > end + 3; });
						}
					}
			};

			struct stream_entry
			{
					enum : int
					{
						waiting,
						queued,
						running,
						done,
						cancelled
					};

					std::string url;
					std::unique_ptr<v8::ScriptCompiler::StreamedSource> source;
					std::unique_ptr<v8::ScriptCompiler::ScriptStreamingTask> task;
					body_stream* stream = nullptr; // owned by source
					std::shared_ptr<growing_body> body;
					std::atomic<bool> cancel{false};
					// consume entry: the isolate, then what the worker made (the cache's key, its bytes, the deserialize task)
					v8::Isolate* consume_iso = nullptr;
					std::string key;
					std::string bytes;
					std::unique_ptr<v8::ScriptCompiler::ConsumeCodeCacheTask> consume;
					// guards body and state
					std::mutex lock;
					std::condition_variable cv;
					int state = waiting;
			};

			std::mutex g_stream_lock;
			std::condition_variable g_stream_cv;
			std::deque<std::shared_ptr<stream_entry>> g_stream_queue;
			int g_stream_workers = 0;
			std::unordered_map<std::string, std::shared_ptr<growing_body>> g_bodies;
			std::unordered_multimap<std::string, std::weak_ptr<stream_entry>> g_stream_waiters;

			bool streaming_enabled()
			{
				static const bool on = []
				{
					char v[8] = {};
					return !GetEnvironmentVariableA("YURBA_HTML_JS_NO_STREAMING", v, sizeof(v));
				}();
				return on;
			}

			// worker: a cached script's bytecode, deserialized once its body has arrived
			void consume_cached(stream_entry& e)
			{
				const std::shared_ptr<growing_body>& body = e.body;
				{
					std::unique_lock<std::mutex> g(body->lock);
					body->cv.wait(g, [&] { return e.cancel.load() || body->finished; });
					if(e.cancel.load() || body->failed) return;
				}

				// a finished body doesn't change
				const std::string& code = body->data;
				if(code.size() < code_cache::min_source_size || !code_cache::enabled()) return;

				std::string key = code_cache::key("v8script", e.url, code);
				if(!code_cache::load(key, e.bytes)) return;

				// the bytes stay in the entry until run_script has compiled
				std::unique_ptr<v8::ScriptCompiler::ConsumeCodeCacheTask> task(v8::ScriptCompiler::StartConsumingCodeCacheOnBackground(
					e.consume_iso,
					std::make_unique<v8::ScriptCompiler::CachedData>(reinterpret_cast<const uint8_t*>(e.bytes.data()), (int) e.bytes.size(),
				                                                     v8::ScriptCompiler::CachedData::BufferNotOwned)));

				if(!task) return;

				task->Run();
				e.key = std::move(key);
				e.consume = std::move(task);
			}

			void stream_worker()
			{
				// below the network and script threads: at normal priority the parsers slowed the very downloads they parse
				SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);

				for(;;)
				{
					std::shared_ptr<stream_entry> e;
					{
						std::unique_lock<std::mutex> g(g_stream_lock);

						// idle for 5 s: the pages emptied by then (the main thread frees what was parsed here) would
						// stay committed while this thread waits
						if(!g_stream_cv.wait_for(g, std::chrono::seconds(5), [] { return !g_stream_queue.empty(); }))
						{
							g.unlock();
							if(auto hook = g_worker_task_hook.load(std::memory_order_relaxed)) hook();
							g.lock();
						}

						g_stream_cv.wait(g, [] { return !g_stream_queue.empty(); });
						e = std::move(g_stream_queue.front());
						g_stream_queue.pop_front();
					}

					{
						std::lock_guard<std::mutex> g(e->lock);
						if(e->state != stream_entry::queued) continue;
						e->state = stream_entry::running;
					}

					if(e->consume_iso)
						consume_cached(*e);
					else
						e->task->Run();

					{
						std::lock_guard<std::mutex> g(e->lock);
						e->state = stream_entry::done;
					}

					e->cv.notify_all();
				}
			}

			// g_stream_lock held. One worker per streaming script, up to half the cores (they mostly wait for the network).
			void enqueue_stream(std::shared_ptr<stream_entry> e)
			{
				const int most = std::clamp((int) std::thread::hardware_concurrency() / 2, 2, 6);

				if(g_stream_workers < most)
				{
					g_stream_workers++;
					std::thread(stream_worker).detach();
				}

				g_stream_queue.push_back(std::move(e));
				g_stream_cv.notify_one();
			}

			// g_stream_lock held
			void give_body(const std::shared_ptr<stream_entry>& e, const std::shared_ptr<growing_body>& body)
			{
				std::lock_guard<std::mutex> g(e->lock);
				if(e->state != stream_entry::waiting) return;

				e->body = body;
				if(e->stream) e->stream->body = body;
				e->state = stream_entry::queued;
				enqueue_stream(e);
			}

			// g_stream_lock held: drops finished bodies after 5 s, or all finished ones past 64 MB
			void prune_bodies()
			{
				const ULONGLONG now = GetTickCount64();
				size_t total = 0;

				for(auto it = g_bodies.begin(); it != g_bodies.end();)
				{
					const auto body = it->second; // the lock is in it, so it outlives the guard
					std::lock_guard<std::mutex> g(body->lock);
					if(it->second->finished && now - it->second->time > 5000)
						it = g_bodies.erase(it);
					else
					{
						total += it->second->data.size();
						++it;
					}
				}

				if(total > (64u << 20))
				{
					for(auto it = g_bodies.begin(); it != g_bodies.end();)
					{
						const auto body = it->second; // the lock is in it, so it outlives the guard
						std::lock_guard<std::mutex> g(body->lock);
						if(it->second->finished)
							it = g_bodies.erase(it);
						else
							++it;
					}
				}

				for(auto it = g_stream_waiters.begin(); it != g_stream_waiters.end();)
				{
					if(it->second.expired())
						it = g_stream_waiters.erase(it);
					else
						++it;
				}
			}

			// script thread; afterwards no worker touches the entry
			void stop_stream(stream_entry& e)
			{
				std::unique_lock<std::mutex> g(e.lock);
				if(e.state == stream_entry::waiting || e.state == stream_entry::queued) e.state = stream_entry::cancelled;

				if(e.state == stream_entry::running)
				{
					e.cancel = true;
					if(auto body = e.body)
					{
						// the worker may wait for more data under the body's lock
						g.unlock();
						{
							std::lock_guard<std::mutex> bg(body->lock);
						}
						body->cv.notify_all();
						g.lock();
					}
				}

				e.cv.wait(g, [&] { return e.state == stream_entry::done || e.state == stream_entry::cancelled; });
			}

			// script thread, inside the isolate
			void free_stream(stream_entry& e)
			{
				stop_stream(e);

				e.task.reset();
				e.source.reset();
				e.stream = nullptr;
				e.consume.reset();
				e.bytes.clear();
				e.bytes.shrink_to_fit();
			}
		} // namespace

		void script_data(const std::string& url, const char* data, size_t len)
		{
			if(!streaming_enabled() || !len) return;

			std::shared_ptr<growing_body> body;
			{
				std::lock_guard<std::mutex> g(g_stream_lock);
				auto it = g_bodies.find(url);
				bool fresh = it == g_bodies.end();
				if(!fresh)
				{
					// data for a finished body is another download (a reload): it gets a new body
					body = it->second;
					std::lock_guard<std::mutex> bg(body->lock);
					fresh = body->finished;
				}

				if(fresh)
				{
					prune_bodies();
					body = std::make_shared<growing_body>();
					g_bodies[url] = body;

					auto range = g_stream_waiters.equal_range(url);
					for(auto w = range.first; w != range.second; ++w)
					{
						if(auto e = w->second.lock()) give_body(e, body);
					}

					g_stream_waiters.erase(url);
				}
			}

			{
				std::lock_guard<std::mutex> g(body->lock);
				if(body->finished) return;

				body->data.append(data, len);
			}

			body->cv.notify_all();
		}

		void trim_script_bodies()
		{
			std::lock_guard<std::mutex> g(g_stream_lock);
			prune_bodies();
		}

		void thread_idle()
		{
			auto hook = g_worker_task_hook.load(std::memory_order_relaxed);
			if(!hook) return;

			thread_local ULONGLONG last = 0;
			ULONGLONG now = GetTickCount64();
			if(now - last < 2000) return;

			last = now;
			hook();
		}

		void reduce_idle_memory()
		{
			static const bool off = getenv("YURBA_HTML_JS_NO_IDLE_GC") != nullptr;
			if(off) return;

			using namespace std::chrono;
			const auto now = steady_clock::now();

			std::lock_guard<std::mutex> g(g_idle_lock);

			for(idle_gc* s : g_idle)
			{
				const uint32_t count = s->scavenges.load(std::memory_order_relaxed);
				const bool quiet = count == s->scavenges_seen;
				s->scavenges_seen = count;

				// loaded, quiet since the last check (or hidden), and grown since the last reduce
				if((!quiet && !s->background) || now - s->created < seconds(10)) continue;
				if(s->reduced && (count == s->scavenges_reduce || now - s->last_reduce < seconds(30))) continue;

				s->reduced = true;
				s->last_reduce = now;
				s->scavenges_reduce = count;

				// safe from any thread: V8 interrupts the isolate or posts a task to it
				s->iso->MemoryPressureNotification(v8::MemoryPressureLevel::kModerate);
			}
		}

		void script_done(const std::string& url, bool ok)
		{
			std::shared_ptr<growing_body> body;
			{
				std::lock_guard<std::mutex> g(g_stream_lock);
				auto it = g_bodies.find(url);
				if(it == g_bodies.end()) return;

				body = it->second;
			}

			{
				std::lock_guard<std::mutex> g(body->lock);
				body->finished = true;
				body->failed = !ok;
				body->time = GetTickCount64();
			}

			body->cv.notify_all();
		}

		struct runtime::impl
		{
				runtime_hooks hooks;
				void* opaque = nullptr;
				std::unique_ptr<v8::ArrayBuffer::Allocator> allocator;
				v8::Isolate* iso = nullptr;
				uintptr_t next_context_id = 2;
				v8::Global<v8::Value> token;
				// frames rebind dom.js without deserializing the code cache
				v8::Global<v8::UnboundScript> builtin;
				std::string builtin_name;
				bool from_snapshot = false;
				int snapshot_context = 0;
				// prewarm_context()'s contexts, taken by the next new_context calls
				std::vector<v8::Global<v8::Context>> spares;
				size_t dropped_spares = 0;
				// contexts deserialized from the snapshot and the largest heap one took (a GC while it deserializes
				// makes a reading smaller; deserializing makes no garbage)
				size_t snapshot_contexts = 0;
				double context_bytes = 0;
				// stream_script tasks by URL until run_script takes them
				std::unordered_map<std::string, std::shared_ptr<stream_entry>> streams;
				std::unique_ptr<idle_gc> idle;
				// YURBA_HTML_JS_CPUPROF=<file>; YURBA_HTML_JS_CPUPROF_UNDER=<function name>: only the samples with that function on the stack
				v8::CpuProfiler* profiler = nullptr;
				std::chrono::steady_clock::time_point profiler_start;
				bool profiler_skipped = false;

				// YURBA_HTML_JS_CPUPROF_SCRIPT=<text>: profiles only while a script whose URL has that text runs
				static const char* profiled_script()
				{
					static const char* only = getenv("YURBA_HTML_JS_CPUPROF") ? getenv("YURBA_HTML_JS_CPUPROF_SCRIPT") : nullptr;
					return only && *only ? only : nullptr;
				}

				void start_profiler()
				{
					v8::HandleScope hs(iso);
					profiler = v8::CpuProfiler::New(iso);
					profiler->SetSamplingInterval(200);
					profiler->StartProfiling(v8::String::NewFromUtf8Literal(iso, "yh"), v8::kLeafNodeLineNumbers);
					profiler_start = std::chrono::steady_clock::now();
				}

				void write_profile()
				{
					const char* path = getenv("YURBA_HTML_JS_CPUPROF");
					v8::HandleScope hs(iso);
					v8::CpuProfile* prof = profiler->StopProfiling(v8::String::NewFromUtf8Literal(iso, "yh"));

					if(prof && path)
					{
						struct agg
						{
								uint64_t self = 0;
								uint64_t total = 0;
						};

						std::map<std::string, agg> funcs;
						uint64_t all = 0;

						// A recursive function counts once in a stack's total.
						std::vector<std::string> stack;
						const char* under = getenv("YURBA_HTML_JS_CPUPROF_UNDER");
						int inside = 0;

						std::function<uint64_t(const v8::CpuProfileNode*)> walk = [&](const v8::CpuProfileNode* n) -> uint64_t
						{
							const bool mark = under && !strcmp(n->GetFunctionNameStr(), under);
							inside += mark;

							std::string url = n->GetScriptResourceNameStr();
							size_t q = url.find('?');
							if(q != std::string::npos) url.resize(q);
							if(url.size() > 60) url = "..." + url.substr(url.size() - 57);

							std::string key = std::string(*n->GetFunctionNameStr() ? n->GetFunctionNameStr() : "(anonymous)") +
							                  (url.empty() ? std::string() : " " + url + ":" + std::to_string(n->GetLineNumber()));

							const uint64_t hits = !under || inside ? n->GetHitCount() : 0;
							uint64_t sub = hits;
							bool top = !std::ranges::contains(stack, key);

							stack.push_back(key);
							for(int i = 0; i < n->GetChildrenCount(); i++)
								sub += walk(n->GetChild(i));
							stack.pop_back();
							inside -= mark;

							if(!sub) return 0;

							auto& a = funcs[key];
							a.self += hits;
							if(top) a.total += sub;
							all += hits;
							return sub;
						};

						walk(prof->GetTopDownRoot());
						std::vector<std::pair<std::string, agg>> list(funcs.begin(), funcs.end());

						// YURBA_HTML_JS_CPUPROF_TOP=<n>: how many functions each list has (60)
						const char* top_env = getenv("YURBA_HTML_JS_CPUPROF_TOP");
						const size_t top = top_env && atoi(top_env) > 0 ? (size_t) atoi(top_env) : 60;

						if(FILE* f = fopen(path, "a"))
						{
							fprintf(f, "== V8 CPU profile: %llu samples (200 us)\n-- self\n", (unsigned long long) all);

							std::sort(list.begin(), list.end(), [](const auto& a, const auto& b) { return a.second.self > b.second.self; });
							for(size_t i = 0; i < list.size() && i < top; i++)
								fprintf(f, "%6.1f%% %7.1f ms  %s\n", all ? 100.0 * list[i].second.self / all : 0.0,
								        list[i].second.self * 0.2, list[i].first.c_str());

							fprintf(f, "-- total\n");
							std::sort(list.begin(), list.end(),
							          [](const auto& a, const auto& b) { return a.second.total > b.second.total; });
							for(size_t i = 0; i < list.size() && i < top; i++)
								fprintf(f, "%6.1f%% %7.1f ms  %s\n", all ? 100.0 * list[i].second.total / all : 0.0,
								        list[i].second.total * 0.2, list[i].first.c_str());
							fclose(f);
						}
					}

					if(prof) prof->Delete();
					profiler->Dispose();
					profiler = nullptr;
				}

				std::map<std::pair<uintptr_t, std::string>, v8::Global<v8::Module>> modules;
				std::unordered_multimap<int, std::pair<v8::Global<v8::Module>, std::string>> module_urls;

				std::thread watchdog;
				// when V8's delayed tasks are due
				std::mutex pump_lock;
				std::vector<std::chrono::steady_clock::time_point> pump_due;
				bool pump_left = false; // the last pump() ran out of time

				std::mutex wd_lock;
				std::condition_variable wd_cv;
				bool wd_task = false;
				bool wd_quit = false;
				uint64_t wd_serial = 0;
				// V8 queues every interrupt request; without this they pile up while the thread waits in C++
				std::atomic<bool> wd_pending{false};

				static impl* of(v8::Isolate* iso) { return static_cast<impl*>(iso->GetData(0)); }

				std::string url_of(v8::Local<v8::Module> mod)
				{
					auto range = module_urls.equal_range(mod->GetIdentityHash());
					for(auto it = range.first; it != range.second; ++it)
					{
						if(it->second.first.Get(iso) == mod) return it->second.second;
					}

					return {};
				}

				// modules compiled without a usable code cache: the cache is made after evaluation so it includes functions
				// compiled during it (the unbound script must be taken before)
				std::vector<std::pair<std::string, v8::Global<v8::UnboundModuleScript>>> module_caches;

				void store_module_caches()
				{
					for(auto& [key, script] : module_caches)
					{
						v8::HandleScope hs(iso);
						std::unique_ptr<v8::ScriptCompiler::CachedData> out(v8::ScriptCompiler::CreateCodeCache(script.Get(iso)));

						if(out && out->length > 0)
							code_cache::store(key, std::string(reinterpret_cast<const char*>(out->data), out->length));
					}

					module_caches.clear();
				}

				v8::MaybeLocal<v8::Module> compile_module(v8::Local<v8::Context> c, const std::string& url, const std::string& source)
				{
					v8::ScriptOrigin origin(v8str(iso, url), 0, 0, false, -1, v8::Local<v8::Value>(), false, false, true);

					std::string key;
					std::string cached;
					v8::ScriptCompiler::CachedData* data = nullptr;

					if(source.size() >= code_cache::min_source_size && code_cache::enabled())
					{
						key = code_cache::key("v8module", url, source);
						if(code_cache::load(key, cached))
							data = new v8::ScriptCompiler::CachedData(reinterpret_cast<const uint8_t*>(cached.data()), (int) cached.size(),
							                                          v8::ScriptCompiler::CachedData::BufferNotOwned);
					}

					auto t0 = std::chrono::steady_clock::now();
					v8::ScriptCompiler::Source src(v8str(iso, source), origin, data);
					v8::Local<v8::Module> mod;
					if(!v8::ScriptCompiler::CompileModule(
							iso, &src, data ? v8::ScriptCompiler::kConsumeCodeCache : v8::ScriptCompiler::kNoCompileOptions)
					        .ToLocal(&mod))
						return {};

					code_cache::t_timing.module_compile_ms +=
						std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
					code_cache::t_timing.modules++;

					bool rejected = !data || src.GetCachedData()->rejected;
					if(!key.empty() && rejected && code_cache::seen(key))
						module_caches.emplace_back(std::move(key), v8::Global<v8::UnboundModuleScript>(iso, mod->GetUnboundModuleScript()));

					uintptr_t id = context_id(iso, c);
					// instantiation requests imports one by one, so start all their downloads here
					if(hooks.module_prefetch && hooks.module_resolve)
					{
						void* op = opaque_of(iso, c);
						v8::Local<v8::FixedArray> requests = mod->GetModuleRequests();

						for(int i = 0; i < requests->Length(); i++)
						{
							v8::Local<v8::ModuleRequest> request = requests->Get(i).As<v8::ModuleRequest>();
							std::string dep = hooks.module_resolve(op, url, utf8(iso, request->GetSpecifier()));

							if(!dep.empty() && !modules.contains({id, dep})) hooks.module_prefetch(op, dep);
						}
					}

					modules[{id, url}].Reset(iso, mod);
					module_urls.emplace(mod->GetIdentityHash(), std::make_pair(v8::Global<v8::Module>(iso, mod), url));
					return mod;
				}

				v8::MaybeLocal<v8::Module> load_module(v8::Local<v8::Context> c, const std::string& url)
				{
					auto it = modules.find({context_id(iso, c), url});
					if(it != modules.end()) return it->second.Get(iso);

					std::string source;
					if(!hooks.module_source || !hooks.module_source(opaque_of(iso, c), context(iso, c), url, source)) return {};

					return compile_module(c, url, source);
				}

				// Loads what the given modules import, level by level, before they are linked. Linking asks for the
				// imports depth first, each a blocking wait for its download, so the imports of the second import would
				// begin only after the whole subtree of the first. Here a whole level is compiled, and so the next one is
				// downloading, before its first module is waited for: the wait is one download per level.
				void preload_imports(v8::Local<v8::Context> c, std::vector<std::string> urls)
				{
					if(!hooks.module_resolve) return;

					void* op = opaque_of(iso, c);
					std::set<std::string> seen(urls.begin(), urls.end());

					for(size_t i = 0; i < urls.size() && i < 4096; i++)
					{
						v8::HandleScope hs(iso);
						v8::TryCatch tc(iso);
						v8::Local<v8::Module> mod;
						const std::string url = urls[i];

						if(!load_module(c, url).ToLocal(&mod))
						{
							// linking asks for it again and reports the failure
							if(tc.HasTerminated()) return;
							continue;
						}

						if(mod->GetStatus() != v8::Module::kUninstantiated) continue;

						v8::Local<v8::FixedArray> requests = mod->GetModuleRequests();
						for(int k = 0; k < requests->Length(); k++)
						{
							v8::Local<v8::ModuleRequest> request = requests->Get(k).As<v8::ModuleRequest>();
							std::string dep = hooks.module_resolve(op, url, utf8(iso, request->GetSpecifier()));
							if(!dep.empty() && seen.insert(dep).second) urls.push_back(dep);
						}
					}
				}

				static v8::MaybeLocal<v8::Module> resolve(v8::Local<v8::Context> c, v8::Local<v8::String> specifier,
				                                          v8::Local<v8::FixedArray>, v8::Local<v8::Module> referrer)
				{
					v8::Isolate* iso = v8::Isolate::GetCurrent();
					impl* m = of(iso);
					std::string url = m->hooks.module_resolve(opaque_of(iso, c), m->url_of(referrer), utf8(iso, specifier));
					return m->load_module(c, url);
				}

				static void namespace_of(const v8::FunctionCallbackInfo<v8::Value>& info)
				{
					info.GetReturnValue().Set(info.DataV2().As<v8::Value>());
				}

				// import() answers with a promise and loads later, in a microtask, as the standard has it. The download
				// starts in the call: a page that asks for several modules at once has them all downloading before the
				// first is waited for (github.com's search box imports 14 chunks on the first click).
				struct pending_import
				{
						v8::Global<v8::Promise::Resolver> resolver;
						v8::Global<v8::Context> context;
						std::string url;
				};

				std::map<uint32_t, pending_import> pending_imports;
				uint32_t next_import = 0;

				void finish_import(v8::Local<v8::Context> c, const std::string& url, v8::Local<v8::Promise::Resolver> resolver)
				{
					v8::TryCatch tc(iso);
					v8::Local<v8::Module> mod;
					v8::Local<v8::Value> done;

					bool ok = load_module(c, url).ToLocal(&mod) && mod->InstantiateModule(c, resolve).FromMaybe(false) &&
					          mod->Evaluate(c).ToLocal(&done);

					store_module_caches();

					if(ok)
					{
						v8::Local<v8::Function> fn;
						if(done->IsPromise() && v8::Function::New(c, namespace_of, mod->GetModuleNamespace()).ToLocal(&fn))
						{
							// a promise as the value: the import's promise follows it
							v8::Local<v8::Promise> next;
							if(done.As<v8::Promise>()->Then(c, fn).ToLocal(&next))
							{
								(void) resolver->Resolve(c, next);
								return;
							}
						}

						(void) resolver->Resolve(c, mod->GetModuleNamespace());
					}
					else if(tc.HasCaught())
					{
						if(!tc.HasTerminated()) (void) resolver->Reject(c, tc.Exception());
					}
					else
					{
						(void) resolver->Reject(
							c, v8::Exception::TypeError(v8str(iso, "Failed to fetch dynamically imported module: " + url)));
					}
				}

				static void run_import(const v8::FunctionCallbackInfo<v8::Value>& info)
				{
					v8::Isolate* iso = info.GetIsolate();
					impl* m = of(iso);
					v8::HandleScope hs(iso);

					v8::Local<v8::Value> key = info.DataV2().As<v8::Value>();
					if(!key->IsUint32()) return;

					auto it = m->pending_imports.find(key.As<v8::Uint32>()->Value());
					if(it == m->pending_imports.end()) return;

					pending_import p = std::move(it->second);
					m->pending_imports.erase(it);

					v8::Local<v8::Context> c = p.context.Get(iso);
					v8::Context::Scope scope(c);

					// with the imports that wait behind this one
					std::vector<std::string> urls{p.url};
					for(const auto& other : m->pending_imports)
					{
						if(other.second.context == p.context) urls.push_back(other.second.url);
					}

					m->preload_imports(c, std::move(urls));
					m->finish_import(c, p.url, p.resolver.Get(iso));
				}

				static v8::MaybeLocal<v8::Promise> dynamic_import(v8::Local<v8::Context> c, v8::Local<v8::Data>,
				                                                  v8::Local<v8::Value> resource_name, v8::Local<v8::String> specifier,
				                                                  v8::Local<v8::FixedArray>)
				{
					v8::Isolate* iso = v8::Isolate::GetCurrent();
					impl* m = of(iso);
					v8::EscapableHandleScope hs(iso);

					v8::Local<v8::Promise::Resolver> resolver;
					if(!v8::Promise::Resolver::New(c).ToLocal(&resolver)) return {};

					std::string url = m->hooks.module_resolve(opaque_of(iso, c), utf8(iso, resource_name), utf8(iso, specifier));

					if(!url.empty() && m->hooks.module_prefetch && !m->modules.contains({context_id(iso, c), url}))
					{
						m->hooks.module_prefetch(opaque_of(iso, c), url);
					}

					const uint32_t id = ++m->next_import;
					v8::Local<v8::Function> run;
					if(!v8::Function::New(c, run_import, v8::Integer::NewFromUnsigned(iso, id)).ToLocal(&run))
					{
						m->finish_import(c, url, resolver);
						return hs.Escape(resolver->GetPromise());
					}

					pending_import& p = m->pending_imports[id];
					p.resolver.Reset(iso, resolver);
					p.context.Reset(iso, c);
					p.url = url;

					iso->EnqueueMicrotask(run);
					return hs.Escape(resolver->GetPromise());
				}

				static void import_meta(v8::Local<v8::Context> c, v8::Local<v8::Module> mod, v8::Local<v8::Object> meta)
				{
					v8::Isolate* iso = v8::Isolate::GetCurrent();
					impl* m = of(iso);

					(void) meta->CreateDataProperty(c, v8str(iso, "url"), v8str(iso, m->url_of(mod)));
					(void) meta->CreateDataProperty(c, v8str(iso, "main"), v8::False(iso));
				}

				static void promise_rejected(v8::PromiseRejectMessage msg)
				{
					v8::Local<v8::Promise> p = msg.GetPromise();
					v8::Isolate* iso = v8::Isolate::GetCurrent();
					impl* m = of(iso);
					if(!m->hooks.promise_rejected) return;

					v8::HandleScope hs(iso);
					v8::Local<v8::Context> c;
					if(!p->GetCreationContext(iso).ToLocal(&c)) return;

					void* opaque = opaque_of(iso, c);
					if(!opaque) return;

					switch(msg.GetEvent())
					{
					case v8::kPromiseRejectWithNoHandler:
						m->hooks.promise_rejected(opaque, value(p), value(msg.GetValue()), false);
						break;
					case v8::kPromiseHandlerAddedAfterReject:
						m->hooks.promise_rejected(opaque, value(p), value(), true);
						break;
					default:
						break;
					}
				}

				static void message(v8::Local<v8::Message>, v8::Local<v8::Value> error)
				{
					v8::Isolate* iso = v8::Isolate::GetCurrent();
					impl* m = of(iso);
					if(!m->hooks.uncaught) return;

					v8::HandleScope hs(iso);

					void* opaque = opaque_of(iso, iso->GetCurrentContext());
					if(opaque) m->hooks.uncaught(opaque, value(error));
				}

				// WindowProperties: names on the prototypes behind it win over element ids
				template<class T>
				static bool named_lookup(v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<T>& info, value& out)
				{
					if(!name->IsString()) return false;

					v8::Isolate* iso = info.GetIsolate();
					impl* m = of(iso);
					if(!m->hooks.named_property) return false;

					v8::Local<v8::Object> holder = info.Holder();
					v8::Local<v8::Context> c;
					if(!holder->GetCreationContext(iso).ToLocal(&c)) return false;

					v8::Local<v8::Value> proto = holder->GetPrototype();
					if(proto->IsObject() && proto.As<v8::Object>()->Has(c, name).FromMaybe(true)) return false;

					void* opaque = opaque_of(iso, c);
					return opaque && m->hooks.named_property(opaque, utf8(iso, name), out);
				}

				static v8::Intercepted named_getter(v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Value>& info)
				{
					value out;
					if(!named_lookup(name, info, out)) return v8::Intercepted::kNo;

					info.GetReturnValue().Set(out.raw(info.GetIsolate()));
					return v8::Intercepted::kYes;
				}

				static v8::Intercepted named_query(v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Integer>& info)
				{
					value out;
					if(!named_lookup(name, info, out)) return v8::Intercepted::kNo;

					// writable, so window.<id> = x in strict code doesn't throw
					info.GetReturnValue().Set(static_cast<int32_t>(v8::DontEnum));
					return v8::Intercepted::kYes;
				}

				// the document's named elements, before its own properties and its prototypes' ([LegacyOverrideBuiltIns]: a
				// <form name=cookie> is document.cookie, as in Chrome). Masking: with kNonMasking, an expando deleted and set
				// again on the document could read back undefined once the property access sites had seen other objects
				// (ShadyDOM's getRootNode on YouTube threw, and the page lost its masthead).
				static v8::Intercepted document_getter(v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Value>& info)
				{
					if(!name->IsString()) return v8::Intercepted::kNo;

					v8::Isolate* iso = info.GetIsolate();
					impl* m = of(iso);
					// no runtime yet while the snapshot is built
					if(!m || !m->hooks.document_named) return v8::Intercepted::kNo;

					v8::Local<v8::Context> c;
					if(!info.Holder()->GetCreationContext(iso).ToLocal(&c)) return v8::Intercepted::kNo;

					void* opaque = opaque_of(iso, c);
					if(!opaque) return v8::Intercepted::kNo;

					if(m->hooks.document_named_length && !m->hooks.document_named_length(opaque, name.As<v8::String>()->Length()))
						return v8::Intercepted::kNo;

					value out;
					if(!m->hooks.document_named(opaque, utf8(iso, name), out)) return v8::Intercepted::kNo;

					// [LegacyUnforgeable] document.location stays: an own property that cannot be reconfigured wins
					v8::Local<v8::Value> own;
					if(info.Holder()->GetRealNamedProperty(c, name).ToLocal(&own))
					{
						v8::Maybe<v8::PropertyAttribute> attr = info.Holder()->GetRealNamedPropertyAttributes(c, name);
						if(attr.IsJust() && (attr.FromJust() & v8::DontDelete)) return v8::Intercepted::kNo;
					}

					info.GetReturnValue().Set(out.raw(iso));
					return v8::Intercepted::kYes;
				}

				// the value of document.<name>: what the document hook gives now (undefined once no element has the name)
				static void document_item_getter(v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Value>& info)
				{
					if(!name->IsString()) return;

					v8::Isolate* iso = info.GetIsolate();
					impl* m = of(iso);
					if(!m || !m->hooks.document_named) return;

					v8::Local<v8::Context> c;
					if(!info.Holder()->GetCreationContext(iso).ToLocal(&c)) return;

					void* opaque = opaque_of(iso, c);
					if(!opaque) return;

					value out;
					if(m->hooks.document_named(opaque, utf8(iso, name), out)) info.GetReturnValue().Set(out.raw(iso));
				}

				// writes are dropped, as Chrome's are (V8 replaced the property with the value written when there was none)
				static void document_item_setter(v8::Local<v8::Name>, v8::Local<v8::Value>, const v8::PropertyCallbackInfo<v8::Boolean>&) {}

				template<class T>
				static bool indexed_lookup(uint32_t index, const v8::PropertyCallbackInfo<T>& info, value& out)
				{
					v8::Isolate* iso = info.GetIsolate();
					impl* m = of(iso);
					if(!m->hooks.indexed_property) return false;

					v8::Local<v8::Context> c;
					if(!info.Holder()->GetCreationContext(iso).ToLocal(&c)) return false;

					void* opaque = opaque_of(iso, c);
					return opaque && m->hooks.indexed_property(opaque, index, out);
				}

				static v8::Intercepted indexed_getter(uint32_t index, const v8::PropertyCallbackInfo<v8::Value>& info)
				{
					value out;
					if(!indexed_lookup(index, info, out)) return v8::Intercepted::kNo;

					info.GetReturnValue().Set(out.raw(info.GetIsolate()));
					return v8::Intercepted::kYes;
				}

				static v8::Intercepted indexed_query(uint32_t index, const v8::PropertyCallbackInfo<v8::Integer>& info)
				{
					value out;
					if(!indexed_lookup(index, info, out)) return v8::Intercepted::kNo;

					info.GetReturnValue().Set(static_cast<int32_t>(v8::ReadOnly));
					return v8::Intercepted::kYes;
				}

				v8::Global<v8::ObjectTemplate> named_template;
				// Trusted Types' TrustedScript: eval and Function run the text it holds
				v8::Global<v8::ObjectTemplate> code_like_template;

				static v8::Local<v8::Private> trusted_text_key(v8::Isolate* iso)
				{
					return v8::Private::ForApi(iso, v8::String::NewFromUtf8Literal(iso, "yurba.trustedText"));
				}

				// Called by eval for an object (strings never get here while the context allows code from strings):
				// the TrustedScript's text is the code, as in Chrome
				static v8::ModifyCodeGenerationFromStringsResult modify_codegen(v8::Local<v8::Context> c, v8::Local<v8::Value> source,
				                                                                bool is_code_like)
				{
					v8::ModifyCodeGenerationFromStringsResult r;
					r.codegen_allowed = true;

					// only TrustedScripts hold the text; V8 may not report a prototype-changed one as code-like
					(void) is_code_like;
					if(!source->IsObject()) return r;

					v8::Isolate* iso = v8::Isolate::GetCurrent();
					v8::Local<v8::Value> text;
					if(source.As<v8::Object>()->GetPrivate(c, trusted_text_key(iso)).ToLocal(&text) && text->IsString())
						r.modified_source = text.As<v8::String>();

					return r;
				}

				static bool allow_wasm(v8::Local<v8::Context> c, v8::Local<v8::String>)
				{
					v8::Isolate* iso = v8::Isolate::GetCurrent();
					impl* m = of(iso);
					void* opaque = opaque_of(iso, c);
					return !m->hooks.allow_wasm || !opaque || m->hooks.allow_wasm(opaque);
				}

				// Temporal's system time zone (the V8 patch in js-temporal-objects.cc asks): the running context's, as its
				// host gives it to Intl; 0 = none (Temporal takes UTC)
				static int time_zone(v8::Isolate* iso, char* out, int capacity)
				{
					impl* m = iso ? of(iso) : nullptr;
					if(!m || !m->hooks.time_zone || !iso->InContext()) return 0;

					void* opaque = opaque_of(iso, iso->GetCurrentContext());
					if(!opaque) return 0;

					std::string zone = m->hooks.time_zone(opaque);
					if(zone.empty() || zone.size() >= static_cast<size_t>(capacity)) return 0;

					memcpy(out, zone.data(), zone.size());
					return static_cast<int>(zone.size());
				}

				static void interrupt(v8::Isolate* iso, void* data)
				{
					impl* m = static_cast<impl*>(data);
					m->wd_pending = false;

					v8::HandleScope hs(iso);
					if(m->hooks.interrupt && m->opaque && m->hooks.interrupt(m->opaque)) iso->TerminateExecution();
				}

				void watchdog_loop()
				{
					std::unique_lock<std::mutex> lock(wd_lock);

					while(!wd_quit)
					{
						if(!wd_task)
						{
							wd_cv.wait(lock, [&] { return wd_quit || wd_task; });
							continue;
						}

						uint64_t serial = wd_serial;
						wd_cv.wait_for(lock, std::chrono::milliseconds(10), [&] { return wd_quit || !wd_task || wd_serial != serial; });
						if(wd_quit) break;

						if(wd_task && wd_serial == serial && !wd_pending.exchange(true)) iso->RequestInterrupt(interrupt, this);
					}
				}
		};

		namespace
		{
			std::mutex g_snap_lock;
			std::atomic<int> g_snap_state{0}; // 0 not made, 1 ready, -1 failed
			v8::StartupData g_snap_blob{nullptr, 0};
			std::shared_ptr<const code_cache::mapping> g_snap_file; // what g_snap_blob is in, if it came from the code cache
			std::vector<intptr_t> g_snap_refs;                      // null-terminated
			std::atomic<bool> g_snap_worker{false};                 // the blob has the workers' context
			std::string g_snap_key;                                 // of the blob in the code cache

			// the blob and how many contexts it has
			std::string snapshot_entry()
			{
				std::string bytes(g_snap_blob.data, (size_t) g_snap_blob.raw_size);
				bytes += (char) (g_snap_worker ? 2 : 1);
				return bytes;
			}
		} // namespace

		bool has_snapshot(int which)
		{
			return g_snap_state.load() > 0 && (which == 0 || g_snap_worker.load());
		}

		bool run_plain(const context& c, std::string_view source, const char* name)
		{
			v8::Isolate* iso = c.isolate();
			v8::ScriptOrigin origin(v8str(iso, name));
			v8::ScriptCompiler::Source src(embedded_str(iso, source), origin);
			v8::Local<v8::Script> script;
			if(!v8::ScriptCompiler::Compile(c.raw(), &src).ToLocal(&script)) return false;

			v8::Local<v8::Value> ret;
			return script->Run(c.raw()).ToLocal(&ret);
		}

		// The build of the exe or dll this code is linked into, from its image: the same in every copy of the file,
		// whatever its date, and after resources are added to it (yurba-pack --exe).
		static std::string module_identity()
		{
			const char* base = reinterpret_cast<const char*>(&__ImageBase);
			const auto* nt = reinterpret_cast<const IMAGE_NT_HEADERS*>(base + __ImageBase.e_lfanew);

			char buf[16];
			snprintf(buf, sizeof(buf), "%08lx", nt->FileHeader.TimeDateStamp);
			std::string ret = buf;

			// the link's id: a GUID and its age, followed by the .pdb's path
			const IMAGE_DATA_DIRECTORY& debug = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_DEBUG];
			const auto* entry = reinterpret_cast<const IMAGE_DEBUG_DIRECTORY*>(base + debug.VirtualAddress);

			for(size_t i = 0; debug.VirtualAddress && i < debug.Size / sizeof(*entry); i++)
			{
				if(entry[i].Type != IMAGE_DEBUG_TYPE_CODEVIEW || !entry[i].AddressOfRawData || entry[i].SizeOfData < 24) continue;

				ret.append(base + entry[i].AddressOfRawData, 24);
				break;
			}

			return ret;
		}

		bool build_snapshot(const std::vector<intptr_t>& refs, bool (*setup)(const context& c), std::string_view setup_source,
		                    const char* setup_id, bool (*worker_setup)(const context& c))
		{
			std::lock_guard<std::mutex> g(g_snap_lock);
			if(g_snap_state.load() != 0) return g_snap_state.load() > 0;

			init_v8();

			g_snap_refs = refs;
			// the document of the snapshot is a named_object()
			g_snap_refs.push_back(runtime::named_object_ref());
			// the accessors of document's named items, for a context serialized once a page named something
			g_snap_refs.push_back(runtime::document_item_ref(0));
			g_snap_refs.push_back(runtime::document_item_ref(1));
			g_snap_refs.push_back(reinterpret_cast<intptr_t>(embedded(setup_source)));
			g_snap_refs.push_back(0);

			// The blob goes in the code cache: building it takes ~250 ms, and a per-process blob has its own read-only
			// space checksum, which made V8 reject every cached script.
			// tools/snapshot makes it with the program, and then it is there from the first start.
			{
				char flags[256] = {};
				GetEnvironmentVariableA("YURBA_HTML_JS_V8_FLAGS", flags, sizeof(flags));

				const std::string identity = module_identity() + "|jit" + std::to_string((int) g_jit_wanted.load()) + "|refs" +
				                             std::to_string(refs.size()) + "|" + flags + (worker_setup ? "|worker" : "");
				g_snap_key = code_cache::key("v8snapshot", identity, setup_id);

				// mapped: V8 reads the blob for every new context, and all processes share its pages
				auto file = code_cache::map(g_snap_key);

				// the last byte: how many contexts the blob has
				if(file && file->bytes().size() > 1 && file->bytes().size() < (1u << 30))
				{
					const std::string_view bytes = file->bytes();
					v8::StartupData blob{bytes.data(), (int) bytes.size() - 1};

					if(blob.IsValid())
					{
						g_snap_worker = bytes.back() >= 2;
						g_snap_blob = blob;
						g_snap_file = std::move(file);
						g_snap_state = 1;
						return true;
					}
				}
			}

			std::unique_ptr<v8::ArrayBuffer::Allocator> alloc(v8::ArrayBuffer::Allocator::NewDefaultAllocator());
			v8::Isolate::CreateParams params;
			params.array_buffer_allocator = alloc.get();
			params.external_references = g_snap_refs.data();

			bool ok = false;
			{
				v8::SnapshotCreator creator(params);
				v8::Isolate* iso = creator.GetIsolate();

				{
					v8::Locker lock(iso);
					v8::HandleScope hs(iso);
					// stays empty: Context::New uses it in runtimes made from the snapshot
					creator.SetDefaultContext(v8::Context::New(iso));
					v8::Local<v8::Context> c = v8::Context::New(iso);
					{
						v8::Context::Scope cs(c);
						v8::TryCatch tc(iso);
						ok = setup(context(iso, c)) && !tc.HasCaught();
						if(tc.HasCaught())
						{
							v8::String::Utf8Value text(iso, tc.Exception());
							fprintf(stderr, "snapshot: %s\n", *text ? *text : "?");
						}
					}

					if(ok) creator.AddContext(c);

					// a worker's: dom.js with __yhWorker set takes other branches
					if(ok && worker_setup)
					{
						v8::Local<v8::Context> w = v8::Context::New(iso);
						bool worker_ok;

						{
							v8::Context::Scope ws(w);
							v8::TryCatch tc(iso);
							worker_ok = worker_setup(context(iso, w)) && !tc.HasCaught();
							if(tc.HasCaught())
							{
								v8::String::Utf8Value text(iso, tc.Exception());
								fprintf(stderr, "worker snapshot: %s\n", *text ? *text : "?");
							}
						}

						if(worker_ok) creator.AddContext(w);
						g_snap_worker = worker_ok;
					}
				}

				v8::StartupData blob = creator.CreateBlob(v8::SnapshotCreator::FunctionCodeHandling::kKeep);

				if(ok && blob.data && blob.raw_size > 0)
				{
					g_snap_blob = blob;
					if(code_cache::enabled()) code_cache::store(g_snap_key, snapshot_entry());
				}
				else
				{
					delete[] blob.data;
					ok = false;
				}
			}

			g_snap_state = ok ? 1 : -1;
			return ok;
		}

		bool write_snapshot(const std::wstring& file)
		{
			std::lock_guard<std::mutex> g(g_snap_lock);
			return g_snap_state.load() > 0 && code_cache::write_shipped(file, g_snap_key, snapshot_entry());
		}

		bool runtime::from_snapshot() const
		{
			return m->from_snapshot;
		}

		void runtime::rebind_profiler(v8::Isolate* iso)
		{
			impl* m = impl::of(iso);
			if(!m || !m->profiler) return;

			m->write_profile();

			v8::HandleScope hs(iso);
			m->profiler = v8::CpuProfiler::New(iso);
			m->profiler->SetSamplingInterval(200);
			m->profiler->StartProfiling(v8::String::NewFromUtf8Literal(iso, "yh"), v8::kLeafNodeLineNumbers);
			m->profiler_start = std::chrono::steady_clock::now();
		}

		runtime::runtime(const runtime_hooks& hooks, void* opaque, size_t heap_limit_mb, bool use_snapshot, int snapshot) : m(new impl)
		{
			init_v8();

			m->hooks = hooks;
			m->opaque = opaque;
			m->allocator.reset(v8::ArrayBuffer::Allocator::NewDefaultAllocator());

			v8::CppHeapCreateParams heap_params({});
			// not concurrent: only the script thread may walk the DOM tree
			heap_params.marking_support = cppgc::Heap::MarkingType::kIncremental;

			v8::Isolate::CreateParams params;
			params.array_buffer_allocator = m->allocator.get();
			params.cpp_heap = v8::CppHeap::Create(g_platform.get(), heap_params).release();
			params.constraints.ConfigureDefaultsFromHeapSize(0, heap_limit_mb * 1024 * 1024);

			if(use_snapshot && has_snapshot(snapshot))
			{
				params.snapshot_blob = &g_snap_blob;
				params.external_references = g_snap_refs.data();
				m->from_snapshot = true;
				m->snapshot_context = snapshot;
			}

			m->iso = v8::Isolate::New(params);
			g_live_runtimes++;

			// inside the isolate: some callbacks allocate on its heap
			v8::Locker lock(m->iso);
			v8::Isolate::Scope is(m->iso);

			m->iso->SetData(0, m.get());
			m->iso->SetMicrotasksPolicy(v8::MicrotasksPolicy::kExplicit);

			m->idle = std::make_unique<idle_gc>();
			m->idle->iso = m->iso;

			m->iso->AddGCEpilogueCallback([](v8::Isolate*, v8::GCType, v8::GCCallbackFlags, void* data)
			                              { static_cast<idle_gc*>(data)->scavenges.fetch_add(1, std::memory_order_relaxed); },
			                              m->idle.get(), static_cast<v8::GCType>(v8::kGCTypeScavenge | v8::kGCTypeMinorMarkSweep));

			{
				std::lock_guard<std::mutex> g(g_idle_lock);
				g_idle.push_back(m->idle.get());
			}

			// crash so the crash handler writes the stack; V8 would exit quietly
			m->iso->SetFatalErrorHandler(
				[](const char* location, const char* message)
				{
					fprintf(stderr, "V8 fatal error in %s: %s\n", location ? location : "?", message ? message : "?");
					fflush(stderr);
					*(volatile int*) nullptr = 0;
				});

			// stop a runaway script and raise the limit once; past twice the limit it is fatal
			m->iso->AddNearHeapLimitCallback(
				[](void* data, size_t current, size_t initial) -> size_t
				{
					auto* self = static_cast<impl*>(data);
					if(current >= initial * 2) return current;

					self->iso->RequestInterrupt(
						[](v8::Isolate* iso, void*)
						{
							v8::HandleScope hs(iso);
							fprintf(stderr, "V8 heap near its limit: the script is stopped\n");

							auto trace = v8::StackTrace::CurrentStackTrace(iso, 12);
							for(int i = 0; i < trace->GetFrameCount(); i++)
							{
								auto f = trace->GetFrame(iso, i);
								v8::String::Utf8Value fn(iso, f->GetFunctionName());
								v8::String::Utf8Value src(iso, f->GetScriptNameOrSourceURL());
								fprintf(stderr, "    at %s (%s:%d:%d)\n", *fn && **fn ? *fn : "<anonymous>", *src ? *src : "?",
						                f->GetLineNumber(), f->GetColumn());
							}

							fflush(stderr);
							iso->TerminateExecution();
						},
						nullptr);

					return current + std::max<size_t>(initial / 2, 128u << 20);
				},
				m.get());

			m->iso->SetPromiseRejectCallback(impl::promise_rejected);

			// error.stack has no dom.js frames: V8 itself leaves them out (the YurbaBrowser patch in
			// src/execution/isolate.cc), so they don't count against Error.stackTraceLimit and the header is V8's,
			// with the message the error was made with, as Chrome's
			m->iso->SetHostImportModuleDynamicallyCallback(impl::dynamic_import);
			m->iso->SetHostInitializeImportMetaObjectCallback(impl::import_meta);
			m->iso->AddMessageListener(impl::message);
			m->iso->SetAllowWasmCodeGenerationCallback(impl::allow_wasm);

			v8_yb_set_time_zone(impl::time_zone);
			m->iso->SetModifyCodeGenerationFromStringsCallback(impl::modify_codegen);

			if(getenv("YURBA_HTML_JS_CPUPROF") && !impl::profiled_script())
			{
				m->start_profiler();
				if(FILE* f = fopen(getenv("YURBA_HTML_JS_CPUPROF"), "a"))
				{
					fprintf(f, "-- profiler started (thread %lu, snapshot %d)\n", GetCurrentThreadId(), (int) m->from_snapshot);
					fclose(f);
				}
			}

			m->watchdog = std::thread([this] { m->watchdog_loop(); });
		}

		// YURBA_HTML_JS_HEAPSNAPSHOT=<file>: each isolate's heap as its page goes, in DevTools' format, over the last one
		static void write_heap_snapshot(v8::Isolate* iso)
		{
			const char* path = getenv("YURBA_HTML_JS_HEAPSNAPSHOT");
			FILE* f = path ? fopen(path, "wb") : nullptr;
			if(!f) return;

			struct stream : v8::OutputStream
			{
					FILE* file = nullptr;

					int GetChunkSize() override { return 1 << 20; }

					void EndOfStream() override {}

					WriteResult WriteAsciiChunk(char* data, int size) override
					{
						return fwrite(data, 1, (size_t) size, file) == (size_t) size ? kContinue : kAbort;
					}
			} out;

			out.file = f;

			v8::HandleScope hs(iso);
			iso->GetHeapProfiler()->TakeHeapSnapshot()->Serialize(&out, v8::HeapSnapshot::kJSON);
			fclose(f);
		}

		runtime::~runtime()
		{
			if(m->idle)
			{
				std::lock_guard<std::mutex> g(g_idle_lock);
				std::erase(g_idle, m->idle.get());
			}

			{
				std::lock_guard<std::mutex> g(m->wd_lock);
				m->wd_quit = true;
			}

			m->wd_cv.notify_all();
			if(m->watchdog.joinable()) m->watchdog.join();

			{
				v8::Locker lock(m->iso);
				{
					v8::Isolate::Scope is(m->iso);
					write_heap_snapshot(m->iso);
				}

				if(m->profiler)
				{
					v8::Isolate::Scope is(m->iso);
					m->write_profile();
				}

				{
					v8::Isolate::Scope is(m->iso);
					for(auto& [url, e] : m->streams)
						free_stream(*e);
					m->streams.clear();
				}

				m->modules.clear();
				m->module_urls.clear();
				m->pending_imports.clear();
				m->token.Reset();
				m->spares.clear();
				m->builtin.Reset();
				m->named_template.Reset();
				m->code_like_template.Reset();
			}

			// before Dispose: a queued task could hold handles into the freed isolate
			v8::Isolate* iso = m->iso;
			v8::platform::NotifyIsolateShutdown(g_platform->inner(), iso);

			char memlog[MAX_PATH] = {};
			size_t cage_before = 0;
			size_t heap_before = 0;

			if(GetEnvironmentVariableA("YURBA_BROWSER_MEMLOG", memlog, MAX_PATH))
			{
				v8::Locker lock(iso);
				v8::Isolate::Scope is(iso);

				v8::HeapStatistics hs;
				iso->GetHeapStatistics(&hs);
				heap_before = hs.total_physical_size();
				cage_before = cage_committed();
			}

			iso->Dispose();
			if(memlog[0])
			{
				if(FILE* f = fopen(memlog, "a"))
				{
					fprintf(f, "isolate disposed: heap %.1f MB, cage committed %.1f MB before, %.1f MB after\n", heap_before / 1048576.0,
					        cage_before / 1048576.0, cage_committed() / 1048576.0);
					fclose(f);
				}
			}

			g_live_runtimes--;
			g_platform->forget(iso);
		}

		v8::Isolate* runtime::isolate() const
		{
			return m->iso;
		}

		const runtime_hooks& runtime::hooks() const
		{
			return m->hooks;
		}

		void runtime::set_opaque(void* opaque)
		{
			m->opaque = opaque;
		}

		static double used_heap(v8::Isolate* iso)
		{
			v8::HeapStatistics hs;
			iso->GetHeapStatistics(&hs);
			return (double) hs.used_heap_size();
		}

		bool runtime::context_from_snapshot(v8::Local<v8::Context>& out)
		{
			const double heap0 = used_heap(m->iso);
			if(!v8::Context::FromSnapshot(m->iso, (size_t) m->snapshot_context).ToLocal(&out)) return false;

			m->context_bytes = std::max(m->context_bytes, used_heap(m->iso) - heap0);
			m->snapshot_contexts++;
			return true;
		}

		double runtime::snapshot_heap() const
		{
			return m->context_bytes * (double) m->snapshot_contexts;
		}

		v8::Global<v8::Context> runtime::new_context(void* opaque)
		{
			v8::Isolate* iso = m->iso;
			v8::Locker lock(iso);
			v8::Isolate::Scope is(iso);
			v8::HandleScope hs(iso);

			v8::Local<v8::Context> c;

			if(!m->spares.empty())
			{
				c = m->spares.back().Get(iso);
				m->spares.pop_back();
			}
			else if(!m->from_snapshot || !context_from_snapshot(c))
				c = v8::Context::New(iso);

			c->SetAlignedPointerInEmbedderData(k_context_opaque_slot, opaque, k_context_opaque_tag);

			uintptr_t id = m->next_context_id;
			m->next_context_id += 2;
			c->SetAlignedPointerInEmbedderData(k_context_id_slot, reinterpret_cast<void*>(id), k_context_opaque_tag);

			// one token for all frames; the DOM API checks origins itself
			v8::Context::Scope cs(c);
			if(m->token.IsEmpty()) m->token.Reset(iso, v8::Object::New(iso));
			c->SetSecurityToken(m->token.Get(iso));

			return v8::Global<v8::Context>(iso, c);
		}

		void runtime::let_go(v8::Global<v8::Context>& ctx, const std::vector<global*>& values, bool* gone)
		{
			v8::Isolate* iso = m->iso;
			v8::Locker lock(iso);
			v8::Isolate::Scope is(iso);
			v8::HandleScope hs(iso);

			v8::Local<v8::Context> c = ctx.Get(iso);
			v8::Context::Scope cs(c);
			const context cx(iso, c);

			std::vector<v8::Local<v8::Value>> kept;
			for(global* g : values)
			{
				if(!g->empty()) kept.push_back(g->get(cx).raw(iso));
			}

			c->SetEmbedderData(k_context_kept_slot, v8::Array::New(iso, kept.data(), kept.size()));
			for(global* g : values)
			{
				if(!g->empty()) g->weaken();
			}

			// its modules hold it too
			const uintptr_t id = context_id(iso, c);
			for(auto it = m->modules.lower_bound({id, std::string()}); it != m->modules.end() && it->first.first == id;)
			{
				std::erase_if(m->module_urls, [&](const auto& u) { return u.second.first == it->second; });
				it = m->modules.erase(it);
			}

			struct watch
			{
					v8::Global<v8::Context>* ctx;
					bool* gone;
			};

			ctx.SetWeak(
				new watch{&ctx, gone},
				[](const v8::WeakCallbackInfo<watch>& info)
				{
					std::unique_ptr<watch> w(info.GetParameter());
					w->ctx->Reset();
					*w->gone = true;
				},
				v8::WeakCallbackType::kParameter);
		}

		void runtime::prewarm_context(size_t count)
		{
			if(!m->from_snapshot) return;

			m->dropped_spares = 0;

			v8::Isolate* iso = m->iso;
			v8::Locker lock(iso);
			v8::Isolate::Scope is(iso);
			v8::HandleScope hs(iso);

			while(m->spares.size() < count)
			{
				v8::Local<v8::Context> c;
				if(!context_from_snapshot(c)) break;
				m->spares.emplace_back(iso, c);
			}
		}

		size_t runtime::spare_contexts() const
		{
			return m->spares.size();
		}

		size_t runtime::dropped_spares() const
		{
			return m->idle && m->idle->background ? 0 : m->dropped_spares;
		}

		intptr_t runtime::named_object_ref()
		{
			return reinterpret_cast<intptr_t>(&impl::document_getter);
		}

		intptr_t runtime::document_item_ref(int which)
		{
			return which == 0 ? reinterpret_cast<intptr_t>(&impl::document_item_getter)
			                  : reinterpret_cast<intptr_t>(&impl::document_item_setter);
		}

		// The document's named elements are own properties, as Chrome's bindings make them: one per name, defined when
		// an element of that name comes and deleted when the last one goes (define_document_item, delete_own), each a
		// data property whose value is read when asked for. An interceptor on the document (what this was) ran on every
		// property read of it, 40 to 75 ns where Chrome's inline caches take under 1 ns, and its names weren't own keys.
		value runtime::named_object(const context& c)
		{
			return value(v8::Object::New(c.isolate()));
		}

		bool runtime::define_document_item(const context& c, const value& doc, const std::string& name)
		{
			if(!doc.is_object()) return false;

			v8::Isolate* iso = c.isolate();
			v8::Local<v8::String> key;
			if(!v8::String::NewFromUtf8(iso, name.data(), v8::NewStringType::kInternalized, (int) name.size()).ToLocal(&key)) return false;

			v8::TryCatch tc(iso);
			// a non-configurable own property (location) stays, as in Chrome
			return doc.local()
			    .As<v8::Object>()
			    ->SetNativeDataProperty(c.raw(), key, impl::document_item_getter, impl::document_item_setter)
			    .FromMaybe(false);
		}

		bool runtime::delete_own(const context& c, const value& obj, const std::string& name)
		{
			if(!obj.is_object()) return false;

			v8::Isolate* iso = c.isolate();
			v8::Local<v8::String> key;
			if(!v8::String::NewFromUtf8(iso, name.data(), v8::NewStringType::kInternalized, (int) name.size()).ToLocal(&key)) return false;

			v8::TryCatch tc(iso);
			return obj.local().As<v8::Object>()->Delete(c.raw(), key).FromMaybe(false);
		}

		value runtime::make_code_like(const context& c, const value& proto, const std::string& text)
		{
			v8::Isolate* iso = m->iso;

			if(m->code_like_template.IsEmpty())
			{
				auto t = v8::ObjectTemplate::New(iso);
				t->SetCodeLike();
				m->code_like_template.Reset(iso, t);
			}

			v8::Local<v8::Object> obj;
			if(!m->code_like_template.Get(iso)->NewInstance(c.raw()).ToLocal(&obj)) return value::exception();
			if(proto.is_object() && !obj->SetPrototype(c.raw(), proto.local()).FromMaybe(false)) return value::exception();

			v8::Local<v8::String> str;
			if(!v8::String::NewFromUtf8(iso, text.data(), v8::NewStringType::kNormal, (int) text.size()).ToLocal(&str))
				return value::exception();
			if(!obj->SetPrivate(c.raw(), impl::trusted_text_key(iso), str).FromMaybe(false)) return value::exception();

			return value(obj);
		}

		value runtime::compile_function(const context& c, const std::string& code, const std::string& name,
		                                const std::vector<std::string>& params, const std::vector<value>& scopes, const std::string& url)
		{
			v8::Isolate* iso = m->iso;
			v8::ScriptOrigin origin(v8str(iso, url));
			v8::ScriptCompiler::Source src(v8str(iso, code), origin);

			std::vector<v8::Local<v8::String>> args;
			for(const auto& p : params)
				args.push_back(v8str(iso, p));

			std::vector<v8::Local<v8::Object>> ext;
			for(const auto& sc : scopes)
				if(sc.is_object()) ext.push_back(sc.local().As<v8::Object>());

			v8::Local<v8::Function> fn;
			if(!v8::ScriptCompiler::CompileFunction(c.raw(), &src, args.size(), args.data(), ext.size(), ext.data()).ToLocal(&fn))
				return value::exception();

			fn->SetName(v8str(iso, name));
			return value(fn);
		}

		void runtime::install_named_properties(const context& c)
		{
			v8::Isolate* iso = m->iso;

			if(m->named_template.IsEmpty())
			{
				auto t = v8::ObjectTemplate::New(iso);
				t->SetHandler(v8::NamedPropertyHandlerConfiguration(impl::named_getter, nullptr, impl::named_query, nullptr, nullptr,
				                                                    v8::Local<v8::Value>(),
				                                                    v8::PropertyHandlerFlags::kOnlyInterceptStrings));
				t->SetHandler(v8::IndexedPropertyHandlerConfiguration(impl::indexed_getter, nullptr, impl::indexed_query));
				m->named_template.Reset(iso, t);
			}

			v8::Local<v8::Object> named;
			if(!m->named_template.Get(iso)->NewInstance(c.raw()).ToLocal(&named)) return;

			v8::Local<v8::Object> global = c.raw()->Global();
			(void) named->SetPrototype(c.raw(), global->GetPrototype());
			(void) global->SetPrototype(c.raw(), named);
		}

		void runtime::set_background(bool background)
		{
			if(!m->idle || m->idle->background == background) return;

			m->idle->background = background;
			m->iso->SetPriority(background ? v8::Isolate::Priority::kBestEffort : v8::Isolate::Priority::kUserBlocking);
			if(!background) return;

			m->dropped_spares = std::max(m->dropped_spares, m->spares.size());
			m->spares.clear();

			{
				std::lock_guard<std::mutex> g(g_idle_lock);
				m->idle->reduced = true;
				m->idle->last_reduce = std::chrono::steady_clock::now();
				m->idle->scavenges_reduce = m->idle->scavenges.load(std::memory_order_relaxed);
			}

			m->iso->MemoryPressureNotification(v8::MemoryPressureLevel::kModerate);
		}

		void runtime::run_microtasks()
		{
			m->iso->PerformMicrotaskCheckpoint();
		}

		bool runtime::pump(double budget_ms)
		{
			const auto start = std::chrono::steady_clock::now();
			{
				std::lock_guard<std::mutex> g(m->pump_lock);
				std::erase_if(m->pump_due, [start](const auto& due) { return due <= start; });
			}

			bool ran = false;
			m->pump_left = false;
			while(v8::platform::PumpMessageLoop(g_platform->inner(), m->iso, v8::platform::MessageLoopBehavior::kDoNotWait))
			{
				ran = true;

				const std::chrono::duration<double, std::milli> spent = std::chrono::steady_clock::now() - start;
				if(budget_ms > 0 && spent.count() >= budget_ms)
				{
					m->pump_left = true;
					break;
				}
			}

			return ran;
		}

		double runtime::next_pump() const
		{
			if(m->pump_left) return 0;

			std::lock_guard<std::mutex> g(m->pump_lock);
			if(m->pump_due.empty()) return -1;

			const std::chrono::duration<double, std::milli> wait = std::ranges::min(m->pump_due) - std::chrono::steady_clock::now();
			return std::max(0.0, wait.count());
		}

		void runtime::note_delayed(v8::Isolate* iso, double seconds)
		{
			auto* rt = static_cast<impl*>(iso->GetData(0));
			if(!rt) return;

			{
				// a little later than V8's own clock says, so that the task is due by then
				const auto wait = std::chrono::microseconds(static_cast<long long>(seconds * 1e6) + 500);
				std::lock_guard<std::mutex> g(rt->pump_lock);
				rt->pump_due.push_back(std::chrono::steady_clock::now() + wait);
			}

			wake(iso);
		}

		void runtime::wake(v8::Isolate* iso)
		{
			auto* rt = static_cast<impl*>(iso->GetData(0));
			if(rt && rt->hooks.wake && rt->opaque) rt->hooks.wake(rt->opaque);
		}

		namespace
		{
			void wake_isolate(v8::Isolate* iso)
			{
				runtime::wake(iso);
			}

			void note_delayed_task(v8::Isolate* iso, double seconds)
			{
				// later ones (V8 shrinking an idle heap) wait for the page's next task
				if(seconds <= 1) runtime::note_delayed(iso, seconds);
			}
		} // namespace

		void runtime::task_started()
		{
			{
				std::lock_guard<std::mutex> g(m->wd_lock);
				m->wd_task = true;
				m->wd_serial++;
			}

			m->wd_cv.notify_all();
		}

		void runtime::task_ended()
		{
			{
				std::lock_guard<std::mutex> g(m->wd_lock);
				m->wd_task = false;
			}

			if(m->iso->IsExecutionTerminating()) m->iso->CancelTerminateExecution();

			if(m->profiler)
			{
				static const double seconds = []
				{
					const char* v = getenv("YURBA_HTML_JS_CPUPROF_SECONDS");
					return v ? atof(v) : 0.0;
				}();

				// YURBA_HTML_JS_CPUPROF_SKIP=<s>: the first seconds are dropped, so a profile can start after the page loaded
				static const double skip = []
				{
					const char* v = getenv("YURBA_HTML_JS_CPUPROF_SKIP");
					return v ? atof(v) : 0.0;
				}();

				if(skip > 0 && !m->profiler_skipped &&
				   std::chrono::duration<double>(std::chrono::steady_clock::now() - m->profiler_start).count() >= skip)
				{
					v8::HandleScope hs(m->iso);
					if(auto* dropped = m->profiler->StopProfiling(v8::String::NewFromUtf8Literal(m->iso, "yh"))) dropped->Delete();
					m->profiler->StartProfiling(v8::String::NewFromUtf8Literal(m->iso, "yh"), v8::kLeafNodeLineNumbers);
					m->profiler_start = std::chrono::steady_clock::now();
					m->profiler_skipped = true;
				}

				if(seconds > 0 && std::chrono::duration<double>(std::chrono::steady_clock::now() - m->profiler_start).count() >= seconds)
				{
					m->write_profile();
				}
			}
		}

		void runtime::stream_script(const std::string& url)
		{
			if(!streaming_enabled() || url.empty() || m->streams.contains(url)) return;

			auto e = std::make_shared<stream_entry>();
			e->url = url;

			// a script with a code cache loads its bytecode instead
			if(code_cache::url_cached("v8script", url))
			{
				e->consume_iso = m->iso;
			}
			else
			{
				auto s = std::make_unique<body_stream>();
				s->cancel = &e->cancel;
				e->stream = s.get();
				e->source = std::make_unique<v8::ScriptCompiler::StreamedSource>(std::move(s), v8::ScriptCompiler::StreamedSource::UTF8);
				e->task.reset(v8::ScriptCompiler::StartStreaming(m->iso, e->source.get()));
				if(!e->task) return;
			}

			m->streams[url] = e;

			std::lock_guard<std::mutex> g(g_stream_lock);
			prune_bodies();
			auto it = g_bodies.find(url);

			if(it != g_bodies.end())
				give_body(e, it->second);
			else
				g_stream_waiters.emplace(url, e);
		}

		bool runtime::run_script(const context& c, const std::string& code, const std::string& filename, bool module, int line, int column)
		{
			v8::Isolate* iso = m->iso;

			struct script_profile
			{
					impl* m = nullptr;

					~script_profile()
					{
						if(!m || !m->profiler) return;
						if(FILE* f = fopen(getenv("YURBA_HTML_JS_CPUPROF"), "a"))
						{
							fprintf(
								f, "-- script %.1f ms\n",
								std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - m->profiler_start).count());
							fclose(f);
						}
						m->write_profile();
					}
			} script_prof;

			if(const char* only = impl::profiled_script(); only && !m->profiler && filename.find(only) != std::string::npos)
			{
				script_prof.m = m.get();
				m->start_profiler();
			}

			if(module)
			{
				v8::Local<v8::Module> mod;
				if(!m->compile_module(c.raw(), filename, code).ToLocal(&mod)) return false;

				m->preload_imports(c.raw(), {filename});
				if(!mod->InstantiateModule(c.raw(), impl::resolve).FromMaybe(false)) return false;

				v8::Local<v8::Value> done;
				bool evaluated = mod->Evaluate(c.raw()).ToLocal(&done);
				finish_late();
				m->store_module_caches();
				if(!evaluated) return false;

				if(done->IsPromise())
				{
					auto p = done.As<v8::Promise>();
					if(p->State() == v8::Promise::kRejected)
					{
						// not also an unhandled rejection
						p->MarkAsHandled();
						iso->ThrowException(p->Result());
						return false;
					}
				}

				return true;
			}

			v8::ScriptOrigin origin(v8str(iso, filename), line, column);

			std::string key;
			std::string cached;
			v8::ScriptCompiler::CachedData* data = nullptr;
			auto t0 = std::chrono::steady_clock::now();
			std::shared_ptr<stream_entry> streamed;

			if(auto it = m->streams.find(filename); it != m->streams.end())
			{
				streamed = std::move(it->second);
				m->streams.erase(it);
			}

			// the worker's work counts only if it had exactly these bytes
			bool same = false;
			if(streamed)
			{
				std::shared_ptr<growing_body> body;
				{
					std::lock_guard<std::mutex> g(streamed->lock);
					body = streamed->body;
				}

				if(body)
				{
					// the network thread marks the body finished right after the fetch returns; a body still arriving belongs to
					// another download (the fetch didn't use the prefetch), so don't wait for it
					std::unique_lock<std::mutex> bg(body->lock);
					body->cv.wait_for(bg, std::chrono::milliseconds(50), [&] { return body->finished; });

					same = body->finished && !body->failed && body->data.size() == code.size() &&
					       memcmp(body->data.data(), code.data(), code.size()) == 0;
				}
			}

			// a consume entry: the worker's deserialized cache
			std::unique_ptr<v8::ScriptCompiler::ConsumeCodeCacheTask> consume;
			if(same && streamed->consume_iso)
			{
				std::unique_lock<std::mutex> g(streamed->lock);

				// not started yet: loading it here is as fast
				if(streamed->state == stream_entry::waiting || streamed->state == stream_entry::queued)
					streamed->state = stream_entry::cancelled;

				streamed->cv.wait(g, [&] { return streamed->state == stream_entry::done || streamed->state == stream_entry::cancelled; });

				if(streamed->state == stream_entry::done && streamed->consume)
				{
					consume = std::move(streamed->consume);
					key = streamed->key;
					// V8 sets rejected on it; the task has its own
					data = new v8::ScriptCompiler::CachedData(reinterpret_cast<const uint8_t*>(streamed->bytes.data()),
					                                          (int) streamed->bytes.size(), v8::ScriptCompiler::CachedData::BufferNotOwned);
				}
			}

			if(!consume && code.size() >= code_cache::min_source_size && code_cache::enabled())
			{
				key = code_cache::key("v8script", filename, code);
				if(code_cache::load(key, cached))
					data = new v8::ScriptCompiler::CachedData(reinterpret_cast<const uint8_t*>(cached.data()), (int) cached.size(),
					                                          v8::ScriptCompiler::CachedData::BufferNotOwned);
			}

			// use the worker's compile if it had exactly these bytes
			bool use_stream = false;
			if(streamed && !streamed->consume_iso && !data)
			{
				if(same)
				{
					std::unique_lock<std::mutex> g(streamed->lock);
					if(streamed->state == stream_entry::queued)
					{
						// still queued: compile here, the whole body is available
						streamed->state = stream_entry::running;
						g.unlock();
						streamed->task->Run();
						g.lock();
						streamed->state = stream_entry::done;
					}

					streamed->cv.wait(g, [&] { return streamed->state != stream_entry::running; });
					use_stream = streamed->state == stream_entry::done;
				}
			}

			v8::Local<v8::UnboundScript> unbound;
			bool rejected = true;
			if(use_stream)
			{
				v8::Local<v8::Script> script;
				bool compiled = v8::ScriptCompiler::Compile(c.raw(), streamed->source.get(), v8str(iso, code), origin).ToLocal(&script);

				free_stream(*streamed);
				if(!compiled) return false;

				unbound = script->GetUnboundScript();
				code_cache::t_timing.streamed++;
			}
			else if(consume)
			{
				v8::Local<v8::String> text = v8str(iso, code);
				consume->SourceTextAvailable(iso, text, origin);
				if(consume->ShouldMergeWithExistingScript()) consume->MergeWithExistingScript();

				bool compiled;
				{
					v8::ScriptCompiler::Source src(text, origin, data, consume.release());
					compiled = v8::ScriptCompiler::CompileUnboundScript(iso, &src, v8::ScriptCompiler::kConsumeCodeCache).ToLocal(&unbound);
					rejected = !compiled || src.GetCachedData()->rejected;
				}

				// after the source: its data points at the entry's bytes
				free_stream(*streamed);
				if(!compiled) return false;

				code_cache::t_timing.streamed++;
			}
			else
			{
				if(streamed) free_stream(*streamed);

				v8::ScriptCompiler::Source src(v8str(iso, code), origin, data);
				if(!v8::ScriptCompiler::CompileUnboundScript(
						iso, &src, data ? v8::ScriptCompiler::kConsumeCodeCache : v8::ScriptCompiler::kNoCompileOptions)
				        .ToLocal(&unbound))
					return false;

				rejected = !data || src.GetCachedData()->rejected;
			}

			auto t1 = std::chrono::steady_clock::now();
			v8::Local<v8::Value> ret;
			bool ok = unbound->BindToCurrentContext()->Run(c.raw()).ToLocal(&ret);
			finish_late();

			{
				auto& t = code_cache::t_timing;
				t.compile_ms += std::chrono::duration<double, std::milli>(t1 - t0).count();
				t.run_ms += std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t1).count();
				t.scripts++;
				t.bytes += code.size();
			}

			// after the run, so it includes the functions compiled during it
			if(!key.empty() && rejected && code_cache::seen(key))
			{
				std::unique_ptr<v8::ScriptCompiler::CachedData> out(v8::ScriptCompiler::CreateCodeCache(unbound));
				if(out && out->length > 0)
				{
					code_cache::store(key, std::string(reinterpret_cast<const char*>(out->data), out->length));
					code_cache::mark_url("v8script", filename);
				}
			}
			else if(!key.empty() && !rejected)
			{
				code_cache::mark_url("v8script", filename);
			}

			return ok;
		}

		bool runtime::run_builtin(const context& c, std::string_view source, const char* id, const char* name)
		{
			v8::Isolate* iso = m->iso;
			if(!m->builtin.IsEmpty() && m->builtin_name == name)
			{
				v8::Local<v8::Value> ret;
				return m->builtin.Get(iso)->BindToCurrentContext()->Run(c.raw()).ToLocal(&ret);
			}

			std::string cached;
			v8::ScriptCompiler::CachedData* data = nullptr;
			std::string key;

			{
				std::lock_guard<std::mutex> g(g_builtin_lock);
				cached = g_builtin_cache;
			}

			if(cached.empty() && code_cache::enabled())
			{
				key = code_cache::key("v8dom", name, id);
				code_cache::load(key, cached);
			}

			if(!cached.empty())
				data = new v8::ScriptCompiler::CachedData(reinterpret_cast<const uint8_t*>(cached.data()), (int) cached.size(),
				                                          v8::ScriptCompiler::CachedData::BufferNotOwned);

			v8::ScriptOrigin origin(v8str(iso, name));
			v8::ScriptCompiler::Source src(embedded_str(iso, source), origin, data);
			v8::Local<v8::UnboundScript> unbound;
			if(!v8::ScriptCompiler::CompileUnboundScript(
					iso, &src, data ? v8::ScriptCompiler::kConsumeCodeCache : v8::ScriptCompiler::kNoCompileOptions)
			        .ToLocal(&unbound))
				return false;

			bool rejected = !data || src.GetCachedData()->rejected;
			m->builtin.Reset(iso, unbound);
			m->builtin_name = name;

			v8::Local<v8::Value> ret;
			bool ok = unbound->BindToCurrentContext()->Run(c.raw()).ToLocal(&ret);

			if(ok && rejected)
			{
				std::unique_ptr<v8::ScriptCompiler::CachedData> out(v8::ScriptCompiler::CreateCodeCache(unbound));
				if(out && out->length > 0)
				{
					std::string bytes(reinterpret_cast<const char*>(out->data), out->length);
					if(code_cache::enabled()) code_cache::store(code_cache::key("v8dom", name, id), std::string(bytes));

					std::lock_guard<std::mutex> g(g_builtin_lock);
					g_builtin_cache = std::move(bytes);
				}
			}
			else if(ok)
			{
				std::lock_guard<std::mutex> g(g_builtin_lock);
				if(g_builtin_cache.empty()) g_builtin_cache = cached;
			}

			return ok;
		}

		value runtime::eval_console(const context& c, const std::string& code, bool async)
		{
			v8::Isolate* iso = m->iso;

			auto compile = [iso](const std::string& text, v8::Local<v8::UnboundScript>& out)
			{
				v8::ScriptOrigin origin(v8str(iso, "<console>"));
				v8::ScriptCompiler::Source src(v8str(iso, text), origin);
				return v8::ScriptCompiler::CompileUnboundScript(iso, &src).ToLocal(&out);
			};

			v8::Local<v8::UnboundScript> unbound;
			if(async)
			{
				// top-level await: V8's API has no REPL mode
				bool expression = false;
				{
					v8::TryCatch tc(iso);
					expression = compile("(async () => (\n" + code + "\n))().then(v => ({value: v}))", unbound);
				}
				if(!expression && !compile("(async () => {\n" + code + "\n})().then(v => ({value: v}))", unbound))
					return value::exception();
			}
			else if(!compile(code, unbound))
			{
				return value::exception();
			}

			return value(unbound->BindToCurrentContext()->Run(c.raw()));
		}

		// A WebAssembly.Module posted to a worker (or a frame) is the same compiled module there, as in Chrome: the
		// bytes carry an id of the compiled module, kept here for the receiving isolate. google.com/maps posts its
		// module to a worker; the clone threw DataCloneError and the map stayed a preview without its controls.
		// The last few stay: a message may be read later, or more than once (a BroadcastChannel).
		namespace
		{
#if !defined(YURBA_HTML_JS_V8_LITE)
			std::mutex g_wasm_lock;
			std::deque<std::pair<uint32_t, std::shared_ptr<v8::CompiledWasmModule>>> g_wasm_modules;
			uint32_t g_wasm_next = 1;
#endif

			struct clone_serializer_delegate : v8::ValueSerializer::Delegate
			{
					v8::Isolate* iso;

					explicit clone_serializer_delegate(v8::Isolate* i) : iso(i) {}

					void ThrowDataCloneError(v8::Local<v8::String> message) override { iso->ThrowException(v8::Exception::Error(message)); }
#if !defined(YURBA_HTML_JS_V8_LITE)
					v8::Maybe<uint32_t> GetWasmModuleTransferId(v8::Isolate*, v8::Local<v8::WasmModuleObject> module) override
					{
						auto compiled = std::make_shared<v8::CompiledWasmModule>(module->GetCompiledModule());

						std::lock_guard<std::mutex> g(g_wasm_lock);
						uint32_t id = g_wasm_next++;
						g_wasm_modules.emplace_back(id, std::move(compiled));

						while(g_wasm_modules.size() > 32)
							g_wasm_modules.pop_front();

						return v8::Just(id);
					}
#endif
			};

			struct clone_deserializer_delegate : v8::ValueDeserializer::Delegate
			{
#if !defined(YURBA_HTML_JS_V8_LITE)
					v8::MaybeLocal<v8::WasmModuleObject> GetWasmModuleFromId(v8::Isolate* iso, uint32_t id) override
					{
						std::shared_ptr<v8::CompiledWasmModule> compiled;
						{
							std::lock_guard<std::mutex> g(g_wasm_lock);
							for(const auto& m : g_wasm_modules)
							{
								if(m.first == id) compiled = m.second;
							}
						}

						if(!compiled)
						{
							iso->ThrowException(v8::Exception::Error(v8str(iso, "The WebAssembly.Module is no longer available")));
							return {};
						}

						return v8::WasmModuleObject::FromCompiledModule(iso, *compiled);
					}
#endif
			};
		} // namespace

		bool context::serialize(const value& x, std::string& out) const
		{
			clone_serializer_delegate delegate(m_iso);
			v8::ValueSerializer ser(m_iso, &delegate);

			ser.WriteHeader();
			if(!ser.WriteValue(m_ctx, x.raw(m_iso)).FromMaybe(false)) return false;

			auto buf = ser.Release();
			out.assign(reinterpret_cast<const char*>(buf.first), buf.second);
			free(buf.first);

			return true;
		}

		value context::undetectable(const value& proto) const
		{
			v8::Local<v8::ObjectTemplate> t = v8::ObjectTemplate::New(m_iso);
			t->MarkAsUndetectable();

			t->SetCallAsFunctionHandler(
				[](const v8::FunctionCallbackInfo<v8::Value>& info)
				{
					v8::Isolate* iso = info.GetIsolate();
					v8::Local<v8::Context> c = iso->GetCurrentContext();
					v8::Local<v8::Value> item;
					if(!info.This()->Get(c, v8::String::NewFromUtf8Literal(iso, "item")).ToLocal(&item) || !item->IsFunction()) return;

					v8::Local<v8::Value> arg = info.Length() > 0 ? info[0] : v8::Undefined(iso).As<v8::Value>();
					v8::Local<v8::Value> ret;
					if(item.As<v8::Function>()->Call(c, info.This(), 1, &arg).ToLocal(&ret)) info.GetReturnValue().Set(ret);
				});

			v8::Local<v8::Object> obj;
			if(!t->NewInstance(m_ctx).ToLocal(&obj)) return value::exception();

			if(proto.is_object()) (void) obj->SetPrototype(m_ctx, proto.raw(m_iso)).FromMaybe(false);
			return value(obj);
		}

		value context::function_to_string(const value& self, const char* builtin) const
		{
			v8::Local<v8::Value> v = self.raw(m_iso);
			if(!v->IsFunction())
			{
				// V8's own throws, so the error's stack has Chrome's "at Function.toString (<anonymous>)": bot checks
				// (CreepJS, Google's) look for it to tell a replaced toString
				v8::Local<v8::Value> builtin_fn;
				if(m_ctx->Global()->GetPrivate(m_ctx, v8::Private::ForApi(m_iso, v8str("yh.builtinToString"))).ToLocal(&builtin_fn) &&
				   builtin_fn->IsFunction())
				{
					v8::TryCatch tc(m_iso);
					v8::Local<v8::Value> ret;
					if(builtin_fn.As<v8::Function>()->Call(m_ctx, v, 0, nullptr).ToLocal(&ret)) return value(ret);

					if(tc.HasCaught())
					{
						tc.ReThrow();
						return value::exception();
					}
				}

				m_iso->ThrowException(v8::Exception::TypeError(v8str("Function.prototype.toString requires that 'this' be a Function")));
				return value::exception();
			}

			// our marked proxies print with their target's name
			v8::Local<v8::Private> mark = v8::Private::ForApi(m_iso, v8str("yh.native"));
			if(v->IsProxy() && v.As<v8::Object>()->HasPrivate(m_ctx, mark).FromMaybe(false))
			{
				while(v->IsProxy())
					v = v.As<v8::Proxy>()->GetTarget();
			}

			v8::Local<v8::Function> fn = v.As<v8::Function>();
			if(v->IsFunction() && !v->IsProxy() && fn->ScriptId() != v8::UnboundScript::kNoScriptId)
			{
				v8::Local<v8::Value> res = fn->GetScriptOrigin().ResourceName();
				if(!res.IsEmpty() && res->IsString() && res->StrictEquals(v8str(builtin)))
				{
					// the name property: dom.js renames accessors made from plain functions
					v8::Local<v8::Value> name;
					std::string text = "function ";
					if(fn->GetRealNamedProperty(m_ctx, v8str("name")).ToLocal(&name) && name->IsString())
					{
						v8::String::Utf8Value s(m_iso, name);
						if(*s) text += *s;
					}

					text += "() { [native code] }";
					return value(v8str(text.data(), text.size()));
				}
			}

			return value(fn->FunctionProtoToString(m_ctx));
		}

		void context::heap_sizes(double out[3]) const
		{
			v8::HeapStatistics hs;
			m_iso->GetHeapStatistics(&hs);

			out[0] = (double) hs.used_heap_size();
			out[1] = (double) hs.total_heap_size();
			out[2] = (double) hs.heap_size_limit();
		}

		void context::keep_builtin_to_string(const value& fn) const
		{
			v8::Local<v8::Value> f = fn.raw(m_iso);
			if(f->IsFunction())
				(void) m_ctx->Global()->SetPrivate(m_ctx, v8::Private::ForApi(m_iso, v8str("yh.builtinToString")), f).FromMaybe(false);
		}

		void context::set_function_name(const value& fn, const value& name) const
		{
			v8::Local<v8::Value> f = fn.raw(m_iso);
			v8::Local<v8::Value> n = name.raw(m_iso);

			if(f->IsFunction() && !f->IsProxy() && n->IsString()) f.As<v8::Function>()->SetName(n.As<v8::String>());
		}

		void context::mark_native(const value& proxy) const
		{
			v8::Local<v8::Value> p = proxy.raw(m_iso);
			if(p->IsProxy())
				(void) p.As<v8::Object>()
					->SetPrivate(m_ctx, v8::Private::ForApi(m_iso, v8str("yh.native")), v8::True(m_iso))
					.FromMaybe(false);
		}

		value context::private_symbol(const value& name, bool shared) const
		{
			v8::Local<v8::Value> n = name.raw(m_iso);
			v8::Local<v8::String> s = n->IsString() ? n.As<v8::String>() : v8str("");
			v8::Local<v8::Private> p =
				shared ? v8::Private::ForApi(m_iso, v8::String::Concat(m_iso, v8str("yh.js."), s)) : v8::Private::New(m_iso, s);

			// inside V8 a Private is a Symbol with the private flag; keyed loads and stores take it as any symbol
			return value(*reinterpret_cast<v8::Local<v8::Value>*>(&p));
		}

		std::string context::frame_script(int depth) const
		{
			v8::Local<v8::StackTrace> st = v8::StackTrace::CurrentStackTrace(m_iso, depth + 1, v8::StackTrace::kScriptName);
			if(st.IsEmpty() || st->GetFrameCount() <= depth) return {};

			v8::Local<v8::String> name = st->GetFrame(m_iso, depth)->GetScriptName();
			if(name.IsEmpty()) return {};

			v8::String::Utf8Value s(m_iso, name);
			return *s ? std::string(*s) : std::string();
		}

		value context::deserialize(const std::string& bytes) const
		{
			clone_deserializer_delegate delegate;
			v8::ValueDeserializer des(m_iso, reinterpret_cast<const uint8_t*>(bytes.data()), bytes.size(), &delegate);
			if(!des.ReadHeader(m_ctx).FromMaybe(false)) return value::exception();

			return value(des.ReadValue(m_ctx));
		}

		bool context::compiles(const std::string& code, const char* filename) const
		{
			v8::TryCatch tc(m_iso);
			v8::ScriptOrigin origin(v8str(filename));
			v8::ScriptCompiler::Source src(v8str(code.data(), code.size()), origin);
			v8::Local<v8::UnboundScript> unbound;
			return v8::ScriptCompiler::CompileUnboundScript(m_iso, &src).ToLocal(&unbound);
		}

		void set_jit_enabled(bool on)
		{
			g_jit_wanted = on;
		}

		bool jit_available()
		{
#if defined(YURBA_HTML_JS_V8_LITE)
			return false;
#else
			return true;
#endif
		}

		bool jit_active()
		{
			return g_initialized ? g_jit_active.load() : jit_available() && g_jit_wanted;
		}

		void collect_garbage(const context& cx)
		{
			cx.isolate()->LowMemoryNotification();
		}

		int live_runtimes()
		{
			return g_live_runtimes.load();
		}

		std::string heap_report(const context& cx)
		{
			v8::Isolate* iso = cx.isolate();
			v8::HeapStatistics hs;
			iso->GetHeapStatistics(&hs);

			const double mb = 1024.0 * 1024.0;
			char buf[512];
			snprintf(buf, sizeof buf, "js: committed %.1f MB, used %.1f, external %.1f, malloced %.1f, code %.1f;",
			         hs.total_physical_size() / mb, hs.used_heap_size() / mb, hs.external_memory() / mb, hs.malloced_memory() / mb,
			         (hs.total_heap_size_executable()) / mb);

			std::string out = buf;

			for(size_t i = 0; i < iso->NumberOfHeapSpaces(); i++)
			{
				v8::HeapSpaceStatistics ss;
				if(!iso->GetHeapSpaceStatistics(&ss, i) || ss.physical_space_size() < 1024 * 1024) continue;

				snprintf(buf, sizeof buf, " %s %.1f/%.1f", ss.space_name(), ss.space_used_size() / mb, ss.physical_space_size() / mb);
				out += buf;
			}

			return out;
		}

		size_t heap_used(const context& cx)
		{
			v8::HeapStatistics hs;
			cx.isolate()->GetHeapStatistics(&hs);
			return hs.used_heap_size() + hs.external_memory();
		}

		size_t heap_committed(const context& cx)
		{
			v8::HeapStatistics hs;
			cx.isolate()->GetHeapStatistics(&hs);
			return hs.total_physical_size();
		}

		void attach_thread(const context& cx)
		{
			ULONG_PTR low = 0;
			ULONG_PTR high = 0;
			GetCurrentThreadStackLimits(&low, &high);

			// margin for the C++ under the scripts
			cx.isolate()->SetStackLimit(low + 256 * 1024);

			// the CPU profiler samples only the thread that started it
			runtime::rebind_profiler(cx.isolate());
		}

		int sample_stack(const context& cx, char* buf, size_t size, int max_frames)
		{
			v8::Isolate* iso = cx.isolate();
			v8::HandleScope hs(iso);
			auto trace = v8::StackTrace::CurrentStackTrace(iso, max_frames, v8::StackTrace::kOverview);
			int n = trace->GetFrameCount();

			size_t pos = 0;
			if(size) buf[0] = 0;

			for(int i = 0; i < n && pos + 1 < size; i++)
			{
				auto frame = trace->GetFrame(iso, i);
				std::string name = utf8(iso, frame->GetFunctionName());
				std::string file = utf8(iso, frame->GetScriptName());

				int w = snprintf(buf + pos, size - pos, "%s %s:%d\n", name.empty() ? "<anonymous>" : name.c_str(), file.c_str(),
				                 frame->GetLineNumber());
				if(w < 0) break;
				pos += std::min((size_t) w, size - pos - 1);
			}

			return n;
		}
	} // namespace jsb

	void set_worker_task_hook(void (*hook)())
	{
		jsb::g_worker_task_hook = hook;
	}
} // namespace yurba::html::js
