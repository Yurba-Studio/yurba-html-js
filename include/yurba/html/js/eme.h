#pragma once
// Clear Key: fragmented MP4 ('cenc', 'cbcs') is decrypted in place; encryption boxes become 'free' so no offsets move.

#include <array>
#include <cstdint>
#include <map>
#include <string>
#include <vector>

namespace yurba::html::js
{
	namespace eme
	{
		using key_id = std::array<uint8_t, 16>;
		using key = std::array<uint8_t, 16>;

		struct key_store
		{
				std::map<key_id, key> keys;

				const key* find(const key_id& id) const
				{
					auto it = keys.find(id);
					return it == keys.end() ? nullptr : &it->second;
				}
		};

		struct track_crypto
		{
				uint32_t scheme = 0; // 'cenc', 'cbcs'...
				bool protected_ = false;
				uint8_t iv_size = 0;
				key_id kid{};
				uint8_t crypt_blocks = 0;
				uint8_t skip_blocks = 0;
				std::vector<uint8_t> constant_iv;
		};

		class cenc_stream
		{
			public:
				enum result
				{
					appended, // out has bytes for the player
					need_key, // waiting for the key whose id is in missing
					nothing,  // waiting for the rest of a box
					failed,   // stream can't be parsed or decrypted
				};

				// empty in retries with new keys; init_data gets the pssh boxes for the 'encrypted' event
				result feed(std::string&& in, const key_store* keys, std::string& out, std::string& init_data, key_id& missing);

				void reset()
				{
					m_pending.clear();
					m_done = 0;
				}

				bool encrypted() const { return m_mode == mode_encrypted; }

			private:
				enum
				{
					mode_undecided,
					mode_plain,
					mode_encrypted,
				};

				int m_mode = mode_undecided;
				std::string m_pending;                       // bytes not yet given to the player
				size_t m_done = 0;                           // prefix of m_pending already processed, in whole boxes
				std::map<uint32_t, track_crypto> m_tracks;   // by track id
				std::map<uint32_t, uint32_t> m_default_size; // default sample size per track, from trex

				bool read_init(size_t at, size_t size, std::string& init_data);
				result decrypt_fragment(size_t at, size_t size, size_t end, const key_store* keys, key_id& missing);
		};
	} // namespace eme
} // namespace yurba::html::js
