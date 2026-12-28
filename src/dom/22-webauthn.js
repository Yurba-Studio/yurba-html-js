// Web Authentication: PublicKeyCredential and navigator.credentials.create/get({publicKey}), in Chrome's shape.
// The page's options are converted and checked here as Chrome's renderer does (its TypeErrors and NotSupportedErrors),
// then go to the host as JSON with binary members in base64url (lh.webauthn); the browser checks the origin and RP ID,
// builds the client data and asks the system (YurbaBrowser webauthn_win.cpp: the Windows WebAuthn API). The answer
// comes back through the 'webauthn' hook. Runs while the V8 snapshot is built: natives only inside functions.
(function (global) {
  'use strict';
  const lh = global.__yh;

  // webauthn_call in js_codes.h
  const WEBAUTHN_CALL = { request: 0, cancel: 1, pick: 2 };

  if (global.__yhWorker || !global.document || typeof global.Credential !== 'function') return;

  const defProp = Object.defineProperty;
  const create = Object.create;
  const S = lh.privateSymbol('webauthn');
  const P = Promise;
  const jsonParse = JSON.parse;
  const jsonStringify = JSON.stringify;
  const DOMEx = global.DOMException;
  const abLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get;
  const encoder = new global.TextEncoder();

  // with new: "Failed to construct 'X': Illegal constructor"; called as a function: just "Illegal constructor"
  const illegalCtor = (name, isNew) => new TypeError(isNew ? `Failed to construct '${name}': Illegal constructor` : 'Illegal constructor');
  const illegalCall = () => new TypeError('Illegal invocation');
  const domError = (message, name) => new DOMEx(message, name);
  const notAllowed = () => domError(
    'The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.',
    'NotAllowedError'
  );
  const notSupported = (message) => domError(message, 'NotSupportedError');

  const stateOf = (o, kind) => {
    const s = o !== null && (typeof o === 'object' || typeof o === 'function') ? o[S] : undefined;
    if (!s || s.kind !== kind) throw illegalCall();
    return s;
  };

  // base64url

  const b64url = (bytes) => lh.b64.encode(bytes, true);

  // unpadded base64url, or padded with '=' to a whole quantum (WebAuthn's JSON forms allow both); null if invalid
  const unb64url = (s) => (s.length % 4 && s.includes('=') ? null : lh.b64.decode(s, true));

  const bufferOf = (bytes) => {
    const b = new ArrayBuffer(bytes.length);
    new Uint8Array(b).set(bytes);
    return b;
  };

  const bufferFromB64 = (s) => bufferOf(unb64url(s) || new Uint8Array(0));

  // WebIDL conversion with Chrome's messages: a failure is a Conv until the method's prefix goes in front

  class Conv {
    constructor(msg) {
      this.msg = msg;
    }
  }

  function member(o, key, dict, conv, required) {
    const v = o === undefined || o === null ? undefined : o[key];

    if (v === undefined) {
      if (required) throw new Conv(`Failed to read the '${key}' property from '${dict}': Required member is undefined.`);
      return undefined;
    }

    try {
      return conv(v);
    } catch (e) {
      if (e instanceof Conv) e.msg = `Failed to read the '${key}' property from '${dict}': ` + e.msg;
      throw e;
    }
  }

  const dictionary = (name) => (v) => {
    if (v !== null && typeof v !== 'object' && typeof v !== 'function') throw new Conv(`The provided value is not of type '${name}'.`);

    return v;
  };

  const toStr = (v) => String(v);
  const toBool = (v) => !!v;

  const toLong = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n | 0 : 0;
  };

  const toULong = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n >>> 0 : 0;
  };

  // BufferSource as base64url; the bytes are copied at the call, as Chrome's bindings do
  function bufferSource(v) {
    let bytes = null;

    if (ArrayBuffer.isView(v)) bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    else {
      try {
        abLength.call(v);
        bytes = new Uint8Array(v);
      } catch (e) {
        bytes = null;
      }
    }

    if (!bytes) throw new Conv("The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.");

    return b64url(bytes);
  }

  function sequence(conv) {
    return (v) => {
      if (v === null || (typeof v !== 'object' && typeof v !== 'function') || typeof v[Symbol.iterator] !== 'function') {
        throw new Conv('The provided value cannot be converted to a sequence.');
      }

      const out = [];
      for (const item of v)
        out.push(conv(item));

      return out;
    };
  }

  // dictionaries: members read in lexicographic order, inherited ones first (as the generated bindings do)
  function descriptor(v) {
    dictionary('PublicKeyCredentialDescriptor')(v);

    const id = member(v, 'id', 'PublicKeyCredentialDescriptor', bufferSource, true);
    const transports = member(v, 'transports', 'PublicKeyCredentialDescriptor', sequence(toStr), false);
    const type = member(v, 'type', 'PublicKeyCredentialDescriptor', toStr, true);

    return { id, transports, type };
  }

  function prfValues(v, dict) {
    dictionary(dict)(v);

    const first = member(v, 'first', dict, bufferSource, true);
    const second = member(v, 'second', dict, bufferSource, false);

    return second === undefined ? { first } : { first, second };
  }

  function record(conv, name) {
    return (v) => {
      dictionary(name)(v);

      const out = {};

      for (const k of Reflect.ownKeys(v)) {
        if (typeof k !== 'string') continue;

        const d = Reflect.getOwnPropertyDescriptor(v, k);
        if (!d || !d.enumerable) continue;

        out[k] = conv(v[k]);
      }

      return out;
    };
  }

  function extensionInputs(v) {
    const D = 'AuthenticationExtensionsClientInputs';
    dictionary(D)(v);
    const x = {};

    const put = (k, conv) => {
      const r = member(v, k, D, conv, false);
      if (r !== undefined) x[k] = r;
    };

    put('appid', toStr);
    put('appidExclude', toStr);
    put('credBlob', bufferSource);
    put('credProps', toBool);
    put('credentialProtectionPolicy', toStr);
    put('enforceCredentialProtectionPolicy', toBool);
    put('getCredBlob', toBool);
    put('hmacCreateSecret', toBool);

    put('largeBlob', (lb) => {
      const L = 'AuthenticationExtensionsLargeBlobInputs';
      dictionary(L)(lb);

      const o = {};
      const read = member(lb, 'read', L, toBool, false);
      const support = member(lb, 'support', L, toStr, false);
      const write = member(lb, 'write', L, bufferSource, false);

      if (read !== undefined) o.read = read;
      if (support !== undefined) o.support = support;
      if (write !== undefined) o.write = write;

      return o;
    });

    put('minPinLength', toBool);

    put('prf', (p) => {
      const R = 'AuthenticationExtensionsPRFInputs';
      dictionary(R)(p);

      const o = {};
      const ev = member(p, 'eval', R, (e) => prfValues(e, 'AuthenticationExtensionsPRFValues'), false);
      const by = member(
        p,
        'evalByCredential',
        R,
        record((e) => prfValues(e, 'AuthenticationExtensionsPRFValues'), 'record<DOMString, AuthenticationExtensionsPRFValues>'),
        false
      );

      if (ev !== undefined) o.eval = ev;
      if (by !== undefined) o.evalByCredential = by;

      return o;
    });

    return x;
  }

  function creationOptions(v) {
    const D = 'PublicKeyCredentialCreationOptions';
    dictionary(D)(v);

    const o = {};
    o.attestation = member(v, 'attestation', D, toStr, false);
    if (o.attestation === undefined) o.attestation = 'none';

    o.attestationFormats = member(v, 'attestationFormats', D, sequence(toStr), false) || [];

    o.authenticatorSelection = member(v, 'authenticatorSelection', D, (s) => {
      const A = 'AuthenticatorSelectionCriteria';
      dictionary(A)(s);

      const r = {};
      const at = member(s, 'authenticatorAttachment', A, toStr, false);
      if (at !== undefined) r.authenticatorAttachment = at;

      r.requireResidentKey = member(s, 'requireResidentKey', A, toBool, false) || false;

      const rk = member(s, 'residentKey', A, toStr, false);
      if (rk !== undefined) r.residentKey = rk;

      r.userVerification = member(s, 'userVerification', A, toStr, false);
      if (r.userVerification === undefined) r.userVerification = 'preferred';

      return r;
    }, false);

    o.challenge = member(v, 'challenge', D, bufferSource, true);
    o.excludeCredentials = member(v, 'excludeCredentials', D, sequence(descriptor), false) || [];

    const ext = member(v, 'extensions', D, extensionInputs, false);
    if (ext !== undefined) o.extensions = ext;

    o.hints = member(v, 'hints', D, sequence(toStr), false) || [];

    o.pubKeyCredParams = member(v, 'pubKeyCredParams', D, sequence((p) => {
      const C = 'PublicKeyCredentialParameters';
      dictionary(C)(p);

      const alg = member(p, 'alg', C, toLong, true);
      const type = member(p, 'type', C, toStr, true);

      return { alg, type };
    }), true);

    o.rp = member(v, 'rp', D, (rp) => {
      const R = 'PublicKeyCredentialRpEntity';
      dictionary(R)(rp);

      const name = member(rp, 'name', R, toStr, true);
      const id = member(rp, 'id', R, toStr, false);

      return id === undefined ? { name } : { name, id };
    }, true);

    const timeout = member(v, 'timeout', D, toULong, false);
    if (timeout !== undefined) o.timeout = timeout;

    o.user = member(v, 'user', D, (u) => {
      const U = 'PublicKeyCredentialUserEntity';
      dictionary(U)(u);

      const name = member(u, 'name', U, toStr, true);
      const displayName = member(u, 'displayName', U, toStr, true);
      const id = member(u, 'id', U, bufferSource, true);

      return { name, displayName, id };
    }, true);

    return o;
  }

  function requestOptions(v) {
    const D = 'PublicKeyCredentialRequestOptions';
    dictionary(D)(v);

    const o = {};
    o.allowCredentials = member(v, 'allowCredentials', D, sequence(descriptor), false) || [];
    o.challenge = member(v, 'challenge', D, bufferSource, true);

    const ext = member(v, 'extensions', D, extensionInputs, false);
    if (ext !== undefined) o.extensions = ext;

    o.hints = member(v, 'hints', D, sequence(toStr), false) || [];

    const rpId = member(v, 'rpId', D, toStr, false);
    if (rpId !== undefined) o.rpId = rpId;

    const timeout = member(v, 'timeout', D, toULong, false);
    if (timeout !== undefined) o.timeout = timeout;

    o.userVerification = member(v, 'userVerification', D, toStr, false);
    if (o.userVerification === undefined) o.userVerification = 'preferred';

    return o;
  }

  const toSignal = (v) => {
    if (!lh.isBrand(v, global.AbortSignal.prototype, 'AbortSignal')) throw new Conv("Failed to convert value to 'AbortSignal'.");

    return v;
  };

  // CredentialCreationOptions / CredentialRequestOptions: the members this needs, in their order
  function outerOptions(options, dict, inner) {
    if (options !== undefined && options !== null && typeof options !== 'object' && typeof options !== 'function') {
      throw new Conv(`The provided value is not of type '${dict}'.`);
    }

    const mediation = member(options, 'mediation', dict, toStr, false) || 'optional';
    if (
      mediation !== 'silent' &&
      mediation !== 'optional' &&
      mediation !== 'conditional' &&
      mediation !== 'required' &&
      mediation !== 'immediate'
    ) {
      throw new Conv(
        `Failed to read the 'mediation' property from '${dict}': The provided value '${mediation}' is not a valid enum value of type CredentialMediationRequirement.`
      );
    }

    const publicKey = member(options, 'publicKey', dict, inner, false);
    const signal = member(options, 'signal', dict, toSignal, false);

    return { mediation, publicKey, signal };
  }

  // requests

  let nextId = 1;

  // the request in flight (one at a time, as Chrome's authenticator has it) and a conditional one waiting for the user
  let modal = null;
  let conditional = null;

  const requests = new Map();
  let focusWatch = null;

  const abortReason = (signal) => signal.reason;

  function isPasskeyField(el) {
    if (!el || typeof el.getAttribute !== 'function') return false;

    const tag = String(el.localName || '');
    if (tag !== 'input' && tag !== 'textarea') return false;

    const ac = el.getAttribute('autocomplete');
    return !!ac && /(^|\s)webauthn(\s|$)/i.test(ac);
  }

  // while a conditional request waits, focusing (or clicking) a field marked autocomplete="... webauthn" offers the
  // passkeys there, as Chrome's autofill does
  function watchFocus(on) {
    if (on && !focusWatch) {
      focusWatch = (ev) => {
        const r = conditional;
        if (!r || !ev.isTrusted) return;

        const el = ev.target;
        if (isPasskeyField(el)) lh.webauthn(WEBAUTHN_CALL.pick, r.id, el);
      };

      lh.listen(global, 'focusin', focusWatch, true);
      lh.listen(global, 'click', focusWatch, true);
    } else if (!on && focusWatch) {
      lh.unlisten(global, 'focusin', focusWatch, true);
      lh.unlisten(global, 'click', focusWatch, true);
      focusWatch = null;
    }
  }

  function settle(r) {
    requests.delete(r.id);

    if (modal === r) modal = null;

    if (conditional === r) {
      conditional = null;
      watchFocus(false);
    }

    if (r.signal && r.onAbort) lh.unlisten(r.signal, 'abort', r.onAbort);
  }

  const pendingError = () => domError('A request is already pending.', 'OperationError');

  // op: 'create' | 'get' | 'signal' | 'available'; resolves with the browser's answer object
  function send(op, options, mediation, signal) {
    const isConditional = op === 'get' && mediation === 'conditional';

    // One request at a time, as in Chrome: a page aborts its conditional get() before it starts a modal one. A
    // conditional create() never makes a passkey here and stays pending (holding the slot) until its signal aborts it.
    if (op === 'signal' && modal) return P.reject(pendingError());
    if ((op === 'create' || op === 'get') && (modal || conditional)) return P.reject(pendingError());

    return new P((resolve, reject) => {
      const r = { id: nextId++, op, resolve, reject, signal };
      const json = jsonStringify({ op, options, mediation, activation: !!(lh.userActivation && lh.userActivation()) });

      if (!lh.webauthn(WEBAUTHN_CALL.request, r.id, json)) {
        reject(op === 'available' ? null : notAllowed());
        return;
      }

      requests.set(r.id, r);
      if (op === 'create' || op === 'get') {
        if (isConditional) {
          conditional = r;
          watchFocus(true);
        } else modal = r;
      }

      if (signal) {
        r.onAbort = () => {
          if (!requests.has(r.id)) return;

          settle(r);
          lh.webauthn(WEBAUTHN_CALL.cancel, r.id);
          reject(abortReason(signal));
        };

        lh.listen(signal, 'abort', r.onAbort);
      }
    });
  }

  lh.webauthnEvent = (id, json) => {
    const r = requests.get(id);
    if (!r) return;

    settle(r);

    let a;
    try {
      a = jsonParse(json);
    } catch (e) {
      r.reject(notAllowed());
      return;
    }

    if (a && a.error) {
      r.reject(domError(String(a.message || ''), String(a.error)));
      return;
    }

    r.resolve(a);
  };

  const available = () => send('available').then((a) => a, () => null);

  // the credential objects

  function AuthenticatorResponse() {
    throw illegalCtor('AuthenticatorResponse', new.target !== undefined);
  }

  class AuthenticatorResponseProto {
    get clientDataJSON() {
      const s = this !== null && (typeof this === 'object') ? this[S] : undefined;
      if (!s || (s.kind !== 'attestation' && s.kind !== 'assertion')) throw illegalCall();

      return s.clientDataJSON;
    }
  }

  function AuthenticatorAttestationResponse() {
    throw illegalCtor('AuthenticatorAttestationResponse', new.target !== undefined);
  }

  class AttestationProto {
    get attestationObject() { return stateOf(this, 'attestation').attestationObject; }

    getAuthenticatorData() {
      return stateOf(this, 'attestation').authenticatorData;
    }

    getPublicKey() {
      return stateOf(this, 'attestation').publicKey;
    }

    getPublicKeyAlgorithm() {
      return stateOf(this, 'attestation').alg;
    }

    getTransports() {
      return stateOf(this, 'attestation').transports.slice();
    }
  }

  function AuthenticatorAssertionResponse() {
    throw illegalCtor('AuthenticatorAssertionResponse', new.target !== undefined);
  }

  class AssertionProto {
    get authenticatorData() { return stateOf(this, 'assertion').authenticatorData; }
    get signature() { return stateOf(this, 'assertion').signature; }
    get userHandle() { return stateOf(this, 'assertion').userHandle; }
  }

  // the client extension results as the page gets them: binary values as ArrayBuffers, members in order
  function extensionOutputs(x, json) {
    const bin = json ? (s) => s : bufferFromB64;
    const o = {};
    if (!x) return o;

    if (x.appid !== undefined) o.appid = !!x.appid;
    if (x.appidExclude !== undefined) o.appidExclude = !!x.appidExclude;
    if (x.credBlob !== undefined) o.credBlob = !!x.credBlob;
    if (x.credProps !== undefined) o.credProps = { rk: !!x.credProps.rk };
    if (x.getCredBlob !== undefined) o.getCredBlob = bin(x.getCredBlob);
    if (x.hmacCreateSecret !== undefined) o.hmacCreateSecret = !!x.hmacCreateSecret;

    if (x.largeBlob !== undefined) {
      const lb = {};
      if (x.largeBlob.blob !== undefined) lb.blob = bin(x.largeBlob.blob);
      if (x.largeBlob.supported !== undefined) lb.supported = !!x.largeBlob.supported;
      if (x.largeBlob.written !== undefined) lb.written = !!x.largeBlob.written;

      o.largeBlob = lb;
    }

    if (x.prf !== undefined) {
      const p = {};
      if (x.prf.enabled !== undefined) p.enabled = !!x.prf.enabled;

      if (x.prf.results !== undefined) {
        p.results = { first: bin(x.prf.results.first) };
        if (x.prf.results.second !== undefined) p.results.second = bin(x.prf.results.second);
      }

      o.prf = p;
    }

    return o;
  }

  function PublicKeyCredential() {
    throw illegalCtor('PublicKeyCredential', new.target !== undefined);
  }

  class CredentialProto {
    get rawId() { return stateOf(this, 'credential').rawId; }
    get response() { return stateOf(this, 'credential').response; }
    get authenticatorAttachment() { return stateOf(this, 'credential').attachment; }

    getClientExtensionResults() {
      return extensionOutputs(stateOf(this, 'credential').ext, false);
    }

    toJSON() {
      const s = stateOf(this, 'credential');
      const a = s.answer;
      const out = {};

      if (s.attachment !== null) out.authenticatorAttachment = s.attachment;
      out.clientExtensionResults = extensionOutputs(s.ext, true);
      out.id = a.id;
      out.rawId = a.id;

      const cd = b64url(encoder.encode(a.clientDataJSON));
      if (s.create) {
        const r = { attestationObject: a.attestationObject, authenticatorData: a.authenticatorData, clientDataJSON: cd };
        if (a.publicKey !== null) r.publicKey = a.publicKey;
        r.publicKeyAlgorithm = a.publicKeyAlgorithm;
        r.transports = a.transports.slice();
        out.response = r;
      } else {
        const r = { authenticatorData: a.authenticatorData, clientDataJSON: cd, signature: a.signature };
        if (a.userHandle !== null) r.userHandle = a.userHandle;
        out.response = r;
      }

      out.type = 'public-key';
      return out;
    }
  }

  // prototypes in Chrome's chain: PublicKeyCredential -> Credential, the two responses -> AuthenticatorResponse
  function makeInterface(C, protoSource, parent) {
    const proto = create(parent ? parent.prototype : Object.prototype);

    for (const k of Object.getOwnPropertyNames(protoSource.prototype)) {
      if (k === 'constructor') continue;
      defProp(proto, k, Object.getOwnPropertyDescriptor(protoSource.prototype, k));
    }

    defProp(proto, 'constructor', { value: C, writable: true, enumerable: false, configurable: true });
    defProp(proto, Symbol.toStringTag, { value: C.name, configurable: true });
    defProp(C, 'prototype', { value: proto, writable: false, enumerable: false, configurable: false });
    defProp(C, 'length', { value: 0, configurable: true });

    if (parent) Object.setPrototypeOf(C, parent);

    return C;
  }

  makeInterface(AuthenticatorResponse, AuthenticatorResponseProto, null);
  makeInterface(AuthenticatorAttestationResponse, AttestationProto, AuthenticatorResponse);
  makeInterface(AuthenticatorAssertionResponse, AssertionProto, AuthenticatorResponse);
  makeInterface(PublicKeyCredential, CredentialProto, global.Credential);

  function credentialFrom(a, isCreate) {
    const cred = create(PublicKeyCredential.prototype);
    if (lh.credentialInit) lh.credentialInit(cred, a.id, 'public-key');

    const clientDataJSON = bufferOf(encoder.encode(a.clientDataJSON));
    let response;

    if (isCreate) {
      response = create(AuthenticatorAttestationResponse.prototype);
      response[S] = ({
        kind: 'attestation',
        clientDataJSON,
        attestationObject: bufferFromB64(a.attestationObject),
        authenticatorData: bufferFromB64(a.authenticatorData),
        publicKey: a.publicKey === null ? null : bufferFromB64(a.publicKey),
        alg: a.publicKeyAlgorithm,
        transports: a.transports.slice()
      });
    } else {
      response = create(AuthenticatorAssertionResponse.prototype);
      response[S] = ({
        kind: 'assertion',
        clientDataJSON,
        authenticatorData: bufferFromB64(a.authenticatorData),
        signature: bufferFromB64(a.signature),
        userHandle: a.userHandle === null ? null : bufferFromB64(a.userHandle)
      });
    }

    cred[S] = {
      kind: 'credential',
      rawId: bufferFromB64(a.id),
      response,
      attachment: a.attachment,
      ext: a.extensions,
      create: isCreate,
      answer: a
    };

    return cred;
  }

  // create() and get()

  const ROPrefix = (what) => `Failed to execute '${what}' on 'CredentialsContainer': `;

  function reject(e, what) {
    return P.reject(e instanceof Conv ? lh.bindingError(TypeError, ROPrefix(what), e.msg) : e);
  }

  lh.webauthnCreate = (options) => {
    let o;

    try {
      o = outerOptions(options, 'CredentialCreationOptions', creationOptions);
    } catch (e) {
      return reject(e, 'create');
    }

    if (o.signal && o.signal.aborted) return P.reject(abortReason(o.signal));

    const pk = o.publicKey;
    if (options.password !== undefined || options.federated !== undefined) {
      return P.reject(
        notSupported("Only exactly one of 'password', 'federated', and 'publicKey' credential types are currently supported.")
      );
    }

    // what Chrome's renderer refuses before asking the browser
    if ((unb64url(pk.user.id) || []).length > 64) return P.reject(new TypeError('User handle exceeds 64 bytes.'));

    const x = pk.extensions || {};
    if (x.appid !== undefined) {
      return P.reject(notSupported(
        "The 'appid' extension is only valid when requesting an assertion for a pre-existing credential that was registered using the legacy FIDO U2F API."
      ));
    }
    if (x.largeBlob && x.largeBlob.read !== undefined) {
      return P.reject(notSupported("The 'largeBlob' extension's 'read' parameter is only valid when requesting an assertion"));
    }
    if (x.largeBlob && x.largeBlob.write !== undefined) {
      return P.reject(notSupported("The 'largeBlob' extension's 'write' parameter is only valid when requesting an assertion"));
    }

    // Chrome passes getCredBlob on create() on and nothing comes of it
    delete x.getCredBlob;

    if (x.prf && x.prf.evalByCredential !== undefined) {
      return P.reject(notSupported("The 'evalByCredential' field cannot be set when creating a credential."));
    }

    const given = pk.pubKeyCredParams;
    const params = [];
    for (const p of given)
      if (p.type === 'public-key') params.push({ type: 'public-key', alg: p.alg });

    if (given.length && !params.length) return P.reject(notSupported('Required parameters missing in `options.publicKey`.'));

    // none given: ES256 and RS256, as Chrome
    pk.pubKeyCredParams = params.length ? params : [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }];

    return send('create', pk, o.mediation, o.signal).then((a) => credentialFrom(a, true));
  };

  lh.webauthnGet = (options) => {
    let o;

    try {
      o = outerOptions(options, 'CredentialRequestOptions', requestOptions);
    } catch (e) {
      return reject(e, 'get');
    }

    if (o.signal && o.signal.aborted) return P.reject(abortReason(o.signal));

    const pk = o.publicKey;

    // password or federated next to publicKey: Chrome asks for the passkey and leaves the rest
    const x = pk.extensions || {};
    if (x.credProps !== undefined) return P.reject(notSupported("The 'credProps' extension is only valid when creating a credential"));

    // passed on by Chrome and ignored by the authenticator
    delete x.appidExclude;
    delete x.credBlob;

    // largeBlob read with write, or write without exactly one credential: the browser refuses them after the origin checks
    if (x.largeBlob && x.largeBlob.support !== undefined) {
      return P.reject(notSupported("The 'largeBlob' extension's 'support' parameter is only valid when creating a credential"));
    }

    if (x.prf && x.prf.evalByCredential !== undefined) {
      const keys = Object.keys(x.prf.evalByCredential);
      if (keys.length && !pk.allowCredentials.length) {
        return P.reject(notSupported("'prf' extension has 'evalByCredential' with an empty allow list"));
      }

      for (const k of keys) {
        const id = unb64url(k);
        if (!id) return P.reject(domError("'prf' extension contains invalid base64url data in 'evalByCredential'", 'SyntaxError'));

        const canonical = b64url(id);
        if (!pk.allowCredentials.some((c) => c.id === canonical)) {
          return P.reject(
            domError("'prf' extension contains 'evalByCredential' key that doesn't match any in allowedCredentials", 'SyntaxError')
          );
        }

        if (canonical !== k) {
          x.prf.evalByCredential[canonical] = x.prf.evalByCredential[k];
          delete x.prf.evalByCredential[k];
        }
      }
    }

    return send('get', pk, o.mediation, o.signal).then((a) => credentialFrom(a, false));
  };

  // statics

  // the capabilities Chrome 158 reports on Windows; the platform ones come from the system
  const STATIC_CAPS = {
    conditionalCreate: true,
    conditionalGet: true,
    'extension:appid': true,
    'extension:appidExclude': true,
    'extension:cmtgKey': false,
    'extension:credBlob': true,
    'extension:credProps': true,
    'extension:credentialProtectionPolicy': true,
    'extension:crossDeviceFallbackUrl': false,
    'extension:enforceCredentialProtectionPolicy': true,
    'extension:getCredBlob': true,
    'extension:hmacCreateSecret': true,
    'extension:largeBlob': true,
    'extension:minPinLength': true,
    'extension:payment': true,
    'extension:prf': true,
    hybridTransport: true,
    immediateGet: true,
    passkeyPlatformAuthenticator: true,
    relatedOrigins: true,
    signalAllAcceptedCredentials: true,
    signalCurrentUserDetails: true,
    signalUnknownCredential: true,
    userVerifyingPlatformAuthenticator: false
  };

  const PJSON = (what) => `Failed to execute '${what}' on 'PublicKeyCredential': `;

  // the parse*FromJSON results are the options dictionaries as Chrome hands them back: known members only, in
  // lexicographic order (inherited first), with the IDL defaults filled in
  let parseWhat = '';

  function fromB64(s, what) {
    const b = unb64url(String(s));
    if (!b) throw domError(PJSON(parseWhat) + `'${what}' contains invalid base64url data`, 'EncodingError');

    return bufferOf(b);
  }

  function descriptorsFromJSON(list, what) {
    const out = [];

    for (const d of list) {
      const c = { id: fromB64(d.id, what) };
      if (d.transports !== undefined) c.transports = d.transports;
      c.type = d.type;
      out.push(c);
    }

    return out;
  }

  function extensionsFromJSON(x) {
    const o = {};

    const copy = (k) => {
      if (x[k] !== undefined) o[k] = x[k];
    };

    copy('appid');
    copy('appidExclude');

    if (x.credBlob !== undefined) o.credBlob = fromB64(x.credBlob, 'extensions.credBlob');
    o.credProps = x.credProps !== undefined ? !!x.credProps : false;
    copy('credentialProtectionPolicy');
    o.enforceCredentialProtectionPolicy = x.enforceCredentialProtectionPolicy !== undefined ? !!x.enforceCredentialProtectionPolicy : false;
    copy('getCredBlob');
    copy('hmacCreateSecret');

    if (x.largeBlob !== undefined) {
      const lb = {};
      if (x.largeBlob.read !== undefined) lb.read = !!x.largeBlob.read;
      if (x.largeBlob.support !== undefined) lb.support = String(x.largeBlob.support);
      if (x.largeBlob.write !== undefined) lb.write = fromB64(x.largeBlob.write, 'extensions.largeBlob.write');

      o.largeBlob = lb;
    }

    copy('minPinLength');

    if (x.prf !== undefined) {
      const p = {};

      const vals = (v, w) => {
        const r = { first: fromB64(v.first, w + '.first') };
        if (v.second !== undefined) r.second = fromB64(v.second, w + '.second');
        return r;
      };

      if (x.prf.eval !== undefined) p.eval = vals(x.prf.eval, 'extensions.prf.eval');

      if (x.prf.evalByCredential !== undefined) {
        p.evalByCredential = {};
        for (const k of Object.keys(x.prf.evalByCredential))
          p.evalByCredential[k] = vals(x.prf.evalByCredential[k], 'extensions.prf.evalByCredential');
      }

      o.prf = p;
    }

    return o;
  }

  function selectionFromJSON(a) {
    const o = {};
    if (a.authenticatorAttachment !== undefined) o.authenticatorAttachment = String(a.authenticatorAttachment);
    o.requireResidentKey = a.requireResidentKey !== undefined ? !!a.requireResidentKey : false;
    if (a.residentKey !== undefined) o.residentKey = String(a.residentKey);
    if (a.userVerification !== undefined) o.userVerification = String(a.userVerification);

    return o;
  }

  function jsonDescriptor(v) {
    const D = 'PublicKeyCredentialDescriptorJSON';
    dictionary(D)(v);

    const id = member(v, 'id', D, toStr, true);
    const transports = member(v, 'transports', D, sequence(toStr), false);
    const type = member(v, 'type', D, toStr, true);

    return transports === undefined ? { id, type } : { id, transports, type };
  }

  // JSON-form extension inputs: the binary ones are base64url strings
  function jsonExtensions(v) {
    dictionary('AuthenticationExtensionsClientInputsJSON')(v);

    const o = {};
    for (const k of Object.keys(v))
      o[k] = v[k];

    return o;
  }

  class PublicKeyCredentialStatics {
    static getClientCapabilities() {
      return available().then((a) => {
        const caps = Object.assign({}, STATIC_CAPS);

        if (a) {
          caps.conditionalGet = !!a.conditional;
          caps.hybridTransport = !!a.hybrid;
          caps.passkeyPlatformAuthenticator = !!(a.uvpaa || a.hybrid);
          caps.userVerifyingPlatformAuthenticator = !!a.uvpaa;
        }

        return caps;
      });
    }

    static isConditionalMediationAvailable() {
      return available().then((a) => !!(a && a.conditional));
    }

    static isUserVerifyingPlatformAuthenticatorAvailable() {
      return available().then((a) => !!(a && a.uvpaa));
    }

    static parseCreationOptionsFromJSON(options) {
      const what = 'parseCreationOptionsFromJSON';
      if (arguments.length < 1) throw new TypeError(PJSON(what) + '1 argument required, but only 0 present.');

      const D = 'PublicKeyCredentialCreationOptionsJSON';
      let j;

      try {
        dictionary(D)(options);
        j = {};

        j.attestation = member(options, 'attestation', D, toStr, false);
        j.attestationFormats = member(options, 'attestationFormats', D, sequence(toStr), false);
        j.authenticatorSelection = member(options, 'authenticatorSelection', D, dictionary('AuthenticatorSelectionCriteria'), false);
        j.challenge = member(options, 'challenge', D, toStr, true);
        j.excludeCredentials = member(options, 'excludeCredentials', D, sequence(jsonDescriptor), false);
        j.extensions = member(options, 'extensions', D, jsonExtensions, false);
        j.hints = member(options, 'hints', D, sequence(toStr), false);

        j.pubKeyCredParams = member(options, 'pubKeyCredParams', D, sequence((p) => {
          const C = 'PublicKeyCredentialParameters';
          dictionary(C)(p);

          return { alg: member(p, 'alg', C, toLong, true), type: member(p, 'type', C, toStr, true) };
        }), true);

        j.rp = member(options, 'rp', D, (rp) => {
          const R = 'PublicKeyCredentialRpEntity';
          dictionary(R)(rp);

          const name = member(rp, 'name', R, toStr, true);
          const id = member(rp, 'id', R, toStr, false);

          return id === undefined ? { name } : { name, id };
        }, true);

        j.timeout = member(options, 'timeout', D, toULong, false);

        j.user = member(options, 'user', D, (u) => {
          const U = 'PublicKeyCredentialUserEntityJSON';
          dictionary(U)(u);

          return {
            name: member(u, 'name', U, toStr, true),
            displayName: member(u, 'displayName', U, toStr, true),
            id: member(u, 'id', U, toStr, true)
          };
        }, true);
      } catch (e) {
        throw e instanceof Conv ? lh.bindingError(TypeError, PJSON(what), e.msg) : e;
      }

      parseWhat = what;

      const out = {};
      out.attestation = j.attestation !== undefined ? j.attestation : 'none';
      if (j.authenticatorSelection !== undefined) out.authenticatorSelection = selectionFromJSON(j.authenticatorSelection);
      out.challenge = fromB64(j.challenge, 'challenge');
      out.excludeCredentials = j.excludeCredentials !== undefined ? descriptorsFromJSON(j.excludeCredentials, 'excludeCredentials') : [];
      if (j.extensions !== undefined) out.extensions = extensionsFromJSON(j.extensions);
      out.hints = j.hints !== undefined ? j.hints : [];
      out.pubKeyCredParams = j.pubKeyCredParams;
      out.rp = j.rp;
      if (j.timeout !== undefined) out.timeout = j.timeout;
      out.user = { name: j.user.name, displayName: j.user.displayName, id: fromB64(j.user.id, 'user.id') };

      return out;
    }

    static parseRequestOptionsFromJSON(options) {
      const what = 'parseRequestOptionsFromJSON';
      if (arguments.length < 1) throw new TypeError(PJSON(what) + '1 argument required, but only 0 present.');

      const D = 'PublicKeyCredentialRequestOptionsJSON';
      let j;
      try {
        dictionary(D)(options);
        j = {};
        j.allowCredentials = member(options, 'allowCredentials', D, sequence(jsonDescriptor), false);
        j.challenge = member(options, 'challenge', D, toStr, true);
        j.extensions = member(options, 'extensions', D, jsonExtensions, false);
        j.hints = member(options, 'hints', D, sequence(toStr), false);
        j.rpId = member(options, 'rpId', D, toStr, false);
        j.timeout = member(options, 'timeout', D, toULong, false);
        j.userVerification = member(options, 'userVerification', D, toStr, false);
      } catch (e) {
        throw e instanceof Conv ? lh.bindingError(TypeError, PJSON(what), e.msg) : e;
      }

      parseWhat = what;

      const out = {};
      out.allowCredentials = j.allowCredentials !== undefined ? descriptorsFromJSON(j.allowCredentials, 'allowCredentials') : [];
      out.challenge = fromB64(j.challenge, 'challenge');
      if (j.extensions !== undefined) out.extensions = extensionsFromJSON(j.extensions);
      out.hints = j.hints !== undefined ? j.hints : [];
      if (j.rpId !== undefined) out.rpId = j.rpId;
      if (j.timeout !== undefined) out.timeout = j.timeout;
      out.userVerification = j.userVerification !== undefined ? j.userVerification : 'preferred';

      return out;
    }

    // Chrome passes these signals to its own password manager. Windows keeps no such list, so the browser only checks the
    // origin and the RP ID, as Chrome's does, and they are done
    static signalAllAcceptedCredentials(options) {
      return signal(
        'signalAllAcceptedCredentials',
        'AllAcceptedCredentialsOptions',
        options,
        ['rpId', 'userId', 'allAcceptedCredentialIds']
      );
    }

    static signalCurrentUserDetails(options) {
      return signal('signalCurrentUserDetails', 'CurrentUserDetailsOptions', options, ['displayName', 'name', 'rpId', 'userId']);
    }

    static signalUnknownCredential(options) {
      return signal('signalUnknownCredential', 'UnknownCredentialOptions', options, ['credentialId', 'rpId']);
    }
  }

  function signal(what, dict, options, required) {
    if (arguments.length < 3 || options === undefined) {
      return P.reject(new TypeError(PJSON(what) + '1 argument required, but only 0 present.'));
    }

    const v = {};
    try {
      dictionary(dict)(options);
      for (const k of required)
        v[k] = member(options, k, dict, k === 'allAcceptedCredentialIds' ? sequence(toStr) : toStr, true);
    } catch (e) {
      return P.reject(e instanceof Conv ? lh.bindingError(TypeError, PJSON(what), e.msg) : e);
    }

    for (const k of ['userId', 'credentialId']) {
      if (v[k] !== undefined && !unb64url(v[k])) return P.reject(new TypeError(PJSON(what) + `Invalid base64url string for ${k}.`));
    }

    if (v.allAcceptedCredentialIds) {
      for (const id of v.allAcceptedCredentialIds) {
        if (!unb64url(id)) return P.reject(new TypeError(PJSON(what) + 'Invalid base64url string for allAcceptedCredentialIds.'));
      }
    }

    return send('signal', { rpId: v.rpId }, 'optional').then(() => undefined);
  }

  for (const k of Object.getOwnPropertyNames(PublicKeyCredentialStatics)) {
    if (k === 'length' || k === 'name' || k === 'prototype') continue;
    defProp(PublicKeyCredential, k, Object.getOwnPropertyDescriptor(PublicKeyCredentialStatics, k));
  }

  for (const C of [AuthenticatorResponse, AuthenticatorAttestationResponse, AuthenticatorAssertionResponse, PublicKeyCredential])
    defProp(global, C.name, { value: C, writable: true, enumerable: false, configurable: true });
})(globalThis);
