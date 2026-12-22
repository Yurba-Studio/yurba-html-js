#pragma once
// ANGLE in WebGL compatibility mode validates calls and shaders; without its DLLs there is no WebGL.
#include <cstdint>
#ifndef WINAPI
#define WINAPI __stdcall
#endif
#include <memory>
#include <string>
#include <vector>

namespace yurba::html::js
{
	namespace webgl
	{
		// indexed by GLI_*; nullptr where ANGLE lacks one
		void* const* functions();
		// the size of the table, 0 before ANGLE is loaded
		int function_count();
		bool available();
		// loads ANGLE on a background thread: its first load stalls the caller for 50-180 ms
		void prewarm();
		// PCI vendor and device id of the GPU WebGL draws on (DXGI, without loading ANGLE); false if none
		bool adapter_ids(unsigned& vendor, unsigned& device);
		// Only one thread at a time may have GL: ANGLE's shared D3D11 renderer breaks with contexts current on two
		// threads. make_current() waits for the owner (false after a long wait). Engines call release_current() after
		// each task and before the thread ends (ANGLE won't free a context current elsewhere), or yield() while
		// another thread waits.
		void release_current();
		void yield();

		struct attributes
		{
				bool alpha = true;
				bool depth = true;
				bool stencil = false;
				bool antialias = true;
				bool premultiplied = true;
				bool preserve = false;
				bool fail_if_major_performance_caveat = false;
				bool webgl2 = false;
		};

		class context
		{
			public:
				static std::unique_ptr<context> create(int width, int height, const attributes& attrs, std::string& error);
				~context();

				bool make_current();
				// clears; the size may come out smaller due to device limits
				bool resize(int width, int height);

				int width() const { return m_width; }

				int height() const { return m_height; }

				const attributes& attrs() const { return m_attrs; }

				// premultiplied top-down BGRA; read = false ends the frame without a readback
				bool present(std::vector<uint8_t>& bgra, bool read = true);
				// the frame present() read last, once more; false if there is none of this size
				bool last_frame(std::vector<uint8_t>& bgra) const;

				bool dirty() const { return m_dirty; }

				void set_dirty() { m_dirty = true; }

				// synthesized errors come before GL's own
				unsigned get_error();

				void synthesize_error(unsigned err)
				{
					for(unsigned e : m_errors)
					{
						if(e == err) return;
					}

					m_errors.push_back(err);
				}

				bool request_extension(const char* gl_name);

				const std::string& requestable() const { return m_requestable; }

				bool has_gl_extension(const char* gl_name) const;

			private:
				friend void release_current();
				context() = default;
				bool make_surface(int width, int height);
				void convert_readback(std::vector<uint8_t>& bgra) const;

				void* m_display = nullptr;
				void* m_config = nullptr;
				void* m_context = nullptr;
				void* m_surface = nullptr;
				int m_width = 0;
				int m_height = 0;
				attributes m_attrs;
				bool m_dirty = false;
				std::vector<unsigned> m_errors;  // synthesized errors, returned one per getError before GL's
				std::vector<uint8_t> m_readback; // present's readback rows, kept to avoid reallocating per frame
				bool m_readback_bgra = false;    // in m_readback: BGRA as the canvas takes it, else RGBA
				int m_bgra_read = -1;            // GL_EXT_read_format_bgra support, -1 until queried
				std::string m_requestable;
				std::string m_enabled;
		};
	} // namespace webgl
} // namespace yurba::html::js
