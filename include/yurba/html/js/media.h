// Media on Windows: <video> and <audio> on the Media Foundation media engine, cameras and microphones, screen capture,
// MediaRecorder, speech synthesis, audio output and decoding, WebCodecs. Video frames are BGRA textures on the shared
// device of yurba::display::d2d.
#pragma once
#include <yurba/html/media.h>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace yurba::html::js::media
{
	// nullptr if nothing can play
	std::shared_ptr<html::media_player> create_player(std::shared_ptr<html::media_client> client, bool video);
	// canPlayType: "", "maybe" or "probably"
	std::string can_play(const std::string& type, bool mse);
	// a MediaStream's tracks in a <video> or <audio>
	std::shared_ptr<html::media_player> create_stream_player(std::shared_ptr<html::media_client> client,
	                                                         std::shared_ptr<html::capture_source> video,
	                                                         std::shared_ptr<html::capture_source> audio);
	// live players (diagnostics)
	int live_players();

	// With a GPU process the players' frames are shown there: take_frame() hands them to the sink, and no drawing
	// device is made here. Any thread.
	class frame_sink
	{
		public:
			virtual ~frame_sink() = default;
			// the adapter (LUID) the frames' textures must be on; 0: not known yet
			virtual uint64_t adapter() = 0;
			// changes when what was sent is gone (a lost device): everything goes again
			virtual uint64_t epoch() = 0;
			// The player's frames come in this BGRA texture from now on: an NT handle (HANDLE), the sink's to close. Its keyed mutex
			// is taken with 0 to write a frame and with 1 to read it. video_*: the video's own size.
			virtual void texture(const html::media_player* player, void* handle, int width, int height, int video_width,
			                     int video_height) = 0;
			virtual void frame(const html::media_player* player) = 0;
			// a frame as BGRA pixels, for players that have no device whoever shows them can share; video_width,
			// video_height: the video's own size
			virtual void pixels(const html::media_player* player, int width, int height, const uint8_t* bgra, int video_width,
			                    int video_height) = 0;
			virtual void gone(const html::media_player* player) = 0;
	};

	void set_frame_sink(std::shared_ptr<frame_sink> sink);
	std::shared_ptr<frame_sink> current_frame_sink();

	// WebCodecs on Media Foundation's synchronous (software) transforms. H.264 is built into Windows; VP8 and VP9
	// need the "VP9 Video Extensions" package.
	std::shared_ptr<html::video_codecs> video_codecs();

	// enumerateDevices: from a cache a worker refreshes
	std::vector<html::capture_device> capture_devices();
	// lists the devices on a worker now, so the first page's first call doesn't wait (any thread, once per process)
	void capture_devices_prefetch();
	// any thread; asks the system each time
	std::vector<html::capture_device> capture_list_devices();
	// a camera, a microphone or (request.display) a screen or window; any thread, may be slow; error is a DOMException name
	std::shared_ptr<html::capture_source> capture_open(const html::capture_request& request, std::string& error);

	// getDisplayMedia's choices
	struct display_item
	{
			std::string id;
			std::string title;
			bool monitor = false;
			bool primary = false;
			bool minimized = false;
			int32_t left = 0, top = 0, right = 0, bottom = 0; // screen px
			uintptr_t icon = 0;                               // HICON, not owned
			uint32_t process = 0;                             // the window's process id
	};

	std::vector<display_item> display_list();
	// false for a minimized or hung window
	bool display_thumbnail(const std::string& id, int max_width, int max_height, std::vector<uint8_t>& bgra, int& width, int& height);
	std::shared_ptr<html::capture_source> display_open(const html::capture_request& request, std::string& error);

	bool recorder_supports(const std::string& mime_type);
	std::shared_ptr<html::media_recorder> recorder_create(std::shared_ptr<html::capture_source> video,
	                                                      std::shared_ptr<html::capture_source> audio,
	                                                      const html::recorder_options& options,
	                                                      std::shared_ptr<html::recorder_client> client);
	std::shared_ptr<html::speech_synth> speech_create(std::shared_ptr<html::speech_client> client);

	// the default output device; nullptr with output off
	std::unique_ptr<html::audio_device> audio_open();
	// off: nothing is heard (an offscreen renderer); before the first audio_open
	void set_audio_output(bool on);
	// any thread; channels at the file's sample rate
	bool audio_decode(const std::string& bytes, double& rate, std::vector<std::vector<float>>& channels, std::string& error);
} // namespace yurba::html::js::media
