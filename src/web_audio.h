#pragma once
// Scripts queue graph changes; the rendering thread applies them at the start of each quantum.

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>
#include <yurba/html/media.h>

namespace yurba::html::js
{
	namespace webaudio
	{
		constexpr int quantum = 128;
		constexpr int max_channels = 8;

		enum node_type
		{
			n_destination,
			n_gain,
			n_oscillator,
			n_buffer_source,
			n_biquad,
			n_delay,
			n_stereo_panner,
			n_panner,
			n_analyser,
			n_compressor,
			n_wave_shaper,
			n_constant_source,
			n_convolver,
			n_splitter,
			n_merger,
			n_iir,
			n_script_processor,
			n_media_source, // a media element's is silent
			n_listener,
			n_worklet,
			n_stream_destination, // MediaStreamAudioDestinationNode: its input goes to a stream_sink
		};

		// what a MediaStreamAudioDestinationNode hears: interleaved stereo at the graph's rate, the newest second kept
		struct stream_sink
		{
				std::mutex lock;
				std::deque<float> samples;
		};

		// a realtime graph waits a few ms at most; a late processor yields silence
		struct worklet_job
		{
				int node = 0;
				uint64_t frame = 0;
				double time = 0;
				std::vector<std::vector<std::vector<float>>> in;  // [input][channel][128]
				std::vector<std::vector<float>> params;           // [parameter][1 or 128]
				std::vector<int> out_channels;                    // per output
				std::vector<std::vector<std::vector<float>>> out; // [output][channel][128]
				bool alive = true;                                // process() returned true, or the node is new
				bool done = false;
		};

		struct worklet_pipe
		{
				std::mutex lock;
				std::condition_variable cv; // signalled when a job is done
				std::deque<std::shared_ptr<worklet_job>> queue;
				std::function<void()> wake; // set by the worklet thread
				std::atomic<bool> closed{false};
				bool realtime = true;
		};

		// immutable once made
		struct buffer_data
		{
				double sample_rate = 44100;
				size_t length = 0;
				std::vector<std::vector<float>> channels;
		};

		// written by the rendering thread, read by scripts
		struct node_shared
		{
				std::atomic<float> params[8]{}; // values at the last quantum
				std::atomic<bool> ended{false};
				std::atomic<float> reduction{0};
				std::mutex lock;
				std::vector<float> ring;
				size_t ring_pos = 0;
				std::vector<float> smoothed; // last frequency data, for smoothingTimeConstant
		};

		struct automation
		{
				enum kind_t
				{
					set_value,
					linear_ramp,
					exponential_ramp,
					set_target,
					value_curve,
				};

				kind_t kind = set_value;
				double time = 0;
				double value = 0;
				double time_constant = 0;
				double duration = 0;
				std::vector<float> curve;
		};

		// Everything except render() is called on the script thread.
		class graph
		{
			public:
				graph(double sample_rate, int channels, bool offline);
				~graph();
				graph(const graph&) = delete;
				graph& operator=(const graph&) = delete;

				double sample_rate() const { return m_rate; }

				int channels() const { return m_channels; }

				// seconds
				double current_time() const { return double(m_frames.load()) / m_rate; }

				// the callbacks run on the rendering thread
				std::function<void(int)> on_ended;
				std::function<void(int, std::vector<std::vector<float>>&&)> on_script;

				// sound in the last half second
				bool audible() const { return m_audible.load(); }

				std::function<void(bool)> on_audible;

				void set_muted(bool muted) { m_muted = muted; }

				// The destination is node 1, the listener node 2.
				int create(node_type type, int inputs = 1, int outputs = 1, int channels = 2);
				std::shared_ptr<node_shared> shared(int node);
				void set_param(int node, int param, double value);
				void automate(int node, int param, automation&& ev);
				void cancel(int node, int param, double time, bool hold);
				void set_prop(int node, int prop, double value);
				void set_buffer(int node, std::shared_ptr<const buffer_data> data);
				void set_stream(int node, std::shared_ptr<html::audio_capture_reader> reader);
				void set_sink(int node, std::shared_ptr<stream_sink> sink);
				void set_curve(int node, std::vector<float>&& curve);
				void set_periodic_wave(int node, std::vector<float>&& real, std::vector<float>&& imag, bool normalize);
				void set_iir(int node, std::vector<double>&& ff, std::vector<double>&& fb);
				void connect(int src, int output, int dst, int input);
				void connect_param(int src, int output, int dst, int param);
				// dst 0 drops every connection of the output; output -1 means all outputs
				void disconnect(int src, int output, int dst, int input, int param);
				void start(int node, double when, double offset, double duration);
				void stop(int node, double when);
				// removed once it can no longer sound
				void release(int node);
				void script_output(int node, std::vector<std::vector<float>>&& data);
				void set_worklet(std::shared_ptr<worklet_pipe> pipe);
				void add_param(int node, double def, double min, double max, bool arate);
				void set_output_channels(int node, std::vector<int> channels);

				// interleaved; a suspended graph renders silence and its clock stops
				void render(float* out, int frames, int channels);

				void set_running(bool running) { m_running = running; }

				// on any thread
				void render_offline(size_t length, std::vector<std::vector<float>>& out);

				static void analyser_time(node_shared& s, float* out, size_t n);
				static void analyser_frequency(node_shared& s, float* db, size_t fft_size, double smoothing);
				static void biquad_response(int type, double rate, double frequency, double detune, double q, double gain,
				                            const float* freq, float* mag, float* phase, size_t n);

			private:
				struct impl;
				std::unique_ptr<impl> m;
				double m_rate;
				int m_channels;
				std::atomic<uint64_t> m_frames{0};
				std::atomic<bool> m_running{true};
				std::atomic<bool> m_muted{false};
				std::atomic<bool> m_audible{false};
		};

		void resample(buffer_data& data, double rate);
		// in place; n must be a power of two
		void fft(float* re, float* im, size_t n, bool inverse);
	} // namespace webaudio
} // namespace yurba::html::js
