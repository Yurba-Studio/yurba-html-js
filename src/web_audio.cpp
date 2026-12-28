#include "web_audio.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <deque>
#include <limits>

namespace yurba::html::js
{
	namespace webaudio
	{
		namespace
		{
			constexpr double pi = 3.14159265358979323846;

			struct param_def
			{
					double def;
					double min;
					double max;
					bool arate;
			};

			constexpr double big = 3.4028234663852886e38;

			// OSC_TYPES of 11-audio.js
			enum wave_type
			{
				wave_sine,
				wave_square,
				wave_sawtooth,
				wave_triangle
			};

			// BIQUAD_TYPES of 11-audio.js
			enum biquad_type
			{
				biquad_lowpass,
				biquad_highpass,
				biquad_bandpass,
				biquad_lowshelf,
				biquad_highshelf,
				biquad_peaking,
				biquad_notch,
				biquad_allpass
			};

			// PROP of 11-audio.js
			enum node_prop
			{
				prop_type = 0,
				prop_loop = 1,
				prop_loop_start = 2,
				prop_loop_end = 3,
				prop_channel_count = 4,
				prop_channel_count_mode = 5,
				prop_channel_interpretation = 6,
				prop_max_delay_time = 7,
				prop_fft_size = 8,
				prop_normalize = 9,
				prop_distance_model = 11,
				prop_ref_distance = 12,
				prop_max_distance = 13,
				prop_rolloff_factor = 14,
				prop_cone_inner_angle = 15,
				prop_cone_outer_angle = 16,
				prop_cone_outer_gain = 17,
				prop_buffer_size = 18,
				prop_script_in = 19,
				prop_script_out = 20
			};

			// each node's parameters, in the order of their indexes
			const std::vector<param_def>& param_defs(node_type t, double rate)
			{
				static const std::vector<param_def> none;
				static const std::vector<param_def> gain = {{1, -big, big, true}};
				static const std::vector<param_def> osc = {
					{440, -big, big, true}, // frequency
					{0, -big, big, true},   // detune
				};
				static const std::vector<param_def> source = {
					{1, -big, big, false}, // playbackRate
					{0, -big, big, false}, // detune
				};
				static const std::vector<param_def> biquad = {
					{350, 0, big, true},   // frequency
					{0, -big, big, true},  // detune
					{1, -big, big, true},  // Q
					{0, -big, 1541, true}, // gain
				};
				static const std::vector<param_def> delay = {{0, 0, big, true}};
				static const std::vector<param_def> stereo = {{0, -1, 1, true}};
				// position x, y, z, then orientation x, y, z
				static const std::vector<param_def> panner = {{0, -big, big, true}, {0, -big, big, true}, {0, -big, big, true},
				                                              {1, -big, big, true}, {0, -big, big, true}, {0, -big, big, true}};
				static const std::vector<param_def> compressor = {
					{-24, -100, 0, false}, // threshold
					{30, 0, 40, false},    // knee
					{12, 1, 20, false},    // ratio
					{0.003, 0, 1, false},  // attack
					{0.25, 0, 1, false},   // release
				};
				static const std::vector<param_def> constant = {{1, -big, big, true}};
				// x, y, z of the position, of the forward and of the up direction
				static const std::vector<param_def> listener = {{0, -big, big, true}, {0, -big, big, true}, {0, -big, big, true},
				                                                {0, -big, big, true}, {0, -big, big, true}, {-1, -big, big, true},
				                                                {0, -big, big, true}, {1, -big, big, true}, {0, -big, big, true}};
				(void) rate;
				switch(t)
				{
				case n_gain:
					return gain;
				case n_oscillator:
					return osc;
				case n_buffer_source:
					return source;
				case n_biquad:
					return biquad;
				case n_delay:
					return delay;
				case n_stereo_panner:
					return stereo;
				case n_panner:
					return panner;
				case n_compressor:
					return compressor;
				case n_constant_source:
					return constant;
				case n_listener:
					return listener;
				default:
					return none;
				}
			}

			bool is_source(node_type t)
			{
				return t == n_oscillator || t == n_buffer_source || t == n_constant_source;
			}

			struct bus
			{
					int channels = 1;
					float d[max_channels][quantum];

					void silence(int ch)
					{
						channels = std::max(1, std::min(ch, max_channels));
						for(int c = 0; c < channels; c++)
							memset(d[c], 0, sizeof(d[c]));
					}

					bool silent() const
					{
						for(int c = 0; c < channels; c++)
							for(int i = 0; i < quantum; i++)
								if(d[c][i] != 0) return false;

						return true;
					}
			};

			// speaker rules for mono and stereo, discrete otherwise
			void mix_into(bus& dst, const bus& src, bool discrete)
			{
				if(!discrete && src.channels == 1 && dst.channels == 2)
				{
					for(int i = 0; i < quantum; i++)
					{
						dst.d[0][i] += src.d[0][i];
						dst.d[1][i] += src.d[0][i];
					}
					return;
				}

				if(!discrete && src.channels == 2 && dst.channels == 1)
				{
					for(int i = 0; i < quantum; i++)
						dst.d[0][i] += 0.5f * (src.d[0][i] + src.d[1][i]);
					return;
				}

				if(!discrete && src.channels == 1 && dst.channels > 2)
				{
					for(int i = 0; i < quantum; i++)
					{
						dst.d[0][i] += src.d[0][i];
						dst.d[1][i] += src.d[0][i];
					}
					return;
				}

				int n = std::min(src.channels, dst.channels);
				for(int c = 0; c < n; c++)
					for(int i = 0; i < quantum; i++)
						dst.d[c][i] += src.d[c][i];
			}

			struct node;

			struct conn
			{
					node* src;
					int output;
			};

			struct param_state
			{
					double value = 0; // intrinsic value, from the setter or last automation
					double min = -big;
					double max = big;
					bool arate = true;
					std::vector<automation> events;
					std::vector<conn> inputs;
					float buf[quantum];
					bool constant = true;

					double at(double t) const
					{
						double prev_t = 0;
						double prev_v = value;

						for(size_t i = 0; i < events.size(); i++)
						{
							const automation& e = events[i];
							if(e.kind == automation::linear_ramp || e.kind == automation::exponential_ramp)
							{
								if(t < e.time)
								{
									double span = e.time - prev_t;
									double f = span > 0 ? (t - prev_t) / span : 1;

									if(e.kind == automation::linear_ramp) return prev_v + (e.value - prev_v) * f;
									if(prev_v * e.value <= 0) return prev_v;
									return prev_v * std::pow(e.value / prev_v, f);
								}

								prev_t = e.time;
								prev_v = e.value;
								continue;
							}

							if(t < e.time) return prev_v;

							if(e.kind == automation::set_value)
							{
								prev_t = e.time;
								prev_v = e.value;
							}
							else if(e.kind == automation::set_target)
							{
								double tc = std::max(1e-9, e.time_constant);
								double next = i + 1 < events.size() ? events[i + 1].time : std::numeric_limits<double>::infinity();
								// a following ramp starts from where the target curve is at the ramp's start
								bool ramp = i + 1 < events.size() && (events[i + 1].kind == automation::linear_ramp ||
								                                      events[i + 1].kind == automation::exponential_ramp);

								if(ramp || t < next)
								{
									double v = e.value + (prev_v - e.value) * std::exp(-(t - e.time) / tc);
									if(!ramp) return v;
									prev_v = v;
									prev_t = t;
									continue;
								}

								prev_v = e.value + (prev_v - e.value) * std::exp(-(next - e.time) / tc);
								prev_t = next;
							}
							else if(e.kind == automation::value_curve)
							{
								size_t n = e.curve.size();
								if(n == 0) continue;

								if(t < e.time + e.duration && e.duration > 0)
								{
									double pos = (t - e.time) / e.duration * double(n - 1);
									size_t k = size_t(pos);
									if(k + 1 >= n) return e.curve[n - 1];

									double f = pos - double(k);
									return e.curve[k] + (e.curve[k + 1] - e.curve[k]) * f;
								}

								prev_v = e.curve[n - 1];
								prev_t = e.time + e.duration;
							}
						}

						return prev_v;
					}

					void compact(double t)
					{
						while(events.size() >= 2 && events[1].time <= t && events[0].kind != automation::set_target &&
						      events[1].kind != automation::linear_ramp && events[1].kind != automation::exponential_ramp &&
						      (events[0].kind != automation::value_curve || events[0].time + events[0].duration <= t))
						{
							value = at(events[1].time - 1e-12);
							events.erase(events.begin());
						}

						if(events.size() == 1 && events[0].time <= t)
						{
							const automation& e = events[0];
							bool done = e.kind == automation::set_value || e.kind == automation::linear_ramp ||
							            e.kind == automation::exponential_ramp ||
							            (e.kind == automation::value_curve && e.time + e.duration <= t);

							if(done)
							{
								value = at(t);
								events.clear();
							}
						}
					}
			};

			struct node
			{
					int id = 0;
					node_type type = n_gain;
					std::vector<std::vector<conn>> inputs;
					std::vector<bus> in;
					std::vector<bus> out;
					std::vector<param_state> params;
					std::shared_ptr<node_shared> shared;
					int channel_count = 2;
					int count_mode = 0;
					int interp = 0;
					uint64_t last_q = ~0ull;
					bool visiting = false;
					bool released = false;
					uint64_t quiet_since = 0; // quantum when its inputs went empty

					// sources
					int64_t start_frame = -1;
					int64_t stop_frame = std::numeric_limits<int64_t>::max();
					bool ended = false;
					double offset = 0;
					double duration = -1;
					double played = 0;
					// oscillator
					int wave = 0;
					double phase = 0;
					std::vector<float> table; // custom wave, 4096 points
					// buffer source, convolver
					std::shared_ptr<const buffer_data> buffer;
					double pos = 0;
					bool loop = false;
					bool positioned = false;
					double loop_start = 0;
					double loop_end = 0;
					// biquad, iir
					double z[max_channels][4] = {};
					std::vector<double> ff;
					std::vector<double> fb;
					std::vector<std::vector<double>> iz; // per channel past inputs and outputs
					std::vector<std::vector<float>> ring;
					size_t wpos = 0;
					double max_delay = 1;
					// panner
					int distance_model = 1;
					double ref_distance = 1;
					double max_distance = 10000;
					double rolloff = 1;
					double cone_inner = 360;
					double cone_outer = 360;
					double cone_outer_gain = 0;
					int fft_size = 2048;
					// compressor
					double envelope = 0;
					std::vector<float> curve;
					// convolver
					bool normalize = true;
					int parts = 0;
					std::vector<std::vector<std::vector<float>>> ir_re; // [ir channel][partition][bin]
					std::vector<std::vector<std::vector<float>>> ir_im;
					std::vector<std::vector<std::vector<float>>> fdl_re; // [input channel][partition][bin]
					std::vector<std::vector<std::vector<float>>> fdl_im;
					std::vector<std::vector<float>> overlap;
					size_t fdl_pos = 0;
					// media stream source: reader plus interleaved samples not yet played
					std::shared_ptr<html::audio_capture_reader> stream;
					std::vector<float> stream_in;
					double stream_pos = 0;
					// media stream destination
					std::shared_ptr<stream_sink> sink;
					// script processor
					int buffer_size = 4096;
					int script_in = 2;
					int script_out = 2;
					std::vector<std::vector<float>> acc;
					size_t acc_pos = 0;
					std::deque<std::vector<std::vector<float>>> outq;
					size_t out_pos = 0;
					std::vector<int> worklet_out;
					bool worklet_alive = true;

					int computed_channels(int input) const
					{
						int m = 0;
						for(const auto& c : inputs[input])
							m = std::max(m, c.src->out[c.output].channels);

						if(m == 0) m = 1;
						if(count_mode == 1) m = std::min(m, channel_count);
						if(count_mode == 2) m = channel_count;

						return std::max(1, std::min(m, max_channels));
					}
			};
		} // namespace

		struct graph::impl
		{
				graph* owner = nullptr;
				std::mutex lock;
				std::vector<std::function<void(impl&)>> pending;
				std::unordered_map<int, std::unique_ptr<node>> nodes;
				std::unordered_map<int, std::shared_ptr<node_shared>> shared; // script thread only
				int next_id = 3;
				uint64_t q = 0;
				std::shared_ptr<worklet_pipe> worklet;
				double rate = 48000;
				bus dest;
				int dest_pos = quantum;
				uint64_t loud_until = 0; // audible until this quantum, half a second past the last sound
				node* destination = nullptr;
				node* listener = nullptr;

				void post(std::function<void(impl&)> fn)
				{
					std::lock_guard<std::mutex> guard(lock);
					pending.push_back(std::move(fn));
				}

				node* get(int id)
				{
					auto it = nodes.find(id);
					return it == nodes.end() ? nullptr : it->second.get();
				}

				double time() const { return double(q) * quantum / rate; }

				void compute_param(param_state& p, double t0)
				{
					p.compact(t0);
					bool automated = !p.events.empty();

					if(!automated)
					{
						float v = float(std::clamp(p.value, p.min, p.max));
						for(int i = 0; i < quantum; i++)
							p.buf[i] = v;
						p.constant = true;
					}
					else if(!p.arate)
					{
						float v = float(std::clamp(p.at(t0), p.min, p.max));
						for(int i = 0; i < quantum; i++)
							p.buf[i] = v;
						p.constant = true;
					}
					else
					{
						double dt = 1.0 / rate;
						for(int i = 0; i < quantum; i++)
							p.buf[i] = float(std::clamp(p.at(t0 + i * dt), p.min, p.max));
						p.constant = false;
					}

					if(!p.inputs.empty())
					{
						bus sum;
						sum.silence(1);
						for(const auto& c : p.inputs)
						{
							run(*c.src);
							mix_into(sum, c.src->out[c.output], false);
						}

						for(int i = 0; i < quantum; i++)
							p.buf[i] = float(std::clamp(double(p.buf[i]) + sum.d[0][i], p.min, p.max));
						p.constant = false;
					}
				}

				void pull_inputs(node& n)
				{
					for(size_t i = 0; i < n.inputs.size(); i++)
					{
						int ch = n.computed_channels(int(i));
						n.in[i].silence(ch);

						for(const auto& c : n.inputs[i])
						{
							run(*c.src);
							mix_into(n.in[i], c.src->out[c.output], n.interp == 1);
						}
					}
				}

				void run(node& n)
				{
					if(n.last_q == q || n.visiting) return;

					n.visiting = true;
					double t0 = time();

					// a cycle reads the previous quantum's output: the spec's one-quantum delay
					pull_inputs(n);
					for(auto& p : n.params)
						compute_param(p, t0);

					if(n.type == n_delay)
						process_delay(n);
					else
						process(n, t0);

					n.last_q = q;
					for(size_t i = 0; i < n.params.size() && i < 8; i++)
						n.shared->params[i].store(n.params[i].buf[quantum - 1]);

					if(n.inputs.empty() ||
					   std::all_of(n.inputs.begin(), n.inputs.end(), [](const std::vector<conn>& v) { return v.empty(); }))
					{
						if(!n.quiet_since) n.quiet_since = q + 1;
					}
					else
					{
						n.quiet_since = 0;
					}

					n.visiting = false;
				}

				void source_window(node& n, int& from, int& to)
				{
					int64_t f0 = int64_t(q) * quantum;
					from = 0;
					to = quantum;

					if(n.start_frame < 0 || n.ended)
					{
						from = to = 0;
						return;
					}

					if(n.start_frame > f0) from = int(std::min<int64_t>(quantum, n.start_frame - f0));
					if(n.stop_frame < f0 + quantum) to = int(std::max<int64_t>(0, n.stop_frame - f0));
					if(to < from) to = from;
				}

				void process_stream(node& n)
				{
					auto& r = *n.stream;

					// once: a new source of the element changes it on another thread
					const size_t layout = size_t(std::max(1, r.channels()));
					int ich = int(std::min(layout, size_t(max_channels)));
					double step = double(r.sample_rate()) / rate;
					size_t need = size_t(std::ceil(n.stream_pos + quantum * step)) + 2;
					size_t have = n.stream_in.size() / layout;

					if(have < need)
					{
						n.stream_in.resize(need * layout);
						have += size_t(r.read(n.stream_in.data() + have * layout, int(need - have)));
						n.stream_in.resize(have * layout);
					}

					size_t extra = r.live() ? r.available() : 0;
					if(extra > size_t(r.sample_rate()) / 20)
					{
						std::vector<float> skip(layout * 1024);
						while(r.available() > size_t(r.sample_rate()) / 50)
							r.read(skip.data(), 1024);
					}

					bus& o = n.out[0];
					o.silence(ich);

					for(int i = 0; i < quantum; i++)
					{
						size_t k = size_t(n.stream_pos);
						float t = float(n.stream_pos - double(k));
						for(int c = 0; c < ich; c++)
						{
							float a = k < have ? n.stream_in[k * layout + c] : 0.0f;
							float b = k + 1 < have ? n.stream_in[(k + 1) * layout + c] : a;
							o.d[c][i] = a + t * (b - a);
						}

						n.stream_pos += step;
					}

					// an underrun isn't made up later
					if(n.stream_pos > double(have)) n.stream_pos = double(have);

					size_t used = std::min(size_t(n.stream_pos), have);
					n.stream_in.erase(n.stream_in.begin(), n.stream_in.begin() + ptrdiff_t(used * layout));
					n.stream_pos -= double(used);
				}

				void end_source(node& n)
				{
					if(n.ended) return;

					n.ended = true;
					n.shared->ended = true;

					if(owner->on_ended) owner->on_ended(n.id);
				}

				void process(node& n, double t0)
				{
					switch(n.type)
					{
					case n_media_source:
						if(n.stream)
							process_stream(n);
						else
							n.out[0].silence(1);
						break;
					case n_destination:
					case n_listener:
						n.out[0].silence(n.type == n_destination ? n.in[0].channels : 1);
						if(n.type == n_destination) n.out[0] = n.in[0];
						break;
					case n_gain:
					{
						bus& o = n.out[0];
						o = n.in[0];
						float* g = n.params[0].buf;

						for(int c = 0; c < o.channels; c++)
							for(int i = 0; i < quantum; i++)
								o.d[c][i] *= g[i];

						break;
					}
					case n_oscillator:
						process_oscillator(n);
						break;
					case n_buffer_source:
						process_buffer(n);
						break;
					case n_constant_source:
					{
						bus& o = n.out[0];
						o.silence(1);

						int from;
						int to;
						source_window(n, from, to);

						for(int i = from; i < to; i++)
							o.d[0][i] = n.params[0].buf[i];

						if(n.start_frame >= 0 && n.stop_frame <= int64_t(q + 1) * quantum) end_source(n);
						break;
					}
					case n_biquad:
						process_biquad(n);
						break;
					case n_iir:
						process_iir(n);
						break;
					case n_stereo_panner:
						process_stereo_panner(n);
						break;
					case n_panner:
						process_panner(n);
						break;
					case n_analyser:
						process_analyser(n);
						break;
					case n_compressor:
						process_compressor(n);
						break;
					case n_wave_shaper:
						process_shaper(n);
						break;
					case n_convolver:
						process_convolver(n);
						break;
					case n_splitter:
						for(size_t k = 0; k < n.out.size(); k++)
						{
							n.out[k].silence(1);
							if(int(k) < n.in[0].channels) memcpy(n.out[k].d[0], n.in[0].d[k], sizeof(n.out[k].d[0]));
						}
						break;
					case n_merger:
					{
						bus& o = n.out[0];
						o.silence(int(n.in.size()));

						for(size_t k = 0; k < n.in.size() && int(k) < max_channels; k++)
						{
							const bus& b = n.in[k];

							for(int i = 0; i < quantum; i++)
							{
								float s = 0;
								for(int c = 0; c < b.channels; c++)
									s += b.d[c][i];
								o.d[k][i] = b.channels > 1 ? s / float(b.channels) : s;
							}
						}

						break;
					}
					case n_script_processor:
						process_script(n);
						break;
					case n_worklet:
						process_worklet(n);
						break;
					case n_stream_destination:
						process_sink(n);
						break;
					default:
						for(auto& o : n.out)
							o.silence(1);
						break;
					}
				}

				void process_oscillator(node& n)
				{
					bus& o = n.out[0];
					o.silence(1);

					int from;
					int to;
					source_window(n, from, to);

					float* freq = n.params[0].buf;
					float* detune = n.params[1].buf;
					double nyquist = rate / 2;

					for(int i = from; i < to; i++)
					{
						double f = double(freq[i]) * (detune[i] != 0 ? std::pow(2.0, detune[i] / 1200.0) : 1.0);
						if(!(std::fabs(f) < nyquist)) f = 0;

						double dt = f / rate;
						double p = n.phase;
						float v = 0;

						auto blep = [](double t, double d)
						{
							d = std::fabs(d);
							if(d <= 0) return 0.0;

							if(t < d)
							{
								t /= d;
								return t + t - t * t - 1;
							}

							if(t > 1 - d)
							{
								t = (t - 1) / d;
								return t * t + t + t + 1;
							}

							return 0.0;
						};

						switch(n.wave)
						{
						case wave_sine:
							v = float(std::sin(2 * pi * p));
							break;
						case wave_square:
						{
							double s = p < 0.5 ? 1 : -1;
							s += blep(p, dt);
							s -= blep(std::fmod(p + 0.5, 1.0), dt);
							v = float(s);
							break;
						}
						case wave_sawtooth:
						{
							double ps = std::fmod(p + 0.5, 1.0);
							v = float(2 * ps - 1 - blep(ps, dt));
							break;
						}
						case wave_triangle:
							v = float(p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4);
							break;
						default:
							if(!n.table.empty())
							{
								double x = p * double(n.table.size());
								size_t k0 = size_t(x) % n.table.size();
								size_t k1 = (k0 + 1) % n.table.size();
								double fr = x - std::floor(x);
								v = float(n.table[k0] + (n.table[k1] - n.table[k0]) * fr);
							}
							break;
						}

						o.d[0][i] = v;
						p += dt;
						p -= std::floor(p);
						n.phase = p;
					}

					if(n.start_frame >= 0 && n.stop_frame <= int64_t(q + 1) * quantum) end_source(n);
				}

				void process_buffer(node& n)
				{
					bus& o = n.out[0];
					const buffer_data* b = n.buffer.get();
					o.silence(b ? int(std::min<size_t>(max_channels, std::max<size_t>(1, b->channels.size()))) : 1);

					int from;
					int to;
					source_window(n, from, to);

					if(!b || b->length == 0)
					{
						if(n.start_frame >= 0 && from < quantum && n.start_frame <= int64_t(q + 1) * quantum) end_source(n);
						return;
					}

					double len = double(b->length);
					double rate_f = double(n.params[0].buf[0]) *
					                (n.params[1].buf[0] != 0 ? std::pow(2.0, n.params[1].buf[0] / 1200.0) : 1.0) * b->sample_rate / rate;

					double ls = n.loop_start * b->sample_rate;
					double le = n.loop_end * b->sample_rate;

					if(!(n.loop_end > 0) || le > len || le <= ls)
					{
						ls = n.loop_end > 0 && le <= ls ? 0 : std::max(0.0, ls);
						le = len;
					}

					if(ls < 0 || ls >= le) ls = 0;

					if(!n.positioned && from < to)
					{
						n.pos = std::clamp(n.offset * b->sample_rate, 0.0, len);
						n.positioned = true;
					}

					double limit = n.duration >= 0 ? n.duration * b->sample_rate : -1;
					int chs = o.channels;

					for(int i = from; i < to; i++)
					{
						const bool over = !n.loop && (n.pos >= len || n.pos < 0);
						if(over || (limit >= 0 && n.played >= limit))
						{
							n.stop_frame = int64_t(q) * quantum + i;
							end_source(n);
							break;
						}

						if(n.loop)
						{
							if(n.pos >= le) n.pos = ls + std::fmod(n.pos - ls, le - ls);
							if(n.pos < 0) n.pos = le - std::fmod(-n.pos, le - ls);
							if(n.pos >= le) n.pos = ls; // le is past the last frame
						}

						size_t k0 = size_t(n.pos);
						double fr = n.pos - double(k0);
						size_t k1 = k0 + 1;
						if(k1 >= size_t(n.loop ? le : len)) k1 = n.loop ? size_t(ls) : k0;

						for(int c = 0; c < chs; c++)
						{
							const float* s = b->channels[c].data();
							o.d[c][i] = float(s[k0] + (s[std::min(k1, b->length - 1)] - s[k0]) * fr);
						}

						n.pos += rate_f;
						n.played += std::fabs(rate_f);
					}

					if(n.start_frame >= 0 && n.stop_frame <= int64_t(q + 1) * quantum) end_source(n);
				}

				// the spec's coefficients, from R. Bristow-Johnson's cookbook
				static void biquad_coefficients(int type, double rate, double freq, double detune, double qv, double gain, double c[5])
				{
					double nyq = rate / 2;
					double f0 = std::clamp(freq * std::pow(2.0, detune / 1200.0), 0.0, nyq);
					double A = std::pow(10.0, gain / 40);
					double w0 = 2 * pi * f0 / rate;
					double cw = std::cos(w0);
					double sw = std::sin(w0);

					double aQ = sw / (2 * std::max(1e-4, qv));
					double aQdB = sw / (2 * std::pow(10.0, qv / 20));
					double aS = sw / 2 * std::sqrt(2.0);

					double b0 = 1;
					double b1 = 0;
					double b2 = 0;
					double a0 = 1;
					double a1 = 0;
					double a2 = 0;

					switch(type)
					{
					case biquad_lowpass:
						b0 = (1 - cw) / 2;
						b1 = 1 - cw;
						b2 = (1 - cw) / 2;
						a0 = 1 + aQdB;
						a1 = -2 * cw;
						a2 = 1 - aQdB;
						break;
					case biquad_highpass:
						b0 = (1 + cw) / 2;
						b1 = -(1 + cw);
						b2 = (1 + cw) / 2;
						a0 = 1 + aQdB;
						a1 = -2 * cw;
						a2 = 1 - aQdB;
						break;
					case biquad_bandpass:
						b0 = aQ;
						b1 = 0;
						b2 = -aQ;
						a0 = 1 + aQ;
						a1 = -2 * cw;
						a2 = 1 - aQ;
						break;
					case biquad_lowshelf:
						b0 = A * ((A + 1) - (A - 1) * cw + 2 * std::sqrt(A) * aS);
						b1 = 2 * A * ((A - 1) - (A + 1) * cw);
						b2 = A * ((A + 1) - (A - 1) * cw - 2 * std::sqrt(A) * aS);
						a0 = (A + 1) + (A - 1) * cw + 2 * std::sqrt(A) * aS;
						a1 = -2 * ((A - 1) + (A + 1) * cw);
						a2 = (A + 1) + (A - 1) * cw - 2 * std::sqrt(A) * aS;
						break;
					case biquad_highshelf:
						b0 = A * ((A + 1) + (A - 1) * cw + 2 * std::sqrt(A) * aS);
						b1 = -2 * A * ((A - 1) + (A + 1) * cw);
						b2 = A * ((A + 1) + (A - 1) * cw - 2 * std::sqrt(A) * aS);
						a0 = (A + 1) - (A - 1) * cw + 2 * std::sqrt(A) * aS;
						a1 = 2 * ((A - 1) - (A + 1) * cw);
						a2 = (A + 1) - (A - 1) * cw - 2 * std::sqrt(A) * aS;
						break;
					case biquad_peaking:
						b0 = 1 + aQ * A;
						b1 = -2 * cw;
						b2 = 1 - aQ * A;
						a0 = 1 + aQ / A;
						a1 = -2 * cw;
						a2 = 1 - aQ / A;
						break;
					case biquad_notch:
						b0 = 1;
						b1 = -2 * cw;
						b2 = 1;
						a0 = 1 + aQ;
						a1 = -2 * cw;
						a2 = 1 - aQ;
						break;
					case biquad_allpass:
						b0 = 1 - aQ;
						b1 = -2 * cw;
						b2 = 1 + aQ;
						a0 = 1 + aQ;
						a1 = -2 * cw;
						a2 = 1 - aQ;
						break;
					}

					c[0] = b0 / a0;
					c[1] = b1 / a0;
					c[2] = b2 / a0;
					c[3] = a1 / a0;
					c[4] = a2 / a0;
				}

				void process_biquad(node& n)
				{
					bus& o = n.out[0];
					o = n.in[0];

					double c[5];
					bool varying = !n.params[0].constant || !n.params[1].constant || !n.params[2].constant || !n.params[3].constant;
					biquad_coefficients(n.wave, rate, n.params[0].buf[0], n.params[1].buf[0], n.params[2].buf[0], n.params[3].buf[0], c);

					for(int ch = 0; ch < o.channels; ch++)
					{
						double* z = n.z[ch];

						for(int i = 0; i < quantum; i++)
						{
							if(varying && (i & 15) == 0)
								biquad_coefficients(n.wave, rate, n.params[0].buf[i], n.params[1].buf[i], n.params[2].buf[i],
								                    n.params[3].buf[i], c);

							double x = o.d[ch][i];
							double y = c[0] * x + c[1] * z[0] + c[2] * z[1] - c[3] * z[2] - c[4] * z[3];

							z[1] = z[0];
							z[0] = x;
							z[3] = z[2];
							z[2] = std::fabs(y) < 1e-30 ? 0 : y;

							o.d[ch][i] = float(y);
						}
					}
				}

				void process_iir(node& n)
				{
					bus& o = n.out[0];
					o = n.in[0];

					if(n.ff.empty() || n.fb.empty() || n.fb[0] == 0) return;

					size_t nf = n.ff.size();
					size_t nb = n.fb.size();
					if(n.iz.size() < size_t(o.channels)) n.iz.resize(o.channels, std::vector<double>(nf + nb, 0));

					for(int ch = 0; ch < o.channels; ch++)
					{
						std::vector<double>& s = n.iz[ch];
						double* x = s.data();      // past inputs
						double* y = s.data() + nf; // past outputs

						for(int i = 0; i < quantum; i++)
						{
							for(size_t k = nf - 1; k > 0; k--)
								x[k] = x[k - 1];
							x[0] = o.d[ch][i];

							double v = 0;
							for(size_t k = 0; k < nf; k++)
								v += n.ff[k] * x[k];
							for(size_t k = 1; k < nb; k++)
								v -= n.fb[k] * y[k - 1];
							v /= n.fb[0];

							for(size_t k = nb - 1; k > 0; k--)
								y[k] = y[k - 1];
							y[0] = std::fabs(v) < 1e-30 ? 0 : v;
							o.d[ch][i] = float(v);
						}
					}
				}

				// a delay shorter than a quantum reads what was just written
				void process_delay(node& n)
				{
					const bus& b = n.in[0];
					bus& o = n.out[0];

					size_t len = size_t(n.max_delay * rate) + 2 * quantum + 2;
					if(n.ring.size() != size_t(b.channels) || (!n.ring.empty() && n.ring[0].size() != len))
					{
						n.ring.assign(b.channels, std::vector<float>(len, 0));
						n.wpos = 0;
					}

					size_t start = n.wpos;
					for(int i = 0; i < quantum; i++)
					{
						for(int c = 0; c < b.channels; c++)
							n.ring[c][n.wpos] = b.d[c][i];
						n.wpos = (n.wpos + 1) % len;
					}

					o.silence(b.channels);

					for(int i = 0; i < quantum; i++)
					{
						double d = std::clamp(double(n.params[0].buf[i]), 0.0, n.max_delay) * rate;
						double rp = double(start + i) - d;

						while(rp < 0)
							rp += double(len);

						size_t k0 = size_t(rp) % len;
						size_t k1 = (k0 + 1) % len;
						double fr = rp - std::floor(rp);

						for(int c = 0; c < b.channels; c++)
							o.d[c][i] = float(n.ring[c][k0] + (n.ring[c][k1] - n.ring[c][k0]) * fr);
					}
				}

				void process_stereo_panner(node& n)
				{
					const bus& b = n.in[0];
					bus& o = n.out[0];
					o.silence(2);

					for(int i = 0; i < quantum; i++)
					{
						double pan = std::clamp(double(n.params[0].buf[i]), -1.0, 1.0);

						if(b.channels == 1)
						{
							double x = (pan + 1) / 2;
							o.d[0][i] = float(b.d[0][i] * std::cos(x * pi / 2));
							o.d[1][i] = float(b.d[0][i] * std::sin(x * pi / 2));
						}
						else
						{
							float l = b.d[0][i];
							float r = b.d[1][i];
							double x = pan <= 0 ? pan + 1 : pan;
							double gl = std::cos(x * pi / 2);
							double gr = std::sin(x * pi / 2);

							if(pan <= 0)
							{
								o.d[0][i] = float(l + r * gl);
								o.d[1][i] = float(r * gr);
							}
							else
							{
								o.d[0][i] = float(l * gl);
								o.d[1][i] = float(r + l * gr);
							}
						}
					}
				}

				void process_panner(node& n)
				{
					// equal-power panning; HRTF uses the same model
					const bus& b = n.in[0];
					bus& o = n.out[0];
					o.silence(2);

					node* L = listener;
					double lp[3] = {0, 0, 0};
					double lf[3] = {0, 0, -1};
					double lu[3] = {0, 1, 0};

					if(L)
						for(int k = 0; k < 3; k++)
						{
							lp[k] = L->params[k].buf[0];
							lf[k] = L->params[3 + k].buf[0];
							lu[k] = L->params[6 + k].buf[0];
						}

					double sp[3] = {n.params[0].buf[0], n.params[1].buf[0], n.params[2].buf[0]};
					double so[3] = {n.params[3].buf[0], n.params[4].buf[0], n.params[5].buf[0]};
					double v[3] = {sp[0] - lp[0], sp[1] - lp[1], sp[2] - lp[2]};
					double dist = std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
					double azimuth = 0;

					if(dist > 0)
					{
						double sv[3] = {v[0] / dist, v[1] / dist, v[2] / dist};
						double r[3] = {lf[1] * lu[2] - lf[2] * lu[1], lf[2] * lu[0] - lf[0] * lu[2], lf[0] * lu[1] - lf[1] * lu[0]};
						double rl = std::sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2]);

						if(rl > 0)
						{
							for(double& x : r)
								x /= rl;

							double fu[3] = {r[1] * lf[2] - r[2] * lf[1], r[2] * lf[0] - r[0] * lf[2], r[0] * lf[1] - r[1] * lf[0]};
							double up = sv[0] * fu[0] + sv[1] * fu[1] + sv[2] * fu[2];
							double proj[3] = {sv[0] - up * fu[0], sv[1] - up * fu[1], sv[2] - up * fu[2]};
							double pl = std::sqrt(proj[0] * proj[0] + proj[1] * proj[1] + proj[2] * proj[2]);

							if(pl > 0)
							{
								for(double& x : proj)
									x /= pl;

								double x = proj[0] * r[0] + proj[1] * r[1] + proj[2] * r[2];
								azimuth = 180 * std::acos(std::clamp(x, -1.0, 1.0)) / pi;

								double fw = proj[0] * lf[0] + proj[1] * lf[1] + proj[2] * lf[2];
								azimuth = fw < 0 ? 90 + azimuth : 90 - azimuth; // 0 ahead, positive to the right
								if(fw < 0) azimuth = 360 - azimuth - 180;
							}
						}
					}

					while(azimuth > 180)
						azimuth -= 360;
					while(azimuth < -180)
						azimuth += 360;

					if(azimuth < -90)
						azimuth = -180 - azimuth;
					else if(azimuth > 90)
						azimuth = 180 - azimuth;

					double d = std::max(dist, n.ref_distance);
					double gain = 1;

					if(n.distance_model == 0)
					{
						double dd = std::clamp(dist, n.ref_distance, n.max_distance);
						gain = n.max_distance > n.ref_distance
						           ? 1 - std::clamp(n.rolloff, 0.0, 1.0) * (dd - n.ref_distance) / (n.max_distance - n.ref_distance)
						           : 1;
					}
					else if(n.distance_model == 1)
					{
						gain = n.ref_distance / (n.ref_distance + n.rolloff * (d - n.ref_distance));
					}
					else
					{
						gain = std::pow(d / std::max(1e-9, n.ref_distance), -n.rolloff);
					}

					double ol = std::sqrt(so[0] * so[0] + so[1] * so[1] + so[2] * so[2]);
					if(ol > 0 && dist > 0 && !(n.cone_inner == 360 && n.cone_outer == 360))
					{
						double c = -(v[0] * so[0] + v[1] * so[1] + v[2] * so[2]) / (dist * ol);
						double angle = 180 * std::acos(std::clamp(c, -1.0, 1.0)) / pi;
						double ia = n.cone_inner / 2;
						double oa = n.cone_outer / 2;

						if(angle > oa)
							gain *= n.cone_outer_gain;
						else if(angle > ia && oa > ia)
							gain *= 1 + (n.cone_outer_gain - 1) * (angle - ia) / (oa - ia);
					}

					for(int i = 0; i < quantum; i++)
					{
						if(b.channels == 1)
						{
							double x = (azimuth + 90) / 180;
							o.d[0][i] = float(b.d[0][i] * std::cos(x * pi / 2) * gain);
							o.d[1][i] = float(b.d[0][i] * std::sin(x * pi / 2) * gain);
						}
						else
						{
							float l = b.d[0][i];
							float r = b.d[1][i];
							double x = azimuth <= 0 ? (azimuth + 90) / 90 : azimuth / 90;
							double gl = std::cos(x * pi / 2);
							double gr = std::sin(x * pi / 2);

							if(azimuth <= 0)
							{
								o.d[0][i] = float((l + r * gl) * gain);
								o.d[1][i] = float(r * gr * gain);
							}
							else
							{
								o.d[0][i] = float(l * gl * gain);
								o.d[1][i] = float((r + l * gr) * gain);
							}
						}
					}
				}

				void process_analyser(node& n)
				{
					n.out[0] = n.in[0];
					const bus& b = n.in[0];
					node_shared& s = *n.shared;

					std::lock_guard<std::mutex> guard(s.lock);
					if(s.ring.size() != 32768) s.ring.assign(32768, 0);

					for(int i = 0; i < quantum; i++)
					{
						float v = 0;
						for(int c = 0; c < b.channels; c++)
							v += b.d[c][i];

						s.ring[s.ring_pos] = b.channels > 1 ? v / float(b.channels) : v;
						s.ring_pos = (s.ring_pos + 1) % s.ring.size();
					}
				}

				void process_sink(node& n)
				{
					for(auto& o : n.out)
						o.silence(1);

					if(!n.sink) return;

					const bus& b = n.in[0];
					std::lock_guard<std::mutex> guard(n.sink->lock);
					auto& s = n.sink->samples;

					for(int i = 0; i < quantum; i++)
					{
						float l = b.d[0][i];
						float r = b.channels > 1 ? b.d[1][i] : l;

						s.push_back(l);
						s.push_back(r);
					}

					size_t cap = size_t(rate) * 2;
					if(s.size() > cap) s.erase(s.begin(), s.begin() + ptrdiff_t(s.size() - cap));
				}

				void process_compressor(node& n)
				{
					bus& o = n.out[0];
					o = n.in[0];

					double threshold = n.params[0].buf[0];
					double knee = n.params[1].buf[0];
					double ratio = std::max(1.0, double(n.params[2].buf[0]));
					double attack = std::max(1e-4, double(n.params[3].buf[0]));
					double release = std::max(1e-4, double(n.params[4].buf[0]));
					double ga = std::exp(-1 / (attack * rate));
					double gr = std::exp(-1 / (release * rate));

					auto reduce = [&](double level)
					{
						double over = level - threshold;
						if(knee > 0 && 2 * over < -knee) return 0.0;
						if(knee > 0 && 2 * std::fabs(over) <= knee)
						{
							double x = over + knee / 2;
							return (1 / ratio - 1) * x * x / (2 * knee);
						}
						return over > 0 ? (1 / ratio - 1) * over : 0.0;
					};

					// makeup gain; matches Chrome
					double makeup = std::pow(std::pow(10.0, -reduce(0) / 20), 0.6);
					double last = 0;

					for(int i = 0; i < quantum; i++)
					{
						double peak = 0;
						for(int c = 0; c < o.channels; c++)
							peak = std::max(peak, double(std::fabs(o.d[c][i])));

						double level = peak > 1e-9 ? 20 * std::log10(peak) : -200;
						double target = -reduce(level); // reduction in dB, >= 0
						n.envelope = target > n.envelope ? ga * n.envelope + (1 - ga) * target : gr * n.envelope + (1 - gr) * target;

						double g = std::pow(10.0, -n.envelope / 20) * makeup;
						for(int c = 0; c < o.channels; c++)
							o.d[c][i] = float(o.d[c][i] * g);

						last = n.envelope;
					}

					n.shared->reduction.store(float(-last));
				}

				void process_shaper(node& n)
				{
					bus& o = n.out[0];
					o = n.in[0];

					if(n.curve.empty()) return;

					size_t m = n.curve.size();

					for(int c = 0; c < o.channels; c++)
						for(int i = 0; i < quantum; i++)
						{
							double x = (std::clamp(double(o.d[c][i]), -1.0, 1.0) + 1) / 2 * double(m - 1);
							size_t k = size_t(x);
							double f = x - double(k);
							o.d[c][i] = k + 1 < m ? float(n.curve[k] + (n.curve[k + 1] - n.curve[k]) * f) : n.curve[m - 1];
						}
				}

				// Uniformly partitioned convolution: 128-frame blocks, 256-point FFTs
				void prepare_convolver(node& n)
				{
					n.ir_re.clear();
					n.ir_im.clear();
					n.parts = 0;

					const buffer_data* b = n.buffer.get();
					if(!b || !b->length) return;

					std::vector<std::vector<float>> ir = b->channels;

					if(b->sample_rate != rate)
					{
						buffer_data copy = *b;
						resample(copy, rate);
						ir = copy.channels;
					}

					size_t len = ir.empty() ? 0 : ir[0].size();
					if(n.normalize && len)
					{
						double power = 0;
						for(const auto& ch : ir)
							for(float s : ch)
								power += double(s) * s;
						power = std::sqrt(power / (double(ir.size()) * double(len)));

						double scale = power < 1e-6 ? 1 : 1 / power;
						scale *= std::pow(10.0, -58 * 0.05); // spec's GainCalibration

						for(auto& ch : ir)
							for(float& s : ch)
								s = float(s * scale);
					}

					n.parts = int((len + quantum - 1) / quantum);
					n.ir_re.assign(ir.size(), std::vector<std::vector<float>>(n.parts, std::vector<float>(2 * quantum)));
					n.ir_im = n.ir_re;

					for(size_t c = 0; c < ir.size(); c++)
						for(int p = 0; p < n.parts; p++)
						{
							float* re = n.ir_re[c][p].data();
							float* im = n.ir_im[c][p].data();

							for(int i = 0; i < quantum; i++)
							{
								size_t k = size_t(p) * quantum + i;
								re[i] = k < len ? ir[c][k] : 0;
							}

							fft(re, im, 2 * quantum, false);
						}

					n.fdl_re.clear();
					n.fdl_im.clear();
					n.overlap.clear();
					n.fdl_pos = 0;
				}

				void process_convolver(node& n)
				{
					const bus& b = n.in[0];
					bus& o = n.out[0];

					int irc = int(n.ir_re.size());
					int outc = irc >= 2 || b.channels >= 2 ? 2 : 1;

					o.silence(outc);
					if(!irc || !n.parts) return;

					int inc = b.channels;
					if(int(n.fdl_re.size()) != inc)
					{
						n.fdl_re.assign(inc, std::vector<std::vector<float>>(n.parts, std::vector<float>(2 * quantum, 0)));
						n.fdl_im = n.fdl_re;
						n.overlap.assign(outc, std::vector<float>(quantum, 0));
						n.fdl_pos = 0;
					}

					for(int c = 0; c < inc; c++)
					{
						float* re = n.fdl_re[c][n.fdl_pos].data();
						float* im = n.fdl_im[c][n.fdl_pos].data();

						for(int i = 0; i < quantum; i++)
							re[i] = b.d[c][i];
						std::fill(re + quantum, re + 2 * quantum, 0.0f);
						std::fill(im, im + 2 * quantum, 0.0f);

						fft(re, im, 2 * quantum, false);
					}

					std::vector<float> acc_re(2 * quantum);
					std::vector<float> acc_im(2 * quantum);
					for(int oc = 0; oc < outc; oc++)
					{
						int ic = std::min(oc, inc - 1);
						int rc = std::min(oc, irc - 1);
						std::fill(acc_re.begin(), acc_re.end(), 0.0f);
						std::fill(acc_im.begin(), acc_im.end(), 0.0f);

						for(int p = 0; p < n.parts; p++)
						{
							size_t slot = (n.fdl_pos + n.parts - p) % n.parts;
							const float* xr = n.fdl_re[ic][slot].data();
							const float* xi = n.fdl_im[ic][slot].data();
							const float* hr = n.ir_re[rc][p].data();
							const float* hi = n.ir_im[rc][p].data();

							for(int k = 0; k < 2 * quantum; k++)
							{
								acc_re[k] += xr[k] * hr[k] - xi[k] * hi[k];
								acc_im[k] += xr[k] * hi[k] + xi[k] * hr[k];
							}
						}

						fft(acc_re.data(), acc_im.data(), 2 * quantum, true);
						for(int i = 0; i < quantum; i++)
						{
							o.d[oc][i] = acc_re[i] + n.overlap[oc][i];
							n.overlap[oc][i] = acc_re[quantum + i];
						}
					}

					n.fdl_pos = (n.fdl_pos + 1) % n.parts;
				}

				void process_worklet(node& n)
				{
					// With default counts (1 in, 1 out) the output follows the input's channel count.
					int dynamic = n.in.size() == 1 && !n.inputs[0].empty() ? n.in[0].channels : 1;
					for(size_t k = 0; k < n.out.size(); k++)
						n.out[k].silence(k < n.worklet_out.size() ? std::max(1, n.worklet_out[k]) : dynamic);

					auto pipe = worklet;
					if(!pipe || pipe->closed || !n.worklet_alive) return;

					auto j = std::make_shared<worklet_job>();
					j->node = n.id;
					j->frame = q * quantum;
					j->time = double(q * quantum) / rate;
					j->in.resize(n.in.size());

					for(size_t i = 0; i < n.in.size(); i++)
					{
						const bus& b = n.in[i];
						if(n.inputs[i].empty()) continue;

						j->in[i].resize(size_t(b.channels));
						for(int c = 0; c < b.channels; c++)
							j->in[i][size_t(c)].assign(b.d[c], b.d[c] + quantum);
					}

					for(const auto& p : n.params)
					{
						if(p.constant)
							j->params.emplace_back(1, p.buf[0]);
						else
							j->params.emplace_back(p.buf, p.buf + quantum);
					}

					for(size_t k = 0; k < n.out.size(); k++)
						j->out_channels.push_back(n.out[k].channels);

					{
						std::unique_lock<std::mutex> lock(pipe->lock);
						pipe->queue.push_back(j);
						if(pipe->wake) pipe->wake();

						auto ready = [&]
						{
							return j->done || pipe->closed.load();
						};

						if(pipe->realtime)
							pipe->cv.wait_for(lock, std::chrono::milliseconds(4), ready);
						else
							pipe->cv.wait(lock, ready);

						if(!j->done) return;
					}

					n.worklet_alive = j->alive;

					for(size_t k = 0; k < n.out.size() && k < j->out.size(); k++)
					{
						bus& o = n.out[k];
						for(int c = 0; c < o.channels && c < int(j->out[k].size()); c++)
						{
							const auto& src = j->out[k][size_t(c)];
							for(int i = 0; i < quantum && i < int(src.size()); i++)
								o.d[c][i] = src[size_t(i)];
						}
					}
				}

				void process_script(node& n)
				{
					const bus& b = n.in[0];
					bus& o = n.out[0];
					o.silence(n.script_out);

					// bufferSize is set after creation, so the node may have run with the default
					if(n.acc.size() != size_t(n.script_in) || n.acc[0].size() != size_t(n.buffer_size))
					{
						n.acc.assign(n.script_in, std::vector<float>(n.buffer_size, 0));
						n.acc_pos = 0;
					}

					for(int i = 0; i < quantum; i++)
					{
						for(int c = 0; c < n.script_in; c++)
							n.acc[c][n.acc_pos] = c < b.channels ? b.d[c][i] : 0;

						if(++n.acc_pos == size_t(n.buffer_size))
						{
							n.acc_pos = 0;
							if(owner->on_script) owner->on_script(n.id, std::vector<std::vector<float>>(n.acc));
						}

						if(!n.outq.empty())
						{
							const auto& front = n.outq.front();
							for(int c = 0; c < n.script_out && c < int(front.size()); c++)
								if(n.out_pos < front[c].size()) o.d[c][i] = front[c][n.out_pos];

							if(++n.out_pos >= size_t(n.buffer_size))
							{
								n.outq.pop_front();
								n.out_pos = 0;
							}
						}
					}
				}

				void render_quantum()
				{
					std::vector<std::function<void(impl&)>> todo;
					{
						std::lock_guard<std::mutex> guard(lock);
						todo.swap(pending);
					}

					for(auto& fn : todo)
						fn(*this);

					run(*destination);

					// nodes nobody pulls still need their clocks and events
					for(auto& kv : nodes)
					{
						node& n = *kv.second;
						if(n.last_q != q && (is_source(n.type) || n.type == n_analyser || n.type == n_script_processor ||
						                     n.type == n_worklet || n.type == n_stream_destination))
							run(n);
					}

					dest = destination->out[0];
					if(!dest.silent()) loud_until = q + uint64_t(rate / 2 / quantum) + 1;

					bool loud = q < loud_until;
					if(loud != owner->m_audible.load())
					{
						owner->m_audible = loud;
						if(owner->on_audible) owner->on_audible(loud);
					}

					q++;
					owner->m_frames.store(q * quantum);

					if((q & 31) == 0) collect();
				}

				void collect()
				{
					std::vector<int> gone;

					for(auto& kv : nodes)
					{
						node& n = *kv.second;
						if(!n.released || n.type == n_destination || n.type == n_listener) continue;

						bool can_go;
						if(is_source(n.type)) can_go = n.ended || n.start_frame < 0;
						// a stream or media element source plays as long as its stream does, as Chrome's: it has no
						// inputs, so it would look quiet, and a page often keeps no reference to it
						// (ctx.createMediaStreamSource(stream).connect(analyser))
						else if(n.type == n_media_source)
							can_go = !n.stream;
						else
						{
							double tail = n.type == n_delay ? n.max_delay : n.type == n_convolver ? double(n.parts) * quantum / rate : 0.1;
							bool params_free =
								std::all_of(n.params.begin(), n.params.end(), [](const param_state& p) { return p.inputs.empty(); });
							can_go = n.quiet_since && params_free && double(q - n.quiet_since) * quantum / rate > tail;
						}

						if(can_go) gone.push_back(n.id);
					}

					for(int id : gone)
					{
						node* dead = get(id);

						for(auto& kv : nodes)
						{
							node& n = *kv.second;
							for(auto& in : n.inputs)
								std::erase_if(in, [&](const conn& c) { return c.src == dead; });
							for(auto& p : n.params)
								std::erase_if(p.inputs, [&](const conn& c) { return c.src == dead; });
						}

						nodes.erase(id);
					}
				}
		};

		graph::graph(double sample_rate, int channels, bool offline)
			: m(std::make_unique<impl>()), m_rate(sample_rate), m_channels(std::clamp(channels, 1, max_channels))
		{
			(void) offline;

			m->owner = this;
			m->rate = sample_rate;
			m->dest.silence(m_channels);

			create(n_destination, 1, 1, m_channels);
			create(n_listener, 0, 1, 1);

			// apply now, since scripts set the listener's params right away
			std::lock_guard<std::mutex> guard(m->lock);
			for(auto& fn : m->pending)
				fn(*m);
			m->pending.clear();

			m->destination = m->get(1);
			m->listener = m->get(2);
			m->destination->count_mode = 2;
			m->destination->channel_count = m_channels;
		}

		graph::~graph() = default;

		int graph::create(node_type type, int inputs, int outputs, int channels)
		{
			int id = type == n_destination ? 1 : type == n_listener ? 2 : m->next_id++;
			auto shared = std::make_shared<node_shared>();

			const auto& defs = param_defs(type, m_rate);
			for(size_t i = 0; i < defs.size() && i < 8; i++)
				shared->params[i] = float(defs[i].def);

			m->shared[id] = shared;
			double rate = m_rate;

			m->post(
				[=](impl& g)
				{
					auto n = std::make_unique<node>();
					n->id = id;
					n->type = type;
					n->shared = shared;

					n->inputs.resize(std::max(0, inputs));
					n->in.resize(std::max(0, inputs));
					n->out.resize(std::max(1, outputs));

					for(auto& o : n->out)
						o.silence(1);
					for(auto& i : n->in)
						i.silence(1);

					n->channel_count = std::clamp(channels, 1, max_channels);

					for(const auto& d : param_defs(type, rate))
					{
						param_state p;
						p.value = d.def;
						p.min = d.min;
						p.max = d.max;
						p.arate = d.arate;

						for(float& f : p.buf)
							f = float(d.def);

						n->params.push_back(std::move(p));
					}

					if(type == n_biquad) n->params[0].max = rate / 2;
					if(type == n_oscillator)
					{
						n->params[0].max = rate / 2;
						n->params[0].min = -rate / 2;
					}
					if(type == n_script_processor) n->script_in = n->script_out = n->channel_count;

					g.nodes[id] = std::move(n);
				});

			return id;
		}

		std::shared_ptr<node_shared> graph::shared(int node)
		{
			auto it = m->shared.find(node);
			return it == m->shared.end() ? nullptr : it->second;
		}

		void graph::set_param(int node, int param, double value)
		{
			m->post(
				[=](impl& g)
				{
					if(auto* n = g.get(node))
						if(param >= 0 && param < int(n->params.size()))
						{
							// setting while automated acts as setValueAtTime(value, currentTime)
							auto& p = n->params[param];

							if(p.events.empty())
								p.value = value;
							else
							{
								automation e;
								e.time = g.time();
								e.value = value;
								p.events.push_back(e);
								std::stable_sort(p.events.begin(), p.events.end(),
							                     [](const automation& a, const automation& b) { return a.time < b.time; });
							}
						}
				});

			if(auto s = shared(node))
				if(param >= 0 && param < 8) s->params[param] = float(value);
		}

		void graph::automate(int node, int param, automation&& ev)
		{
			auto e = std::make_shared<automation>(std::move(ev));
			m->post(
				[=](impl& g)
				{
					auto* n = g.get(node);
					if(!n || param < 0 || param >= int(n->params.size())) return;

					auto& events = n->params[param].events;

					// events at the same time keep insertion order
					auto it =
						std::upper_bound(events.begin(), events.end(), e->time, [](double t, const automation& a) { return t < a.time; });
					events.insert(it, std::move(*e));
				});
		}

		void graph::cancel(int node, int param, double time, bool hold)
		{
			m->post(
				[=](impl& g)
				{
					auto* n = g.get(node);
					if(!n || param < 0 || param >= int(n->params.size())) return;

					auto& p = n->params[param];
					double v = p.at(time);
					std::erase_if(p.events, [&](const automation& a) { return a.time >= time; });

					if(hold)
					{
						automation e;
						e.time = time;
						e.value = v;
						p.events.push_back(e);
					}
				});
		}

		void graph::set_prop(int node, int prop, double value)
		{
			m->post(
				[=](impl& g)
				{
					auto* n = g.get(node);
					if(!n) return;

					switch(prop)
					{
					case prop_type:
						n->wave = int(value);
						break;
					case prop_loop:
						n->loop = value != 0;
						break;
					case prop_loop_start:
						n->loop_start = value;
						break;
					case prop_loop_end:
						n->loop_end = value;
						break;
					case prop_channel_count:
						n->channel_count = std::clamp(int(value), 1, max_channels);
						break;
					case prop_channel_count_mode:
						n->count_mode = int(value);
						break;
					case prop_channel_interpretation:
						n->interp = int(value);
						break;
					case prop_max_delay_time:
						n->max_delay = std::max(0.0, value);
						if(!n->params.empty()) n->params[0].max = n->max_delay;
						break;
					case prop_fft_size:
						n->fft_size = int(value);
						break;
					case prop_normalize:
						n->normalize = value != 0;
						g.prepare_convolver(*n);
						break;
					case prop_distance_model:
						n->distance_model = int(value);
						break;
					case prop_ref_distance:
						n->ref_distance = value;
						break;
					case prop_max_distance:
						n->max_distance = value;
						break;
					case prop_rolloff_factor:
						n->rolloff = value;
						break;
					case prop_cone_inner_angle:
						n->cone_inner = value;
						break;
					case prop_cone_outer_angle:
						n->cone_outer = value;
						break;
					case prop_cone_outer_gain:
						n->cone_outer_gain = value;
						break;
					case prop_buffer_size:
						n->buffer_size = std::max(256, int(value));
						break;
					case prop_script_in:
						n->script_in = std::clamp(int(value), 1, max_channels);
						break;
					case prop_script_out:
						n->script_out = std::clamp(int(value), 1, max_channels);
						break;
					}
				});
		}

		void graph::set_buffer(int node, std::shared_ptr<const buffer_data> data)
		{
			m->post(
				[=](impl& g)
				{
					auto* n = g.get(node);
					if(!n) return;

					n->buffer = data;
					if(n->type == n_convolver) g.prepare_convolver(*n);
				});
		}

		void graph::set_stream(int node, std::shared_ptr<html::audio_capture_reader> reader)
		{
			m->post(
				[=](impl& g)
				{
					auto* n = g.get(node);
					if(!n) return;

					n->stream = reader;
					n->stream_in.clear();
					n->stream_pos = 0;
				});
		}

		void graph::set_sink(int node, std::shared_ptr<stream_sink> sink)
		{
			m->post(
				[=](impl& g)
				{
					if(auto* n = g.get(node)) n->sink = sink;
				});
		}

		void graph::set_curve(int node, std::vector<float>&& curve)
		{
			auto c = std::make_shared<std::vector<float>>(std::move(curve));
			m->post(
				[=](impl& g)
				{
					if(auto* n = g.get(node)) n->curve = std::move(*c);
				});
		}

		void graph::set_periodic_wave(int node, std::vector<float>&& real, std::vector<float>&& imag, bool normalize)
		{
			const size_t size = 4096;
			std::vector<float> table(size, 0);
			size_t nh = std::max(real.size(), imag.size());

			for(size_t k = 1; k < nh; k++)
			{
				double a = k < real.size() ? real[k] : 0;
				double b = k < imag.size() ? imag[k] : 0;
				if(a == 0 && b == 0) continue;

				for(size_t i = 0; i < size; i++)
				{
					double w = 2 * pi * double(k) * double(i) / double(size);
					table[i] += float(a * std::cos(w) + b * std::sin(w));
				}
			}

			if(normalize)
			{
				float peak = 0;
				for(float v : table)
					peak = std::max(peak, std::fabs(v));

				if(peak > 0)
					for(float& v : table)
						v /= peak;
			}

			auto t = std::make_shared<std::vector<float>>(std::move(table));
			m->post(
				[=](impl& g)
				{
					if(auto* n = g.get(node))
					{
						n->table = std::move(*t);
						n->wave = 4;
					}
				});
		}

		void graph::set_iir(int node, std::vector<double>&& ff, std::vector<double>&& fb)
		{
			auto a = std::make_shared<std::vector<double>>(std::move(ff));
			auto b = std::make_shared<std::vector<double>>(std::move(fb));
			m->post(
				[=](impl& g)
				{
					if(auto* n = g.get(node))
					{
						n->ff = *a;
						n->fb = *b;
						n->iz.clear();
					}
				});
		}

		void graph::connect(int src, int output, int dst, int input)
		{
			m->post(
				[=](impl& g)
				{
					node* s = g.get(src);
					node* d = g.get(dst);
					if(!s || !d || output < 0 || output >= int(s->out.size()) || input < 0 || input >= int(d->inputs.size())) return;

					for(const auto& c : d->inputs[input])
						if(c.src == s && c.output == output) return;

					d->inputs[input].push_back({s, output});
				});
		}

		void graph::connect_param(int src, int output, int dst, int param)
		{
			m->post(
				[=](impl& g)
				{
					node* s = g.get(src);
					node* d = g.get(dst);
					if(!s || !d || output < 0 || output >= int(s->out.size()) || param < 0 || param >= int(d->params.size())) return;

					for(const auto& c : d->params[param].inputs)
						if(c.src == s && c.output == output) return;

					d->params[param].inputs.push_back({s, output});
				});
		}

		void graph::disconnect(int src, int output, int dst, int input, int param)
		{
			m->post(
				[=](impl& g)
				{
					node* s = g.get(src);
					if(!s) return;

					auto match = [&](const conn& c)
					{
						return c.src == s && (output < 0 || c.output == output);
					};

					for(auto& kv : g.nodes)
					{
						node& d = *kv.second;
						if(dst && d.id != dst) continue;

						if(param < 0)
							for(size_t i = 0; i < d.inputs.size(); i++)
							{
								if(input >= 0 && int(i) != input) continue;
								std::erase_if(d.inputs[i], match);
							}

						for(size_t p = 0; p < d.params.size(); p++)
						{
							if(dst && param >= 0 && int(p) != param) continue;
							if(dst && param < 0 && input >= 0) continue;
							std::erase_if(d.params[p].inputs, match);
						}
					}
				});
		}

		void graph::start(int node, double when, double offset, double duration)
		{
			m->post(
				[=](impl& g)
				{
					auto* n = g.get(node);
					if(!n) return;

					n->start_frame = int64_t(std::max(when, 0.0) * g.rate + 0.5);
					if(n->start_frame < int64_t(g.q) * quantum) n->start_frame = int64_t(g.q) * quantum;

					n->offset = std::max(0.0, offset);
					n->duration = duration;
					n->positioned = false;
					n->played = 0;
				});
		}

		void graph::stop(int node, double when)
		{
			m->post(
				[=](impl& g)
				{
					auto* n = g.get(node);
					if(!n) return;

					int64_t f = int64_t(std::max(when, 0.0) * g.rate + 0.5);
					n->stop_frame = std::max<int64_t>(f, int64_t(g.q) * quantum);
					if(n->start_frame < 0) n->ended = true;
				});
		}

		void graph::release(int node)
		{
			m->shared.erase(node);
			m->post(
				[=](impl& g)
				{
					if(auto* n = g.get(node)) n->released = true;
				});
		}

		void graph::set_worklet(std::shared_ptr<worklet_pipe> pipe)
		{
			m->post([=](impl& g) { g.worklet = pipe; });
		}

		void graph::add_param(int node, double def, double min, double max, bool arate)
		{
			m->post(
				[=](impl& g)
				{
					auto* n = g.get(node);
					if(!n) return;

					param_state p;
					p.value = def;
					p.min = min;
					p.max = max;
					p.arate = arate;

					for(float& f : p.buf)
						f = float(def);

					n->params.push_back(std::move(p));
				});
		}

		void graph::set_output_channels(int node, std::vector<int> channels)
		{
			m->post(
				[=](impl& g)
				{
					if(auto* n = g.get(node)) n->worklet_out = channels;
				});
		}

		void graph::script_output(int node, std::vector<std::vector<float>>&& data)
		{
			auto d = std::make_shared<std::vector<std::vector<float>>>(std::move(data));
			m->post(
				[=](impl& g)
				{
					if(auto* n = g.get(node))
					{
						n->outq.push_back(std::move(*d));
						while(n->outq.size() > 4)
							n->outq.pop_front();
					}
				});
		}

		void graph::render(float* out, int frames, int channels)
		{
			if(!m_running)
			{
				memset(out, 0, sizeof(float) * size_t(frames) * size_t(channels));

				// apply changes even while suspended; contexts are built before they start
				std::vector<std::function<void(impl&)>> todo;
				{
					std::lock_guard<std::mutex> guard(m->lock);
					todo.swap(m->pending);
				}

				for(auto& fn : todo)
					fn(*m);

				if(m_audible.exchange(false) && on_audible) on_audible(false);
				return;
			}

			bool muted = m_muted.load();

			for(int f = 0; f < frames; f++)
			{
				if(m->dest_pos >= quantum)
				{
					m->render_quantum();
					m->dest_pos = 0;
				}

				const bus& d = m->dest;

				for(int c = 0; c < channels; c++)
				{
					float v;
					if(d.channels == 1)
						v = d.d[0][m->dest_pos];
					else if(channels == 1)
						v = 0.5f * (d.d[0][m->dest_pos] + d.d[1][m->dest_pos]);
					else
						v = c < d.channels ? d.d[c][m->dest_pos] : 0;

					out[size_t(f) * channels + c] = muted ? 0 : v;
				}

				m->dest_pos++;
			}
		}

		void graph::render_offline(size_t length, std::vector<std::vector<float>>& out)
		{
			out.assign(m_channels, std::vector<float>(length, 0));
			size_t done = 0;

			while(done < length)
			{
				m->render_quantum();
				const bus& d = m->dest;
				size_t n = std::min<size_t>(quantum, length - done);

				for(int c = 0; c < m_channels; c++)
				{
					const float* src = d.d[std::min(c, d.channels - 1)];
					if(d.channels == 1 || c < d.channels) memcpy(out[c].data() + done, src, n * sizeof(float));
				}

				done += n;
			}
		}

		void graph::analyser_time(node_shared& s, float* out, size_t n)
		{
			std::lock_guard<std::mutex> guard(s.lock);
			if(s.ring.empty())
			{
				std::fill(out, out + n, 0.0f);
				return;
			}

			size_t len = s.ring.size();
			for(size_t i = 0; i < n; i++)
				out[i] = s.ring[(s.ring_pos + len - n + i) % len];
		}

		void graph::analyser_frequency(node_shared& s, float* db, size_t fft_size, double smoothing)
		{
			std::vector<float> re(fft_size);
			std::vector<float> im(fft_size, 0);
			analyser_time(s, re.data(), fft_size);

			// Blackman window
			for(size_t i = 0; i < fft_size; i++)
			{
				double x = double(i) / double(fft_size);
				double w = 0.42 - 0.5 * std::cos(2 * pi * x) + 0.08 * std::cos(4 * pi * x);
				re[i] = float(re[i] * w);
			}

			fft(re.data(), im.data(), fft_size, false);

			std::lock_guard<std::mutex> guard(s.lock);
			size_t bins = fft_size / 2;
			if(s.smoothed.size() != bins) s.smoothed.assign(bins, 0);

			for(size_t k = 0; k < bins; k++)
			{
				double mag = std::sqrt(double(re[k]) * re[k] + double(im[k]) * im[k]) / double(fft_size);
				double v = smoothing * s.smoothed[k] + (1 - smoothing) * mag;
				s.smoothed[k] = float(v);
				db[k] = v > 0 ? float(20 * std::log10(v)) : -std::numeric_limits<float>::infinity();
			}
		}

		void graph::biquad_response(int type, double rate, double frequency, double detune, double q, double gain, const float* freq,
		                            float* mag, float* phase, size_t n)
		{
			double c[5];
			impl::biquad_coefficients(type, rate, frequency, detune, q, gain, c);

			for(size_t i = 0; i < n; i++)
			{
				double f = freq[i];
				if(!(f >= 0 && f <= rate / 2))
				{
					mag[i] = std::numeric_limits<float>::quiet_NaN();
					phase[i] = std::numeric_limits<float>::quiet_NaN();
					continue;
				}

				double w = pi * f / (rate / 2);
				// H(z) = (b0 + b1 z^-1 + b2 z^-2) / (1 + a1 z^-1 + a2 z^-2) at z = e^iw
				double nr = c[0] + c[1] * std::cos(-w) + c[2] * std::cos(-2 * w);
				double ni = c[1] * std::sin(-w) + c[2] * std::sin(-2 * w);
				double dr = 1 + c[3] * std::cos(-w) + c[4] * std::cos(-2 * w);
				double di = c[3] * std::sin(-w) + c[4] * std::sin(-2 * w);

				double d2 = dr * dr + di * di;
				double hr = (nr * dr + ni * di) / d2;
				double hi = (ni * dr - nr * di) / d2;

				mag[i] = float(std::sqrt(hr * hr + hi * hi));
				phase[i] = float(std::atan2(hi, hr));
			}
		}

		void fft(float* re, float* im, size_t n, bool inverse)
		{
			for(size_t i = 1, j = 0; i < n; i++)
			{
				size_t bit = n >> 1;
				for(; j & bit; bit >>= 1)
					j ^= bit;
				j ^= bit;

				if(i < j)
				{
					std::swap(re[i], re[j]);
					std::swap(im[i], im[j]);
				}
			}

			for(size_t len = 2; len <= n; len <<= 1)
			{
				double ang = 2 * pi / double(len) * (inverse ? 1 : -1);
				double wr = std::cos(ang);
				double wi = std::sin(ang);

				for(size_t i = 0; i < n; i += len)
				{
					double cr = 1;
					double ci = 0;
					for(size_t k = 0; k < len / 2; k++)
					{
						size_t a = i + k;
						size_t b = i + k + len / 2;
						double tr = re[b] * cr - im[b] * ci;
						double ti = re[b] * ci + im[b] * cr;

						re[b] = float(re[a] - tr);
						im[b] = float(im[a] - ti);
						re[a] = float(re[a] + tr);
						im[a] = float(im[a] + ti);

						double ncr = cr * wr - ci * wi;
						ci = cr * wi + ci * wr;
						cr = ncr;
					}
				}
			}

			if(inverse)
				for(size_t i = 0; i < n; i++)
				{
					re[i] /= float(n);
					im[i] /= float(n);
				}
		}

		void resample(buffer_data& data, double rate)
		{
			if(data.sample_rate == rate || data.length == 0 || rate <= 0) return;

			double ratio = data.sample_rate / rate;
			size_t len = size_t(std::ceil(double(data.length) / ratio));

			for(auto& ch : data.channels)
			{
				std::vector<float> out(len);

				// cubic interpolation, with no low-pass filter before downsampling
				const std::vector<float>& s = ch;
				auto at = [&](long i)
				{
					return i < 0 ? s[0] : i >= long(s.size()) ? s.back() : s[size_t(i)];
				};

				for(size_t i = 0; i < len; i++)
				{
					double x = double(i) * ratio;
					long k = long(x);
					double t = x - double(k);

					double p0 = at(k - 1);
					double p1 = at(k);
					double p2 = at(k + 1);
					double p3 = at(k + 2);
					out[i] = float(p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0))));
				}

				ch.swap(out);
			}

			data.length = len;
			data.sample_rate = rate;
		}
	} // namespace webaudio
} // namespace yurba::html::js
