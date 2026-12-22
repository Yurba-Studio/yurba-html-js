// Web Crypto on BoringSSL. Keys: EC d big-endian, public 04 x y; X25519 and Ed25519 raw 32 bytes;
// RSA n e d p q dp dq qi
#include <yurba/html/js/csp.h>
#include <yurba/html/js/jsb.h>
#include <openssl/aead.h>
#include <openssl/aes.h>
#include <openssl/bn.h>
#include <openssl/bytestring.h>
#include <openssl/cipher.h>
#include <openssl/curve25519.h>
#include <openssl/digest.h>
#include <openssl/ec.h>
#include <openssl/ec_key.h>
#include <openssl/ecdh.h>
#include <openssl/ecdsa.h>
#include <openssl/evp.h>
#include <openssl/hkdf.h>
#include <openssl/hmac.h>
#include <openssl/mem.h>
#include <openssl/nid.h>
#include <openssl/rand.h>
#include <openssl/rsa.h>
#include <cstring>
#include <memory>
#include <new>
#include <stdexcept>
#include <string>
#include <vector>

namespace yurba::html::js
{
	using jsb::args;
	using jsb::context;
	using jsb::value;

	namespace
	{
		// argv[i] is undefined past the end
		struct arg_list
		{
				const args& in;

				value operator[](int i) const { return in[i]; }
		};

#define NATIVE_ARGS                                                                                                                        \
	const context& ctx = in.cx;                                                                                                            \
	const int argc = in.argc;                                                                                                              \
	arg_list argv{in};                                                                                                                     \
	(void) ctx;                                                                                                                            \
	(void) argc;                                                                                                                           \
	(void) argv
		typedef std::vector<unsigned char> bytes;

		std::string str(const context& ctx, const value& v)
		{
			return ctx.to_string(v);
		}

		bytes buf(const context& ctx, const value& v)
		{
			uint8_t* p = nullptr;
			size_t size = 0;

			if(v.is_array_buffer())
			{
				ctx.array_buffer_data(v, p, size);
				return p ? bytes(p, p + size) : bytes();
			}

			if(v.is_typed_array())
			{
				value b;
				size_t offset = 0;
				size_t length = 0;
				if(!ctx.typed_array_view(v, b, offset, length)) return bytes();

				ctx.array_buffer_data(b, p, size);
				if(!p || offset > size || length > size - offset) return bytes();

				return bytes(p + offset, p + offset + length);
			}

			if(v.is_object())
			{
				// DataView: its getters run before the buffer is read
				value b = ctx.get(v, "buffer");
				if(b.is_array_buffer())
				{
					int64_t offset = 0;
					int64_t length = 0;
					value o = ctx.get(v, "byteOffset");
					value l = ctx.get(v, "byteLength");
					ctx.to_int64(offset, o);
					ctx.to_int64(length, l);

					ctx.array_buffer_data(b, p, size);
					if(p && offset >= 0 && length >= 0 && (uint64_t) offset <= size && (uint64_t) length <= size - (size_t) offset)
						return bytes(p + offset, p + offset + length);
				}
			}

			return bytes();
		}

		value out(const context& ctx, const bytes& b)
		{
			return ctx.array_buffer(b.data(), b.size());
		}

		int64_t num(const context& ctx, const value& v)
		{
			int64_t n = 0;
			ctx.to_int64(n, v);
			return n;
		}

		// 05-crypto.js turns these into DOMExceptions: "OperationError: ..."
		value fail(const context& ctx, const char* name, const std::string& msg)
		{
			return ctx.throw_type_error("%s: %s", name, msg.c_str());
		}

		const EVP_MD* md_of(const std::string& name)
		{
			if(name == "SHA-1") return EVP_sha1();
			if(name == "SHA-256") return EVP_sha256();
			if(name == "SHA-384") return EVP_sha384();
			if(name == "SHA-512") return EVP_sha512();
			return nullptr;
		}

		bool digest(const EVP_MD* md, const bytes& data, bytes& hash)
		{
			if(!md) return false;

			hash.resize(EVP_MD_size(md));
			unsigned int n = 0;
			return EVP_Digest(data.data(), data.size(), hash.data(), &n, md, nullptr) == 1;
		}

		bssl::UniquePtr<BIGNUM> bn(const bytes& b)
		{
			return bssl::UniquePtr<BIGNUM>(BN_bin2bn(b.data(), b.size(), nullptr));
		}

		// big-endian, zero-padded to len
		bytes bn_bytes(const BIGNUM* v, size_t len)
		{
			bytes b(len);
			if(!v || !BN_bn2bin_padded(b.data(), len, v)) return {};
			return b;
		}

		// without leading zeros (at least one byte)
		bytes bn_bytes(const BIGNUM* v)
		{
			size_t n = v ? BN_num_bytes(v) : 0;
			return bn_bytes(v, n ? n : 1);
		}

		const EC_GROUP* curve_group(const std::string& name)
		{
			if(name == "P-256") return EC_group_p256();
			if(name == "P-384") return EC_group_p384();
			if(name == "P-521") return EC_group_p521();
			return nullptr;
		}

		const char* curve_name(const EC_GROUP* g)
		{
			switch(g ? EC_GROUP_get_curve_name(g) : 0)
			{
			case NID_X9_62_prime256v1:
				return "P-256";
			case NID_secp384r1:
				return "P-384";
			case NID_secp521r1:
				return "P-521";
			default:
				return "";
			}
		}

		size_t field_bytes(const EC_GROUP* g)
		{
			return (EC_GROUP_get_degree(g) + 7) / 8;
		}

		bssl::UniquePtr<EC_KEY> ec_private(const EC_GROUP* g, const bytes& priv)
		{
			if(!g || priv.size() != field_bytes(g)) return nullptr;

			bssl::UniquePtr<EC_KEY> k(EC_KEY_new());
			bssl::UniquePtr<BIGNUM> d = bn(priv);
			bssl::UniquePtr<EC_POINT> q(EC_POINT_new(g));

			if(!k || !d || !q || !EC_KEY_set_group(k.get(), g) || !EC_KEY_set_private_key(k.get(), d.get()) ||
			   !EC_POINT_mul(g, q.get(), d.get(), nullptr, nullptr, nullptr) || !EC_KEY_set_public_key(k.get(), q.get()))
				return nullptr;

			return k;
		}

		bssl::UniquePtr<EC_KEY> ec_public(const EC_GROUP* g, const bytes& pub)
		{
			if(!g) return nullptr;

			bssl::UniquePtr<EC_KEY> k(EC_KEY_new());
			bssl::UniquePtr<EC_POINT> q(EC_POINT_new(g));

			if(!k || !q || !EC_KEY_set_group(k.get(), g) || !EC_POINT_oct2point(g, q.get(), pub.data(), pub.size(), nullptr) ||
			   !EC_KEY_set_public_key(k.get(), q.get()) || !EC_KEY_check_key(k.get()))
				return nullptr;

			return k;
		}

		bytes ec_public_bytes(const EC_KEY* k)
		{
			const EC_GROUP* g = EC_KEY_get0_group(k);
			const EC_POINT* q = EC_KEY_get0_public_key(k);
			if(!g || !q) return {};

			bytes b(1 + 2 * field_bytes(g));
			if(EC_POINT_point2oct(g, q, POINT_CONVERSION_UNCOMPRESSED, b.data(), b.size(), nullptr) != b.size()) return {};

			return b;
		}

		bytes ec_private_bytes(const EC_KEY* k)
		{
			return bn_bytes(EC_KEY_get0_private_key(k), field_bytes(EC_KEY_get0_group(k)));
		}

		// parts: n e [d p q dp dq qi]; missing CRT values are computed from p and q
		bssl::UniquePtr<RSA> rsa_from(const std::vector<bytes>& parts)
		{
			auto has = [&](size_t i)
			{
				return i < parts.size() && !parts[i].empty();
			};
			if(!has(0) || !has(1)) return nullptr;

			bssl::UniquePtr<BIGNUM> n = bn(parts[0]);
			bssl::UniquePtr<BIGNUM> e = bn(parts[1]);
			if(!has(2)) return bssl::UniquePtr<RSA>(RSA_new_public_key(n.get(), e.get()));

			bssl::UniquePtr<BIGNUM> d = bn(parts[2]);
			if(!has(3) || !has(4)) return bssl::UniquePtr<RSA>(RSA_new_private_key_no_crt(n.get(), e.get(), d.get()));

			bssl::UniquePtr<BIGNUM> p = bn(parts[3]);
			bssl::UniquePtr<BIGNUM> q = bn(parts[4]);
			bssl::UniquePtr<BIGNUM> dp;
			bssl::UniquePtr<BIGNUM> dq;
			bssl::UniquePtr<BIGNUM> qi;

			if(has(5) && has(6) && has(7))
			{
				dp = bn(parts[5]);
				dq = bn(parts[6]);
				qi = bn(parts[7]);
			}
			else
			{
				bssl::UniquePtr<BN_CTX> bc(BN_CTX_new());
				bssl::UniquePtr<BIGNUM> p1(BN_dup(p.get()));
				bssl::UniquePtr<BIGNUM> q1(BN_dup(q.get()));
				dp.reset(BN_new());
				dq.reset(BN_new());
				qi.reset(BN_new());

				if(!bc || !p1 || !q1 || !dp || !dq || !qi || !BN_sub_word(p1.get(), 1) || !BN_sub_word(q1.get(), 1) ||
				   !BN_mod(dp.get(), d.get(), p1.get(), bc.get()) || !BN_mod(dq.get(), d.get(), q1.get(), bc.get()) ||
				   !BN_mod_inverse(qi.get(), q.get(), p.get(), bc.get()))
					return nullptr;
			}

			return bssl::UniquePtr<RSA>(RSA_new_private_key(n.get(), e.get(), d.get(), p.get(), q.get(), dp.get(), dq.get(), qi.get()));
		}

		std::vector<bytes> rsa_parts(const RSA* rsa, bool priv)
		{
			size_t len = RSA_size(rsa);
			std::vector<bytes> ret = {bn_bytes(RSA_get0_n(rsa), len), bn_bytes(RSA_get0_e(rsa))};

			if(priv)
			{
				if(!RSA_get0_d(rsa) || !RSA_get0_p(rsa) || !RSA_get0_q(rsa)) return {};

				ret.push_back(bn_bytes(RSA_get0_d(rsa), len));
				ret.push_back(bn_bytes(RSA_get0_p(rsa)));
				ret.push_back(bn_bytes(RSA_get0_q(rsa)));
				ret.push_back(bn_bytes(RSA_get0_dmp1(rsa)));
				ret.push_back(bn_bytes(RSA_get0_dmq1(rsa)));
				ret.push_back(bn_bytes(RSA_get0_iqmp(rsa)));
			}

			return ret;
		}

		std::vector<bytes> buf_array(const context& ctx, const value& arr)
		{
			std::vector<bytes> ret;
			if(!arr.is_array()) return ret;

			int64_t len = ctx.length(arr);

			for(int64_t i = 0; i < len; i++)
			{
				value v = ctx.get_index(arr, (uint32_t) i);
				ret.push_back(v.is_nullish() ? bytes() : buf(ctx, v));
			}

			return ret;
		}

		value out_array(const context& ctx, const std::vector<bytes>& parts)
		{
			value arr = ctx.array();
			for(size_t i = 0; i < parts.size(); i++)
				ctx.set_index(arr, (uint32_t) i, out(ctx, parts[i]));
			return arr;
		}

		value n_random(const args& in)
		{
			NATIVE_ARGS;
			int64_t n = argc > 0 ? num(ctx, argv[0]) : 0;
			if(n < 0 || n > 1024 * 1024) return fail(ctx, "QuotaExceededError", "too many bytes");

			bytes b((size_t) n);
			if(n && !RAND_bytes(b.data(), b.size())) return fail(ctx, "OperationError", "no entropy");

			return out(ctx, b);
		}

		value n_digest(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 2) return value();

			bytes h;
			if(!digest(md_of(str(ctx, argv[0])), buf(ctx, argv[1]), h)) return fail(ctx, "NotSupportedError", "unknown hash");

			return out(ctx, h);
		}

		value n_hmac(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 3) return value();

			const EVP_MD* md = md_of(str(ctx, argv[0]));
			if(!md) return fail(ctx, "NotSupportedError", "unknown hash");

			bytes key = buf(ctx, argv[1]);
			bytes data = buf(ctx, argv[2]);
			bytes mac(EVP_MD_size(md));

			unsigned int n = 0;
			if(!HMAC(md, key.data(), key.size(), data.data(), data.size(), mac.data(), &n))
				return fail(ctx, "OperationError", "HMAC failed");

			return out(ctx, mac);
		}

		const EVP_AEAD* gcm_of(size_t key)
		{
			return key == 16 ? EVP_aead_aes_128_gcm() : key == 24 ? EVP_aead_aes_192_gcm() : EVP_aead_aes_256_gcm();
		}

		const EVP_CIPHER* cbc_of(size_t key)
		{
			return key == 16 ? EVP_aes_128_cbc() : key == 24 ? EVP_aes_192_cbc() : EVP_aes_256_cbc();
		}

		// bits: the GCM tag length or the CTR counter length
		value n_aes(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 5) return value();

			std::string mode = str(ctx, argv[0]);
			bool enc = ctx.to_bool(argv[1]);
			bytes key = buf(ctx, argv[2]);
			bytes iv = buf(ctx, argv[3]);
			bytes data = buf(ctx, argv[4]);
			bytes aad = argc > 5 && !argv[5].is_undefined() ? buf(ctx, argv[5]) : bytes();
			int bits = argc > 6 ? (int) num(ctx, argv[6]) : 0;

			if(key.size() != 16 && key.size() != 24 && key.size() != 32) return fail(ctx, "DataError", "invalid AES key length");

			bytes result;

			if(mode == "GCM")
			{
				size_t tag = (size_t) (bits ? bits : 128) / 8;
				if(iv.empty()) return fail(ctx, "OperationError", "empty iv");

				bssl::ScopedEVP_AEAD_CTX aead;
				size_t len = 0;
				bool ok = EVP_AEAD_CTX_init(aead.get(), gcm_of(key.size()), key.data(), key.size(), tag, nullptr) == 1;

				if(ok && enc)
				{
					result.resize(data.size() + tag);
					ok = EVP_AEAD_CTX_seal(aead.get(), result.data(), &len, result.size(), iv.data(), iv.size(), data.data(), data.size(),
					                       aad.data(), aad.size()) == 1;
				}
				else if(ok)
				{
					result.resize(data.size());
					ok = EVP_AEAD_CTX_open(aead.get(), result.data(), &len, result.size(), iv.data(), iv.size(), data.data(), data.size(),
					                       aad.data(), aad.size()) == 1;
				}

				if(!ok) return fail(ctx, "OperationError", enc ? "AES-GCM encryption failed" : "the data can't be decrypted");

				result.resize(len);
				return out(ctx, result);
			}

			if(mode == "CBC")
			{
				if(iv.size() != 16) return fail(ctx, "OperationError", "the iv must be 16 bytes");

				bssl::ScopedEVP_CIPHER_CTX c;
				int n = 0;
				int last = 0;
				result.resize(data.size() + 16);
				bool ok = EVP_CipherInit_ex(c.get(), cbc_of(key.size()), nullptr, key.data(), iv.data(), enc ? 1 : 0) == 1 &&
				          EVP_CipherUpdate(c.get(), result.data(), &n, data.data(), (int) data.size()) == 1 &&
				          EVP_CipherFinal_ex(c.get(), result.data() + n, &last) == 1;

				if(!ok) return fail(ctx, "OperationError", enc ? "AES-CBC encryption failed" : "the data can't be decrypted");

				result.resize((size_t) n + last);
				return out(ctx, result);
			}

			if(mode == "CTR")
			{
				if(iv.size() != 16 || bits < 1 || bits > 128) return fail(ctx, "OperationError", "invalid counter");

				// a counter that wraps would reuse the keystream
				if(bits < 64 && (data.size() + 15) / 16 > (uint64_t(1) << bits))
				{
					return fail(ctx, "OperationError", "the data is too long for the counter length");
				}

				AES_KEY aes;
				if(AES_set_encrypt_key(key.data(), (unsigned) key.size() * 8, &aes) != 0) return fail(ctx, "OperationError", "invalid key");

				result.resize(data.size());
				bytes counter = iv;

				for(size_t pos = 0; pos < data.size(); pos += 16)
				{
					unsigned char stream[16];
					AES_encrypt(counter.data(), stream, &aes);

					for(size_t i = 0; i < 16 && pos + i < data.size(); i++)
						result[pos + i] = data[pos + i] ^ stream[i];

					// the rightmost `bits` bits are the counter and wrap around
					int carry = 1;
					for(int bit = 0; bit < bits && carry; bit += 8)
					{
						int idx = 15 - bit / 8;
						int span = bits - bit >= 8 ? 8 : bits - bit;
						unsigned mask = (1u << span) - 1;
						unsigned v = (counter[idx] & mask) + 1;

						carry = v > mask;
						counter[idx] = (unsigned char) ((counter[idx] & ~mask) | (v & mask));
					}
				}

				OPENSSL_cleanse(&aes, sizeof(aes));
				return out(ctx, result);
			}

			if(mode == "KW")
			{
				AES_KEY aes;
				int len = -1;
				if(data.size() >= 16 && data.size() % 8 == 0)
				{
					result.resize(data.size() + 8);
					if(enc ? AES_set_encrypt_key(key.data(), (unsigned) key.size() * 8, &aes) == 0
					       : AES_set_decrypt_key(key.data(), (unsigned) key.size() * 8, &aes) == 0)
						len = enc ? AES_wrap_key(&aes, nullptr, result.data(), data.data(), data.size())
						          : AES_unwrap_key(&aes, nullptr, result.data(), data.data(), data.size());

					OPENSSL_cleanse(&aes, sizeof(aes));
				}
				if(len < 0) return fail(ctx, "OperationError", enc ? "AES-KW wrap failed" : "the data can't be unwrapped");

				result.resize((size_t) len);
				return out(ctx, result);
			}

			return fail(ctx, "NotSupportedError", "unknown AES mode");
		}

		value n_pbkdf2(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 5) return value();

			const EVP_MD* md = md_of(str(ctx, argv[0]));
			bytes pwd = buf(ctx, argv[1]);
			bytes salt = buf(ctx, argv[2]);
			int64_t iterations = num(ctx, argv[3]);
			int64_t bits = num(ctx, argv[4]);

			if(!md) return fail(ctx, "NotSupportedError", "unknown hash");
			if(iterations < 1 || iterations > 0xFFFFFFFF || bits <= 0 || bits % 8) return fail(ctx, "OperationError", "invalid parameters");

			// the length comes from script
			if(bits / 8 > 1024 * 1024) return fail(ctx, "OperationError", "the length is too large");

			bytes key((size_t) bits / 8);
			if(!PKCS5_PBKDF2_HMAC((const char*) pwd.data(), pwd.size(), salt.data(), salt.size(), (uint32_t) iterations, md, key.size(),
			                      key.data()))
			{
				return fail(ctx, "OperationError", "PBKDF2 failed");
			}

			return out(ctx, key);
		}

		value n_hkdf(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 5) return value();

			const EVP_MD* md = md_of(str(ctx, argv[0]));
			bytes ikm = buf(ctx, argv[1]);
			bytes salt = buf(ctx, argv[2]);
			bytes inf = buf(ctx, argv[3]);
			int64_t bits = num(ctx, argv[4]);

			if(!md) return fail(ctx, "NotSupportedError", "unknown hash");
			if(bits <= 0 || bits % 8 || bits / 8 > 255 * (int64_t) EVP_MD_size(md)) return fail(ctx, "OperationError", "invalid length");

			bytes okm((size_t) bits / 8);
			if(!HKDF(okm.data(), okm.size(), md, ikm.data(), ikm.size(), salt.data(), salt.size(), inf.data(), inf.size()))
			{
				return fail(ctx, "OperationError", "HKDF failed");
			}

			return out(ctx, okm);
		}

		value n_ec_generate(const args& in)
		{
			NATIVE_ARGS;
			std::string crv = argc > 0 ? str(ctx, argv[0]) : "";

			if(crv == "X25519")
			{
				bytes pub(32);
				bytes priv(32);
				X25519_keypair(pub.data(), priv.data());
				return out_array(ctx, {priv, pub});
			}

			const EC_GROUP* g = curve_group(crv);
			if(!g) return fail(ctx, "NotSupportedError", "unknown curve");

			bssl::UniquePtr<EC_KEY> k(EC_KEY_new());
			if(!k || !EC_KEY_set_group(k.get(), g) || !EC_KEY_generate_key(k.get()))
				return fail(ctx, "OperationError", "key generation failed");

			return out_array(ctx, {ec_private_bytes(k.get()), ec_public_bytes(k.get())});
		}

		value n_ec_public(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 2) return value();

			std::string crv = str(ctx, argv[0]);
			bytes priv = buf(ctx, argv[1]);

			if(crv == "X25519")
			{
				if(priv.size() != 32) return fail(ctx, "DataError", "invalid EC private key");

				bytes pub(32);
				X25519_public_from_private(pub.data(), priv.data());
				return out(ctx, pub);
			}

			bssl::UniquePtr<EC_KEY> k = ec_private(curve_group(crv), priv);
			if(!k) return fail(ctx, "DataError", "invalid EC private key");

			return out(ctx, ec_public_bytes(k.get()));
		}

		value n_ec_check(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 2) return value::boolean(false);

			std::string crv = str(ctx, argv[0]);
			bytes pub = buf(ctx, argv[1]);
			if(crv == "X25519") return ctx.boolean(pub.size() == 32);

			return ctx.boolean(ec_public(curve_group(crv), pub) != nullptr);
		}

		// Ed25519: a private key is its 32-byte seed
		value n_ed_public(const args& in)
		{
			NATIVE_ARGS;
			bytes seed = argc > 0 ? buf(ctx, argv[0]) : bytes();
			if(seed.size() != 32) return fail(ctx, "DataError", "invalid Ed25519 private key");

			uint8_t pub[32];
			uint8_t priv[64];
			ED25519_keypair_from_seed(pub, priv, seed.data());
			OPENSSL_cleanse(priv, sizeof(priv));

			return out(ctx, bytes(pub, pub + 32));
		}

		value n_ed_sign(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 2) return value();

			bytes seed = buf(ctx, argv[0]);
			bytes data = buf(ctx, argv[1]);
			if(seed.size() != 32) return fail(ctx, "DataError", "invalid Ed25519 private key");

			uint8_t pub[32];
			uint8_t priv[64];
			ED25519_keypair_from_seed(pub, priv, seed.data());

			bytes sig(64);
			int ok = ED25519_sign(sig.data(), data.data(), data.size(), priv);
			OPENSSL_cleanse(priv, sizeof(priv));

			if(!ok) return fail(ctx, "OperationError", "Ed25519 signing failed");

			return out(ctx, sig);
		}

		value n_ed_verify(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 3) return value::boolean(false);

			bytes pub = buf(ctx, argv[0]);
			bytes sig = buf(ctx, argv[1]);
			bytes data = buf(ctx, argv[2]);
			if(pub.size() != 32 || sig.size() != 64) return value::boolean(false);

			return ctx.boolean(ED25519_verify(data.data(), data.size(), sig.data(), pub.data()) == 1);
		}

		// signatures are r || s
		value n_ecdsa_sign(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 4) return value();

			const EC_GROUP* g = curve_group(str(ctx, argv[0]));
			bssl::UniquePtr<EC_KEY> k = ec_private(g, buf(ctx, argv[2]));
			if(!k) return fail(ctx, "DataError", "invalid EC private key");

			bytes hash;
			if(!digest(md_of(str(ctx, argv[1])), buf(ctx, argv[3]), hash)) return fail(ctx, "NotSupportedError", "unknown hash");

			bssl::UniquePtr<ECDSA_SIG> sig(ECDSA_do_sign(hash.data(), hash.size(), k.get()));
			if(!sig) return fail(ctx, "OperationError", "ECDSA signing failed");

			size_t n = field_bytes(g);
			const BIGNUM* r = nullptr;
			const BIGNUM* s = nullptr;
			ECDSA_SIG_get0(sig.get(), &r, &s);

			bytes rs = bn_bytes(r, n);
			bytes sb = bn_bytes(s, n);
			if(rs.empty() || sb.empty()) return fail(ctx, "OperationError", "ECDSA signing failed");

			rs.insert(rs.end(), sb.begin(), sb.end());
			return out(ctx, rs);
		}

		value n_ecdsa_verify(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 5) return value::boolean(false);

			const EC_GROUP* g = curve_group(str(ctx, argv[0]));
			bssl::UniquePtr<EC_KEY> k = ec_public(g, buf(ctx, argv[2]));
			if(!k) return fail(ctx, "DataError", "invalid EC public key");

			bytes hash;
			bytes sig = buf(ctx, argv[3]);
			if(!digest(md_of(str(ctx, argv[1])), buf(ctx, argv[4]), hash)) return fail(ctx, "NotSupportedError", "unknown hash");

			size_t n = field_bytes(g);
			if(sig.size() != 2 * n) return value::boolean(false);

			bssl::UniquePtr<ECDSA_SIG> s(ECDSA_SIG_new());
			BIGNUM* r = BN_bin2bn(sig.data(), n, nullptr);
			BIGNUM* sv = BN_bin2bn(sig.data() + n, n, nullptr);

			if(!s || !r || !sv || !ECDSA_SIG_set0(s.get(), r, sv))
			{
				BN_free(r);
				BN_free(sv);
				return value::boolean(false);
			}

			return ctx.boolean(ECDSA_do_verify(hash.data(), hash.size(), s.get(), k.get()) == 1);
		}

		// the secret is x, or u for X25519
		value n_ecdh(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 3) return value();

			std::string crv = str(ctx, argv[0]);
			bytes priv = buf(ctx, argv[1]);
			bytes pub = buf(ctx, argv[2]);

			if(crv == "X25519")
			{
				if(priv.size() != 32) return fail(ctx, "DataError", "invalid EC private key");
				if(pub.size() != 32) return fail(ctx, "DataError", "invalid EC public key");

				bytes secret(32);
				// fails on an all-zero secret, which comes from a small-order point
				if(!X25519(secret.data(), priv.data(), pub.data())) return fail(ctx, "OperationError", "ECDH failed");

				return out(ctx, secret);
			}

			const EC_GROUP* g = curve_group(crv);
			bssl::UniquePtr<EC_KEY> mine = ec_private(g, priv);
			bssl::UniquePtr<EC_KEY> peer = ec_public(g, pub);

			if(!mine) return fail(ctx, "DataError", "invalid EC private key");
			if(!peer) return fail(ctx, "DataError", "invalid EC public key");

			bytes secret(field_bytes(g));
			if(ECDH_compute_key(secret.data(), secret.size(), EC_KEY_get0_public_key(peer.get()), mine.get(), nullptr) !=
			   (int) secret.size())
			{
				return fail(ctx, "OperationError", "ECDH failed");
			}

			return out(ctx, secret);
		}

		value n_rsa_generate(const args& in)
		{
			NATIVE_ARGS;
			int64_t bits = argc > 0 ? num(ctx, argv[0]) : 0;
			int64_t e = argc > 1 ? num(ctx, argv[1]) : 65537;

			if(bits < 1024 || bits > 8192 || bits % 8 || e < 3 || !(e & 1) || e > 0xFFFFFFFF)
				return fail(ctx, "OperationError", "invalid RSA parameters");

			bssl::UniquePtr<RSA> rsa(RSA_new());
			bssl::UniquePtr<BIGNUM> ev(BN_new());
			if(!rsa || !ev || !BN_set_word(ev.get(), (BN_ULONG) e) || !RSA_generate_key_ex(rsa.get(), (int) bits, ev.get(), nullptr))
			{
				return fail(ctx, "OperationError", "RSA key generation failed");
			}

			return out_array(ctx, rsa_parts(rsa.get(), true));
		}

		value n_rsa_sign(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 4) return value();

			std::string scheme = str(ctx, argv[0]);
			const EVP_MD* md = md_of(str(ctx, argv[1]));
			bssl::UniquePtr<RSA> rsa = rsa_from(buf_array(ctx, argv[2]));
			if(!rsa || !RSA_get0_d(rsa.get())) return fail(ctx, "DataError", "invalid RSA private key");

			bytes hash;
			if(!digest(md, buf(ctx, argv[3]), hash)) return fail(ctx, "NotSupportedError", "unknown hash");

			bytes sig(RSA_size(rsa.get()));
			bool ok;

			if(scheme == "PSS")
			{
				int salt = argc > 4 ? (int) num(ctx, argv[4]) : (int) hash.size();
				size_t len = 0;
				ok = RSA_sign_pss_mgf1(rsa.get(), &len, sig.data(), sig.size(), hash.data(), hash.size(), md, nullptr, salt) == 1;
				sig.resize(len);
			}
			else
			{
				unsigned len = 0;
				ok = RSA_sign(EVP_MD_type(md), hash.data(), (unsigned) hash.size(), sig.data(), &len, rsa.get()) == 1;
				sig.resize(len);
			}

			if(!ok) return fail(ctx, "OperationError", "RSA signing failed");

			return out(ctx, sig);
		}

		value n_rsa_verify(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 5) return value::boolean(false);

			std::string scheme = str(ctx, argv[0]);
			const EVP_MD* md = md_of(str(ctx, argv[1]));
			bssl::UniquePtr<RSA> rsa = rsa_from(buf_array(ctx, argv[2]));
			if(!rsa) return fail(ctx, "DataError", "invalid RSA public key");

			bytes hash;
			bytes sig = buf(ctx, argv[3]);
			if(!digest(md, buf(ctx, argv[4]), hash)) return fail(ctx, "NotSupportedError", "unknown hash");

			if(sig.size() != RSA_size(rsa.get())) return value::boolean(false);
			bool ok;

			if(scheme == "PSS")
			{
				int salt = argc > 5 ? (int) num(ctx, argv[5]) : (int) hash.size();
				ok = RSA_verify_pss_mgf1(rsa.get(), hash.data(), hash.size(), md, nullptr, salt, sig.data(), sig.size()) == 1;
			}
			else
			{
				ok = RSA_verify(EVP_MD_type(md), hash.data(), hash.size(), sig.data(), sig.size(), rsa.get()) == 1;
			}

			return ctx.boolean(ok);
		}

		value n_rsa_oaep(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 4) return value();

			bool enc = ctx.to_bool(argv[0]);
			const EVP_MD* md = md_of(str(ctx, argv[1]));
			bssl::UniquePtr<RSA> rsa = rsa_from(buf_array(ctx, argv[2]));
			if(!rsa || (!enc && !RSA_get0_d(rsa.get()))) return fail(ctx, "DataError", "invalid RSA key");

			bytes data = buf(ctx, argv[3]);
			bytes label = argc > 4 && !argv[4].is_undefined() ? buf(ctx, argv[4]) : bytes();
			if(!md) return fail(ctx, "NotSupportedError", "unknown hash");

			bssl::UniquePtr<EVP_PKEY> key(EVP_PKEY_new());
			if(!key || !EVP_PKEY_set1_RSA(key.get(), rsa.get())) return fail(ctx, "OperationError", "invalid RSA key");

			bssl::UniquePtr<EVP_PKEY_CTX> pc(EVP_PKEY_CTX_new(key.get(), nullptr));
			bytes result(RSA_size(rsa.get()));
			size_t len = result.size();

			bool ok = pc && (enc ? EVP_PKEY_encrypt_init(pc.get()) : EVP_PKEY_decrypt_init(pc.get())) == 1 &&
			          EVP_PKEY_CTX_set_rsa_padding(pc.get(), RSA_PKCS1_OAEP_PADDING) == 1 &&
			          EVP_PKEY_CTX_set_rsa_oaep_md(pc.get(), md) == 1 && EVP_PKEY_CTX_set_rsa_mgf1_md(pc.get(), md) == 1;

			if(ok && !label.empty())
			{
				// the context takes the copy
				uint8_t* l = (uint8_t*) OPENSSL_memdup(label.data(), label.size());
				ok = l && EVP_PKEY_CTX_set0_rsa_oaep_label(pc.get(), l, label.size()) == 1;
				if(!ok) OPENSSL_free(l);
			}

			if(ok)
				ok = (enc ? EVP_PKEY_encrypt(pc.get(), result.data(), &len, data.data(), data.size())
				          : EVP_PKEY_decrypt(pc.get(), result.data(), &len, data.data(), data.size())) == 1;

			if(!ok) return fail(ctx, "OperationError", enc ? "RSA-OAEP encryption failed" : "the data can't be decrypted");

			result.resize(len);
			return out(ctx, result);
		}

		// SPKI or PKCS#8
		value n_parse_key(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 2) return value();

			bytes der = buf(ctx, argv[0]);
			bool priv = ctx.to_bool(argv[1]);

			CBS cbs;
			CBS_init(&cbs, der.data(), der.size());

			bssl::UniquePtr<EVP_PKEY> key(priv ? EVP_parse_private_key(&cbs) : EVP_parse_public_key(&cbs));
			value result;

			if(key && CBS_len(&cbs) == 0)
			{
				int type = EVP_PKEY_id(key.get());

				if(type == EVP_PKEY_EC)
				{
					const EC_KEY* ec = EVP_PKEY_get0_EC_KEY(key.get());
					const char* crv = curve_name(EC_KEY_get0_group(ec));

					if(*crv)
					{
						std::vector<bytes> parts = {ec_public_bytes(ec)};
						if(priv) parts.push_back(ec_private_bytes(ec));

						result = ctx.object();
						ctx.set(result, "kty", ctx.str("EC"));
						ctx.set(result, "crv", ctx.str(crv));
						ctx.set(result, "parts", out_array(ctx, parts));
					}
				}
				else if(type == EVP_PKEY_X25519)
				{
					bytes pub(32);
					bytes pk(32);
					size_t pn = 32;
					size_t kn = 32;

					if(EVP_PKEY_get_raw_public_key(key.get(), pub.data(), &pn) &&
					   (!priv || EVP_PKEY_get_raw_private_key(key.get(), pk.data(), &kn)))
					{
						std::vector<bytes> parts = {pub};
						if(priv) parts.push_back(pk);

						result = ctx.object();
						ctx.set(result, "kty", ctx.str("EC"));
						ctx.set(result, "crv", ctx.str("X25519"));
						ctx.set(result, "parts", out_array(ctx, parts));
					}
				}
				else if(type == EVP_PKEY_RSA)
				{
					std::vector<bytes> parts = rsa_parts(EVP_PKEY_get0_RSA(key.get()), priv);

					if(!parts.empty())
					{
						result = ctx.object();
						ctx.set(result, "kty", ctx.str("RSA"));
						ctx.set(result, "parts", out_array(ctx, parts));
					}
				}
			}

			if(result.is_undefined()) return fail(ctx, "DataError", "the key data can't be parsed");

			return result;
		}

		// SPKI for a public key, PKCS#8 for a private one; EC parts are [public, private]
		value n_write_key(const args& in)
		{
			NATIVE_ARGS;
			if(argc < 4) return value();

			std::string kty = str(ctx, argv[0]);
			std::string crv = str(ctx, argv[1]);
			bool priv = ctx.to_bool(argv[2]);
			std::vector<bytes> parts = buf_array(ctx, argv[3]);

			bssl::UniquePtr<EVP_PKEY> key;

			if(kty == "EC" && crv == "X25519" && parts.size() > (priv ? 1u : 0u))
			{
				const bytes& b = parts[priv ? 1 : 0];
				if(b.size() == 32)
					key.reset(priv ? EVP_PKEY_new_raw_private_key(EVP_PKEY_X25519, nullptr, b.data(), 32)
					               : EVP_PKEY_new_raw_public_key(EVP_PKEY_X25519, nullptr, b.data(), 32));
			}
			else if(kty == "EC" && !parts.empty())
			{
				const EC_GROUP* g = curve_group(crv);
				bssl::UniquePtr<EC_KEY> ec = priv ? (parts.size() > 1 ? ec_private(g, parts[1]) : nullptr) : ec_public(g, parts[0]);
				key.reset(EVP_PKEY_new());
				if(!ec || !key || !EVP_PKEY_set1_EC_KEY(key.get(), ec.get())) key.reset();
			}
			else if(kty == "RSA")
			{
				bssl::UniquePtr<RSA> rsa = rsa_from(parts);
				key.reset(EVP_PKEY_new());
				if(!rsa || (priv && !RSA_get0_d(rsa.get())) || !key || !EVP_PKEY_set1_RSA(key.get(), rsa.get())) key.reset();
			}

			bytes result;
			CBB cbb;
			if(key && CBB_init(&cbb, 0))
			{
				uint8_t* data = nullptr;
				size_t len = 0;

				if((priv ? EVP_marshal_private_key(&cbb, key.get()) : EVP_marshal_public_key(&cbb, key.get())) &&
				   CBB_finish(&cbb, &data, &len))
				{
					result.assign(data, data + len);
					OPENSSL_free(data);
				}
				else
				{
					CBB_cleanup(&cbb);
				}
			}

			if(result.empty()) return fail(ctx, "DataError", "the key can't be written");

			return out(ctx, result);
		}

		// C++ exceptions must not unwind through engine frames
		template<jsb::native_fn F>
		value guarded(const args& in)
		{
			try
			{
				return F(in);
			}
			catch(const std::bad_alloc&)
			{
				return in.cx.throw_range_error("out of memory");
			}
			catch(const std::length_error&)
			{
				return in.cx.throw_range_error("out of memory");
			}
		}
	} // namespace

#define CRYPTO_NATIVE(name, length, fn) {name, length, &jsb::new_function<fn>, reinterpret_cast<intptr_t>(&jsb::native_trampoline<fn>)}

	namespace
	{
		struct crypto_native
		{
				const char* name;
				int length;
				value (*make)(const context&, const char*, int);
				intptr_t ref; // callback, registered as a snapshot external reference
		};

		const crypto_native crypto_funcs[] = {
			CRYPTO_NATIVE("cryptoRandom", 1, guarded<n_random>),
			CRYPTO_NATIVE("cryptoDigest", 2, guarded<n_digest>),
			CRYPTO_NATIVE("cryptoHmac", 3, guarded<n_hmac>),
			CRYPTO_NATIVE("cryptoAes", 7, guarded<n_aes>),
			CRYPTO_NATIVE("cryptoPbkdf2", 5, guarded<n_pbkdf2>),
			CRYPTO_NATIVE("cryptoHkdf", 5, guarded<n_hkdf>),
			CRYPTO_NATIVE("cryptoEcGenerate", 1, guarded<n_ec_generate>),
			CRYPTO_NATIVE("cryptoEcPublic", 2, guarded<n_ec_public>),
			CRYPTO_NATIVE("cryptoEcCheck", 2, guarded<n_ec_check>),
			CRYPTO_NATIVE("cryptoEdPublic", 1, guarded<n_ed_public>),
			CRYPTO_NATIVE("cryptoEdSign", 2, guarded<n_ed_sign>),
			CRYPTO_NATIVE("cryptoEdVerify", 3, guarded<n_ed_verify>),
			CRYPTO_NATIVE("cryptoEcdsaSign", 4, guarded<n_ecdsa_sign>),
			CRYPTO_NATIVE("cryptoEcdsaVerify", 5, guarded<n_ecdsa_verify>),
			CRYPTO_NATIVE("cryptoEcdh", 3, guarded<n_ecdh>),
			CRYPTO_NATIVE("cryptoRsaGenerate", 2, guarded<n_rsa_generate>),
			CRYPTO_NATIVE("cryptoRsaSign", 5, guarded<n_rsa_sign>),
			CRYPTO_NATIVE("cryptoRsaVerify", 6, guarded<n_rsa_verify>),
			CRYPTO_NATIVE("cryptoRsaOaep", 5, guarded<n_rsa_oaep>),
			CRYPTO_NATIVE("cryptoParseKey", 2, guarded<n_parse_key>),
			CRYPTO_NATIVE("cryptoWriteKey", 4, guarded<n_write_key>),
		};
	} // namespace

#undef CRYPTO_NATIVE

	namespace csp
	{
		std::string digest_base64(const std::string& md_name, const std::string& text)
		{
			const EVP_MD* md = md_name == "SHA256"   ? EVP_sha256()
			                   : md_name == "SHA384" ? EVP_sha384()
			                   : md_name == "SHA512" ? EVP_sha512()
			                                         : nullptr;

			unsigned char hash[EVP_MAX_MD_SIZE];
			unsigned int len = 0;
			if(!md || !EVP_Digest(text.data(), text.size(), hash, &len, md, nullptr)) return {};

			return codec::base64_encode(std::string_view((const char*) hash, len));
		}
	} // namespace csp

	void register_crypto_natives(const context& ctx, value lh)
	{
		for(const auto& f : crypto_funcs)
			ctx.set(lh, f.name, f.make(ctx, f.name, f.length));
	}

	void crypto_native_refs(std::vector<intptr_t>& out)
	{
		for(const auto& f : crypto_funcs)
			out.push_back(f.ref);
	}
} // namespace yurba::html::js
