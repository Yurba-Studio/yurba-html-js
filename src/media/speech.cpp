// speechSynthesis on SAPI 5; one thread owns the voice and sends the client's events.
#include "media_internal.h"
#include <sapi.h>
#include <algorithm>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>
#pragma comment(lib, "sapi.lib")

namespace yurba::html::js::media
{
	namespace
	{
		const wchar_t* k_categories[] = {L"HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices", SPCAT_VOICES};

		std::string attr(ISpObjectToken* token, const wchar_t* name)
		{
			ComPtr<ISpDataKey> attrs;
			if(FAILED(token->OpenKey(L"Attributes", &attrs))) return {};

			PWSTR value = nullptr;
			if(FAILED(attrs->GetStringValue(name, &value)) || !value) return {};

			std::string ret = codec::wide_to_utf8(value);
			CoTaskMemFree(value);
			return ret;
		}

		// "419;409" (hex LCIDs) -> "ru-RU"
		std::string lang_of(const std::string& lcids)
		{
			unsigned long lcid = strtoul(lcids.c_str(), nullptr, 16);
			WCHAR name[LOCALE_NAME_MAX_LENGTH] = {};
			if(!lcid || !LCIDToLocaleName(lcid, name, LOCALE_NAME_MAX_LENGTH, 0)) return {};
			return codec::wide_to_utf8(name);
		}

		std::wstring xml_escape(const std::string& text)
		{
			return codec::utf8_to_wide(html::codec::html_escape(text));
		}

		// SAPI waits for the sound already handed to the output, forever when the device takes none (headphones that are
		// off), so the output stops first.
		void stop_speaking(ISpVoice* voice)
		{
			ComPtr<ISpStreamFormat> stream;
			ComPtr<ISpAudio> audio;
			if(SUCCEEDED(voice->GetOutputStream(&stream)) && stream && SUCCEEDED(stream.As(&audio))) audio->SetState(SPAS_STOP, 0);

			voice->Speak(nullptr, SPF_PURGEBEFORESPEAK, nullptr);
		}

		class sapi_synth : public html::speech_synth
		{
				struct command
				{
						int op = 0; // 0 speak, 1 cancel, 2 pause, 3 resume, 4 quit
						html::speech_request req;
				};

				std::shared_ptr<html::speech_client> m_client;
				std::mutex m_lock;
				std::deque<command> m_commands;
				HANDLE m_wake = CreateEvent(nullptr, FALSE, FALSE, nullptr);
				std::thread m_thread;
				std::vector<html::speech_voice> m_voices;
				bool m_voices_read = false;

				void post(command c)
				{
					{
						std::lock_guard<std::mutex> guard(m_lock);
						m_commands.push_back(std::move(c));
					}
					SetEvent(m_wake);
				}

				static std::vector<std::pair<std::wstring, ComPtr<ISpObjectToken>>> tokens()
				{
					std::vector<std::pair<std::wstring, ComPtr<ISpObjectToken>>> list;
					for(const wchar_t* cat : k_categories)
					{
						ComPtr<ISpObjectTokenCategory> category;
						if(FAILED(CoCreateInstance(CLSID_SpObjectTokenCategory, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&category)))) continue;
						if(FAILED(category->SetId(cat, FALSE))) continue;

						ComPtr<IEnumSpObjectTokens> e;
						if(FAILED(category->EnumTokens(nullptr, nullptr, &e))) continue;

						ULONG count = 0;
						e->GetCount(&count);

						for(ULONG i = 0; i < count; i++)
						{
							ComPtr<ISpObjectToken> token;
							if(FAILED(e->Item(i, &token))) continue;

							PWSTR id = nullptr;
							if(FAILED(token->GetId(&id)) || !id) continue;

							list.emplace_back(id, token);
							CoTaskMemFree(id);
						}
					}

					return list;
				}

				void run()
				{
					CoInitializeEx(nullptr, COINIT_MULTITHREADED);
					{
						ComPtr<ISpVoice> voice;
						CoCreateInstance(CLSID_SpVoice, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&voice));

						HANDLE notify = nullptr;

						if(voice)
						{
							voice->SetInterest(SPFEI(SPEI_START_INPUT_STREAM) | SPFEI(SPEI_END_INPUT_STREAM) | SPFEI(SPEI_WORD_BOUNDARY),
							                   SPFEI(SPEI_START_INPUT_STREAM) | SPFEI(SPEI_END_INPUT_STREAM) | SPFEI(SPEI_WORD_BOUNDARY));
							voice->SetNotifyWin32Event();
							notify = voice->GetNotifyEventHandle();
						}

						auto all = tokens();
						std::deque<html::speech_request> queue;
						int current = 0; // 0 = none
						ULONG stream = 0;
						bool paused = false;
						std::wstring text; // event offsets refer to this
						size_t prefix = 0;
						std::vector<int> page_at; // offset in text -> offset in the page's text

						auto start_next = [&]()
						{
							while(!current && !queue.empty() && voice)
							{
								auto r = std::move(queue.front());
								queue.pop_front();

								ComPtr<ISpObjectToken> chosen;
								for(auto& t : all)
								{
									if(!r.voice_uri.empty() && codec::wide_to_utf8(t.first.c_str()) == r.voice_uri) chosen = t.second;
								}

								if(!chosen && !r.lang.empty())
								{
									std::string want = r.lang;
									std::transform(want.begin(), want.end(), want.begin(), ::tolower);
									for(auto& t : all)
									{
										std::string l = lang_of(attr(t.second.Get(), L"Language"));
										std::transform(l.begin(), l.end(), l.begin(), ::tolower);
										if(!l.empty() && (l == want || l.substr(0, 2) == want.substr(0, 2)))
										{
											chosen = t.second;
											break;
										}
									}
								}

								voice->SetVoice(chosen.Get());

								// SAPI rate +10 is 3x faster
								double rate = std::clamp(r.rate, 0.1, 10.0);
								voice->SetRate(std::clamp(int(std::lround(10.0 * std::log(rate) / std::log(3.0))), -10, 10));
								voice->SetVolume(USHORT(std::clamp(r.volume, 0.0, 1.0) * 100));

								int pitch = std::clamp(int(std::lround((std::clamp(r.pitch, 0.0, 2.0) - 1.0) * 10)), -10, 10);
								std::wstring head = L"<pitch absmiddle=\"" + std::to_wstring(pitch) + L"\">";
								text = head + xml_escape(r.text) + L"</pitch>";
								prefix = head.size();

								std::wstring plain = codec::utf8_to_wide(r.text);
								page_at.assign(text.size() + 1, int(plain.size()));
								for(size_t i = 0, j = prefix; i < plain.size(); i++)
								{
									size_t n = plain[i] == L'<' || plain[i] == L'>' ? 4 : plain[i] == L'&' ? 5 : 1;
									for(size_t k = 0; k < n && j < page_at.size(); k++)
										page_at[j++] = int(i);
								}

								current = r.id;
								if(FAILED(voice->Speak(text.c_str(), SPF_ASYNC | SPF_IS_XML, &stream)))
								{
									m_client->speech_event(current, "error", 0, 0);
									current = 0;
								}
							}
						};

						for(;;)
						{
							HANDLE handles[2] = {m_wake, notify};
							DWORD w = WaitForMultipleObjects(notify ? 2 : 1, handles, FALSE, INFINITE);

							if(w == WAIT_OBJECT_0)
							{
								std::deque<command> cmds;
								{
									std::lock_guard<std::mutex> guard(m_lock);
									cmds.swap(m_commands);
								}

								bool quit = false;

								for(auto& c : cmds)
								{
									switch(c.op)
									{
									case 0:
										queue.push_back(std::move(c.req));
										break;
									case 1:
										for(auto& q : queue)
											m_client->speech_event(q.id, "canceled", 0, 0);
										queue.clear();
										if(current && voice)
										{
											if(paused) voice->Resume();
											stop_speaking(voice.Get());
											m_client->speech_event(current, "interrupted", 0, 0);
											current = 0;
										}
										paused = false;
										break;
									case 2:
										if(!paused && voice)
										{
											voice->Pause();
											paused = true;
											if(current) m_client->speech_event(current, "pause", 0, 0);
										}
										break;
									case 3:
										if(paused && voice)
										{
											voice->Resume();
											paused = false;
											if(current) m_client->speech_event(current, "resume", 0, 0);
										}
										break;
									case 4:
										quit = true;
										break;
									}
								}

								if(quit) break;
								if(!paused) start_next();
							}
							else if(notify && w == WAIT_OBJECT_0 + 1)
							{
								SPEVENT ev;
								ULONG fetched = 0;
								while(voice->GetEvents(1, &ev, &fetched) == S_OK && fetched == 1)
								{
									// the event owns its parameter
									if(ev.elParamType == SPET_LPARAM_IS_POINTER || ev.elParamType == SPET_LPARAM_IS_STRING)
										CoTaskMemFree((void*) ev.lParam);
									else if(ev.elParamType == SPET_LPARAM_IS_TOKEN || ev.elParamType == SPET_LPARAM_IS_OBJECT)
										((IUnknown*) ev.lParam)->Release();

									if(ev.ulStreamNum != stream || !current) continue;

									switch(SPEVENTENUM(ev.eEventId))
									{
									case SPEI_START_INPUT_STREAM:
										m_client->speech_event(current, "start", 0, 0);
										break;
									case SPEI_WORD_BOUNDARY:
									{
										size_t pos = size_t(ev.lParam);
										size_t len = size_t(ev.wParam);
										int at = pos < page_at.size() ? page_at[pos] : 0;
										int end = pos + len < page_at.size() ? page_at[pos + len] : at;

										m_client->speech_event(current, "boundary", at, std::max(0, end - at));
									}
									break;
									case SPEI_END_INPUT_STREAM:
										m_client->speech_event(current, "end", 0, 0);
										current = 0;
										break;
									default:
										break;
									}
								}

								if(!paused) start_next();
							}
						}

						if(voice) stop_speaking(voice.Get());
					}

					CoUninitialize();
				}

			public:
				explicit sapi_synth(std::shared_ptr<html::speech_client> client) : m_client(std::move(client))
				{
					m_thread = std::thread([this] { run(); });
				}

				~sapi_synth() override
				{
					post({4, {}});
					if(m_thread.joinable()) m_thread.join();
					CloseHandle(m_wake);
				}

				std::vector<html::speech_voice> voices() override
				{
					if(m_voices_read) return m_voices;

					m_voices_read = true;

					// own thread: the caller's COM apartment is unknown
					std::thread(
						[this]
						{
							CoInitializeEx(nullptr, COINIT_MULTITHREADED);
							{
								std::wstring def;
								ComPtr<ISpVoice> dv;
								ComPtr<ISpObjectToken> dt;
								if(SUCCEEDED(CoCreateInstance(CLSID_SpVoice, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&dv))) &&
							       SUCCEEDED(dv->GetVoice(&dt)))
								{
									PWSTR id = nullptr;
									if(SUCCEEDED(dt->GetId(&id)) && id) def = id;
									CoTaskMemFree(id);
								}

								std::vector<std::string> names;

								for(auto& t : tokens())
								{
									html::speech_voice v;
									v.uri = codec::wide_to_utf8(t.first.c_str());
									v.name = attr(t.second.Get(), L"Name");
									v.lang = lang_of(attr(t.second.Get(), L"Language"));
									if(v.name.empty()) continue;
									// a voice can be in both the OneCore and desktop lists
									if(std::ranges::contains(names, v.name)) continue;

									names.push_back(v.name);
									v.is_default = t.first == def;
									m_voices.push_back(v);
								}
							}

							CoUninitialize();
						})
						.join();

					if(!m_voices.empty() && std::none_of(m_voices.begin(), m_voices.end(), [](const auto& v) { return v.is_default; }))
						m_voices[0].is_default = true;

					return m_voices;
				}

				void speak(const html::speech_request& r) override { post({0, r}); }

				void cancel() override { post({1, {}}); }

				void pause() override { post({2, {}}); }

				void resume() override { post({3, {}}); }
		};
	} // namespace

	std::shared_ptr<html::speech_synth> speech_create(std::shared_ptr<html::speech_client> client)
	{
		return std::make_shared<sapi_synth>(std::move(client));
	}
} // namespace yurba::html::js::media
