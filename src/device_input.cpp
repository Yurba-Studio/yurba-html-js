#include "device_input.h"
#include <windows.h>
#include <atomic>
#include <yurba/html/codec.h>

namespace yurba::html::js
{
	namespace device_input
	{
		namespace
		{
			std::string utf8(const wchar_t* s, int len)
			{
				return html::codec::wide_to_utf8(len < 0 ? std::wstring_view(s) : std::wstring_view(s, (size_t) len));
			}

			// declared by hand: the DLL may be missing
			struct xinput_gamepad
			{
					WORD buttons;
					BYTE left_trigger;
					BYTE right_trigger;
					SHORT thumb_lx;
					SHORT thumb_ly;
					SHORT thumb_rx;
					SHORT thumb_ry;
			};

			struct xinput_state
			{
					DWORD packet;
					xinput_gamepad pad;
					DWORD reserved; // XInputGetStateEx writes 4 more bytes than XInputGetState
			};

			struct xinput_vibration
			{
					WORD left;
					WORD right;
			};

			typedef DWORD(WINAPI* get_state_fn)(DWORD, xinput_state*);
			typedef DWORD(WINAPI* set_state_fn)(DWORD, xinput_vibration*);

			struct xinput_api
			{
					get_state_fn get = nullptr;
					set_state_fn set = nullptr;
			};

			const xinput_api& xinput()
			{
				static const xinput_api api = []
				{
					xinput_api a;
					HMODULE m = LoadLibraryExW(L"xinput1_4.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
					if(!m) m = LoadLibraryExW(L"xinput9_1_0.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
					if(!m) return a;

					// XInputGetStateEx also reports the guide button
					a.get = reinterpret_cast<get_state_fn>(GetProcAddress(m, MAKEINTRESOURCEA(100)));
					if(!a.get) a.get = reinterpret_cast<get_state_fn>(GetProcAddress(m, "XInputGetState"));
					a.set = reinterpret_cast<set_state_fn>(GetProcAddress(m, "XInputSetState"));
					return a;
				}();
				return api;
			}

			// XInputGetState is slow on an empty slot, so those are retried after a second
			std::atomic<uint64_t> g_retry[4];
		} // namespace

		std::vector<std::pair<std::string, std::string>> keyboard_layout()
		{
			static const struct
			{
					const char* code;
					UINT scan;
			} keys[] = {
				{"Backquote", 0x29},    {"Digit1", 0x02}, {"Digit2", 0x03}, {"Digit3", 0x04}, {"Digit4", 0x05},    {"Digit5", 0x06},
				{"Digit6", 0x07},       {"Digit7", 0x08}, {"Digit8", 0x09}, {"Digit9", 0x0A}, {"Digit0", 0x0B},    {"Minus", 0x0C},
				{"Equal", 0x0D},        {"KeyQ", 0x10},   {"KeyW", 0x11},   {"KeyE", 0x12},   {"KeyR", 0x13},      {"KeyT", 0x14},
				{"KeyY", 0x15},         {"KeyU", 0x16},   {"KeyI", 0x17},   {"KeyO", 0x18},   {"KeyP", 0x19},      {"BracketLeft", 0x1A},
				{"BracketRight", 0x1B}, {"KeyA", 0x1E},   {"KeyS", 0x1F},   {"KeyD", 0x20},   {"KeyF", 0x21},      {"KeyG", 0x22},
				{"KeyH", 0x23},         {"KeyJ", 0x24},   {"KeyK", 0x25},   {"KeyL", 0x26},   {"Semicolon", 0x27}, {"Quote", 0x28},
				{"Backslash", 0x2B},    {"KeyZ", 0x2C},   {"KeyX", 0x2D},   {"KeyC", 0x2E},   {"KeyV", 0x2F},      {"KeyB", 0x30},
				{"KeyN", 0x31},         {"KeyM", 0x32},   {"Comma", 0x33},  {"Period", 0x34}, {"Slash", 0x35},     {"IntlBackslash", 0x56},
			};

			// layouts are per thread, and scripts don't run on the window's thread
			HKL layout = GetKeyboardLayout(0);
			HWND fg = GetForegroundWindow();
			DWORD pid = 0;
			DWORD tid = fg ? GetWindowThreadProcessId(fg, &pid) : 0;
			if(tid && pid == GetCurrentProcessId()) layout = GetKeyboardLayout(tid);

			std::vector<std::pair<std::string, std::string>> out;
			BYTE state[256] = {};

			for(const auto& k : keys)
			{
				UINT vk = MapVirtualKeyExW(k.scan, MAPVK_VSC_TO_VK, layout);
				if(!vk) continue;

				wchar_t buf[8];

				// flag 4 keeps a dead key from leaking into the next call
				int n = ToUnicodeEx(vk, k.scan, state, buf, 8, 4, layout);
				if(n < 0) n = 1;

				if(n <= 0 || buf[0] < 0x20) continue;

				out.emplace_back(k.code, utf8(buf, n));
			}

			return out;
		}

		bool gamepad(int slot, gamepad_state& out)
		{
			if(slot < 0 || slot > 3) return false;

			const xinput_api& x = xinput();
			if(!x.get) return false;

			uint64_t now = GetTickCount64();
			if(now < g_retry[slot].load(std::memory_order_relaxed)) return false;

			xinput_state s = {};
			if(x.get(DWORD(slot), &s) != ERROR_SUCCESS)
			{
				g_retry[slot].store(now + 1000, std::memory_order_relaxed);
				return false;
			}

			out.packet = s.packet;
			out.buttons = s.pad.buttons;
			out.left_trigger = s.pad.left_trigger;
			out.right_trigger = s.pad.right_trigger;
			out.thumb_lx = s.pad.thumb_lx;
			out.thumb_ly = s.pad.thumb_ly;
			out.thumb_rx = s.pad.thumb_rx;
			out.thumb_ry = s.pad.thumb_ry;

			return true;
		}

		bool gamepad_rumble(int slot, double strong, double weak)
		{
			if(slot < 0 || slot > 3) return false;

			const xinput_api& x = xinput();
			if(!x.set) return false;

			auto speed = [](double v)
			{
				return WORD(!(v > 0) ? 0 : v >= 1 ? 65535 : v * 65535 + 0.5);
			};

			// the left motor is the strong, low-frequency one
			xinput_vibration v = {speed(strong), speed(weak)};
			return x.set(DWORD(slot), &v) == ERROR_SUCCESS;
		}
	} // namespace device_input
} // namespace yurba::html::js
