#include <yurba/html/js/webgl.h>
#include <yurba/html/js/code_cache.h>
#include <windows.h>
#include <dxgi1_6.h>
#include <cstdlib>
#pragma comment(lib, "dxgi.lib")
#include <algorithm>
#include <cstring>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <thread>

namespace yurba::html::js
{
	namespace webgl
	{
		namespace
		{
			using EGLint = int32_t;
			using EGLBoolean = unsigned;
			using EGLenum = unsigned;
			using EGLDisplay = void*;
			using EGLConfig = void*;
			using EGLContext = void*;
			using EGLSurface = void*;
			const EGLint EGL_NONE = 0x3038;
			const EGLint EGL_TRUE = 1;
			const EGLint EGL_FALSE = 0;
			const EGLint EGL_RED_SIZE = 0x3024;
			const EGLint EGL_GREEN_SIZE = 0x3023;
			const EGLint EGL_BLUE_SIZE = 0x3022;
			const EGLint EGL_ALPHA_SIZE = 0x3021;
			const EGLint EGL_DEPTH_SIZE = 0x3025;
			const EGLint EGL_STENCIL_SIZE = 0x3026;
			const EGLint EGL_SAMPLES = 0x3031;
			const EGLint EGL_SAMPLE_BUFFERS = 0x3032;
			const EGLint EGL_SURFACE_TYPE = 0x3033;
			const EGLint EGL_PBUFFER_BIT = 0x0001;
			const EGLint EGL_RENDERABLE_TYPE = 0x3040;
			const EGLint EGL_OPENGL_ES2_BIT = 0x0004;
			const EGLint EGL_OPENGL_ES3_BIT = 0x0040;
			const EGLint EGL_WIDTH = 0x3057;
			const EGLint EGL_HEIGHT = 0x3056;
			const EGLint EGL_CONTEXT_MAJOR_VERSION = 0x3098;
			const EGLint EGL_CONTEXT_MINOR_VERSION = 0x30FB;
			const EGLint EGL_PLATFORM_ANGLE_ANGLE = 0x3202;
			const EGLint EGL_PLATFORM_ANGLE_TYPE_ANGLE = 0x3203;
			const EGLint EGL_PLATFORM_ANGLE_TYPE_D3D11_ANGLE = 0x3208;
			const EGLint EGL_CONTEXT_WEBGL_COMPATIBILITY_ANGLE = 0x33AC;
			const EGLint EGL_CONTEXT_BIND_GENERATES_RESOURCE_CHROMIUM = 0x33AD;
			const EGLint EGL_CONTEXT_CLIENT_ARRAYS_ENABLED_ANGLE = 0x3452;
			const EGLint EGL_ROBUST_RESOURCE_INITIALIZATION_ANGLE = 0x3453;
			const EGLint EGL_EXTENSIONS = 0x3055;
			const EGLenum EGL_OPENGL_ES_API = 0x30A0;

			struct egl_api
			{
					EGLDisplay(WINAPI* getPlatformDisplayEXT)(EGLenum, void*, const EGLint*) = nullptr;
					EGLBoolean(WINAPI* initialize)(EGLDisplay, EGLint*, EGLint*) = nullptr;
					EGLBoolean(WINAPI* chooseConfig)(EGLDisplay, const EGLint*, EGLConfig*, EGLint, EGLint*) = nullptr;
					EGLContext(WINAPI* createContext)(EGLDisplay, EGLConfig, EGLContext, const EGLint*) = nullptr;
					EGLSurface(WINAPI* createPbufferSurface)(EGLDisplay, EGLConfig, const EGLint*) = nullptr;
					EGLBoolean(WINAPI* makeCurrent)(EGLDisplay, EGLSurface, EGLSurface, EGLContext) = nullptr;
					EGLBoolean(WINAPI* destroySurface)(EGLDisplay, EGLSurface) = nullptr;
					EGLBoolean(WINAPI* destroyContext)(EGLDisplay, EGLContext) = nullptr;
					EGLint(WINAPI* getError)() = nullptr;
					EGLBoolean(WINAPI* bindAPI)(EGLenum) = nullptr;
					const char*(WINAPI* queryString)(EGLDisplay, EGLint) = nullptr;
					void*(WINAPI* getProcAddress)(const char*) = nullptr;
			};

			using GLenum = unsigned;
			const GLenum GL_NO_ERROR = 0;
			const GLenum GL_FRAMEBUFFER = 0x8D40;
			const GLenum GL_FRAMEBUFFER_BINDING = 0x8CA6;
			const GLenum GL_READ_FRAMEBUFFER = 0x8CA8;
			const GLenum GL_DRAW_FRAMEBUFFER = 0x8CA9;
			const GLenum GL_READ_FRAMEBUFFER_BINDING = 0x8CAA;
			const GLenum GL_PACK_ALIGNMENT = 0x0D05;
			const GLenum GL_PACK_ROW_LENGTH = 0x0D02;
			const GLenum GL_PACK_SKIP_ROWS = 0x0D03;
			const GLenum GL_PACK_SKIP_PIXELS = 0x0D04;
			const GLenum GL_PIXEL_PACK_BUFFER = 0x88EB;
			const GLenum GL_PIXEL_PACK_BUFFER_BINDING = 0x88ED;
			const GLenum GL_RGBA = 0x1908;
			const GLenum GL_UNSIGNED_BYTE = 0x1401;
			const GLenum GL_COLOR_CLEAR_VALUE = 0x0C22;
			const GLenum GL_DEPTH_CLEAR_VALUE = 0x0B73;
			const GLenum GL_STENCIL_CLEAR_VALUE = 0x0B91;
			const GLenum GL_COLOR_WRITEMASK = 0x0C23;
			const GLenum GL_DEPTH_WRITEMASK = 0x0B72;
			const GLenum GL_STENCIL_WRITEMASK = 0x0B98;
			const GLenum GL_STENCIL_BACK_WRITEMASK = 0x8CA5;
			const GLenum GL_SCISSOR_TEST = 0x0C11;
			const GLenum GL_RASTERIZER_DISCARD = 0x8C89;
			const GLenum GL_COLOR_BUFFER_BIT = 0x4000;
			const GLenum GL_DEPTH_BUFFER_BIT = 0x0100;
			const GLenum GL_STENCIL_BUFFER_BIT = 0x0400;
			const GLenum GL_FRONT = 0x0404;
			const GLenum GL_BACK = 0x0405;
			const GLenum GL_EXTENSIONS = 0x1F03;
			const GLenum GL_REQUESTABLE_EXTENSIONS_ANGLE = 0x93A8;
			const GLenum GL_MAX_RENDERBUFFER_SIZE = 0x84E8;
			const GLenum GL_MAX_VIEWPORT_DIMS = 0x0D3A;

			struct gl_api
			{
					void(WINAPI* GetIntegerv)(GLenum, int*) = nullptr;
					void(WINAPI* GetFloatv)(GLenum, float*) = nullptr;
					void(WINAPI* GetBooleanv)(GLenum, unsigned char*) = nullptr;
					void(WINAPI* BindFramebuffer)(GLenum, unsigned) = nullptr;
					void(WINAPI* ReadPixels)(int, int, int, int, GLenum, GLenum, void*) = nullptr;
					void(WINAPI* PixelStorei)(GLenum, int) = nullptr;
					void(WINAPI* BindBuffer)(GLenum, unsigned) = nullptr;
					void(WINAPI* ClearColor)(float, float, float, float) = nullptr;
					void(WINAPI* ClearDepthf)(float) = nullptr;
					void(WINAPI* ClearStencil)(int) = nullptr;
					void(WINAPI* Clear)(unsigned) = nullptr;
					void(WINAPI* Enable)(GLenum) = nullptr;
					void(WINAPI* Disable)(GLenum) = nullptr;
					unsigned char(WINAPI* IsEnabled)(GLenum) = nullptr;
					void(WINAPI* ColorMask)(unsigned char, unsigned char, unsigned char, unsigned char) = nullptr;
					void(WINAPI* DepthMask)(unsigned char) = nullptr;
					void(WINAPI* StencilMaskSeparate)(GLenum, unsigned) = nullptr;
					GLenum(WINAPI* GetError)() = nullptr;
					const unsigned char*(WINAPI* GetString)(GLenum) = nullptr;
					void(WINAPI* RequestExtensionANGLE)(const char*) = nullptr;
					void(WINAPI* Viewport)(int, int, int, int) = nullptr;
					void(WINAPI* Scissor)(int, int, int, int) = nullptr;
			};

			struct state
			{
					bool tried = false;
					bool ok = false;
					HMODULE egl_dll = nullptr;
					HMODULE gles_dll = nullptr;
					egl_api egl;
					gl_api gl;
					EGLDisplay display = nullptr;
					std::vector<void*> table;
			};

			state& S()
			{
				static state s;
				return s;
			}

			std::mutex g_load_lock;
			thread_local context* t_current = nullptr;
			// ANGLE's D3D11 renderer is one per display, shared by all contexts, and breaks (draws read freed state) when
			// contexts are current on two threads, so only one thread at a time may have current contexts
			std::mutex g_bind_lock;
			std::condition_variable g_bind_cv;
			std::thread::id g_bound; // the thread allowed to make contexts current, none if empty
			std::atomic<int> g_waiting{0};
			thread_local bool t_bound = false; // this thread is g_bound

			// false after a long wait: the GL owner is blocked (possibly on this thread)
			bool bind_thread()
			{
				if(t_bound) return true;

				const std::thread::id me = std::this_thread::get_id();
				std::unique_lock<std::mutex> guard(g_bind_lock);

				if(g_bound != std::thread::id())
				{
					g_waiting++;
					const bool free = g_bind_cv.wait_for(guard, std::chrono::seconds(2), [] { return g_bound == std::thread::id(); });
					g_waiting--;
					if(!free) return false;
				}

				g_bound = me;
				t_bound = true;
				return true;
			}

			void unbind_thread()
			{
				if(!t_bound) return;

				t_bound = false;
				std::lock_guard<std::mutex> guard(g_bind_lock);

				if(g_bound != std::this_thread::get_id()) return;

				g_bound = std::thread::id();
				g_bind_cv.notify_all();
			}

			std::wstring exe_dir()
			{
				wchar_t path[MAX_PATH] = {};
				GetModuleFileNameW(nullptr, path, MAX_PATH);
				std::wstring p = path;
				size_t slash = p.find_last_of(L"\\/");
				return slash == std::wstring::npos ? std::wstring() : p.substr(0, slash + 1);
			}

			// The GPU drawing runs on (yurba::display::draw): the main monitor's, or the power-saving one for YURBA_DISPLAY_GPU=low.
			// false for YURBA_DISPLAY_GPU=high: ANGLE's default adapter then. On another GPU than the pages', a second driver
			// came into the process with the first WebGL canvas.
			bool pick_adapter(DXGI_ADAPTER_DESC1& desc)
			{
				const char* gpu = getenv("YURBA_DISPLAY_GPU");
				if(gpu && !_stricmp(gpu, "high")) return false;

				IDXGIFactory6* f6 = nullptr;
				IDXGIAdapter1* adapter = nullptr;

				if(SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&f6))))
				{
					if(!gpu || _stricmp(gpu, "low"))
					{
						// the adapter whose output shows the primary monitor; else the first one with a monitor
						const POINT origin = {0, 0};
						const HMONITOR primary = MonitorFromPoint(origin, MONITOR_DEFAULTTOPRIMARY);
						IDXGIAdapter1* a = nullptr;
						IDXGIAdapter1* first = nullptr;

						for(UINT i = 0; !adapter && f6->EnumAdapters1(i, &a) != DXGI_ERROR_NOT_FOUND; i++)
						{
							IDXGIOutput* output = nullptr;
							if(SUCCEEDED(a->GetDesc1(&desc)) && !(desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE))
							{
								for(UINT o = 0; !adapter && a->EnumOutputs(o, &output) != DXGI_ERROR_NOT_FOUND; o++)
								{
									DXGI_OUTPUT_DESC od;

									if(!first)
									{
										first = a;
										first->AddRef();
									}

									if(SUCCEEDED(output->GetDesc(&od)) && od.Monitor == primary)
									{
										adapter = a;
										adapter->AddRef();
									}

									output->Release();
								}
							}
							a->Release();
						}

						if(!adapter)
							adapter = first;
						else if(first)
							first->Release();
					}

					if(!adapter) f6->EnumAdapterByGpuPreference(0, DXGI_GPU_PREFERENCE_MINIMUM_POWER, IID_PPV_ARGS(&adapter));
				}

				const bool ok = adapter && SUCCEEDED(adapter->GetDesc1(&desc));

				if(adapter) adapter->Release();
				if(f6) f6->Release();
				return ok;
			}

			template<class T>
			void load_fn(HMODULE m, T& fn, const char* name)
			{
				fn = reinterpret_cast<T>(GetProcAddress(m, name));
			}

			// EGL_ANDROID_blob_cache: ANGLE hands over its linked programs (with their D3D bytecode) and asks for them
			// again at the next link of the same shaders
			using blob_size = intptr_t; // EGLsizeiANDROID

			std::string blob_key(const void* key, blob_size size)
			{
				return code_cache::key("angle", std::string(), std::string(static_cast<const char*>(key), size_t(size)));
			}

			void WINAPI blob_set(const void* key, blob_size key_size, const void* value, blob_size value_size)
			{
				if(key_size <= 0 || value_size <= 0) return;

				code_cache::store(blob_key(key, key_size), std::string(static_cast<const char*>(value), size_t(value_size)));
			}

			// asked twice: for the size, then with a buffer of that size
			blob_size WINAPI blob_get(const void* key, blob_size key_size, void* value, blob_size value_size)
			{
				thread_local std::string last_key;
				thread_local std::string last_value;

				if(key_size <= 0) return 0;

				std::string k = blob_key(key, key_size);

				if(k != last_key)
				{
					last_key = k;
					if(!code_cache::load(k, last_value)) last_value.clear();
				}

				if(last_value.empty()) return 0;

				if(value && value_size >= blob_size(last_value.size())) memcpy(value, last_value.data(), last_value.size());
				return blob_size(last_value.size());
			}
		} // namespace

#define YURBA_HTML_JS_WEBGL_NAMES
#include "webgl_gen.inc"
#undef YURBA_HTML_JS_WEBGL_NAMES

		static bool load()
		{
			std::lock_guard<std::mutex> guard(g_load_lock);

			state& s = S();
			if(s.tried) return s.ok;

			s.tried = true;
			std::wstring dir = exe_dir();
			// only the browser's own DLLs, never ones from the search path
			s.gles_dll = LoadLibraryExW((dir + L"libGLESv2.dll").c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
			s.egl_dll = LoadLibraryExW((dir + L"libEGL.dll").c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);

			if(!s.gles_dll || !s.egl_dll) return false;

			auto& e = s.egl;
			load_fn(s.egl_dll, e.initialize, "eglInitialize");
			load_fn(s.egl_dll, e.chooseConfig, "eglChooseConfig");
			load_fn(s.egl_dll, e.createContext, "eglCreateContext");
			load_fn(s.egl_dll, e.createPbufferSurface, "eglCreatePbufferSurface");
			load_fn(s.egl_dll, e.makeCurrent, "eglMakeCurrent");
			load_fn(s.egl_dll, e.destroySurface, "eglDestroySurface");
			load_fn(s.egl_dll, e.destroyContext, "eglDestroyContext");
			load_fn(s.egl_dll, e.getError, "eglGetError");
			load_fn(s.egl_dll, e.bindAPI, "eglBindAPI");
			load_fn(s.egl_dll, e.queryString, "eglQueryString");
			load_fn(s.egl_dll, e.getProcAddress, "eglGetProcAddress");

			if(!e.initialize || !e.chooseConfig || !e.createContext || !e.createPbufferSurface || !e.makeCurrent || !e.getProcAddress)
				return false;

			e.getPlatformDisplayEXT = reinterpret_cast<decltype(e.getPlatformDisplayEXT)>(e.getProcAddress("eglGetPlatformDisplayEXT"));
			if(!e.getPlatformDisplayEXT) return false;

			// the pages' GPU, or a laptop keeps both GPUs' drivers loaded
			EGLint display_attrs[] = {
				EGL_PLATFORM_ANGLE_TYPE_ANGLE, EGL_PLATFORM_ANGLE_TYPE_D3D11_ANGLE, EGL_NONE, 0, EGL_NONE, 0, EGL_NONE};

			DXGI_ADAPTER_DESC1 desc;
			if(pick_adapter(desc))
			{
				const EGLint EGL_PLATFORM_ANGLE_D3D_LUID_HIGH_ANGLE = 0x34A0;
				const EGLint EGL_PLATFORM_ANGLE_D3D_LUID_LOW_ANGLE = 0x34A1;
				display_attrs[2] = EGL_PLATFORM_ANGLE_D3D_LUID_HIGH_ANGLE;
				display_attrs[3] = desc.AdapterLuid.HighPart;
				display_attrs[4] = EGL_PLATFORM_ANGLE_D3D_LUID_LOW_ANGLE;
				display_attrs[5] = static_cast<EGLint>(desc.AdapterLuid.LowPart);
			}

			s.display = e.getPlatformDisplayEXT(EGL_PLATFORM_ANGLE_ANGLE, nullptr, display_attrs);

			EGLint major = 0;
			EGLint minor = 0;
			if(!s.display || !e.initialize(s.display, &major, &minor)) return false;

			if(e.bindAPI) e.bindAPI(EGL_OPENGL_ES_API);

			// a page's shaders compile once, not on every visit: github's footer globe spent ~150 ms in D3DCompile on the
			// page thread when it came into view (Chrome keeps them in its GPU disk cache)
			if(e.queryString && code_cache::enabled())
			{
				using set_funcs_fn = void(WINAPI*)(EGLDisplay, decltype(&blob_set), decltype(&blob_get));
				const char* exts = e.queryString(s.display, 0x3055 /* EGL_EXTENSIONS */);
				auto set_funcs = reinterpret_cast<set_funcs_fn>(e.getProcAddress("eglSetBlobCacheFuncsANDROID"));

				if(exts && strstr(exts, "EGL_ANDROID_blob_cache") && set_funcs) set_funcs(s.display, &blob_set, &blob_get);
			}

			auto& g = s.gl;
			HMODULE m = s.gles_dll;

			load_fn(m, g.GetIntegerv, "glGetIntegerv");
			load_fn(m, g.GetFloatv, "glGetFloatv");
			load_fn(m, g.GetBooleanv, "glGetBooleanv");
			load_fn(m, g.BindFramebuffer, "glBindFramebuffer");
			load_fn(m, g.ReadPixels, "glReadPixels");
			load_fn(m, g.PixelStorei, "glPixelStorei");
			load_fn(m, g.BindBuffer, "glBindBuffer");
			load_fn(m, g.ClearColor, "glClearColor");
			load_fn(m, g.ClearDepthf, "glClearDepthf");
			load_fn(m, g.ClearStencil, "glClearStencil");
			load_fn(m, g.Clear, "glClear");
			load_fn(m, g.Enable, "glEnable");
			load_fn(m, g.Disable, "glDisable");
			load_fn(m, g.IsEnabled, "glIsEnabled");
			load_fn(m, g.ColorMask, "glColorMask");
			load_fn(m, g.DepthMask, "glDepthMask");
			load_fn(m, g.StencilMaskSeparate, "glStencilMaskSeparate");
			load_fn(m, g.GetError, "glGetError");
			load_fn(m, g.GetString, "glGetString");
			load_fn(m, g.RequestExtensionANGLE, "glRequestExtensionANGLE");
			load_fn(m, g.Viewport, "glViewport");
			load_fn(m, g.Scissor, "glScissor");

			if(!g.GetIntegerv || !g.ReadPixels || !g.BindFramebuffer || !g.Clear || !g.GetError) return false;

			size_t n = sizeof(k_gl_names) / sizeof(k_gl_names[0]);
			s.table.resize(n);

			for(size_t i = 0; i < n; i++)
			{
				void* p = reinterpret_cast<void*>(GetProcAddress(m, k_gl_names[i]));
				if(!p) p = e.getProcAddress(k_gl_names[i]);
				s.table[i] = p;
			}

			s.ok = true;
			return true;
		}

		bool available()
		{
			return load();
		}

		void prewarm()
		{
			static std::atomic<bool> started{false};
			if(started.exchange(true)) return;

			std::thread([] { load(); }).detach();
		}

		bool adapter_ids(unsigned& vendor, unsigned& device)
		{
			static const std::pair<unsigned, unsigned> ids = []
			{
				DXGI_ADAPTER_DESC1 desc = {};
				bool ok = pick_adapter(desc);

				if(!ok)
				{
					// ANGLE's default: the first adapter
					IDXGIFactory1* f = nullptr;
					IDXGIAdapter1* a = nullptr;
					if(SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&f))) && f->EnumAdapters1(0, &a) != DXGI_ERROR_NOT_FOUND)
						ok = SUCCEEDED(a->GetDesc1(&desc));
					if(a) a->Release();
					if(f) f->Release();
				}

				return ok ? std::make_pair((unsigned) desc.VendorId, (unsigned) desc.DeviceId) : std::make_pair(0u, 0u);
			}();

			vendor = ids.first;
			device = ids.second;
			return vendor != 0;
		}

		void* const* functions()
		{
			return S().table.data();
		}

		int function_count()
		{
			return static_cast<int>(S().table.size());
		}

		std::unique_ptr<context> context::create(int width, int height, const attributes& attrs, std::string& error)
		{
			if(!load())
			{
				error = "Could not create a WebGL context: no ANGLE (libGLESv2.dll).";
				return nullptr;
			}
			if(!bind_thread())
			{
				error = "Could not create a WebGL context: the GPU is busy.";
				return nullptr;
			}

			state& s = S();
			std::unique_ptr<context> c(new context());
			c->m_attrs = attrs;
			c->m_display = s.display;

			// retry without MSAA if no such config exists
			for(int attempt = 0; attempt < 2 && !c->m_config; attempt++)
			{
				bool msaa = attrs.antialias && attempt == 0;
				const EGLint config_attrs[] = {EGL_RED_SIZE,
				                               8,
				                               EGL_GREEN_SIZE,
				                               8,
				                               EGL_BLUE_SIZE,
				                               8,
				                               EGL_ALPHA_SIZE,
				                               attrs.alpha ? 8 : 0,
				                               EGL_DEPTH_SIZE,
				                               attrs.depth ? 24 : 0,
				                               EGL_STENCIL_SIZE,
				                               attrs.stencil ? 8 : 0,
				                               EGL_SAMPLE_BUFFERS,
				                               msaa ? 1 : 0,
				                               EGL_SAMPLES,
				                               msaa ? 4 : 0,
				                               EGL_SURFACE_TYPE,
				                               EGL_PBUFFER_BIT,
				                               EGL_RENDERABLE_TYPE,
				                               attrs.webgl2 ? EGL_OPENGL_ES3_BIT : EGL_OPENGL_ES2_BIT,
				                               EGL_NONE};

				EGLConfig cfg = nullptr;
				EGLint count = 0;
				if(s.egl.chooseConfig(s.display, config_attrs, &cfg, 1, &count) && count > 0) c->m_config = cfg;
			}

			if(!c->m_config)
			{
				error = "Could not create a WebGL context: no suitable config.";
				return nullptr;
			}

			const EGLint context_attrs[] = {EGL_CONTEXT_MAJOR_VERSION,
			                                attrs.webgl2 ? 3 : 2,
			                                EGL_CONTEXT_MINOR_VERSION,
			                                0,
			                                EGL_CONTEXT_WEBGL_COMPATIBILITY_ANGLE,
			                                EGL_TRUE,
			                                EGL_ROBUST_RESOURCE_INITIALIZATION_ANGLE,
			                                EGL_TRUE,
			                                EGL_CONTEXT_CLIENT_ARRAYS_ENABLED_ANGLE,
			                                EGL_FALSE,
			                                EGL_CONTEXT_BIND_GENERATES_RESOURCE_CHROMIUM,
			                                EGL_FALSE,
			                                EGL_NONE};

			c->m_context = s.egl.createContext(s.display, c->m_config, nullptr, context_attrs);
			if(!c->m_context)
			{
				error = "Could not create a WebGL context.";
				return nullptr;
			}

			if(!c->make_surface(width, height))
			{
				error = "Could not create the drawing buffer of a WebGL context.";
				return nullptr;
			}

			c->make_current();

			// limits were read without a surface, so the defaults didn't get the buffer size
			if(s.gl.Viewport) s.gl.Viewport(0, 0, c->m_width, c->m_height);
			if(s.gl.Scissor) s.gl.Scissor(0, 0, c->m_width, c->m_height);

			if(s.gl.GetString)
			{
				const char* ext = reinterpret_cast<const char*>(s.gl.GetString(GL_EXTENSIONS));
				c->m_enabled = ext ? ext : "";

				const char* req = reinterpret_cast<const char*>(s.gl.GetString(GL_REQUESTABLE_EXTENSIONS_ANGLE));
				c->m_requestable = req ? req : "";
				s.gl.GetError(); // clear the error from an old ANGLE without requestable extensions
			}

			return c;
		}

		context::~context()
		{
			state& s = S();

			// ANGLE makes a context current to free it; after a long wait it's leaked rather than risked
			if(!bind_thread()) return;

			if(t_current == this)
			{
				s.egl.makeCurrent(m_display, nullptr, nullptr, nullptr);
				t_current = nullptr;
			}

			if(m_surface) s.egl.destroySurface(m_display, m_surface);
			if(m_context) s.egl.destroyContext(m_display, m_context);

			if(!t_current) unbind_thread();
		}

		bool context::make_surface(int width, int height)
		{
			state& s = S();
			if(!bind_thread()) return false;

			// at least 1x1: a zero-sized canvas still has a context
			int w = std::max(1, width);
			int h = std::max(1, height);

			if(m_context && s.gl.GetIntegerv && make_current())
			{
				int max_rb = 0;
				int dims[2] = {0, 0};

				s.gl.GetIntegerv(GL_MAX_RENDERBUFFER_SIZE, &max_rb);
				s.gl.GetIntegerv(GL_MAX_VIEWPORT_DIMS, dims);

				int limit = std::max(1, std::min(max_rb > 0 ? max_rb : 4096, dims[0] > 0 ? std::min(dims[0], dims[1]) : 4096));

				if(w > limit || h > limit)
				{
					double k = std::min((double) limit / w, (double) limit / h);
					w = std::max(1, (int) (w * k));
					h = std::max(1, (int) (h * k));
				}
			}

			const EGLint attrs[] = {EGL_WIDTH, w, EGL_HEIGHT, h, EGL_NONE};
			EGLSurface surface = s.egl.createPbufferSurface(m_display, m_config, attrs);
			if(!surface) return false;

			if(t_current == this)
			{
				s.egl.makeCurrent(m_display, nullptr, nullptr, nullptr);
				t_current = nullptr;
			}

			if(m_surface) s.egl.destroySurface(m_display, m_surface);
			m_surface = surface;

			m_width = width > 0 ? w : 0;
			m_height = height > 0 ? h : 0;
			m_dirty = true;
			return true;
		}

		void release_current()
		{
			if(t_current)
			{
				S().egl.makeCurrent(t_current->m_display, nullptr, nullptr, nullptr);
				t_current = nullptr;
			}

			unbind_thread();
		}

		void yield()
		{
			if(g_waiting > 0) release_current();
		}

		bool context::make_current()
		{
			if(!bind_thread()) return false;
			if(t_current == this) return true;

			S().egl.makeCurrent(m_display, m_surface, m_surface, m_context);
			t_current = this;
			return true;
		}

		bool context::resize(int width, int height)
		{
			if(width == m_width && height == m_height) return true;

			bool ok = make_surface(width, height);
			make_current();
			return ok;
		}

		unsigned context::get_error()
		{
			if(!make_current()) return 0x9242; // CONTEXT_LOST_WEBGL

			if(!m_errors.empty())
			{
				unsigned e = m_errors.front();
				m_errors.erase(m_errors.begin());
				return e;
			}

			return S().gl.GetError();
		}

		bool context::has_gl_extension(const char* gl_name) const
		{
			auto has = [gl_name](const std::string& list)
			{
				size_t n = strlen(gl_name);
				for(size_t at = list.find(gl_name); at != std::string::npos; at = list.find(gl_name, at + 1))
				{
					bool start = at == 0 || list[at - 1] == ' ';
					bool end = at + n == list.size() || list[at + n] == ' ';
					if(start && end) return true;
				}
				return false;
			};
			return has(m_enabled) || has(m_requestable);
		}

		bool context::request_extension(const char* gl_name)
		{
			state& s = S();
			if(!make_current()) return false;

			auto enabled = [&]()
			{
				std::string list = " " + m_enabled + " ";
				return list.contains(std::string(" ") + gl_name + " ");
			};
			if(enabled()) return true;

			std::string req = " " + m_requestable + " ";
			if(!s.gl.RequestExtensionANGLE || !req.contains(std::string(" ") + gl_name + " ")) return false;

			s.gl.RequestExtensionANGLE(gl_name);
			const char* ext = reinterpret_cast<const char*>(s.gl.GetString(GL_EXTENSIONS));
			m_enabled = ext ? ext : "";

			return enabled();
		}

		// m_readback's rows, bottom-up as GL reads them, to premultiplied top-down BGRA
		void context::convert_readback(std::vector<uint8_t>& bgra) const
		{
			const int w = m_width;
			const int h = m_height;
			const size_t row = size_t(w) * 4;
			const std::vector<uint8_t>& rgba = m_readback;
			bgra.resize(rgba.size());

			for(int y = 0; y < h; y++)
			{
				const uint8_t* src = rgba.data() + size_t(h - 1 - y) * row;
				uint8_t* dst = bgra.data() + size_t(y) * row;

				if(m_readback_bgra)
				{
					memcpy(dst, src, row);
					continue;
				}

				for(int x = 0; x < w; x++, src += 4, dst += 4)
				{
					uint8_t a = m_attrs.alpha ? src[3] : 255;
					if(m_attrs.premultiplied || a == 255)
					{
						dst[0] = std::min(src[2], a);
						dst[1] = std::min(src[1], a);
						dst[2] = std::min(src[0], a);
					}
					else
					{
						dst[0] = uint8_t((src[2] * a + 127) / 255);
						dst[1] = uint8_t((src[1] * a + 127) / 255);
						dst[2] = uint8_t((src[0] * a + 127) / 255);
					}

					dst[3] = a;
				}
			}
		}

		bool context::last_frame(std::vector<uint8_t>& bgra) const
		{
			if(m_readback.empty() || m_readback.size() != size_t(m_width) * m_height * 4) return false;

			convert_readback(bgra);
			return true;
		}

		bool context::present(std::vector<uint8_t>& bgra, bool read)
		{
			state& s = S();
			auto& g = s.gl;

			if(!make_current()) return false;

			m_dirty = false;
			int w = m_width;
			int h = m_height;
			if(w <= 0 || h <= 0) return false;

			// Keep the page's unread errors; errors from this readback are dropped below.
			for(GLenum e = g.GetError(); e != GL_NO_ERROR; e = g.GetError())
				synthesize_error(e);

			int read_fb = 0;
			int draw_fb = 0;
			int pack_align = 4;
			int pack_row = 0;
			int pack_skip_rows = 0;
			int pack_skip_pixels = 0;
			int pack_buffer = 0;
			bool es3 = m_attrs.webgl2;

			g.GetIntegerv(es3 ? GL_READ_FRAMEBUFFER_BINDING : GL_FRAMEBUFFER_BINDING, &read_fb);
			g.GetIntegerv(GL_FRAMEBUFFER_BINDING, &draw_fb);
			g.GetIntegerv(GL_PACK_ALIGNMENT, &pack_align);

			if(es3)
			{
				g.GetIntegerv(GL_PACK_ROW_LENGTH, &pack_row);
				g.GetIntegerv(GL_PACK_SKIP_ROWS, &pack_skip_rows);
				g.GetIntegerv(GL_PACK_SKIP_PIXELS, &pack_skip_pixels);
				g.GetIntegerv(GL_PIXEL_PACK_BUFFER_BINDING, &pack_buffer);
				if(pack_buffer) g.BindBuffer(GL_PIXEL_PACK_BUFFER, 0);
				if(pack_row) g.PixelStorei(GL_PACK_ROW_LENGTH, 0);
				if(pack_skip_rows) g.PixelStorei(GL_PACK_SKIP_ROWS, 0);
				if(pack_skip_pixels) g.PixelStorei(GL_PACK_SKIP_PIXELS, 0);
			}

			if(pack_align != 4) g.PixelStorei(GL_PACK_ALIGNMENT, 4);
			g.BindFramebuffer(es3 ? GL_READ_FRAMEBUFFER : GL_FRAMEBUFFER, 0);

			// BGRA is ANGLE's native D3D11 format: no swizzle
			if(m_bgra_read < 0)
			{
				const char* ext = reinterpret_cast<const char*>(g.GetString(GL_EXTENSIONS));
				m_bgra_read = ext && strstr(ext, "GL_EXT_read_format_bgra") ? 1 : 0;
			}

			std::vector<uint8_t>& rgba = m_readback;
			if(read) rgba.resize(size_t(w) * h * 4);

			if(!read)
			{
				// just end the frame
			}
			else if(m_bgra_read && m_attrs.premultiplied && m_attrs.alpha)
			{
				g.ReadPixels(0, 0, w, h, 0x80E1 /* GL_BGRA_EXT */, GL_UNSIGNED_BYTE, rgba.data());
				m_readback_bgra = true;
			}
			else
			{
				g.ReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, rgba.data());
				m_readback_bgra = false;
			}

			if(read) convert_readback(bgra);

			// cleared after present without touching the page's GL state
			if(!m_attrs.preserve)
			{
				float color[4] = {0, 0, 0, 0};
				float depth = 1;
				int stencil = 0;
				int smask = -1;
				int sback = -1;
				unsigned char cmask[4] = {1, 1, 1, 1};
				unsigned char dmask = 1;

				g.GetFloatv(GL_COLOR_CLEAR_VALUE, color);
				g.GetFloatv(GL_DEPTH_CLEAR_VALUE, &depth);
				g.GetIntegerv(GL_STENCIL_CLEAR_VALUE, &stencil);
				g.GetBooleanv(GL_COLOR_WRITEMASK, cmask);
				g.GetBooleanv(GL_DEPTH_WRITEMASK, &dmask);
				g.GetIntegerv(GL_STENCIL_WRITEMASK, &smask);
				g.GetIntegerv(GL_STENCIL_BACK_WRITEMASK, &sback);

				bool scissor = g.IsEnabled(GL_SCISSOR_TEST) != 0;
				bool discard = es3 && g.IsEnabled(GL_RASTERIZER_DISCARD) != 0;

				if(scissor) g.Disable(GL_SCISSOR_TEST);
				if(discard) g.Disable(GL_RASTERIZER_DISCARD);

				g.BindFramebuffer(es3 ? GL_DRAW_FRAMEBUFFER : GL_FRAMEBUFFER, 0);

				g.ClearColor(0, 0, 0, 0);
				g.ClearDepthf(1);
				g.ClearStencil(0);
				g.ColorMask(1, 1, 1, 1);
				g.DepthMask(1);
				g.StencilMaskSeparate(GL_FRONT, 0xFFFFFFFF);
				g.StencilMaskSeparate(GL_BACK, 0xFFFFFFFF);

				g.Clear(GL_COLOR_BUFFER_BIT | (m_attrs.depth ? GL_DEPTH_BUFFER_BIT : 0) | (m_attrs.stencil ? GL_STENCIL_BUFFER_BIT : 0));

				g.ClearColor(color[0], color[1], color[2], color[3]);
				g.ClearDepthf(depth);
				g.ClearStencil(stencil);
				g.ColorMask(cmask[0], cmask[1], cmask[2], cmask[3]);
				g.DepthMask(dmask);
				g.StencilMaskSeparate(GL_FRONT, (unsigned) smask);
				g.StencilMaskSeparate(GL_BACK, (unsigned) sback);

				if(scissor) g.Enable(GL_SCISSOR_TEST);
				if(discard) g.Enable(GL_RASTERIZER_DISCARD);

				if(es3) g.BindFramebuffer(GL_DRAW_FRAMEBUFFER, (unsigned) draw_fb);
			}

			if(es3)
			{
				g.BindFramebuffer(GL_READ_FRAMEBUFFER, (unsigned) read_fb);
				g.BindFramebuffer(GL_DRAW_FRAMEBUFFER, (unsigned) draw_fb);
				if(pack_buffer) g.BindBuffer(GL_PIXEL_PACK_BUFFER, (unsigned) pack_buffer);
				if(pack_row) g.PixelStorei(GL_PACK_ROW_LENGTH, pack_row);
				if(pack_skip_rows) g.PixelStorei(GL_PACK_SKIP_ROWS, pack_skip_rows);
				if(pack_skip_pixels) g.PixelStorei(GL_PACK_SKIP_PIXELS, pack_skip_pixels);
			}
			else
			{
				g.BindFramebuffer(GL_FRAMEBUFFER, (unsigned) draw_fb);
			}

			if(pack_align != 4) g.PixelStorei(GL_PACK_ALIGNMENT, pack_align);

			// errors from the readback aren't the page's
			while(g.GetError() != GL_NO_ERROR)
			{
			}

			return true;
		}
	} // namespace webgl
} // namespace yurba::html::js
