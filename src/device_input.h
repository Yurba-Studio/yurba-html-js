#pragma once

#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace yurba::html::js
{
	namespace device_input
	{
		// [code, unmodified key] of the writing-system keys
		std::vector<std::pair<std::string, std::string>> keyboard_layout();

		struct gamepad_state
		{
				uint32_t packet = 0;  // changes when the state does
				uint16_t buttons = 0; // XINPUT_GAMEPAD_*, plus guide 0x0400 when XInputGetStateEx exists
				uint8_t left_trigger = 0;
				uint8_t right_trigger = 0;
				int16_t thumb_lx = 0;
				int16_t thumb_ly = 0;
				int16_t thumb_rx = 0;
				int16_t thumb_ry = 0;
		};

		bool gamepad(int slot, gamepad_state& out);
		// speeds are 0..1
		bool gamepad_rumble(int slot, double strong, double weak);
	} // namespace device_input
} // namespace yurba::html::js
