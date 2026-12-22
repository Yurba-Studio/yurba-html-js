#include <yurba/html/js/eme.h>
#include <openssl/aes.h>
#include <openssl/mem.h>
#include <cstring>
#include <utility>
#include <vector>

namespace yurba::html::js
{
	namespace eme
	{
		namespace
		{
			struct aes128
			{
					AES_KEY ek;
					AES_KEY dk;

					explicit aes128(const uint8_t* k)
					{
						AES_set_encrypt_key(k, 128, &ek);
						AES_set_decrypt_key(k, 128, &dk);
					}

					~aes128()
					{
						OPENSSL_cleanse(&ek, sizeof(ek));
						OPENSSL_cleanse(&dk, sizeof(dk));
					}

					aes128(const aes128&) = delete;
					aes128& operator=(const aes128&) = delete;

					void encrypt(const uint8_t in[16], uint8_t out[16]) const { AES_encrypt(in, out, &ek); }

					void decrypt(const uint8_t in[16], uint8_t out[16]) const { AES_decrypt(in, out, &dk); }
			};

			inline uint32_t rd32(const std::string& b, size_t i)
			{
				return (uint32_t(uint8_t(b[i])) << 24) | (uint32_t(uint8_t(b[i + 1])) << 16) | (uint32_t(uint8_t(b[i + 2])) << 8) |
				       uint32_t(uint8_t(b[i + 3]));
			}

			inline uint16_t rd16(const std::string& b, size_t i)
			{
				return static_cast<uint16_t>((uint16_t(uint8_t(b[i])) << 8) | uint8_t(b[i + 1]));
			}

			inline uint64_t rd64(const std::string& b, size_t i)
			{
				return (uint64_t(rd32(b, i)) << 32) | rd32(b, i + 4);
			}

			constexpr uint32_t fourcc(const char* s)
			{
				return (uint32_t(uint8_t(s[0])) << 24) | (uint32_t(uint8_t(s[1])) << 16) | (uint32_t(uint8_t(s[2])) << 8) |
				       uint32_t(uint8_t(s[3]));
			}

			inline void set_type(std::string& b, size_t at, uint32_t type)
			{
				b[at + 4] = char(type >> 24);
				b[at + 5] = char(type >> 16);
				b[at + 6] = char(type >> 8);
				b[at + 7] = char(type);
			}

			struct box
			{
					// box spans [at, at + size); body follows the header
					size_t at = 0;
					size_t size = 0;
					size_t header = 8;
					uint32_t type = 0;

					size_t body() const { return at + header; }

					size_t end() const { return at + size; }
			};

			bool read_box(const std::string& b, size_t at, size_t end, box& out)
			{
				if(end < at + 8 || end > b.size()) return false;

				uint64_t size = rd32(b, at);
				size_t header = 8;
				out.type = rd32(b, at + 4);

				if(size == 1)
				{
					if(end < at + 16) return false;
					size = rd64(b, at + 8);
					header = 16;
				}
				else if(size == 0)
				{
					size = end - at;
				}

				if(size < header || size > end - at) return false;

				out.at = at;
				out.size = static_cast<size_t>(size);
				out.header = header;
				return true;
			}

			template<class F>
			void each_child(const std::string& b, size_t from, size_t end, F f)
			{
				box c;
				for(size_t at = from; read_box(b, at, end, c); at = c.end())
					f(c);
			}

			const uint32_t k_moov = fourcc("moov");
			const uint32_t k_moof = fourcc("moof");
			const uint32_t k_mdat = fourcc("mdat");
			const uint32_t k_trak = fourcc("trak");
			const uint32_t k_mdia = fourcc("mdia");
			const uint32_t k_minf = fourcc("minf");
			const uint32_t k_stbl = fourcc("stbl");
			const uint32_t k_stsd = fourcc("stsd");
			const uint32_t k_tkhd = fourcc("tkhd");
			const uint32_t k_sinf = fourcc("sinf");
			const uint32_t k_frma = fourcc("frma");
			const uint32_t k_schm = fourcc("schm");
			const uint32_t k_schi = fourcc("schi");
			const uint32_t k_tenc = fourcc("tenc");
			const uint32_t k_pssh = fourcc("pssh");
			const uint32_t k_mvex = fourcc("mvex");
			const uint32_t k_trex = fourcc("trex");
			const uint32_t k_traf = fourcc("traf");
			const uint32_t k_tfhd = fourcc("tfhd");
			const uint32_t k_trun = fourcc("trun");
			const uint32_t k_senc = fourcc("senc");
			const uint32_t k_saiz = fourcc("saiz");
			const uint32_t k_saio = fourcc("saio");
			const uint32_t k_sbgp = fourcc("sbgp");
			const uint32_t k_sgpd = fourcc("sgpd");
			const uint32_t k_seig = fourcc("seig");
			const uint32_t k_uuid = fourcc("uuid");
			const uint32_t k_free = fourcc("free");
			const uint32_t k_encv = fourcc("encv");
			const uint32_t k_enca = fourcc("enca");
			const uint32_t k_cenc = fourcc("cenc");
			const uint32_t k_cbcs = fourcc("cbcs");
			const uint32_t k_cbc1 = fourcc("cbc1");

			// usertype of PIFF's sample encryption box, a 'uuid' box laid out like 'senc'
			const uint8_t k_piff_senc[16] = {0xa2, 0x39, 0x4f, 0x52, 0x5a, 0x9b, 0x4f, 0x14,
			                                 0xa2, 0x44, 0x6c, 0x42, 0x7c, 0x64, 0x8d, 0xf4};

			bool is_mp4_box(uint32_t t)
			{
				static const uint32_t known[] = {fourcc("ftyp"), fourcc("styp"), fourcc("moov"), fourcc("moof"), fourcc("mdat"),
				                                 fourcc("sidx"), fourcc("emsg"), fourcc("prft"), fourcc("free"), fourcc("skip"),
				                                 fourcc("uuid"), fourcc("meta"), fourcc("pdin"), fourcc("mfra")};

				for(uint32_t k : known)
					if(k == t) return true;

				return false;
			}

			struct subsample
			{
					uint32_t clear = 0;
					uint32_t encrypted = 0;
			};

			// crypt:skip pattern, 0:0 = every block; a trailing partial block stays clear
			void cbc_range(const aes128& aes, uint8_t chain[16], uint8_t* data, size_t len, int crypt, int skip)
			{
				size_t n = len / 16;
				for(size_t i = 0; i < n; i++)
				{
					if(crypt > 0 && int(i % size_t(crypt + skip)) >= crypt) continue;

					uint8_t* blk = data + i * 16;
					uint8_t enc[16];
					uint8_t out[16];
					memcpy(enc, blk, 16);

					aes.decrypt(enc, out);
					for(int j = 0; j < 16; j++)
						blk[j] = static_cast<uint8_t>(out[j] ^ chain[j]);

					memcpy(chain, enc, 16);
				}
			}

			bool decrypt_sample(const track_crypto& tc, const aes128& aes, const uint8_t* iv, size_t iv_size, uint8_t* data, size_t size,
			                    const std::vector<subsample>& subs)
			{
				std::vector<subsample> ranges = subs;
				if(ranges.empty()) ranges.push_back({0, uint32_t(size)});

				size_t total = 0;
				for(const auto& r : ranges)
					total += size_t(r.clear) + r.encrypted;

				if(total > size) return false;

				if(tc.scheme == k_cenc)
				{
					// the key stream continues across subsamples
					uint8_t counter[16] = {};
					uint8_t ks[16];
					memcpy(counter, iv, std::min<size_t>(iv_size, 16));
					size_t o = 16;
					size_t pos = 0;
					bool started = false;

					for(const auto& r : ranges)
					{
						pos += r.clear;
						for(size_t i = 0; i < r.encrypted; i++)
						{
							if(o == 16)
							{
								if(started)
								{
									for(int j = 15; j >= 0; j--)
										if(++counter[j]) break;
								}
								aes.encrypt(counter, ks);
								started = true;
								o = 0;
							}
							data[pos + i] ^= ks[o++];
						}

						pos += r.encrypted;
					}

					return true;
				}

				if(tc.scheme == k_cbcs || tc.scheme == k_cbc1)
				{
					uint8_t chain[16] = {};
					memcpy(chain, iv, std::min<size_t>(iv_size, 16));
					size_t pos = 0;

					for(const auto& r : ranges)
					{
						pos += r.clear;

						// cbcs restarts from the IV per subsample; cbc1 chains across the whole sample
						if(tc.scheme == k_cbcs) memcpy(chain, iv, std::min<size_t>(iv_size, 16));

						int crypt = tc.scheme == k_cbcs ? tc.crypt_blocks : 0;
						int skip = tc.scheme == k_cbcs ? tc.skip_blocks : 0;
						cbc_range(aes, chain, data + pos, r.encrypted, crypt, skip);

						pos += r.encrypted;
					}

					return true;
				}

				return false;
			}
		} // namespace

		bool cenc_stream::read_init(size_t at, size_t size, std::string& init_data)
		{
			std::string& b = m_pending;
			const size_t end = at + size;
			bool any = false;
			box moov;
			if(!read_box(b, at, end, moov)) return false;

			each_child(
				b, moov.body(), end,
				[&](const box& c)
				{
					if(c.type == k_pssh)
					{
						init_data.append(b, c.at, c.size);
						set_type(b, c.at, k_free);
					}
					else if(c.type == k_mvex)
					{
						each_child(b, c.body(), c.end(),
					               [&](const box& t)
					               {
									   if(t.type == k_trex && t.size >= t.header + 24)
										   m_default_size[rd32(b, t.body() + 4)] = rd32(b, t.body() + 16);
								   });
					}
					else if(c.type == k_trak)
					{
						uint32_t track_id = 0;
						each_child(
							b, c.body(), c.end(),
							[&](const box& t)
							{
								if(t.type == k_tkhd && t.size >= t.header + 24)
								{
									int version = uint8_t(b[t.body()]);
									track_id = rd32(b, t.body() + (version == 1 ? 20 : 12));
								}
								else if(t.type == k_mdia)
								{
									each_child(
										b, t.body(), t.end(),
										[&](const box& m)
										{
											if(m.type != k_minf) return;
											each_child(
												b, m.body(), m.end(),
												[&](const box& s)
												{
													if(s.type != k_stbl) return;
													each_child(
														b, s.body(), s.end(),
														[&](const box& d)
														{
															if(d.type != k_stsd) return;
															// sample entries follow version, flags and count
															each_child(
																b, d.body() + 8, d.end(),
																[&](const box& e)
																{
																	if(e.type != k_encv && e.type != k_enca) return;
																	size_t prefix = e.type == k_encv ? 78 : 28;
																	track_crypto tc;
																	uint32_t original = 0;

																	each_child(
																		b, e.body() + prefix, e.end(),
																		[&](const box& f)
																		{
																			if(f.type != k_sinf) return;
																			each_child(
																				b, f.body(), f.end(),
																				[&](const box& g)
																				{
																					if(g.type == k_frma && g.size >= g.header + 4)
																						original = rd32(b, g.body());
																					else if(g.type == k_schm && g.size >= g.header + 8)
																						tc.scheme = rd32(b, g.body() + 4);
																					else if(g.type == k_schi)
																					{
																						each_child(
																							b, g.body(), g.end(),
																							[&](const box& h)
																							{
																								if(h.type != k_tenc ||
															                                       h.size < h.header + 24)
																									return;
																								size_t p = h.body();
																								int version = uint8_t(b[p]);
																								uint8_t pattern = uint8_t(b[p + 5]);

																								if(version >= 1)
																								{
																									tc.crypt_blocks = uint8_t(pattern >> 4);
																									tc.skip_blocks = uint8_t(pattern & 15);
																								}

																								tc.protected_ = b[p + 6] != 0;
																								tc.iv_size = uint8_t(b[p + 7]);
																								memcpy(tc.kid.data(), b.data() + p + 8, 16);

																								if(tc.protected_ && tc.iv_size == 0 &&
															                                       h.size >= h.header + 25)
																								{
																									size_t n = uint8_t(b[p + 24]);
																									if(h.size >= h.header + 25 + n)
																										tc.constant_iv.assign(
																											b.begin() + p + 25,
																											b.begin() + p + 25 + n);
																								}
																							});
																					}
																				});
																			set_type(b, f.at, k_free);
																		});

																	if(original) set_type(b, e.at, original);

																	if(track_id && tc.scheme)
																	{
																		m_tracks[track_id] = tc;
																		any = any || tc.protected_;
																	}
																});
														});
												});
										});
								}
							});
					}
				});

			return any;
		}

		cenc_stream::result cenc_stream::decrypt_fragment(size_t at, size_t size, size_t end, const key_store* keys, key_id& missing)
		{
			std::string& b = m_pending;
			box moof;
			if(!read_box(b, at, at + size, moof)) return failed;

			struct traf_info
			{
					uint32_t track_id = 0;
					const track_crypto* tc = nullptr;
					std::vector<box> truns;
					box senc;
					bool has_senc = false;
					bool piff = false;
					bool has_base = false;
					uint32_t default_size = 0;
			};

			std::vector<traf_info> trafs;

			each_child(b, moof.body(), moof.end(),
			           [&](const box& t)
			           {
						   if(t.type != k_traf) return;

						   traf_info info;

						   each_child(b, t.body(), t.end(),
				                      [&](const box& c)
				                      {
										  if(c.type == k_tfhd && c.size >= c.header + 8)
										  {
											  uint32_t flags = rd32(b, c.body()) & 0xffffff;
											  info.track_id = rd32(b, c.body() + 4);

											  size_t p = c.body() + 8;
											  if(flags & 1)
											  {
												  info.has_base = true;
												  p += 8;
											  }

											  if(flags & 2) p += 4;
											  if(flags & 8) p += 4;

											  auto it = m_default_size.find(info.track_id);
											  info.default_size = it == m_default_size.end() ? 0 : it->second;
											  if((flags & 0x10) && p + 4 <= c.end()) info.default_size = rd32(b, p);
										  }
										  else if(c.type == k_trun)
										  {
											  info.truns.push_back(c);
										  }
										  else if(c.type == k_senc)
										  {
											  info.senc = c;
											  info.has_senc = true;
										  }
										  else if(c.type == k_uuid && c.size >= c.header + 16 &&
					                              !memcmp(b.data() + c.body(), k_piff_senc, 16))
										  {
											  info.senc = c;
											  info.has_senc = true;
											  info.piff = true;
										  }
									  });

						   auto it = m_tracks.find(info.track_id);
						   if(it != m_tracks.end() && it->second.protected_) info.tc = &it->second;

						   trafs.push_back(std::move(info));
					   });

			// a fragment is decrypted whole or not at all
			for(const auto& t : trafs)
			{
				if(!t.tc) continue;
				if(!keys || !keys->find(t.tc->kid))
				{
					missing = t.tc->kid;
					return need_key;
				}
			}

			size_t data_end = end;
			size_t next_pos = moof.at; // a traf without data_offset continues after the previous one's data
			bool first = true;

			for(auto& t : trafs)
			{
				if(t.has_base) return failed; // offsets into a file we don't have

				std::vector<std::pair<size_t, size_t>> samples;
				size_t pos = first ? moof.at : next_pos;
				first = false;

				for(const auto& r : t.truns)
				{
					size_t p = r.body();
					if(r.end() - p < 8) return failed;

					uint32_t flags = rd32(b, p) & 0xffffff;
					uint32_t count = rd32(b, p + 4);
					p += 8;

					size_t head = ((flags & 1) ? 4 : 0) + ((flags & 4) ? 4 : 0);
					size_t rec =
						((flags & 0x100) ? 4 : 0) + ((flags & 0x200) ? 4 : 0) + ((flags & 0x400) ? 4 : 0) + ((flags & 0x800) ? 4 : 0);

					if(r.end() - p < head) return failed;
					// with no per-sample fields, count can't exceed the data size
					if(!rec && count > data_end - moof.at) return failed;

					if(flags & 1)
					{
						pos = moof.at + size_t(int32_t(rd32(b, p)));
						p += 4;
					}

					if(flags & 4) p += 4;

					for(uint32_t i = 0; i < count; i++)
					{
						if(r.end() - p < rec) return failed;

						if(flags & 0x100) p += 4;
						size_t sz = t.default_size;
						if(flags & 0x200)
						{
							sz = rd32(b, p);
							p += 4;
						}

						if(flags & 0x400) p += 4;
						if(flags & 0x800) p += 4;

						samples.emplace_back(pos, sz);
						pos += sz;
					}
				}

				next_pos = pos;

				if(!t.tc)
				{
					if(t.has_senc) set_type(b, t.senc.at, k_free);
					continue;
				}

				if(!t.has_senc) return failed; // aux info stored elsewhere isn't supported

				const track_crypto& tc = *t.tc;
				aes128 aes(keys->find(tc.kid)->data());

				size_t p = t.senc.body() + (t.piff ? 16 : 0);
				if(p + 8 > t.senc.end()) return failed;

				uint32_t sflags = rd32(b, p) & 0xffffff;

				// PIFF flag 1 overrides the algorithm, IV size and KID
				size_t iv_size = tc.iv_size;
				p += 4;

				if(t.piff && (sflags & 1))
				{
					if(p + 24 > t.senc.end()) return failed;
					iv_size = uint8_t(b[p + 3]);
					p += 20;
				}

				uint32_t count = rd32(b, p);
				p += 4;

				if(count != samples.size()) return failed;

				for(uint32_t i = 0; i < count; i++)
				{
					uint8_t iv[16] = {};

					if(iv_size)
					{
						if(p + iv_size > t.senc.end()) return failed;
						memcpy(iv, b.data() + p, std::min<size_t>(iv_size, 16));
						p += iv_size;
					}
					else
					{
						memcpy(iv, tc.constant_iv.data(), std::min<size_t>(tc.constant_iv.size(), 16));
					}

					std::vector<subsample> subs;
					if(sflags & 2)
					{
						if(p + 2 > t.senc.end()) return failed;

						uint16_t n = rd16(b, p);
						p += 2;
						if(p + size_t(n) * 6 > t.senc.end()) return failed;

						for(uint16_t j = 0; j < n; j++)
						{
							subs.push_back({rd16(b, p), rd32(b, p + 2)});
							p += 6;
						}
					}

					auto [spos, ssize] = samples[i];
					// A negative data_offset wraps spos, so spos + ssize could wrap back into range.
					if(spos < moof.end() || spos > data_end || ssize > data_end - spos) return failed;

					size_t ivs = iv_size ? iv_size : tc.constant_iv.size();

					if(!decrypt_sample(tc, aes, iv, ivs, reinterpret_cast<uint8_t*>(&b[spos]), ssize, subs)) return failed;
				}

				set_type(b, t.senc.at, k_free);
			}

			each_child(b, moof.body(), moof.end(),
			           [&](const box& t)
			           {
						   if(t.type == k_pssh) set_type(b, t.at, k_free);
						   if(t.type != k_traf) return;

						   each_child(b, t.body(), t.end(),
				                      [&](const box& c)
				                      {
										  if(c.type == k_saiz || c.type == k_saio) set_type(b, c.at, k_free);
										  if((c.type == k_sbgp || c.type == k_sgpd) && c.size >= c.header + 8 &&
					                         rd32(b, c.body() + 4) == k_seig)
											  set_type(b, c.at, k_free);
									  });
					   });

			return appended;
		}

		cenc_stream::result cenc_stream::feed(std::string&& in, const key_store* keys, std::string& out, std::string& init_data,
		                                      key_id& missing)
		{
			out.clear();

			if(m_mode == mode_plain)
			{
				if(m_pending.empty())
				{
					out = std::move(in);
					return appended;
				}

				m_pending += in;
				out.swap(m_pending);
				return appended;
			}

			m_pending += in;

			if(m_mode == mode_undecided)
			{
				if(m_pending.size() < 8) return nothing;

				box first;
				uint32_t t = rd32(m_pending, 4);

				if(!is_mp4_box(t))
				{
					m_mode = mode_plain;
					out.swap(m_pending);
					return appended;
				}

				size_t at = 0;
				bool seen_moov = false;

				while(read_box(m_pending, at, m_pending.size(), first))
				{
					if(first.type == k_moov)
					{
						seen_moov = true;
						break;
					}

					if(first.type == k_moof)
					{
						m_mode = mode_plain;
						out.swap(m_pending);
						return appended;
					}

					at = first.end();
				}

				if(!seen_moov) return nothing;

				if(!read_init(first.at, first.size, init_data))
				{
					m_mode = mode_plain;
					out.swap(m_pending);
					return appended;
				}

				m_mode = mode_encrypted;
				m_done = first.end();
			}

			// whole boxes only; a fragment goes with its media data
			box c;
			size_t pos = m_done;

			while(read_box(m_pending, pos, m_pending.size(), c))
			{
				if(c.type == k_moov)
				{
					read_init(c.at, c.size, init_data);
				}
				else if(c.type == k_moof)
				{
					box mdat;
					if(!read_box(m_pending, c.end(), m_pending.size(), mdat)) break;

					size_t end = mdat.type == k_mdat ? mdat.end() : c.end();
					result r = decrypt_fragment(c.at, c.size, end, keys, missing);

					if(r == need_key) return need_key;
					if(r == failed) return failed;

					m_done = end;
					pos = end;
					continue;
				}

				pos = c.end();
				m_done = pos;
			}

			if(m_done == 0) return nothing;

			out = m_pending.substr(0, m_done);
			m_pending.erase(0, m_done);
			m_done = 0;
			return appended;
		}
	} // namespace eme
} // namespace yurba::html::js
