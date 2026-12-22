'use strict';
(function (global) {
  const lh = global.__yh;
  const token = lh.privateSymbol('CryptoKey');

  const fail = (name, message) => new DOMException(message, name);
  const ownCall = Reflect.apply;
  const bufferSlice = ArrayBuffer.prototype.slice;
  const parseJson = JSON.parse;

  // natives throw TypeError("<DOMException name>: <message>")
  function call(fn) {
    try {
      return fn();
    } catch (e) {
      const m = e instanceof TypeError && /^(\w+Error): ([\s\S]*)$/.exec(e.message);
      if (m) throw fail(m[1], m[2]);
      throw e;
    }
  }

  function bytes(v, method) {
    if (ArrayBuffer.isView(v)) {
      return new Uint8Array(ownCall(bufferSlice, v.buffer, [v.byteOffset, v.byteOffset + v.byteLength]));
    }

    if (lh.isBuffer(v)) return new Uint8Array(ownCall(bufferSlice, v, [0]));

    throw new TypeError("Failed to execute '" + method +
      "' on 'SubtleCrypto': The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.");
  }

  const u8 = ab => new Uint8Array(ab);

  const b64url = {
    encode(b) { return lh.b64.encode(b, true); },
    // JWK members are unpadded
    decode(s, what) {
      const out = typeof s === 'string' && /^[A-Za-z0-9_-]*$/.test(s) ? lh.b64.decode(s, true) : null;
      if (!out) throw fail('DataError', 'The JWK member "' + what + '" is not a base64url string.');

      return out;
    },
  };

  const algorithmNames = {};
  for (const n of [
    'SHA-1', 'SHA-256', 'SHA-384', 'SHA-512', 'HMAC',
    'AES-GCM', 'AES-CBC', 'AES-CTR', 'AES-KW',
    'PBKDF2', 'HKDF', 'ECDSA', 'ECDH', 'X25519', 'Ed25519',
    'RSASSA-PKCS1-v1_5', 'RSA-PSS', 'RSA-OAEP'
  ]) {
    algorithmNames[n.toUpperCase()] = n;
  }

  const hashBits = { 'SHA-1': 160, 'SHA-256': 256, 'SHA-384': 384, 'SHA-512': 512 };

  // the members each algorithm's dictionary has, in Chrome's reading order (after name)
  const algorithmMembers = {
    'SHA-1': '',
    'SHA-256': '',
    'SHA-384': '',
    'SHA-512': '',
    HMAC: 'hash,length',
    'AES-GCM': 'additionalData,iv,length,tagLength',
    'AES-CBC': 'iv,length',
    'AES-CTR': 'counter,length',
    'AES-KW': 'length',
    ECDSA: 'hash,namedCurve',
    ECDH: 'namedCurve,public',
    'RSASSA-PKCS1-v1_5': 'hash,modulusLength,publicExponent,saltLength',
    'RSA-PSS': 'hash,modulusLength,publicExponent,saltLength',
    'RSA-OAEP': 'hash,label,modulusLength,publicExponent',
    PBKDF2: 'hash,iterations,salt',
    HKDF: 'hash,info,salt',
    Ed25519: '',
    X25519: 'public',
  };

  function normalize(alg) {
    if (typeof alg === 'string') alg = { name: alg };
    if (!alg || typeof alg !== 'object' || !('name' in alg)) throw new TypeError("Failed to normalize algorithm: 'name' is required.");

    const rawName = alg.name;
    if (rawName === undefined) throw new TypeError("Failed to normalize algorithm: 'name' is required.");

    const name = algorithmNames[String(rawName).toUpperCase()];
    if (!name) throw fail('NotSupportedError', 'Unrecognized algorithm name');

    const out = { name };
    const members = algorithmMembers[name];

    if (members === undefined) {
      for (const k of Object.keys(alg))
        if (k !== 'name') out[k] = alg[k];
    } else if (members) {
      for (const k of members.split(',')) {
        const v = alg[k];
        if (v !== undefined) out[k] = v;
      }
    }

    if (out.hash !== undefined) {
      out.hash = normalize(out.hash);
      if (!hashBits[out.hash.name]) throw fail('NotSupportedError', 'Unrecognized hash name');
    }

    return out;
  }

  const isAes = n => n === 'AES-GCM' || n === 'AES-CBC' || n === 'AES-CTR' || n === 'AES-KW';
  const isEc = n => n === 'ECDSA' || n === 'ECDH';
  const isRsa = n => n === 'RSASSA-PKCS1-v1_5' || n === 'RSA-PSS' || n === 'RSA-OAEP';
  const curves = ['P-256', 'P-384', 'P-521'];

  // [secret or private, public]
  function allowedUsages(name) {
    switch (name) {
      case 'HMAC': return [['sign', 'verify']];
      case 'AES-KW': return [['wrapKey', 'unwrapKey']];
      case 'AES-GCM':
      case 'AES-CBC':
      case 'AES-CTR': return [['encrypt', 'decrypt', 'wrapKey', 'unwrapKey']];
      case 'PBKDF2':
      case 'HKDF': return [['deriveBits', 'deriveKey']];
      case 'ECDSA':
      case 'Ed25519':
      case 'RSASSA-PKCS1-v1_5':
      case 'RSA-PSS': return [['sign'], ['verify']];
      case 'ECDH':
      case 'X25519': return [['deriveKey', 'deriveBits'], []];
      case 'RSA-OAEP': return [['decrypt', 'unwrapKey'], ['encrypt', 'wrapKey']];
    }

    return [[]];
  }

  function checkUsages(usages, allowed) {
    const list = [...usages];

    for (const u of list)
      if (!allowed.includes(u)) throw fail('SyntaxError', "Cannot create a key using the specified key usages ('" + u + "').");

    return [...new Set(list)];
  }

  // Key material stays out of the page's reach, even for keys that aren't extractable: it is under a private symbol, and
  // our code reads the slots, never the getters, which a page can replace.
  const keySlots = lh.privateSymbol('lh.cryptoKey', true);
  const slotsOrNull = key => (key !== null && typeof key === 'object' && key[keySlots]) || null;

  function slotsOf(key) {
    const s = slotsOrNull(key);
    if (!s) throw new TypeError('Illegal invocation');

    return s;
  }

  class CryptoKey {
    constructor(t) {
      if (t !== token) throw new TypeError('Illegal constructor');
    }

    get type() { return slotsOf(this).type; }
    get extractable() { return slotsOf(this).extractable; }
    get algorithm() { return slotsOf(this).algorithm; }
    get usages() { return slotsOf(this).usages.slice(); }
  }

  Object.defineProperty(CryptoKey.prototype, Symbol.toStringTag, { value: 'CryptoKey' });

  // data: {raw} for secret keys, {crv, pub, priv} for EC and X25519, {parts: [n e d p q dp dq qi]} for RSA
  function makeKey(type, extractable, algorithm, usages, data) {
    if ((type === 'secret' || type === 'private') && usages.length === 0) {
      throw fail('SyntaxError', 'Usages cannot be empty when creating a key.');
    }

    const k = new CryptoKey(token);
    k[keySlots] = { type, extractable: !!extractable, algorithm: Object.freeze(algorithm), usages: Object.freeze(usages.slice()), data };

    return k;
  }

  function useKey(key, name, usage) {
    const s = slotsOrNull(key);

    if (!s) throw new TypeError("The key is not of type 'CryptoKey'.");

    if (s.algorithm.name !== name) throw fail('InvalidAccessError', 'The requested operation is not valid for the provided key.');
    if (usage && !s.usages.includes(usage)) throw fail('InvalidAccessError', 'The requested operation is not valid for the provided key.');

    return s.data;
  }

  const hashOf = key => slotsOf(key).algorithm.hash.name;

  function bitLength(b) {
    let i = 0;
    while (i < b.length && b[i] === 0)
      i++;

    if (i === b.length) return 0;
    return (b.length - i - 1) * 8 + (32 - Math.clz32(b[i]));
  }

  function rsaAlgorithm(alg, parts) {
    const out = { name: alg.name, modulusLength: bitLength(parts[0]), publicExponent: parts[1].slice() };

    if (alg.hash) out.hash = { name: alg.hash.name };

    return out;
  }

  function secretAlgorithm(alg, raw) {
    if (alg.name === 'HMAC') {
      if (!alg.hash) throw new TypeError("HmacImportParams: 'hash' is required.");

      const length = alg.length !== undefined ? +alg.length : raw.length * 8;
      if (length > raw.length * 8 || length <= (raw.length - 1) * 8 || length === 0) throw fail('DataError', 'The key length is invalid.');

      return { name: 'HMAC', hash: { name: alg.hash.name }, length };
    }

    if (isAes(alg.name)) {
      if (![16, 24, 32].includes(raw.length)) throw fail('DataError', 'AES key data must be 128, 192 or 256 bits');

      return { name: alg.name, length: raw.length * 8 };
    }

    return { name: alg.name };
  }

  // Ed25519: a private key is a seed of 32 bytes, a public key the 32 bytes of a point; as SPKI and PKCS#8 they are
  // those bytes after a head that is always the same. Kept as {crv, pub, priv}, like the keys of the other curves.
  const edSpki = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];
  const edPkcs8 = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];

  const edAfter = (b, head) => {
    if (b.length !== head.length + 32 || head.some((v, i) => b[i] !== v)) throw fail('DataError', 'The key is not an Ed25519 key.');

    return b.slice(head.length);
  };

  const edWith = (key, head) => {
    const b = new Uint8Array(head.length + 32);

    b.set(head);
    b.set(key, head.length);

    return b.buffer;
  };

  const edKey = (priv, pub, extractable, usages) => {
    if (pub.length !== 32 || (priv && priv.length !== 32)) throw fail('DataError', 'An Ed25519 key is 32 bytes.');

    return makeKey(
      priv ? 'private' : 'public',
      priv ? extractable : true,
      { name: 'Ed25519' },
      checkUsages(usages, priv ? ['sign'] : ['verify']),
      { crv: 'Ed25519', pub, priv }
    );
  };

  function edImport(format, keyData, extractable, usages) {
    if (format === 'raw') return edKey(null, bytes(keyData, 'importKey').slice(), extractable, usages);
    if (format === 'spki') return edKey(null, edAfter(bytes(keyData, 'importKey'), edSpki), extractable, usages);

    if (format === 'pkcs8') {
      const priv = edAfter(bytes(keyData, 'importKey'), edPkcs8);
      return edKey(priv, u8(call(() => lh.cryptoEdPublic(priv))), extractable, usages);
    }

    if (format === 'jwk') {
      const jwk = keyData;
      if (!jwk || typeof jwk !== 'object' || ArrayBuffer.isView(jwk) || lh.isBuffer(jwk)) {
        throw new TypeError('The key data is not a JsonWebKey.');
      }

      if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') throw fail('DataError', 'The JWK is not an Ed25519 key.');
      if (jwk.ext === false && extractable) throw fail('DataError', 'The JWK "ext" member was false but the key is extractable.');

      const pub = b64url.decode(jwk.x, 'x');

      if (jwk.d === undefined) return edKey(null, pub, extractable, usages);

      const priv = b64url.decode(jwk.d, 'd');
      if (priv.length !== 32) throw fail('DataError', 'An Ed25519 key is 32 bytes.');

      const computed = u8(call(() => lh.cryptoEdPublic(priv)));
      if (computed.length !== pub.length || computed.some((v, i) => v !== pub[i])) {
        throw fail('DataError', 'The JWK public and private parts do not match.');
      }

      return edKey(priv, pub, extractable, usages);
    }

    throw new TypeError("The provided value '" + format + "' is not a valid enum value of type KeyFormat.");
  }

  function importKey(format, keyData, alg, extractable, usages) {
    alg = normalize(alg);
    if (alg.name === 'Ed25519') return edImport(format, keyData, extractable, usages);

    const [privUsages, pubUsages] = allowedUsages(alg.name);

    if ((alg.name === 'PBKDF2' || alg.name === 'HKDF') && extractable) throw fail('SyntaxError', 'The key must not be extractable.');

    const ec = isEc(alg.name) || alg.name === 'X25519';
    const crv = alg.name === 'X25519' ? 'X25519' : alg.namedCurve;

    if (ec && !(crv === 'X25519' ? alg.name === 'X25519' : curves.includes(crv))) {
      throw fail('NotSupportedError', 'Unsupported named curve');
    }

    if (format === 'raw') {
      const raw = bytes(keyData, 'importKey');

      if (ec) {
        if (!call(() => lh.cryptoEcCheck(crv, raw))) throw fail('DataError', 'Invalid EC public key');

        return makeKey(
          'public',
          true,
          alg.name === 'X25519' ? { name: 'X25519' } : { name: alg.name, namedCurve: crv },
          checkUsages(usages, pubUsages),
          { crv, pub: raw, priv: null }
        );
      }

      if (isRsa(alg.name)) throw fail('NotSupportedError', 'raw is not a valid format for RSA keys');

      return makeKey('secret', extractable, secretAlgorithm(alg, raw), checkUsages(usages, privUsages), { raw });
    }

    if (format === 'jwk') {
      const jwk = keyData;
      if (!jwk || typeof jwk !== 'object' || ArrayBuffer.isView(jwk) || lh.isBuffer(jwk)) {
        throw new TypeError("The key data is not a JsonWebKey.");
      }

      if (jwk.ext === false && extractable) throw fail('DataError', 'The JWK "ext" member was false but the key is extractable.');

      if (jwk.kty === 'oct') {
        if (ec || isRsa(alg.name)) throw fail('DataError', 'The JWK "kty" member was not "EC"/"RSA"');

        const raw = b64url.decode(jwk.k, 'k');

        return makeKey('secret', extractable, secretAlgorithm(alg, raw), checkUsages(usages, privUsages), { raw });
      }

      if (jwk.kty === 'EC' || jwk.kty === 'OKP') {
        if (!ec || jwk.crv !== crv) throw fail('DataError', 'The JWK "crv" member does not match the curve.');

        const x = b64url.decode(jwk.x, 'x');
        const pub = jwk.kty === 'OKP' ? x : (() => {
          const y = b64url.decode(jwk.y, 'y');
          const p = new Uint8Array(1 + x.length + y.length);

          p[0] = 4;
          p.set(x, 1);
          p.set(y, 1 + x.length);

          return p;
        })();

        const algorithm = alg.name === 'X25519' ? { name: 'X25519' } : { name: alg.name, namedCurve: crv };

        if (jwk.d !== undefined) {
          const priv = b64url.decode(jwk.d, 'd');

          const computed = u8(call(() => lh.cryptoEcPublic(crv, priv)));

          if (computed.length !== pub.length || computed.some((v, i) => v !== pub[i])) {
            throw fail('DataError', 'The JWK public and private parts do not match.');
          }

          return makeKey('private', extractable, algorithm, checkUsages(usages, privUsages), { crv, pub, priv });
        }

        if (!call(() => lh.cryptoEcCheck(crv, pub))) throw fail('DataError', 'Invalid EC public key');

        return makeKey('public', true, algorithm, checkUsages(usages, pubUsages), { crv, pub, priv: null });
      }

      if (jwk.kty === 'RSA') {
        if (!isRsa(alg.name)) throw fail('DataError', 'The JWK "kty" member was "RSA"');
        if (!alg.hash) throw new TypeError("RsaHashedImportParams: 'hash' is required.");

        const names = jwk.d !== undefined ? ['n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi'] : ['n', 'e'];

        const parts = names.map(n => b64url.decode(jwk[n], n));

        // validates the key
        call(() => lh.cryptoWriteKey('RSA', '', jwk.d !== undefined, parts));

        const priv = jwk.d !== undefined;
        return makeKey(
          priv ? 'private' : 'public',
          priv ? extractable : true,
          rsaAlgorithm(alg, parts),
          checkUsages(usages, priv ? privUsages : pubUsages),
          { parts }
        );
      }

      throw fail('DataError', 'The JWK "kty" member is not supported.');
    }

    if (format === 'spki' || format === 'pkcs8') {
      const priv = format === 'pkcs8';
      const parsed = call(() => lh.cryptoParseKey(bytes(keyData, 'importKey'), priv));
      const parts = parsed.parts.map(u8);

      if (parsed.kty === 'EC') {
        if (!ec || parsed.crv !== crv) throw fail('DataError', 'The key is not of the expected curve.');

        const algorithm = alg.name === 'X25519' ? { name: 'X25519' } : { name: alg.name, namedCurve: crv };
        return makeKey(
          priv ? 'private' : 'public',
          priv ? extractable : true,
          algorithm,
          checkUsages(usages, priv ? privUsages : pubUsages),
          { crv, pub: parts[0], priv: priv ? parts[1] : null }
        );
      }

      if (parsed.kty === 'RSA') {
        if (!isRsa(alg.name)) throw fail('DataError', 'The key is not an RSA key.');
        if (!alg.hash) throw new TypeError("RsaHashedImportParams: 'hash' is required.");

        return makeKey(
          priv ? 'private' : 'public',
          priv ? extractable : true,
          rsaAlgorithm(alg, parts),
          checkUsages(usages, priv ? privUsages : pubUsages),
          { parts }
        );
      }

      throw fail('NotSupportedError', 'Unsupported key type');
    }

    throw new TypeError("The provided value '" + format + "' is not a valid enum value of type KeyFormat.");
  }

  const jwkAlg = {
    HMAC: h => 'HS' + h.slice(4),
    'AES-GCM': l => 'A' + l + 'GCM',
    'AES-CBC': l => 'A' + l + 'CBC',
    'AES-CTR': l => 'A' + l + 'CTR',
    'AES-KW': l => 'A' + l + 'KW',
    'RSASSA-PKCS1-v1_5': h => 'RS' + h.slice(4),
    'RSA-PSS': h => 'PS' + h.slice(4),
    'RSA-OAEP': h => h === 'SHA-1' ? 'RSA-OAEP' : 'RSA-OAEP-' + h.slice(4),
  };

  function exportKey(format, cryptoKey) {
    const key = slotsOrNull(cryptoKey);
    if (!key) throw new TypeError("The key is not of type 'CryptoKey'.");
    if (!key.extractable) throw fail('InvalidAccessError', 'key is not extractable');

    const d = key.data;
    const name = key.algorithm.name;

    if (format === 'raw') {
      if (key.type === 'secret') return d.raw.slice().buffer;
      if (d.crv && key.type === 'public') return d.pub.slice().buffer;
      throw fail('InvalidAccessError', 'The key is not of the expected type');
    }

    if (format === 'jwk') {
      const jwk = { key_ops: key.usages.slice(), ext: true };

      if (key.type === 'secret') {
        Object.assign(jwk, { kty: 'oct', k: b64url.encode(d.raw) });
        if (jwkAlg[name]) jwk.alg = jwkAlg[name](name === 'HMAC' ? key.algorithm.hash.name : key.algorithm.length);
      } else if (d.crv === 'X25519' || d.crv === 'Ed25519') {
        Object.assign(jwk, { kty: 'OKP', crv: d.crv, x: b64url.encode(d.pub) });
        if (d.crv === 'Ed25519') jwk.alg = 'Ed25519';
        if (key.type === 'private') jwk.d = b64url.encode(d.priv);
      } else if (d.crv) {
        const n = (d.pub.length - 1) / 2;
        Object.assign(jwk, {
          kty: 'EC',
          crv: d.crv,
          x: b64url.encode(d.pub.subarray(1, 1 + n)),
          y: b64url.encode(d.pub.subarray(1 + n))
        });
        if (key.type === 'private') jwk.d = b64url.encode(d.priv);
      } else {
        const names = key.type === 'private' ? ['n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi'] : ['n', 'e'];
        jwk.kty = 'RSA';
        names.forEach((n, i) => { jwk[n] = b64url.encode(d.parts[i]); });
        jwk.alg = jwkAlg[name](key.algorithm.hash.name);
      }

      return jwk;
    }

    if (format === 'spki' || format === 'pkcs8') {
      const priv = format === 'pkcs8';
      if (key.type !== (priv ? 'private' : 'public')) throw fail('InvalidAccessError', 'The key is not of the expected type');

      if (d.crv === 'Ed25519') return priv ? edWith(d.priv, edPkcs8) : edWith(d.pub, edSpki);
      if (d.crv) return call(() => lh.cryptoWriteKey('EC', d.crv, priv, priv ? [d.pub, d.priv] : [d.pub]));
      if (d.parts) return call(() => lh.cryptoWriteKey('RSA', '', priv, d.parts));

      throw fail('InvalidAccessError', 'The key is not of the expected type');
    }

    throw new TypeError("The provided value '" + format + "' is not a valid enum value of type KeyFormat.");
  }

  function generateKey(alg, extractable, usages) {
    alg = normalize(alg);

    const [privUsages, pubUsages] = allowedUsages(alg.name);

    if (alg.name === 'HMAC') {
      if (!alg.hash) throw new TypeError("HmacKeyGenParams: 'hash' is required.");

      const length = alg.length !== undefined ? +alg.length
        : (alg.hash.name === 'SHA-384' || alg.hash.name === 'SHA-512' ? 1024 : 512);
      if (!length) throw fail('OperationError', 'The key length is invalid.');

      const raw = u8(lh.cryptoRandom(Math.ceil(length / 8)));

      return makeKey(
        'secret',
        extractable,
        { name: 'HMAC', hash: { name: alg.hash.name }, length },
        checkUsages(usages, privUsages),
        { raw }
      );
    }

    if (isAes(alg.name)) {
      if (![128, 192, 256].includes(+alg.length)) throw fail('OperationError', 'AES key length must be 128, 192 or 256 bits');

      return makeKey(
        'secret',
        extractable,
        { name: alg.name, length: +alg.length },
        checkUsages(usages, privUsages),
        { raw: u8(lh.cryptoRandom(alg.length / 8)) }
      );
    }

    if (alg.name === 'Ed25519') {
      const all = [...usages];
      for (const u of all)
        if (u !== 'sign' && u !== 'verify') throw fail('SyntaxError', "Cannot create a key using the specified key usages ('" + u + "').");

      const priv = u8(lh.cryptoRandom(32));
      const pub = u8(call(() => lh.cryptoEdPublic(priv)));

      return {
        publicKey: edKey(null, pub, true, all.filter(u => u === 'verify')),
        privateKey: edKey(priv, pub, extractable, all.filter(u => u === 'sign'))
      };
    }

    if (isEc(alg.name) || alg.name === 'X25519') {
      const crv = alg.name === 'X25519' ? 'X25519' : alg.namedCurve;
      if (alg.name !== 'X25519' && !curves.includes(crv)) throw fail('NotSupportedError', 'Unsupported named curve');

      const algorithm = alg.name === 'X25519' ? { name: 'X25519' } : { name: alg.name, namedCurve: crv };

      const all = [...usages];
      for (const u of all)
        if (!privUsages.includes(u) && !pubUsages.includes(u)) {
          throw fail('SyntaxError', "Cannot create a key using the specified key usages ('" + u + "').");
        }

      const [priv, pub] = call(() => lh.cryptoEcGenerate(crv)).map(u8);

      const data = { crv, pub, priv };

      return {
        publicKey: makeKey(
          'public',
          true,
          algorithm,
          checkUsages(all.filter(u => pubUsages.includes(u)), pubUsages),
          { crv, pub, priv: null }
        ),
        privateKey: makeKey(
          'private',
          extractable,
          algorithm,
          checkUsages(all.filter(u => !pubUsages.includes(u)), privUsages),
          data
        ),
      };
    }

    if (isRsa(alg.name)) {
      if (!alg.hash) throw new TypeError("RsaHashedKeyGenParams: 'hash' is required.");

      const e = bytes(alg.publicExponent, 'generateKey').reduce((v, b) => v * 256 + b, 0);
      const parts = call(() => lh.cryptoRsaGenerate(+alg.modulusLength, e)).map(u8);

      const all = [...usages];
      for (const u of all)
        if (!privUsages.includes(u) && !pubUsages.includes(u)) {
          throw fail('SyntaxError', "Cannot create a key using the specified key usages ('" + u + "').");
        }

      return {
        publicKey: makeKey(
          'public',
          true,
          rsaAlgorithm(alg, parts),
          checkUsages(all.filter(u => pubUsages.includes(u)), pubUsages),
          { parts: parts.slice(0, 2) }
        ),
        privateKey: makeKey(
          'private',
          extractable,
          rsaAlgorithm(alg, parts),
          checkUsages(all.filter(u => privUsages.includes(u)), privUsages),
          { parts }
        ),
      };
    }

    throw fail('NotSupportedError', 'The algorithm does not support generateKey');
  }

  function sign(alg, key, data) {
    alg = normalize(alg);
    const d = useKey(key, alg.name, 'sign');
    data = bytes(data, 'sign');

    if (alg.name === 'HMAC') return call(() => lh.cryptoHmac(hashOf(key), d.raw, data));

    if (alg.name === 'ECDSA') {
      if (!alg.hash) throw new TypeError("EcdsaParams: 'hash' is required.");

      return call(() => lh.cryptoEcdsaSign(d.crv, alg.hash.name, d.priv, data));
    }

    if (alg.name === 'Ed25519') return call(() => lh.cryptoEdSign(d.priv, data));
    if (alg.name === 'RSASSA-PKCS1-v1_5') return call(() => lh.cryptoRsaSign('PKCS1', hashOf(key), d.parts, data));
    if (alg.name === 'RSA-PSS') return call(() => lh.cryptoRsaSign('PSS', hashOf(key), d.parts, data, +alg.saltLength));

    throw fail('NotSupportedError', 'The algorithm does not support sign');
  }

  function verify(alg, key, signature, data) {
    alg = normalize(alg);
    const d = useKey(key, alg.name, 'verify');
    signature = bytes(signature, 'verify');
    data = bytes(data, 'verify');

    if (alg.name === 'HMAC') {
      const mac = u8(call(() => lh.cryptoHmac(hashOf(key), d.raw, data)));

      let diff = mac.length ^ signature.length;
      for (let i = 0; i < mac.length; i++)
        diff |= mac[i] ^ (signature[i] | 0);

      return diff === 0;
    }

    if (alg.name === 'ECDSA') {
      if (!alg.hash) throw new TypeError("EcdsaParams: 'hash' is required.");

      return call(() => lh.cryptoEcdsaVerify(d.crv, alg.hash.name, d.pub, signature, data));
    }

    if (alg.name === 'Ed25519') return call(() => lh.cryptoEdVerify(d.pub, signature, data));

    const pub = d.parts.slice(0, 2);

    if (alg.name === 'RSASSA-PKCS1-v1_5') return call(() => lh.cryptoRsaVerify('PKCS1', hashOf(key), pub, signature, data));
    if (alg.name === 'RSA-PSS') return call(() => lh.cryptoRsaVerify('PSS', hashOf(key), pub, signature, data, +alg.saltLength));

    throw fail('NotSupportedError', 'The algorithm does not support verify');
  }

  function cipher(encrypt, alg, key, data, usage) {
    alg = normalize(alg);
    const d = useKey(key, alg.name, usage);
    data = bytes(data, encrypt ? 'encrypt' : 'decrypt');

    switch (alg.name) {
      case 'AES-GCM': {
        const tag = alg.tagLength === undefined ? 128 : +alg.tagLength;
        if (![32, 64, 96, 104, 112, 120, 128].includes(tag)) throw fail('OperationError', 'The tag length is invalid.');

        return call(() => lh.cryptoAes(
          'GCM',
          encrypt,
          d.raw,
          bytes(alg.iv, 'encrypt'),
          data,
          alg.additionalData === undefined ? undefined : bytes(alg.additionalData, 'encrypt'),
          tag
        ));
      }
      case 'AES-CBC': return call(() => lh.cryptoAes('CBC', encrypt, d.raw, bytes(alg.iv, 'encrypt'), data));
      case 'AES-CTR': return call(() => lh.cryptoAes('CTR', encrypt, d.raw, bytes(alg.counter, 'encrypt'), data, undefined, +alg.length));
      case 'RSA-OAEP': return call(() => lh.cryptoRsaOaep(
        encrypt,
        hashOf(key),
        encrypt ? d.parts.slice(0, 2) : d.parts,
        data,
        alg.label === undefined ? undefined : bytes(alg.label, 'encrypt')
      ));
    }

    throw fail('NotSupportedError', 'The algorithm does not support ' + (encrypt ? 'encrypt' : 'decrypt'));
  }

  function deriveBits(alg, key, length, usage) {
    alg = normalize(alg);
    const d = useKey(key, alg.name, usage || 'deriveBits');

    if (alg.name === 'ECDH' || alg.name === 'X25519') {
      const peer = alg.public;
      const ps = slotsOrNull(peer);
      if (!ps || ps.type !== 'public' || ps.algorithm.name !== alg.name) {
        throw fail('InvalidAccessError', 'The public key is not an ' + alg.name + ' public key.');
      }
      if (ps.data.crv !== d.crv) throw fail('InvalidAccessError', 'The keys are of different curves.');

      const secret = u8(call(() => lh.cryptoEcdh(d.crv, d.priv, ps.data.pub)));

      if (length === null || length === undefined) return secret.buffer;

      if (length > secret.length * 8) throw fail('OperationError', 'The length is too big.');

      const out = secret.slice(0, Math.ceil(length / 8));
      if (length % 8) out[out.length - 1] &= 0xff << (8 - length % 8);

      return out.buffer;
    }

    if (length === null || length === undefined || length % 8) throw fail('OperationError', 'The length must be a multiple of 8.');

    if (alg.name === 'PBKDF2') {
      if (!alg.hash) throw new TypeError("Pbkdf2Params: 'hash' is required.");
      if (!(alg.iterations > 0)) throw fail('OperationError', 'The iterations must be positive.');

      return call(() => lh.cryptoPbkdf2(alg.hash.name, d.raw, bytes(alg.salt, 'deriveBits'), +alg.iterations, length));
    }

    if (alg.name === 'HKDF') {
      if (!alg.hash) throw new TypeError("HkdfParams: 'hash' is required.");

      return call(() => lh.cryptoHkdf(alg.hash.name, d.raw, bytes(alg.salt, 'deriveBits'), bytes(alg.info, 'deriveBits'), length));
    }

    throw fail('NotSupportedError', 'The algorithm does not support deriveBits');
  }

  function derivedLength(type) {
    type = normalize(type);

    if (isAes(type.name)) {
      if (![128, 192, 256].includes(+type.length)) throw fail('OperationError', 'AES key length must be 128, 192 or 256 bits');

      return +type.length;
    }

    if (type.name === 'HMAC') {
      if (!type.hash) throw new TypeError("HmacImportParams: 'hash' is required.");

      return type.length !== undefined ? +type.length : (type.hash.name === 'SHA-384' || type.hash.name === 'SHA-512' ? 1024 : 512);
    }

    if (type.name === 'HKDF' || type.name === 'PBKDF2') return null;

    throw fail('NotSupportedError', 'The derived key type is not supported');
  }

  function serializeKey(format, key) {
    const data = exportKey(format, key);
    return format === 'jwk' ? new TextEncoder().encode(JSON.stringify(data)) : u8(data);
  }

  const run = fn => new Promise((resolve, reject) => {
    try {
      resolve(fn());
    } catch (e) {
      reject(e);
    }
  });

  class SubtleCrypto {
    constructor(t) {
      if (t !== token) throw new TypeError('Illegal constructor');
    }

    digest(alg, data) {
      return run(() => {
        alg = normalize(alg);
        if (!hashBits[alg.name]) throw fail('NotSupportedError', 'The algorithm is not a digest');

        return call(() => lh.cryptoDigest(alg.name, bytes(data, 'digest')));
      });
    }

    generateKey(alg, extractable, usages) {
      return run(() => generateKey(alg, extractable, usages));
    }

    importKey(format, keyData, alg, extractable, usages) {
      return run(() => importKey(format, keyData, alg, extractable, usages));
    }

    exportKey(format, key) {
      return run(() => exportKey(format, key));
    }

    sign(alg, key, data) {
      return run(() => sign(alg, key, data));
    }

    verify(alg, key, signature, data) {
      return run(() => verify(alg, key, signature, data));
    }

    encrypt(alg, key, data) {
      return run(() => cipher(true, alg, key, data, 'encrypt'));
    }

    decrypt(alg, key, data) {
      return run(() => cipher(false, alg, key, data, 'decrypt'));
    }

    deriveBits(alg, key, length) {
      return run(() => deriveBits(alg, key, length));
    }

    deriveKey(alg, key, derivedKeyType, extractable, usages) {
      return run(() => {
        const length = derivedLength(derivedKeyType);
        const bits = deriveBits(alg, key, length, 'deriveKey');

        return importKey('raw', bits, derivedKeyType, extractable, usages);
      });
    }

    wrapKey(format, key, wrappingKey, wrapAlg) {
      return run(() => {
        const alg = normalize(wrapAlg);
        const data = serializeKey(format, key);

        if (alg.name === 'AES-KW') {
          return call(() => lh.cryptoAes('KW', true, useKey(wrappingKey, 'AES-KW', 'wrapKey').raw, new Uint8Array(0), data));
        }

        return cipher(true, alg, wrappingKey, data, 'wrapKey');
      });
    }

    unwrapKey(format, wrappedKey, unwrappingKey, unwrapAlg, unwrappedKeyAlg, extractable, usages) {
      return run(() => {
        const alg = normalize(unwrapAlg);
        const wrapped = bytes(wrappedKey, 'unwrapKey');

        const data = u8(alg.name === 'AES-KW'
          ? call(() => lh.cryptoAes('KW', false, useKey(unwrappingKey, 'AES-KW', 'unwrapKey').raw, new Uint8Array(0), wrapped))
          : cipher(false, alg, unwrappingKey, wrapped, 'unwrapKey'));

        const keyData = format === 'jwk' ? parseJson(lh.utf8Decode(data, false, false)) : data;

        return importKey(format, keyData, unwrappedKeyAlg, extractable, usages);
      });
    }
  }

  Object.defineProperty(SubtleCrypto.prototype, Symbol.toStringTag, { value: 'SubtleCrypto' });

  const integerArrays = new Set([
    'Int8Array', 'Uint8Array', 'Uint8ClampedArray',
    'Int16Array', 'Uint16Array',
    'Int32Array', 'Uint32Array',
    'BigInt64Array', 'BigUint64Array'
  ]);

  // the kind of a typed array, another window's too; undefined for anything else
  const viewName = Function.prototype.call.bind(
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get
  );

  const subtles = new WeakMap();

  function subtleOf(c) {
    const s = subtles.get(c);
    if (!s) throw new TypeError('Illegal invocation');

    return s;
  }

  class Crypto {
    constructor(t) {
      if (t !== token) throw new TypeError('Illegal constructor');
      subtles.set(this, new SubtleCrypto(token));
    }

    get subtle() { return subtleOf(this); }

    getRandomValues(array) {
      subtleOf(this);

      if (!integerArrays.has(viewName(array))) {
        throw fail(
          'TypeMismatchError',
          "Failed to execute 'getRandomValues' on 'Crypto': The provided ArrayBufferView is of type '" +
            (array && array.constructor ? String(array.constructor.name).replace(/Array$/, '') : typeof array) +
            "', which is not an integer array type."
        );
      }

      if (array.byteLength > 65536) {
        throw fail(
          'QuotaExceededError',
          "Failed to execute 'getRandomValues' on 'Crypto': The ArrayBufferView's byte length (" + array.byteLength +
            ') exceeds the number of bytes of entropy available via this API (65536).'
        );
      }

      new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(u8(lh.cryptoRandom(array.byteLength)));

      return array;
    }

    randomUUID() {
      subtleOf(this);

      const b = u8(lh.cryptoRandom(16));

      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;

      const h = [...b].map(x => (x + 256).toString(16).slice(1)).join('');

      return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
    }
  }

  Object.defineProperty(Crypto.prototype, Symbol.toStringTag, { value: 'Crypto' });

  global.crypto = new Crypto(token);
  Object.assign(global, { Crypto, SubtleCrypto, CryptoKey });
})(globalThis);
