// WebRTC: RTCPeerConnection and the objects around it, in Chrome's shapes and words. The connections themselves live in
// the WebRTC engine (lh.rtc*): descriptions, configurations, parameters, statistics and state cross as JSON, data
// channel messages and tracks as they are. Events come back through lh.rtcEvent, each with a snapshot of the whole
// connection state, so the attributes a page reads in an event handler are those of that moment.
'use strict';

(function (global) {
  const lh = global.__yh;
  if (!lh.rtcCreate) return;

  const { setTimeout, clearTimeout } = lh.ownTimers;
  const { trust } = lh;
  const DOMException = global.DOMException;
  const Event = global.Event;
  const EventTarget = global.EventTarget;
  const KEY = lh.privateSymbol('WebRTC');
  const defProp = Object.defineProperty;

  const illegal = (name) => new TypeError(`Failed to construct '${name}': Illegal constructor`);
  const where = (iface, method) => (method ? `Failed to execute '${method}' on '${iface}': ` : `Failed to construct '${iface}': `);

  const enumError = (prefix, member, dict, value, type) =>
    new TypeError(
      `${prefix}Failed to read the '${member}' property from '${dict}': The provided value '${value}' is not a valid enum value of type ${type}.`
    );

  const closedError = (iface, method) => new DOMException(
    where(iface, method) + "The RTCPeerConnection's signalingState is 'closed'.",
    'InvalidStateError'
  );

  // an error the engine reported ({name, message}) as the page sees it
  function errorOf(e, prefix) {
    const message = prefix + (e && e.message ? e.message : 'Unknown error');
    const name = (e && e.name) || 'OperationError';

    if (name === 'TypeError') return new TypeError(message);
    if (name === 'RangeError') return new RangeError(message);
    if (name === 'RTCError') {
      return new RTCError({ errorDetail: e.errorDetail || 'data-channel-failure', sctpCauseCode: e.sctpCauseCode }, message);
    }

    return new DOMException(message, name);
  }

  const parse = (s) => {
    try {
      return JSON.parse(s);
    } catch (e) {
      return null;
    }
  };

  // [EnforceRange] unsigned short / octet members of a dictionary
  function enforceRange(v, max, prefix, member, dict, type) {
    const n = +v;
    if (!Number.isFinite(n)) {
      throw new TypeError(`${prefix}Failed to read the '${member}' property from '${dict}': Value is not a finite ${type}.`);
    }

    const t = Math.trunc(n);
    if (t < 0 || t > max) {
      throw new TypeError(`${prefix}Failed to read the '${member}' property from '${dict}': Value is outside the '${type}' value range.`);
    }

    return t;
  }

  const callbacks = (p, ok, fail) => p.then((v) => {
    if (typeof ok === 'function') ok(v);
  }, (e) => {
    if (typeof fail === 'function') fail(e);
  });

  // events

  class RTCPeerConnectionIceEvent extends Event {
    constructor(type, init) {
      if (arguments.length < 1) {
        throw new TypeError("Failed to construct 'RTCPeerConnectionIceEvent': 1 argument required, but only 0 present.");
      }

      super(type, init);
      init = init || {};

      this._candidate = init.candidate instanceof RTCIceCandidate ? init.candidate : null;
      this._url = init.url === undefined ? null : init.url;
    }

    get candidate() { return this._candidate; }
  }

  class RTCPeerConnectionIceErrorEvent extends Event {
    constructor(type, init) {
      if (arguments.length < 2) {
        throw new TypeError(
          `Failed to construct 'RTCPeerConnectionIceErrorEvent': 2 arguments required, but only ${arguments.length} present.`
        );
      }

      super(type, init);
      init = init || {};
      if (init.errorCode === undefined) {
        throw new TypeError(
          "Failed to construct 'RTCPeerConnectionIceErrorEvent': Failed to read the 'errorCode' property from 'RTCPeerConnectionIceErrorEventInit': Required member is undefined."
        );
      }

      this._address = init.address == null ? null : String(init.address);
      this._port = init.port == null ? null : init.port >>> 0;
      this._url = init.url === undefined ? '' : String(init.url);
      this._errorCode = init.errorCode >>> 0;
      this._errorText = init.errorText === undefined ? '' : String(init.errorText);
    }

    get address() { return this._address; }
    get port() { return this._port; }
    get hostCandidate() { return this._address === null ? null : this._address + ':' + this._port; }
    get url() { return this._url; }
    get errorCode() { return this._errorCode; }
    get errorText() { return this._errorText; }
  }

  function required(iface, init, member, dict, check) {
    const v = init ? init[member] : undefined;
    if (v === undefined) {
      throw new TypeError(
        `Failed to construct '${iface}': Failed to read the '${member}' property from '${dict}': Required member is undefined.`
      );
    }
    if (check && !check(v)) {
      throw new TypeError(
        `Failed to construct '${iface}': Failed to read the '${member}' property from '${dict}': Failed to convert value to '${check.type}'.`
      );
    }

    return v;
  }

  const isA = (C, type) => Object.assign((v) => v instanceof C, { type });

  class RTCTrackEvent extends Event {
    constructor(type, init) {
      if (arguments.length < 2) {
        throw new TypeError(`Failed to construct 'RTCTrackEvent': 2 arguments required, but only ${arguments.length} present.`);
      }

      const receiver = required('RTCTrackEvent', init, 'receiver', 'RTCTrackEventInit', isA(RTCRtpReceiver, 'RTCRtpReceiver'));
      const track = required('RTCTrackEvent', init, 'track', 'RTCTrackEventInit', isA(global.MediaStreamTrack, 'MediaStreamTrack'));
      const transceiver = required('RTCTrackEvent', init, 'transceiver', 'RTCTrackEventInit', isA(RTCRtpTransceiver, 'RTCRtpTransceiver'));

      super(type, init);
      this._receiver = receiver;
      this._track = track;
      this._transceiver = transceiver;
      this._streams = Object.freeze(Array.isArray(init.streams) ? init.streams.slice() : []);
    }

    get receiver() { return this._receiver; }
    get track() { return this._track; }
    get streams() { return this._streams; }
    get transceiver() { return this._transceiver; }
  }

  class RTCDataChannelEvent extends Event {
    constructor(type, init) {
      if (arguments.length < 2) {
        throw new TypeError(`Failed to construct 'RTCDataChannelEvent': 2 arguments required, but only ${arguments.length} present.`);
      }

      const channel = required('RTCDataChannelEvent', init, 'channel', 'RTCDataChannelEventInit', isA(RTCDataChannel, 'RTCDataChannel'));

      super(type, init);
      this._channel = channel;
    }

    get channel() { return this._channel; }
  }

  class RTCErrorEvent extends Event {
    constructor(type, init) {
      if (arguments.length < 2) {
        throw new TypeError(`Failed to construct 'RTCErrorEvent': 2 arguments required, but only ${arguments.length} present.`);
      }

      const error = required('RTCErrorEvent', init, 'error', 'RTCErrorEventInit', isA(RTCError, 'RTCError'));

      super(type, init);
      this._error = error;
    }

    get error() { return this._error; }
  }

  class RTCDTMFToneChangeEvent extends Event {
    constructor(type, init) {
      if (arguments.length < 1) {
        throw new TypeError("Failed to construct 'RTCDTMFToneChangeEvent': 1 argument required, but only 0 present.");
      }

      super(type, init);
      this._tone = init && init.tone !== undefined ? String(init.tone) : '';
    }

    get tone() { return this._tone; }
  }

  const ERROR_DETAILS = [
    'data-channel-failure',
    'dtls-failure',
    'fingerprint-failure',
    'sctp-failure',
    'sdp-syntax-error',
    'hardware-encoder-not-available',
    'hardware-encoder-error'
  ];

  class RTCError extends DOMException {
    constructor(init, message) {
      if (arguments.length < 1) throw new TypeError("Failed to construct 'RTCError': 1 argument required, but only 0 present.");

      const detail = init ? init.errorDetail : undefined;
      if (detail === undefined) {
        throw new TypeError(
          "Failed to construct 'RTCError': Failed to read the 'errorDetail' property from 'RTCErrorInit': Required member is undefined."
        );
      }
      if (!ERROR_DETAILS.includes(String(detail))) {
        throw enumError("Failed to construct 'RTCError': ", 'errorDetail', 'RTCErrorInit', String(detail), 'RTCErrorDetailType');
      }

      super(message === undefined ? '' : String(message), 'OperationError');

      const num = (k) => (init[k] === undefined || init[k] === null ? null : +init[k]);

      this._errorDetail = String(detail);
      this._sdpLineNumber = num('sdpLineNumber');
      this._httpRequestStatusCode = num('httpRequestStatusCode');
      this._sctpCauseCode = num('sctpCauseCode');
      this._receivedAlert = num('receivedAlert');
      this._sentAlert = num('sentAlert');
    }

    get errorDetail() { return this._errorDetail; }
    get sdpLineNumber() { return this._sdpLineNumber; }
    get httpRequestStatusCode() { return this._httpRequestStatusCode; }
    get sctpCauseCode() { return this._sctpCauseCode; }
    get receivedAlert() { return this._receivedAlert; }
    get sentAlert() { return this._sentAlert; }
  }

  // descriptions and candidates

  const SDP_TYPES = ['offer', 'pranswer', 'answer', 'rollback'];

  class RTCSessionDescription {
    constructor(init) {
      init = init === undefined || init === null ? {} : init;

      let type = init.type;
      if (type !== undefined) {
        type = String(type);
        if (!SDP_TYPES.includes(type)) {
          throw enumError(where('RTCSessionDescription'), 'type', 'RTCSessionDescriptionInit', type, 'RTCSdpType');
        }
      }

      this._type = type === undefined ? null : type;
      this._sdp = init.sdp === undefined ? '' : String(init.sdp);
    }

    get type() { return this._type; }

    set type(v) {
      v = String(v);
      if (SDP_TYPES.includes(v)) this._type = v;
    }

    get sdp() { return this._sdp; }
    set sdp(v) { this._sdp = String(v); }

    toJSON() {
      const o = {};
      if (this._type !== null) o.type = this._type;
      o.sdp = this._sdp;
      return o;
    }
  }

  const COMPONENTS = { 1: 'rtp', 2: 'rtcp' };

  // "candidate:<foundation> <component> <protocol> <priority> <address> <port> typ <type> [raddr <a>] [rport <p>] [tcptype <t>] ..."
  function parseCandidate(s) {
    const out = {
      foundation: null,
      component: null,
      priority: null,
      address: null,
      protocol: null,
      port: null,
      type: null,
      tcpType: null,
      relatedAddress: null,
      relatedPort: null
    };

    const m = /^(?:a=)?candidate:(\S+) (\d+) (\S+) (\d+) (\S+) (\d+) typ (\S+)(.*)$/i.exec(s);
    if (!m) return out;

    out.foundation = m[1];
    out.component = COMPONENTS[m[2]] || null;
    out.protocol = m[3].toLowerCase() === 'tcp'
      ? 'tcp'
      : m[3].toLowerCase() === 'udp' ? 'udp' : null;
    out.priority = +m[4];
    out.address = m[5];
    out.port = +m[6];
    out.type = ['host', 'srflx', 'prflx', 'relay'].includes(m[7]) ? m[7] : null;

    const rest = m[8].trim().split(/\s+/);
    for (let i = 0; i + 1 < rest.length; i += 2) {
      const k = rest[i];
      const v = rest[i + 1];

      if (k === 'raddr') out.relatedAddress = v;
      else if (k === 'rport') out.relatedPort = +v;
      else if (k === 'tcptype' && ['active', 'passive', 'so'].includes(v)) out.tcpType = v;
    }

    return out;
  }

  class RTCIceCandidate {
    constructor(init) {
      init = init === undefined || init === null ? {} : init;

      const mid = init.sdpMid === undefined || init.sdpMid === null ? null : String(init.sdpMid);
      const index = init.sdpMLineIndex === undefined || init.sdpMLineIndex === null
        ? null
        : enforceRange(init.sdpMLineIndex, 65535, where('RTCIceCandidate'), 'sdpMLineIndex', 'RTCIceCandidateInit', 'unsigned short');
      if (mid === null && index === null) {
        throw new TypeError("Failed to construct 'RTCIceCandidate': sdpMid and sdpMLineIndex are both null.");
      }

      this._candidate = init.candidate === undefined ? '' : String(init.candidate);
      this._sdpMid = mid;
      this._sdpMLineIndex = index;
      this._ufrag = init.usernameFragment === undefined || init.usernameFragment === null ? null : String(init.usernameFragment);
      this._url = null;
      this._relayProtocol = null;
      this._parsed = parseCandidate(this._candidate);
    }

    get candidate() { return this._candidate; }
    get sdpMid() { return this._sdpMid; }
    get sdpMLineIndex() { return this._sdpMLineIndex; }
    get foundation() { return this._parsed.foundation; }
    get component() { return this._parsed.component; }
    get priority() { return this._parsed.priority; }
    get address() { return this._parsed.address; }
    get protocol() { return this._parsed.protocol; }
    get port() { return this._parsed.port; }
    get type() { return this._parsed.type; }
    get tcpType() { return this._parsed.tcpType; }
    get relatedAddress() { return this._parsed.relatedAddress; }
    get relatedPort() { return this._parsed.relatedPort; }
    get usernameFragment() { return this._ufrag; }
    get relayProtocol() { return this._relayProtocol; }
    get url() { return this._url; }

    toJSON() {
      return {
        candidate: this._candidate,
        sdpMid: this._sdpMid,
        sdpMLineIndex: this._sdpMLineIndex,
        usernameFragment: this._ufrag === null ? '' : this._ufrag
      };
    }
  }

  // certificates

  class RTCCertificate {
    constructor(key, r) {
      if (key !== KEY) throw illegal('RTCCertificate');
      this._id = r.id;
      this._expires = r.expires;
      this._fingerprints = r.fingerprints || [];
    }

    get expires() { return this._expires; }

    getFingerprints() {
      return this._fingerprints.map((f) => ({ algorithm: f.algorithm, value: f.value }));
    }
  }

  function generateCertificate(alg) {
    const prefix = where('RTCPeerConnection', 'generateCertificate');
    if (arguments.length < 1) return Promise.reject(new TypeError(prefix + '1 argument required, but only 0 present.'));
    const unsupported = () => Promise.reject(new DOMException(
      prefix + 'The 1st argument provided is an AlgorithmIdentifier with a supported algorithm name, but the parameters are not supported.',
      'NotSupportedError'
    ));
    const o = typeof alg === 'string'
      ? { name: alg }
      : alg && typeof alg === 'object' ? alg : null;
    if (!o) {
      return Promise.reject(new DOMException(
        prefix + 'The 1st argument provided is an AlgorithmIdentifier, but it has an unsupported algorithm name.',
        'NotSupportedError'
      ));
    }

    const name = String(o.name || '').toUpperCase();
    const req = {};
    if (name === 'ECDSA') {
      if (String(o.namedCurve) !== 'P-256') return unsupported();
      Object.assign(req, { name: 'ECDSA', namedCurve: 'P-256' });
    } else if (name === 'RSASSA-PKCS1-V1_5') {
      const bits = +o.modulusLength;
      const e = o.publicExponent;
      const exp = e instanceof Uint8Array ? e.reduce((a, b) => a * 256 + b, 0) : 65537;
      const hash = typeof o.hash === 'string' ? o.hash : o.hash && o.hash.name;

      if (!(bits >= 1024) || exp !== 65537 || String(hash).toUpperCase() !== 'SHA-256') return unsupported();

      Object.assign(req, { name: 'RSASSA-PKCS1-v1_5', modulusLength: bits });
    } else {
      return Promise.reject(new DOMException(
        prefix + 'The 1st argument provided is an AlgorithmIdentifier, but it has an unsupported algorithm name.',
        'NotSupportedError'
      ));
    }

    if (o.expires !== undefined) req.expires = Math.max(0, +o.expires || 0);

    return new Promise((resolve, reject) => {
      // key generation (RSA especially) runs in the engine; the answer comes on the next task
      setTimeout(() => {
        const r = parse(lh.rtcCert(JSON.stringify(req)));
        if (!r || r.error) {
          reject(errorOf(r && r.error, prefix));
          return;
        }

        resolve(new RTCCertificate(KEY, r));
      }, 0);
    });
  }

  // statistics

  // Chrome lists a stats object's members as id, timestamp, type, then the RTP base dictionaries' members, then the rest
  // alphabetically
  const STATS_HEAD = {
    'inbound-rtp': ['codecId', 'kind', 'mediaType', 'ssrc', 'transportId', 'jitter', 'packetsLost', 'packetsReceived'],
    'remote-inbound-rtp': ['codecId', 'kind', 'mediaType', 'ssrc', 'transportId', 'jitter', 'packetsLost', 'packetsReceived'],
    'outbound-rtp': ['codecId', 'kind', 'mediaType', 'ssrc', 'transportId', 'bytesSent', 'packetsSent'],
    'remote-outbound-rtp': ['codecId', 'kind', 'mediaType', 'ssrc', 'transportId', 'bytesSent', 'packetsSent'],
    'media-source': ['kind', 'trackIdentifier'],
  };

  function shapeStats(raw, now, hideAddresses) {
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' ? Object.values(raw) : [];
    const map = new Map();

    for (const s of list) {
      if (!s || typeof s !== 'object' || !s.id) continue;
      const head = STATS_HEAD[s.type] || [];
      if (head.includes('mediaType') && s.kind !== undefined && s.mediaType === undefined) s.mediaType = s.kind;

      if (hideAddresses && (s.type === 'local-candidate') && s.candidateType === 'host') {
        s.address = '';
        s.ip = '';
      }

      const o = { id: s.id, timestamp: now, type: s.type };

      for (const k of head)
        if (s[k] !== undefined) o[k] = s[k];

      for (const k of Object.keys(s).sort())
        if (!(k in o)) o[k] = s[k];

      map.set(s.id, o);
    }

    return map;
  }

  class RTCStatsReport {
    constructor(key, map) {
      if (key !== KEY) throw illegal('RTCStatsReport');
      this._map = map;
    }

    get size() { return this._map.size; }

    entries() {
      return this._map.entries();
    }

    forEach(fn, self = undefined) {
      if (typeof fn !== 'function') {
        throw new TypeError("Failed to execute 'forEach' on 'RTCStatsReport': The callback provided as parameter 1 is not a function.");
      }

      for (const [k, v] of this._map)
        fn.call(self, v, k, this);
    }

    get(k) {
      return this._map.get(String(k));
    }

    has(k) {
      return this._map.has(String(k));
    }

    keys() {
      return this._map.keys();
    }

    values() {
      return this._map.values();
    }
  }

  RTCStatsReport.prototype[Symbol.iterator] = RTCStatsReport.prototype.entries;

  function statsReport(raw, hideAddresses) {
    return new RTCStatsReport(KEY, shapeStats(raw, global.performance.timeOrigin + global.performance.now(), hideAddresses));
  }

  // transports

  class RTCIceTransport extends EventTarget {
    constructor(key) {
      if (key !== KEY) throw illegal('RTCIceTransport');

      super();
      this._role = 'unknown';
      this._state = 'new';
      this._gathering = 'new';
      this.onstatechange = null;
      this.ongatheringstatechange = null;
      this.onselectedcandidatepairchange = null;
    }

    get role() { return this._role; }
    get state() { return this._state; }
    get gatheringState() { return this._gathering; }

    getLocalCandidates() {
      return [];
    }

    getLocalParameters() {
      return null;
    }

    getRemoteCandidates() {
      return [];
    }

    getRemoteParameters() {
      return null;
    }

    getSelectedCandidatePair() {
      return null;
    }

    _update(ice) {
      if (!ice) return;

      if (ice.role) this._role = ice.role;

      if (ice.gatheringState && ice.gatheringState !== this._gathering) {
        this._gathering = ice.gatheringState;
        lh.dispatch(this, trust(new Event('gatheringstatechange')));
      }

      if (ice.state && ice.state !== this._state) {
        this._state = ice.state;
        lh.dispatch(this, trust(new Event('statechange')));
      }
    }
  }

  function hexBuffer(hex) {
    const b = new Uint8Array(hex.length >> 1);
    for (let i = 0; i < b.length; i++)
      b[i] = parseInt(hex.substr(i * 2, 2), 16);
    return b.buffer;
  }

  class RTCDtlsTransport extends EventTarget {
    constructor(key) {
      if (key !== KEY) throw illegal('RTCDtlsTransport');

      super();
      this._ice = new RTCIceTransport(KEY);
      this._state = 'new';
      this._certs = [];
      this.onstatechange = null;
      this.onerror = null;
    }

    get iceTransport() { return this._ice; }
    get state() { return this._state; }

    getRemoteCertificates() {
      return this._certs.map(hexBuffer);
    }

    _update(d) {
      this._certs = d.remoteCertificates || [];
      this._ice._update(d.ice);

      if (d.state && d.state !== this._state) {
        this._state = d.state;
        if (d.state === 'failed') {
          const ev = trust(new RTCErrorEvent('error', { error: new RTCError({ errorDetail: 'dtls-failure' }, 'DTLS failed') }));
          lh.dispatch(this, ev);
        }

        lh.dispatch(this, trust(new Event('statechange')));
      }
    }

    _close() {
      if (this._state === 'closed') return;

      this._state = 'closed';
      this._ice._state = 'closed';
    }
  }

  class RTCSctpTransport extends EventTarget {
    constructor(key) {
      if (key !== KEY) throw illegal('RTCSctpTransport');

      super();
      this._transport = null;
      this._state = 'connecting';
      this._maxMessageSize = 262144;
      this._maxChannels = null;
      this.onstatechange = null;
    }

    get transport() { return this._transport; }
    get state() { return this._state; }
    get maxMessageSize() { return this._maxMessageSize; }
    get maxChannels() { return this._maxChannels; }
  }

  // RTP

  const DIRECTIONS = ['sendrecv', 'sendonly', 'recvonly', 'inactive', 'stopped'];
  const PRIORITIES = ['very-low', 'low', 'medium', 'high'];
  const capsCache = new Map();

  function capabilities(kind, sender) {
    kind = String(kind);
    const key = kind + (sender ? '/s' : '/r');
    if (!capsCache.has(key)) capsCache.set(key, lh.rtcCaps(kind, sender));

    return parse(capsCache.get(key));
  }

  function checkedPeer(pc, iface, method) {
    if (!pc || pc._closed) throw closedError(iface, method);
    return pc;
  }

  const DTMF_TONES = /^[0-9A-D#*,]*$/i;

  class RTCDTMFSender extends EventTarget {
    constructor(key, sender) {
      if (key !== KEY) throw illegal('RTCDTMFSender');

      super();
      this._sender = sender;
      this._buffer = '';
      this._timer = 0;
      this._duration = 100;
      this._gap = 70;
      this.ontonechange = null;
    }

    get canInsertDTMF() {
      const t = this._sender._transceiver;
      return !!(t && !t._stopped && this._sender._track && t._current && t._current.includes('send') && !t._pc._closed);
    }

    get toneBuffer() { return this._buffer; }

    insertDTMF(tones, duration = undefined, gap = undefined) {
      const prefix = where('RTCDTMFSender', 'insertDTMF');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');

      tones = String(tones);
      if (!this.canInsertDTMF) {
        throw new DOMException(prefix + 'The \'canInsertDTMF\' attribute is false: this sender cannot send DTMF.', 'InvalidStateError');
      }
      if (!DTMF_TONES.test(tones)) throw new DOMException(prefix + 'Bad DTMF tones', 'InvalidCharacterError');

      this._duration = Math.min(6000, Math.max(40, duration === undefined ? 100 : +duration || 0));
      this._gap = Math.max(30, gap === undefined ? 70 : +gap || 0);
      this._buffer = tones.toUpperCase();

      const t = this._sender._transceiver;
      lh.rtcQuery(t._pc._id, 'insertDTMF', JSON.stringify({
        transceiver: t._id,
        tones: this._buffer,
        duration: this._duration,
        gap: this._gap
      }));

      if (!this._timer) this._timer = setTimeout(() => this._next(), 0);
    }

    // the tonechange events on the engine's timing: each tone, then a gap; a comma pauses two seconds
    _next() {
      this._timer = 0;

      if (!this._buffer) {
        lh.dispatch(this, trust(new RTCDTMFToneChangeEvent('tonechange', { tone: '' })));
        return;
      }

      const tone = this._buffer[0];
      this._buffer = this._buffer.slice(1);

      // before the event: its handler may insert new tones, and must find the timer running
      this._timer = setTimeout(() => this._next(), tone === ',' ? 2000 : this._duration + this._gap);
      lh.dispatch(this, trust(new RTCDTMFToneChangeEvent('tonechange', { tone })));
    }
  }

  // RTCRtpScriptTransform and createEncodedStreams(): once a sender or receiver has a route, the engine hands its encoded
  // frames to the page ("frame" events) instead of on to the packetizer or decoder, and what the page writes back goes
  // on (lh.rtcFrame). A frame the page never writes back is dropped, as in Chrome. A script transform's streams are moved
  // to its worker as transferred streams, frames and all (02-window encodeChunk).

  // a frame's state: { peer, tr, sender, id, kind, type, timestamp, metadata, data }; metadata times are absolute (time
  // origin + performance.now()), so a frame moved to a worker reads them on that worker's timeline
  const FRAME = lh.privateSymbol('RTCEncodedFrame');
  const timeOrigin = () => (global.performance && global.performance.timeOrigin) || 0;
  const nowAbs = () => timeOrigin() + (global.performance ? global.performance.now() : 0);

  function frameState(peer, tr, sender, id, data, j) {
    // "captureTimeAgo"/"receiveTimeAgo": milliseconds before the engine sent it; the keys keep their place
    const md = {};
    const at = nowAbs();

    for (const k of Object.keys(j.metadata || {})) {
      const v = j.metadata[k];
      if (k === 'captureTimeAgo') md.captureTime = at - v;
      else if (k === 'receiveTimeAgo') md.receiveTime = at - v;
      else md[k] = v;
    }

    return { peer, tr, sender, id, kind: j.kind, type: j.type, timestamp: j.timestamp >>> 0, metadata: md, data };
  }

  function metadataOf(st) {
    const o = {};
    for (const k of Object.keys(st.metadata)) {
      const v = st.metadata[k];
      o[k] = Array.isArray(v)
        ? v.slice()
        : k === 'captureTime' || k === 'receiveTime' ? v - timeOrigin() : v;
    }

    return o;
  }

  function copyFrame(prefix, self, Cls, original, options) {
    if (!(original instanceof Cls)) throw new TypeError(prefix + 'Overload resolution failed.');

    const st = Object.assign({}, original[FRAME]);
    st.data = st.data.slice(0);
    st.metadata = Object.assign({}, st.metadata);

    if (options && typeof options === 'object' && options.metadata && typeof options.metadata === 'object') {
      for (const k of Object.keys(options.metadata))
        st.metadata[k] = options.metadata[k];
      if (options.metadata.rtpTimestamp !== undefined) st.timestamp = options.metadata.rtpTimestamp >>> 0;
    }

    self[FRAME] = st;
  }

  function frameOf(self, iface, member) {
    const st = self && typeof self === 'object' ? self[FRAME] : undefined;
    if (!st) throw new TypeError('Illegal invocation');
    return st;
  }

  function setData(self, iface, v) {
    const st = frameOf(self, iface);
    if (!(v instanceof ArrayBuffer)) {
      throw new TypeError(`Failed to set the 'data' property on '${iface}': The provided value is not of type 'ArrayBuffer'.`);
    }

    st.data = v;
  }

  class RTCEncodedVideoFrame {
    constructor(originalFrame, options = undefined) {
      const prefix = where('RTCEncodedVideoFrame');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');
      copyFrame(prefix, this, RTCEncodedVideoFrame, originalFrame, options);
    }

    get type() { return frameOf(this, 'RTCEncodedVideoFrame').type; }
    get timestamp() { return frameOf(this, 'RTCEncodedVideoFrame').timestamp; }
    get data() { return frameOf(this, 'RTCEncodedVideoFrame').data; }
    set data(v) { setData(this, 'RTCEncodedVideoFrame', v); }

    getMetadata() {
      return metadataOf(frameOf(this, 'RTCEncodedVideoFrame'));
    }

    toString() {
      const st = frameOf(this, 'RTCEncodedVideoFrame');
      return `RTCEncodedVideoFrame{rtpTimestamp: ${st.timestamp}, size: ${st.data.byteLength} bytes, type: ${st.type}}`;
    }
  }

  class RTCEncodedAudioFrame {
    constructor(originalFrame, options = undefined) {
      const prefix = where('RTCEncodedAudioFrame');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');
      copyFrame(prefix, this, RTCEncodedAudioFrame, originalFrame, options);
    }

    get timestamp() { return frameOf(this, 'RTCEncodedAudioFrame').timestamp; }
    get data() { return frameOf(this, 'RTCEncodedAudioFrame').data; }
    set data(v) { setData(this, 'RTCEncodedAudioFrame', v); }

    getMetadata() {
      return metadataOf(frameOf(this, 'RTCEncodedAudioFrame'));
    }

    toString() {
      const st = frameOf(this, 'RTCEncodedAudioFrame');
      return `RTCEncodedAudioFrame{rtpTimestamp: ${st.timestamp}, size: ${st.data.byteLength}}`;
    }
  }

  function makeFrame(st) {
    const f = Object.create((st.kind === 'video' ? RTCEncodedVideoFrame : RTCEncodedAudioFrame).prototype);
    f[FRAME] = st;
    return f;
  }

  // transferred streams carry frames as their state (02-window encodeChunk/decodeChunk)
  lh.isEncodedFrame = (v) => !!v && typeof v === 'object' && v[FRAME] !== undefined;
  lh.encodedFrameState = (v) => v[FRAME];
  lh.encodedFrameFromState = (st) => makeFrame(st);

  // The frames of one sender or receiver: a readable the engine's frames go into and a writable that sends them on.
  // Frames queue while the page doesn't read; past a few seconds' worth they are dropped, as Chrome's queue does.
  const ROUTE_QUEUE = 60;

  class FrameRoute {
    constructor() {
      this.ctl = null;
      this.cancelled = false;
      this.keyWaits = [];

      this.readable = new global.ReadableStream({
        start: (c) => {
          this.ctl = c;
        },
        cancel: () => {
          this.cancelled = true;
        },
      }, { highWaterMark: 0 });

      this.writable = new global.WritableStream({
        write: (frame) => {
          if (!lh.isEncodedFrame(frame)) throw new TypeError('Invalid frame');

          const st = frame[FRAME];

          // a frame goes back where it came from, once (the engine ignores a second write)
          if (st.peer && peers.has(st.peer)) lh.rtcFrame(st.peer, st.tr, st.sender, st.id, st.data);
        },
      }, { highWaterMark: 1 });
    }

    push(st) {
      if (st.type === 'key' && this.keyWaits.length) {
        const w = this.keyWaits;
        this.keyWaits = [];
        for (const fn of w)
          fn(st.timestamp);
      }

      if (this.cancelled || !this.ctl || this.ctl.desiredSize < -ROUTE_QUEUE) return;

      try {
        this.ctl.enqueue(makeFrame(st));
      } catch (e) {
        this.cancelled = true;
      }
    }
  }

  // the sender or receiver's frames now go to route (null: straight on again)
  function routeFrames(owner, route) {
    const t = owner._transceiver;
    const pc = t._pc;
    const sender = owner instanceof RTCRtpSender;
    const key = t._id * 2 + (sender ? 1 : 0);

    if (pc._closed) return;

    if (route) pc._routes.set(key, route);
    else pc._routes.delete(key);

    lh.rtcQuery(pc._id, 'transform', JSON.stringify({ transceiver: t._id, sender, on: !!route }));
  }

  function createEncodedStreams(owner, iface) {
    const prefix = where(iface, 'createEncodedStreams');
    if (owner._encoded) throw new DOMException(prefix + 'Encoded streams already created', 'InvalidStateError');

    const route = owner._encoded = new FrameRoute();
    routeFrames(owner, route);

    return { readable: route.readable, writable: route.writable };
  }

  function setTransform(owner, iface, v) {
    const prefix = `Failed to set the 'transform' property on '${iface}': `;
    if (v === undefined) v = null;
    if (v !== null && !(v instanceof RTCRtpScriptTransform)) {
      throw new TypeError(prefix + "The provided value is not of type 'RTCRtpScriptTransform'.");
    }

    if (v === owner._transform) return;
    if (v && v._owner) throw new DOMException(prefix + 'Transform is already in use', 'InvalidStateError');

    if (owner._transform) owner._transform._owner = null;
    owner._transform = v;
    if (v) v._owner = owner;

    routeFrames(owner, v ? v._route : owner._encoded);
  }

  // the worker side of an RTCRtpScriptTransform arrives as a message with this key (06-worker hands it to
  // lh.rtcTransformArrived instead of firing "message")
  const TRANSFORM_MSG = '__yhRtcTransform';

  class RTCRtpScriptTransform {
    constructor(worker, options = undefined, transfer = undefined) {
      const prefix = where('RTCRtpScriptTransform');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');
      if (!(global.Worker && worker instanceof global.Worker)) throw new TypeError(prefix + "parameter 1 is not of type 'Worker'.");

      const route = new FrameRoute();
      const ch = new global.MessageChannel();

      this._route = route;
      this._owner = null;
      ch.port1.onmessage = (e) => this._control(e.data, ch.port1);

      const list = [route.readable, route.writable, ch.port2];
      if (transfer !== undefined && transfer !== null) {
        for (const x of transfer)
          list.push(x);
      }

      worker.postMessage({
        [TRANSFORM_MSG]: 1,
        options,
        readable: route.readable,
        writable: route.writable,
        port: ch.port2
      }, list);
    }

    // the worker's generateKeyFrame / sendKeyFrameRequest
    _control(m, port) {
      const o = this._owner;
      const answer = (r) => port.postMessage(Object.assign({ id: m.id }, r));
      const fail = (name, message) => answer({ error: { name, message } });

      if (m.t === 'key') {
        if (!o || !(o instanceof RTCRtpSender)) return fail('InvalidStateError', 'Not attached to a sender');

        const t = o._transceiver;
        const pc = t._pc;

        if (pc._closed || !o._track) return fail('InvalidStateError', 'The sender has no track');

        const r = parse(lh.rtcQuery(pc._id, 'keyFrame', JSON.stringify({
          transceiver: t._id,
          rids: m.rid === undefined ? [] : [String(m.rid)]
        })));
        if (r && r.error) return fail(r.error.name === 'InvalidAccessError' ? 'NotFoundError' : r.error.name, r.error.message);

        this._route.keyWaits.push((timestamp) => answer({ value: timestamp }));
      } else if (m.t === 'request') {
        if (!o || !(o instanceof RTCRtpReceiver)) return fail('InvalidStateError', 'Not attached to a receiver');
        answer({});
      }
    }
  }

  class RTCRtpSender {
    constructor(key, transceiver, kind) {
      if (key !== KEY) throw illegal('RTCRtpSender');

      this._transceiver = transceiver;
      this._kind = kind;
      this._track = null;
      this._lastParams = null;
      this._transform = null;
      this._encoded = null;
      this._dtmf = kind === 'audio' ? new RTCDTMFSender(KEY, this) : null;
    }

    get track() { return this._track; }
    get transport() { return this._transceiver._senderTransport; }
    get rtcpTransport() { return null; }
    get dtmf() { return this._dtmf; }

    createEncodedStreams() {
      return createEncodedStreams(this, 'RTCRtpSender');
    }

    getParameters() {
      const t = this._transceiver;
      const pc = t._pc;

      const p = pc._closed || t._stopped ? null : parse(lh.rtcQuery(pc._id, 'getParameters', JSON.stringify({ transceiver: t._id })));
      const out = p || {
        codecs: [],
        headerExtensions: [],
        rtcp: { cname: '', reducedSize: false },
        encodings: [],
        transactionId: lh.randomUUID()
      };

      this._lastParams = out.transactionId;
      return out;
    }

    getStats() {
      const t = this._transceiver;
      return t._pc._stats({ sender: t._id });
    }

    replaceTrack(track) {
      const prefix = where('RTCRtpSender', 'replaceTrack');
      const t = this._transceiver;
      const pc = t._pc;

      if (arguments.length < 1) return Promise.reject(new TypeError(prefix + '1 argument required, but only 0 present.'));
      if (track !== null && !(track instanceof global.MediaStreamTrack)) {
        return Promise.reject(new TypeError(prefix + "parameter 1 is not of type 'MediaStreamTrack'."));
      }
      if (pc._closed) return Promise.reject(closedError('RTCRtpSender', 'replaceTrack'));
      if (track && track.kind !== this._kind) return Promise.reject(new TypeError(prefix + 'Track kind does not match Sender kind'));
      if (t._stopping) return Promise.reject(new DOMException(prefix + 'The RTCRtpTransceiver is stopped.', 'InvalidStateError'));

      return pc._chained(() => {
        const r = parse(lh.rtcTrack(
          pc._id,
          'replaceTrack',
          JSON.stringify(trackArgs(track, { transceiver: t._id })),
          track ? lh.trackOf(track) : 0
        ));
        if (r && r.error) throw errorOf(r.error, prefix);

        this._track = track;
      });
    }

    setParameters(params) {
      const prefix = where('RTCRtpSender', 'setParameters');
      if (arguments.length < 1) return Promise.reject(new TypeError(prefix + '1 argument required, but only 0 present.'));

      for (const k of ['codecs', 'headerExtensions', 'rtcp', 'encodings', 'transactionId']) {
        if (!params || params[k] === undefined) {
          return Promise.reject(new TypeError(
            `${prefix}Failed to read the '${k}' property from 'RTCRtpSendParameters': Required member is undefined.`
          ));
        }
      }

      const t = this._transceiver;
      const pc = t._pc;

      if (pc._closed) return Promise.reject(closedError('RTCRtpSender', 'setParameters'));
      if (this._lastParams === null) {
        return Promise.reject(new DOMException(prefix + 'getParameters() needs to be called before setParameters().', 'InvalidStateError'));
      }
      if (String(params.transactionId) !== this._lastParams) {
        return Promise.reject(new DOMException(prefix + 'Read-only field modified in setParameters().', 'InvalidModificationError'));
      }

      for (const e of params.encodings || []) {
        if (e && e.scaleResolutionDownBy !== undefined && !(+e.scaleResolutionDownBy >= 1)) {
          return Promise.reject(new RangeError(
            prefix + 'Attempted to set RtpParameters scale_resolution_down_by to an invalid value. It must be >= 1.0'
          ));
        }
        if (e && e.priority !== undefined && !PRIORITIES.includes(String(e.priority))) {
          return Promise.reject(enumError(prefix, 'priority', 'RTCRtpEncodingParameters', String(e.priority), 'RTCPriorityType'));
        }
      }

      this._lastParams = null;

      const json = JSON.stringify({ transceiver: t._id, parameters: params });
      return pc._call('setParameters', json, prefix).then(() => undefined);
    }

    setStreams(...streams) {
      const prefix = where('RTCRtpSender', 'setStreams');
      const t = this._transceiver;
      const pc = t._pc;

      if (pc._closed) throw closedError('RTCRtpSender', 'setStreams');

      for (const s of streams)
        if (!(s instanceof global.MediaStream)) throw new TypeError(prefix + "parameter 1 is not of type 'MediaStream'.");

      lh.rtcQuery(pc._id, 'setStreams', JSON.stringify({ transceiver: t._id, streams: streams.map((s) => s.id) }));
    }

    get transform() { return this._transform; }
    set transform(v) { setTransform(this, 'RTCRtpSender', v); }

    static getCapabilities(kind) {
      if (arguments.length < 1) {
        throw new TypeError("Failed to execute 'getCapabilities' on 'RTCRtpSender': 1 argument required, but only 0 present.");
      }

      return capabilities(kind, true);
    }
  }

  class RTCRtpReceiver {
    constructor(key, transceiver, kind) {
      if (key !== KEY) throw illegal('RTCRtpReceiver');

      this._transceiver = transceiver;
      this._kind = kind;
      this._track = null;
      this._transform = null;
      this._encoded = null;
      this._hint = null;
      this._target = null;
    }

    get track() {
      if (!this._track) {
        const t = this._transceiver;
        const pc = t._pc;
        const id = pc._closed ? 0 : lh.rtcReceiver(pc._id, t._id);

        this._track = lh.remoteTrack(id, this._kind, t._receiverTrackId || lh.randomUUID());
        if (pc._closed) lh.trackEnded(this._track);
      }

      return this._track;
    }

    get transport() { return this._transceiver._receiverTransport; }
    get rtcpTransport() { return null; }
    get playoutDelayHint() { return this._hint; }

    set playoutDelayHint(v) {
      if (v === null) {
        this._hint = null;
        return;
      }

      v = +v;
      if (!(v >= 0 && v <= 20)) {
        throw new TypeError(`Failed to set the 'playoutDelayHint' property on 'RTCRtpReceiver': Invalid value: ${v}`);
      }

      this._hint = v;
      this._setTarget(v * 1000);
    }

    createEncodedStreams() {
      return createEncodedStreams(this, 'RTCRtpReceiver');
    }

    getContributingSources() {
      return this._sources(false);
    }

    getParameters() {
      const t = this._transceiver;
      const pc = t._pc;

      const p = pc._closed ? null : parse(lh.rtcQuery(pc._id, 'getParameters', JSON.stringify({ transceiver: t._id, receiver: true })));
      return p || { codecs: [], headerExtensions: [], rtcp: { reducedSize: false } };
    }

    getStats() {
      const t = this._transceiver;
      return t._pc._stats({ receiver: t._id });
    }

    getSynchronizationSources() {
      return this._sources(true);
    }

    get jitterBufferTarget() { return this._target; }

    set jitterBufferTarget(v) {
      if (v === null) {
        this._target = null;
        this._setTarget(null);
        return;
      }

      v = +v;
      if (!(v >= 0 && v <= 4000)) {
        throw new RangeError(
          `Failed to set the 'jitterBufferTarget' property on 'RTCRtpReceiver': jitterBufferTarget is out of expected range 0 to 4000 ms`
        );
      }

      this._target = v;
      this._setTarget(v);
    }

    get transform() { return this._transform; }
    set transform(v) { setTransform(this, 'RTCRtpReceiver', v); }

    static getCapabilities(kind) {
      if (arguments.length < 1) {
        throw new TypeError("Failed to execute 'getCapabilities' on 'RTCRtpReceiver': 1 argument required, but only 0 present.");
      }

      return capabilities(kind, false);
    }

    _setTarget(ms) {
      const t = this._transceiver;
      const pc = t._pc;

      if (pc._closed) return;

      lh.rtcQuery(pc._id, 'jitterBufferTarget', JSON.stringify(
        ms === null ? { transceiver: t._id } : { transceiver: t._id, seconds: ms / 1000 }
      ));
    }

    _sources(ssrc) {
      const t = this._transceiver;
      const pc = t._pc;

      if (pc._closed) return [];

      const list = parse(lh.rtcQuery(pc._id, 'sources', JSON.stringify({ transceiver: t._id, ssrc }))) || [];
      return list;
    }
  }

  class RTCRtpTransceiver {
    constructor(key, pc, id, kind) {
      if (key !== KEY) throw illegal('RTCRtpTransceiver');

      this._pc = pc;
      this._id = id;
      this._kind = kind;
      this._mid = null;
      this._direction = 'sendrecv';
      this._current = null;
      this._stopped = false;
      this._stopping = false;
      this._senderTransport = null;
      this._receiverTransport = null;
      this._receiverTrackId = '';

      this._sender = new RTCRtpSender(KEY, this, kind);
      this._receiver = new RTCRtpReceiver(KEY, this, kind);
    }

    get mid() { return this._mid; }
    get sender() { return this._sender; }
    get receiver() { return this._receiver; }
    get stopped() { return this._stopped; }
    get direction() { return this._direction; }

    set direction(v) {
      v = String(v);
      if (!DIRECTIONS.includes(v)) return;

      const prefix = "Failed to set the 'direction' property on 'RTCRtpTransceiver': ";
      if (this._pc._closed) throw new DOMException(prefix + "The peer connection is closed.", 'InvalidStateError');
      if (this._stopping) throw new DOMException(prefix + 'The transceiver is stopped.', 'InvalidStateError');
      if (v === 'stopped') throw new TypeError(prefix + "The provided value 'stopped' is not an allowed value for this setter.");

      const r = parse(lh.rtcQuery(this._pc._id, 'setDirection', JSON.stringify({ transceiver: this._id, direction: v })));
      if (r && r.error) throw errorOf(r.error, prefix);

      this._direction = v;
    }

    get currentDirection() { return this._current; }

    getHeaderExtensionsToNegotiate() {
      return this._extensions(false);
    }

    getNegotiatedHeaderExtensions() {
      return this._extensions(true);
    }

    setCodecPreferences(codecs) {
      const prefix = where('RTCRtpTransceiver', 'setCodecPreferences');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');
      if (codecs === null || typeof codecs !== 'object' || typeof codecs[Symbol.iterator] !== 'function') {
        throw new TypeError(prefix + "The provided value cannot be converted to a sequence.");
      }

      const list = [];
      for (const c of codecs) {
        if (!c || c.mimeType === undefined) {
          throw new TypeError(prefix + "Failed to read the 'mimeType' property from 'RTCRtpCodec': Required member is undefined.");
        }
        if (c.clockRate === undefined) {
          throw new TypeError(prefix + "Failed to read the 'clockRate' property from 'RTCRtpCodec': Required member is undefined.");
        }

        const o = { mimeType: String(c.mimeType), clockRate: c.clockRate >>> 0 };
        if (c.channels !== undefined) o.channels = c.channels >>> 0;
        if (c.sdpFmtpLine !== undefined) o.sdpFmtpLine = String(c.sdpFmtpLine);

        list.push(o);
      }

      if (this._pc._closed) return;

      const r = parse(lh.rtcQuery(this._pc._id, 'setCodecPreferences', JSON.stringify({ transceiver: this._id, codecs: list })));
      if (r && r.error) throw errorOf(r.error, prefix);
    }

    setHeaderExtensionsToNegotiate(exts) {
      const prefix = where('RTCRtpTransceiver', 'setHeaderExtensionsToNegotiate');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');

      const list = [];
      for (const e of exts || []) {
        if (!e || e.uri === undefined) {
          throw new TypeError(
            prefix + "Failed to read the 'uri' property from 'RTCRtpHeaderExtensionCapability': Required member is undefined."
          );
        }

        const d = e.direction === undefined ? 'sendrecv' : String(e.direction);
        if (!DIRECTIONS.includes(d)) {
          throw enumError(prefix, 'direction', 'RTCRtpHeaderExtensionCapability', d, 'RTCRtpTransceiverDirection');
        }

        list.push({ uri: String(e.uri), direction: d });
      }

      if (this._pc._closed) return;

      const r = parse(lh.rtcQuery(this._pc._id, 'setHeaderExtensions', JSON.stringify({ transceiver: this._id, extensions: list })));
      if (r && r.error) throw errorOf(r.error, prefix);
    }

    stop() {
      if (this._pc._closed) {
        throw new DOMException(where('RTCRtpTransceiver', 'stop') + 'The peer connection is closed.', 'InvalidStateError');
      }
      if (this._stopping) return;

      lh.rtcQuery(this._pc._id, 'stop', JSON.stringify({ transceiver: this._id }));

      this._stopping = true;
      this._direction = 'stopped';
      this._sender._track = null;
      if (this._receiver._track) lh.trackEnded(this._receiver._track);
    }

    _extensions(negotiated) {
      if (this._pc._closed) return [];
      return parse(lh.rtcQuery(this._pc._id, 'headerExtensions', JSON.stringify({ transceiver: this._id, negotiated }))) || [];
    }
  }

  function trackArgs(track, extra) {
    const o = Object.assign({}, extra);
    if (track) {
      o.track = track.id;
      o.kind = track.kind;

      // motion/detail/text: what the encoder gives up first when bandwidth or CPU runs short (frame rate or size)
      o.hint = track.contentHint || '';

      // the audio processing (echo cancellation, noise suppression, gain) runs on a microphone unless the page turned
      // it all off; never on other sound (a received track, Web Audio, a shared tab), as in Chrome
      const c = typeof track.getConstraints === 'function' ? track.getConstraints() : {};
      const info = track._fed || track._remote ? null : lh.captureInfo(track._id);
      o.process = !!info && info[0] === 1 && !(c.echoCancellation === false && c.noiseSuppression === false && c.autoGainControl === false);
    }

    return o;
  }

  // data channels

  class RTCDataChannel extends EventTarget {
    constructor(key, pc, handle, props) {
      if (key !== KEY) throw illegal('RTCDataChannel');

      super();

      this._pc = pc;
      this._handle = handle;
      this._label = props.label;
      this._ordered = props.ordered;
      this._maxLife = props.maxPacketLifeTime;
      this._maxRetransmits = props.maxRetransmits;
      this._protocol = props.protocol;
      this._negotiated = props.negotiated;
      this._dcId = props.id === undefined ? null : props.id;
      this._state = props.readyState || 'connecting';
      this._buffered = 0;
      this._lowThreshold = 0;
      this._binaryType = 'arraybuffer';
      this._blobs = null; // sends waiting for a Blob's bytes, in order

      this.onopen = null;
      this.onbufferedamountlow = null;
      this.onerror = null;
      this.onclosing = null;
      this.onclose = null;
      this.onmessage = null;
    }

    get label() { return this._label; }
    get ordered() { return this._ordered; }
    get maxPacketLifeTime() { return this._maxLife; }
    get maxRetransmits() { return this._maxRetransmits; }
    get protocol() { return this._protocol; }
    get negotiated() { return this._negotiated; }
    get id() { return this._dcId; }
    get readyState() { return this._state; }
    get bufferedAmount() { return this._buffered; }
    get bufferedAmountLowThreshold() { return this._lowThreshold; }
    set bufferedAmountLowThreshold(v) { this._lowThreshold = Math.max(0, Math.min(4294967295, Math.trunc(+v) || 0)); }
    get binaryType() { return this._binaryType; }

    set binaryType(v) {
      v = String(v);
      if (v === 'blob' || v === 'arraybuffer') this._binaryType = v;
    }

    get reliable() { return this._maxLife === null && this._maxRetransmits === null; }

    close() {
      if (this._state === 'closing' || this._state === 'closed') return;

      this._state = 'closing';
      if (!this._pc._closed) lh.rtcCloseChannel(this._pc._id, this._handle);
    }

    send(data) {
      const prefix = where('RTCDataChannel', 'send');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');
      if (this._state !== 'open') throw new DOMException(prefix + "RTCDataChannel.readyState is not 'open'", 'InvalidStateError');

      let bytes;
      let binary = true;
      let size;

      if (data instanceof global.Blob) {
        size = data.size;
        this._checkSize(size, prefix);
        this._buffered += size;

        const job = { blob: data, bytes: null };
        if (!this._blobs) this._blobs = [];
        this._blobs.push(job);

        data.arrayBuffer().then((ab) => {
          job.bytes = ab;
          this._flushBlobs();
        }, () => {
          job.bytes = new ArrayBuffer(0);
          this._flushBlobs();
        });

        return;
      }

      if (data instanceof ArrayBuffer || (global.SharedArrayBuffer && data instanceof global.SharedArrayBuffer)) {
        bytes = data;
        size = data.byteLength;
      } else if (ArrayBuffer.isView(data)) {
        bytes = data;
        size = data.byteLength;
      } else {
        bytes = String(data);
        binary = false;
        size = lh.utf8Length ? lh.utf8Length(bytes) : new global.TextEncoder().encode(bytes).length;
      }

      this._checkSize(size, prefix);

      if (this._blobs) {
        this._blobs.push({ bytes, binary, size });
        this._buffered += size;
        return;
      }

      this._push(bytes, binary, size, prefix);
    }

    _checkSize(size, prefix) {
      const sctp = this._pc._sctp;
      const max = sctp ? sctp._maxMessageSize : 262144;
      if (max && size > max) throw new TypeError(`${prefix}Sending data of size ${size} exceeds RTCSctpTransport.maxMessageSize (${max})`);
    }

    _push(bytes, binary, size, prefix) {
      if (!lh.rtcSend(this._pc._id, this._handle, bytes, binary)) {
        // as Chrome: a full send queue closes the channel
        this.close();
        throw new DOMException(prefix + 'RTCDataChannel send queue is full', 'OperationError');
      }

      this._buffered += size;
    }

    _flushBlobs() {
      const q = this._blobs;
      while (q && q.length && q[0].bytes !== null) {
        const j = q.shift();
        const size = j.blob ? j.blob.size : j.size;
        this._buffered -= size;

        if (this._state !== 'open') continue;

        try {
          this._push(j.bytes, j.blob ? true : j.binary, size, '');
        } catch (e) {
          this._blobs = null;
          return;
        }
      }

      if (q && !q.length) this._blobs = null;
    }

    _setState(s, j) {
      if (j && j.id !== undefined && j.id !== null) this._dcId = j.id;

      if (s === this._state && s !== 'closed') return;
      if (this._state === 'closed') return;

      const was = this._state;
      this._state = s;

      if (s === 'open') lh.dispatch(this, trust(new Event('open')));
      else if (s === 'closing') lh.dispatch(this, trust(new Event('closing')));
      else if (s === 'closed') {
        this._pc._channels.delete(this._handle);

        if (j && j.error && was !== 'closing') {
          const e = j.error;
          const err = new RTCError(
            { errorDetail: e.errorDetail || 'data-channel-failure', sctpCauseCode: e.sctpCauseCode },
            e.message || ''
          );
          lh.dispatch(this, trust(new RTCErrorEvent('error', { error: err })));
        }

        lh.dispatch(this, trust(new Event('close')));
      }
    }

    _message(data, binary) {
      if (this._state !== 'open') return;

      let payload = data;
      if (binary) payload = this._binaryType === 'blob' ? new global.Blob([data]) : data;

      lh.dispatch(this, trust(new global.MessageEvent('message', { data: payload })));
    }

    _bufferedFell(amount) {
      const before = this._buffered;
      this._buffered = Math.max(0, Math.min(before, amount));

      if (before > this._lowThreshold && this._buffered <= this._lowThreshold) lh.dispatch(this, trust(new Event('bufferedamountlow')));
    }
  }

  // the connection

  const peers = new Map(); // engine id -> RTCPeerConnection

  // a sent track's contentHint changed: every connection that sends it hears of it
  lh.trackHintChanged = (track) => {
    for (const pc of peers.values())
      if (!pc._closed) lh.rtcTrack(pc._id, 'hint', JSON.stringify({ track: track.id, hint: track.contentHint }), 0);
  };

  let nextOp = 1;

  const BUNDLE = ['balanced', 'max-compat', 'max-bundle'];
  const TRANSPORT = ['relay', 'all'];
  const ICE_URL = /^(stuns?|turns?):(\[[0-9a-f:.]+\]|[^\s?:/@[\]]+)(:\d{1,5})?(\?transport=(udp|tcp|tls))?$/i;

  // RTCConfiguration as Chrome reads it: members in order, each checked; returns the stored copy
  function readConfig(c, prefix) {
    const cfg = {
      bundlePolicy: 'balanced',
      certificates: [],
      encodedInsertableStreams: false,
      iceCandidatePoolSize: 0,
      iceServers: [],
      iceTransportPolicy: 'all',
      rtcpMuxPolicy: 'require'
    };

    if (c === undefined || c === null) return cfg;
    if (typeof c !== 'object' && typeof c !== 'function') {
      throw new TypeError(prefix + "The provided value is not of type 'RTCConfiguration'.");
    }

    if (c.bundlePolicy !== undefined) {
      const v = String(c.bundlePolicy);
      if (!BUNDLE.includes(v)) throw enumError(prefix, 'bundlePolicy', 'RTCConfiguration', v, 'RTCBundlePolicy');

      cfg.bundlePolicy = v;
    }

    if (c.certificates !== undefined) {
      const list = [];
      for (const x of c.certificates) {
        if (!(x instanceof RTCCertificate)) {
          throw new TypeError(
            prefix + "Failed to read the 'certificates' property from 'RTCConfiguration': Failed to convert value to 'RTCCertificate'."
          );
        }

        list.push(x);
      }

      if (list.some((x) => x._expires <= Date.now())) throw new DOMException(prefix + 'Expired certificate(s).', 'InvalidAccessError');

      cfg.certificates = list;
    }

    if (c.encodedInsertableStreams !== undefined) cfg.encodedInsertableStreams = !!c.encodedInsertableStreams;
    if (c.iceCandidatePoolSize !== undefined) {
      cfg.iceCandidatePoolSize = enforceRange(c.iceCandidatePoolSize, 255, prefix, 'iceCandidatePoolSize', 'RTCConfiguration', 'octet');
    }

    if (c.iceServers !== undefined) {
      const servers = [];
      for (const s of c.iceServers) {
        if (!s || s.urls === undefined) {
          throw new TypeError(
            prefix + "Failed to read the 'iceServers' property from 'RTCConfiguration': Failed to read the 'urls' property from 'RTCIceServer': Required member is undefined."
          );
        }

        const urls = typeof s.urls === 'string' ? [s.urls] : [...s.urls].map(String);
        const o = {};
        if (s.credential !== undefined) o.credential = String(s.credential);
        o.urls = typeof s.urls === 'string' ? s.urls : urls.slice();
        if (s.username !== undefined) o.username = String(s.username);

        for (const u of urls) {
          const m = ICE_URL.exec(u);
          if (!m) throw new DOMException(`${prefix}'${u}' is not a valid stun or turn URL.`, 'SyntaxError');
          if (/^turns?$/i.test(m[1]) && (o.username === undefined || o.credential === undefined)) {
            throw new DOMException(
              prefix + 'Both username and credential are required when the URL scheme is "turn" or "turns".',
              'InvalidAccessError'
            );
          }
        }

        servers.push(o);
      }

      cfg.iceServers = servers;
    }

    if (c.iceTransportPolicy !== undefined) {
      const v = String(c.iceTransportPolicy);
      if (!TRANSPORT.includes(v)) throw enumError(prefix, 'iceTransportPolicy', 'RTCConfiguration', v, 'RTCIceTransportPolicy');

      cfg.iceTransportPolicy = v;
    }

    if (c.rtcpMuxPolicy !== undefined) {
      const v = String(c.rtcpMuxPolicy);
      if (v !== 'require') throw enumError(prefix, 'rtcpMuxPolicy', 'RTCConfiguration', v, 'RTCRtcpMuxPolicy');
    }

    return cfg;
  }

  const engineConfig = (cfg) => JSON.stringify({
    bundlePolicy: cfg.bundlePolicy,
    certificates: cfg.certificates.map((c) => c._id),
    iceCandidatePoolSize: cfg.iceCandidatePoolSize,
    iceServers: cfg.iceServers.map((s) => ({
      urls: typeof s.urls === 'string' ? [s.urls] : s.urls,
      username: s.username || '',
      credential: s.credential || ''
    })),
    iceTransportPolicy: cfg.iceTransportPolicy,
  });

  function readDescription(d, prefix, requireType) {
    if (d === undefined || d === null) return null;
    if (typeof d !== 'object' && typeof d !== 'function') {
      throw new TypeError(prefix + "The provided value is not of type 'RTCSessionDescriptionInit'.");
    }

    let type = d.type;
    if (type === undefined) {
      if (requireType) {
        throw new TypeError(prefix + "Failed to read the 'type' property from 'RTCSessionDescriptionInit': Required member is undefined.");
      }
    } else {
      type = String(type);
      if (!SDP_TYPES.includes(type)) throw enumError(prefix, 'type', 'RTCSessionDescriptionInit', type, 'RTCSdpType');
    }

    const o = {};
    if (type !== undefined) o.type = type;
    if (d.sdp !== undefined) o.sdp = String(d.sdp);

    return o;
  }

  class RTCPeerConnectionImpl extends EventTarget {
    constructor(config) {
      const prefix = where('RTCPeerConnection');
      const cfg = readConfig(config, prefix);
      super();

      const r = lh.rtcCreate(engineConfig(cfg));
      if (!r[0]) throw errorOf({ name: r[1], message: r[2] }, prefix);

      this._id = r[0];
      this._config = cfg;
      this._closed = false;
      this._sig = 'stable';
      this._gathering = 'new';
      this._iceState = 'new';
      this._conn = 'new';
      this._desc = {
        currentLocalDescription: null,
        pendingLocalDescription: null,
        currentRemoteDescription: null,
        pendingRemoteDescription: null
      };
      this._descObjects = new Map();
      this._canTrickle = null;
      this._transceivers = new Map(); // engine id -> RTCRtpTransceiver, in the engine's order
      this._channels = new Map();     // engine handle -> RTCDataChannel
      this._dtls = new Map();         // engine key -> RTCDtlsTransport
      this._streams = new Map();      // remote stream id -> MediaStream
      this._trackBatch = [];          // remote tracks of the description being set (_flushTracks)
      this._sctp = null;
      this._routes = new Map();       // transceiver * 2 + (1 for a sender) -> FrameRoute (encoded transforms)
      this._ops = new Map();
      this._queue = [];
      this._negotiation = 0;
      this._hideAddresses = !(lh.permission && (lh.permission('camera', false) === 1 || lh.permission('microphone', false) === 1));

      this.onnegotiationneeded = null;
      this.onicecandidate = null;
      this.onsignalingstatechange = null;
      this.oniceconnectionstatechange = null;
      this.onconnectionstatechange = null;
      this.onicegatheringstatechange = null;
      this.onicecandidateerror = null;
      this.ontrack = null;
      this.ondatachannel = null;
      this.onaddstream = null;
      this.onremovestream = null;

      peers.set(this._id, this);
    }

    get localDescription() { return this._descObject(this._desc.pendingLocalDescription || this._desc.currentLocalDescription); }
    get currentLocalDescription() { return this._descObject(this._desc.currentLocalDescription); }
    get pendingLocalDescription() { return this._descObject(this._desc.pendingLocalDescription); }
    get remoteDescription() { return this._descObject(this._desc.pendingRemoteDescription || this._desc.currentRemoteDescription); }
    get currentRemoteDescription() { return this._descObject(this._desc.currentRemoteDescription); }
    get pendingRemoteDescription() { return this._descObject(this._desc.pendingRemoteDescription); }
    get signalingState() { return this._sig; }
    get iceGatheringState() { return this._gathering; }
    get iceConnectionState() { return this._iceState; }
    get connectionState() { return this._conn; }
    get canTrickleIceCandidates() { return this._canTrickle; }
    get sctp() { return this._sctp; }

    addIceCandidate(candidate = undefined, ok = undefined, fail = undefined) {
      const prefix = where('RTCPeerConnection', 'addIceCandidate');
      let p;

      if (candidate === undefined || candidate === null) {
        p = this._enqueue('addIceCandidate', null, prefix, true);
      } else {
        const c = candidate instanceof RTCIceCandidate ? candidate.toJSON() : candidate;
        if (typeof c !== 'object') {
          return Promise.reject(new TypeError(prefix + "The provided value is not of type '(RTCIceCandidateInit or RTCIceCandidate)'."));
        }

        const text = c.candidate === undefined || c.candidate === null ? '' : String(c.candidate);
        const mid = c.sdpMid === undefined || c.sdpMid === null ? null : String(c.sdpMid);
        const index = c.sdpMLineIndex === undefined || c.sdpMLineIndex === null ? null : c.sdpMLineIndex >>> 0;
        if (text && mid === null && index === null) {
          return Promise.reject(new TypeError(prefix + 'Candidate missing values for both sdpMid and sdpMLineIndex'));
        }

        const o = { candidate: text };
        if (mid !== null) o.sdpMid = mid;
        if (index !== null) o.sdpMLineIndex = index;

        p = this._enqueue('addIceCandidate', o, prefix);
      }

      if (typeof ok === 'function' || typeof fail === 'function') return callbacks(p, ok, fail);
      return p;
    }

    addStream(stream) {
      const prefix = where('RTCPeerConnection', 'addStream');
      if (!(stream instanceof global.MediaStream)) throw new TypeError(prefix + "parameter 1 is not of type 'MediaStream'.");
      checkedPeer(this, 'RTCPeerConnection', 'addStream');

      for (const t of stream.getTracks())
        if (!this._senderOf(t)) this.addTrack(t, stream);
    }

    addTrack(track, ...streams) {
      const prefix = where('RTCPeerConnection', 'addTrack');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');
      if (!(track instanceof global.MediaStreamTrack)) throw new TypeError(prefix + "parameter 1 is not of type 'MediaStreamTrack'.");

      for (const s of streams)
        if (!(s instanceof global.MediaStream)) {
          throw new TypeError(prefix + `parameter ${streams.indexOf(s) + 2} is not of type 'MediaStream'.`);
        }

      checkedPeer(this, 'RTCPeerConnection', 'addTrack');
      if (this._senderOf(track)) throw new DOMException(prefix + 'A sender already exists for the track.', 'InvalidAccessError');

      const r = parse(lh.rtcTrack(
        this._id,
        'addTrack',
        JSON.stringify(trackArgs(track, { streams: streams.map((s) => s.id) })),
        lh.trackOf(track)
      ));
      if (!r || r.error) throw errorOf(r && r.error, prefix);

      this._refresh();

      const t = this._transceivers.get(r.transceiver);
      if (!t) throw new DOMException(prefix + 'Failed to add the track.', 'OperationError');

      t._sender._track = track;
      return t._sender;
    }

    addTransceiver(trackOrKind, init = undefined) {
      const prefix = where('RTCPeerConnection', 'addTransceiver');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');

      const track = trackOrKind instanceof global.MediaStreamTrack ? trackOrKind : null;
      const kind = track ? track.kind : String(trackOrKind);
      if (!track && kind !== 'audio' && kind !== 'video') {
        throw new TypeError(prefix + "The argument provided as parameter 1 is not a valid MediaStreamTrack kind ('audio' or 'video').");
      }

      init = init || {};
      const direction = init.direction === undefined ? 'sendrecv' : String(init.direction);
      if (!DIRECTIONS.includes(direction) || direction === 'stopped') {
        throw enumError(prefix, 'direction', 'RTCRtpTransceiverInit', direction, 'RTCRtpTransceiverDirection');
      }

      const streams = init.streams === undefined ? [] : [...init.streams];
      for (const s of streams) {
        if (!(s instanceof global.MediaStream)) {
          throw new TypeError(
            prefix + "Failed to read the 'streams' property from 'RTCRtpTransceiverInit': Failed to convert value to 'MediaStream'."
          );
        }
      }

      const encodings = [];
      for (const e of init.sendEncodings === undefined ? [] : [...init.sendEncodings]) {
        const o = {};
        if (e.rid !== undefined) {
          o.rid = String(e.rid);
          if (!/^[A-Za-z0-9]{1,16}$/.test(o.rid)) throw new TypeError(prefix + 'Invalid rid value: ' + o.rid);
        }

        o.active = e.active === undefined ? true : !!e.active;
        if (e.maxBitrate !== undefined) o.maxBitrate = e.maxBitrate >>> 0;
        if (e.maxFramerate !== undefined) o.maxFramerate = +e.maxFramerate;

        if (e.scaleResolutionDownBy !== undefined) {
          o.scaleResolutionDownBy = +e.scaleResolutionDownBy;
          if (!(o.scaleResolutionDownBy >= 1)) {
            throw new RangeError(prefix + 'Attempted to set RtpParameters scale_resolution_down_by to an invalid value. It must be >= 1.0');
          }
        }

        if (e.scalabilityMode !== undefined) o.scalabilityMode = String(e.scalabilityMode);

        for (const k of ['priority', 'networkPriority']) {
          if (e[k] === undefined) continue;

          const v = String(e[k]);
          if (!PRIORITIES.includes(v)) throw enumError(prefix, k, 'RTCRtpEncodingParameters', v, 'RTCPriorityType');

          o[k] = v;
        }

        encodings.push(o);
      }

      if (encodings.length > 1 && encodings.some((e) => e.rid === undefined)) {
        throw new TypeError(prefix + 'Some but not all encodings have a rid.');
      }
      checkedPeer(this, 'RTCPeerConnection', 'addTransceiver');

      const args = trackArgs(track, { kind, direction, streams: streams.map((s) => s.id), sendEncodings: encodings });
      const r = parse(lh.rtcTrack(this._id, 'addTransceiver', JSON.stringify(args), track ? lh.trackOf(track) : 0));
      if (!r || r.error) throw errorOf(r && r.error, prefix);

      this._refresh();

      const t = this._transceivers.get(r.transceiver);
      if (!t) throw new DOMException(prefix + 'Failed to add the transceiver.', 'OperationError');

      if (track) t._sender._track = track;
      return t;
    }

    close() {
      if (this._closed) return;

      this._closed = true;
      this._sig = 'closed';
      this._iceState = 'closed';
      this._conn = 'closed';

      for (const t of this._transceivers.values()) {
        t._stopped = true;
        t._stopping = true;
        t._direction = 'stopped';
        t._current = null;

        if (t._receiver._track) lh.trackEnded(t._receiver._track);
        if (t._sender._dtmf && t._sender._dtmf._timer) {
          clearTimeout(t._sender._dtmf._timer);
          t._sender._dtmf._timer = 0;
        }
      }

      for (const c of this._channels.values())
        c._state = 'closed';
      this._channels.clear();

      for (const d of this._dtls.values())
        d._close();

      if (this._sctp) this._sctp._state = 'closed';

      for (const [, op] of this._ops)
        op.dead = true;
      this._ops.clear();

      this._queue = [];
      peers.delete(this._id);
      lh.rtcClose(this._id);
    }

    createAnswer(a = undefined, b = undefined, c = undefined) {
      const prefix = where('RTCPeerConnection', 'createAnswer');
      if (typeof a === 'function') return callbacks(this._create('createAnswer', c, prefix), a, b);
      return this._create('createAnswer', a, prefix);
    }

    createDTMFSender(track) {
      const prefix = where('RTCPeerConnection', 'createDTMFSender');
      if (!(track instanceof global.MediaStreamTrack)) throw new TypeError(prefix + "parameter 1 is not of type 'MediaStreamTrack'.");

      checkedPeer(this, 'RTCPeerConnection', 'createDTMFSender');

      const s = this._senderOf(track);
      if (!s) throw new DOMException(prefix + 'No RTCRtpSender is available for the track provided.', 'SyntaxError');
      if (!s._dtmf) throw new DOMException(prefix + 'The track provided is not an audio track.', 'SyntaxError');

      return s._dtmf;
    }

    createDataChannel(label, init = undefined) {
      const prefix = where('RTCPeerConnection', 'createDataChannel');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');

      label = String(label);
      init = init === undefined || init === null ? {} : init;

      const o = { label };
      // members in the dictionary's order: id, maxPacketLifeTime, maxRetransmits, negotiated, ordered, priority, protocol
      if (init.id !== undefined) o.id = enforceRange(init.id, 65535, prefix, 'id', 'RTCDataChannelInit', 'unsigned short');
      if (init.maxPacketLifeTime !== undefined) {
        o.maxPacketLifeTime = enforceRange(
          init.maxPacketLifeTime,
          65535,
          prefix,
          'maxPacketLifeTime',
          'RTCDataChannelInit',
          'unsigned short'
        );
      }
      if (init.maxRetransmits !== undefined) {
        o.maxRetransmits = enforceRange(init.maxRetransmits, 65535, prefix, 'maxRetransmits', 'RTCDataChannelInit', 'unsigned short');
      }

      o.negotiated = !!init.negotiated;
      o.ordered = init.ordered === undefined ? true : !!init.ordered;

      if (init.priority !== undefined) {
        const v = String(init.priority);
        if (!PRIORITIES.includes(v)) throw enumError(prefix, 'priority', 'RTCDataChannelInit', v, 'RTCPriorityType');

        o.priority = v;
      }

      o.protocol = init.protocol === undefined ? '' : String(init.protocol);

      checkedPeer(this, 'RTCPeerConnection', 'createDataChannel');
      if (o.maxPacketLifeTime !== undefined && o.maxRetransmits !== undefined) {
        throw new TypeError(prefix + 'RTCDataChannel cannot have both max retransmits and max lifetime');
      }
      if (o.negotiated && o.id === undefined) throw new TypeError(prefix + 'RTCDataChannel must have id set if negotiated is true');
      if (o.id === 65535) throw new TypeError(prefix + 'RTCDataChannel cannot have id 65535');

      const enc = new global.TextEncoder();
      if (enc.encode(label).length > 65535) throw new TypeError(prefix + 'RTCDataChannel label too long');
      if (enc.encode(o.protocol).length > 65535) throw new TypeError(prefix + 'RTCDataChannel protocol too long');

      const r = lh.rtcChannel(this._id, JSON.stringify(o));
      const props = parse(r[1]) || {};
      if (!r[0]) throw errorOf(props.error, prefix);

      const ch = new RTCDataChannel(KEY, this, r[0], props);
      this._channels.set(r[0], ch);
      return ch;
    }

    createOffer(a = undefined, b = undefined, c = undefined) {
      const prefix = where('RTCPeerConnection', 'createOffer');
      if (typeof a === 'function') return callbacks(this._create('createOffer', c, prefix), a, b);
      return this._create('createOffer', a, prefix);
    }

    getConfiguration() {
      const c = this._config;
      return {
        alwaysNegotiateDataChannels: false,
        bundlePolicy: c.bundlePolicy,
        certificates: c.certificates.slice(),
        encodedInsertableStreams: c.encodedInsertableStreams,
        iceCandidatePoolSize: c.iceCandidatePoolSize,
        iceServers: c.iceServers.map((s) => Object.assign({}, s, Array.isArray(s.urls) ? { urls: s.urls.slice() } : {})),
        iceTransportPolicy: c.iceTransportPolicy,
        rtcpMuxPolicy: c.rtcpMuxPolicy || 'require',
      };
    }

    getLocalStreams() {
      const out = [];
      for (const t of this._transceivers.values()) {
        const tr = t._sender._track;
        if (!tr) continue;

        for (const s of lh.streamsOfTrack ? lh.streamsOfTrack(tr) : [])
          if (!out.includes(s)) out.push(s);
      }

      return out;
    }

    getReceivers() {
      return [...this._transceivers.values()].filter((t) => !t._stopped).map((t) => t._receiver);
    }

    getRemoteStreams() {
      return [...this._streams.values()].filter((s) => s.getTracks().length);
    }

    getSenders() {
      return [...this._transceivers.values()].filter((t) => !t._stopped).map((t) => t._sender);
    }

    getStats(selector = undefined) {
      const prefix = where('RTCPeerConnection', 'getStats');

      if (typeof selector === 'function') selector = undefined;
      if (selector === undefined || selector === null) return this._stats({});
      if (!(selector instanceof global.MediaStreamTrack)) {
        return Promise.reject(new TypeError(prefix + "parameter 1 is not of type 'MediaStreamTrack'."));
      }

      const s = this._senderOf(selector);
      if (s) return this._stats({ sender: s._transceiver._id });

      for (const t of this._transceivers.values())
        if (t._receiver._track === selector) return this._stats({ receiver: t._id });

      return Promise.reject(new DOMException(prefix + 'There is no sender or receiver for the track.', 'InvalidAccessError'));
    }

    getTransceivers() {
      return [...this._transceivers.values()];
    }

    removeStream(stream) {
      if (!(stream instanceof global.MediaStream)) {
        throw new TypeError(where('RTCPeerConnection', 'removeStream') + "parameter 1 is not of type 'MediaStream'.");
      }

      checkedPeer(this, 'RTCPeerConnection', 'removeStream');

      for (const t of stream.getTracks()) {
        const s = this._senderOf(t);
        if (s) this.removeTrack(s);
      }
    }

    removeTrack(sender) {
      const prefix = where('RTCPeerConnection', 'removeTrack');
      if (arguments.length < 1) throw new TypeError(prefix + '1 argument required, but only 0 present.');
      if (!(sender instanceof RTCRtpSender)) throw new TypeError(prefix + "parameter 1 is not of type 'RTCRtpSender'.");

      checkedPeer(this, 'RTCPeerConnection', 'removeTrack');
      if (sender._transceiver._pc !== this) {
        throw new DOMException(prefix + 'The sender was not created by this peer connection.', 'InvalidAccessError');
      }

      if (!sender._track) return;

      const r = parse(lh.rtcQuery(this._id, 'removeTrack', JSON.stringify({ transceiver: sender._transceiver._id })));
      if (r && r.error) throw errorOf(r.error, prefix);

      sender._track = null;
      this._refresh();
    }

    restartIce() {
      if (!this._closed) lh.rtcQuery(this._id, 'restartIce', '{}');
    }

    setConfiguration(config = undefined) {
      const prefix = where('RTCPeerConnection', 'setConfiguration');
      const cfg = readConfig(config === undefined ? {} : config, prefix);
      checkedPeer(this, 'RTCPeerConnection', 'setConfiguration');

      const old = this._config;

      if (cfg.bundlePolicy !== old.bundlePolicy) {
        throw new DOMException(
          prefix + 'Attempted to modify the PeerConnection\'s configuration in an unsupported way.',
          'InvalidModificationError'
        );
      }

      if (
        config &&
        config.certificates !== undefined &&
        (cfg.certificates.length !== old.certificates.length || cfg.certificates.some((c, i) => c !== old.certificates[i]))
      ) {
        throw new DOMException(
          prefix + 'Attempted to modify the PeerConnection\'s configuration in an unsupported way.',
          'InvalidModificationError'
        );
      }

      if (this._desc.currentLocalDescription && cfg.iceCandidatePoolSize !== old.iceCandidatePoolSize) {
        throw new DOMException(
          prefix + 'Attempted to modify the PeerConnection\'s configuration in an unsupported way.',
          'InvalidModificationError'
        );
      }

      cfg.certificates = old.certificates;

      const r = parse(lh.rtcQuery(this._id, 'setConfiguration', engineConfig(cfg)));
      if (r && r.error) throw errorOf(r.error, prefix);

      this._config = cfg;
    }

    setLocalDescription(desc = undefined, ok = undefined, fail = undefined) {
      const prefix = where('RTCPeerConnection', 'setLocalDescription');

      let d;
      try {
        d = readDescription(desc, prefix, false);
      } catch (e) {
        return Promise.reject(e);
      }

      // no type, or an offer/answer without SDP: the implicit form
      const json = !d || !d.type || ((d.type === 'offer' || d.type === 'answer') && !d.sdp)
        ? (d && d.type === 'rollback' ? d : {})
        : d;

      const p = this._enqueue('setLocalDescription', json, prefix).then(() => undefined);

      return typeof ok === 'function' || typeof fail === 'function' ? callbacks(p, ok, fail) : p;
    }

    setRemoteDescription(desc, ok = undefined, fail = undefined) {
      const prefix = where('RTCPeerConnection', 'setRemoteDescription');
      if (arguments.length < 1) return Promise.reject(new TypeError(prefix + '1 argument required, but only 0 present.'));

      let d;
      try {
        d = readDescription(desc, prefix, true);
      } catch (e) {
        return Promise.reject(e);
      }

      if (!d) {
        return Promise.reject(new TypeError(
          prefix + "Failed to read the 'type' property from 'RTCSessionDescriptionInit': Required member is undefined."
        ));
      }

      if (d.sdp === undefined) d.sdp = '';

      const p = this._enqueue('setRemoteDescription', d, prefix).then(() => undefined);

      return typeof ok === 'function' || typeof fail === 'function' ? callbacks(p, ok, fail) : p;
    }

    static generateCertificate(alg) {
      return generateCertificate.apply(this, arguments);
    }

    static startDiagnosticLogging() { }
    static stopDiagnosticLogging() { }
    static cancelDiagnosticLogging() { }

    // internals

    _senderOf(track) {
      for (const t of this._transceivers.values())
        if (!t._stopped && t._sender._track === track) return t._sender;

      return null;
    }

    _descObject(d) {
      if (!d) return null;

      const key = d.type + '\n' + d.sdp;
      let o = this._descObjects.get(key);
      if (!o) {
        this._descObjects.clear();
        o = new RTCSessionDescription({ type: d.type, sdp: d.sdp });
        this._descObjects.set(key, o);
      }

      return o;
    }

    _create(method, options, prefix) {
      const o = {};
      if (options && typeof options === 'object') {
        if (options.iceRestart !== undefined) o.iceRestart = !!options.iceRestart;
        if (options.voiceActivityDetection !== undefined) o.voiceActivityDetection = !!options.voiceActivityDetection;

        // the legacy options: a number or a boolean
        for (const k of ['offerToReceiveAudio', 'offerToReceiveVideo'])
          if (options[k] !== undefined) o[k] = +options[k] ? 1 : 0;
      }

      return this._enqueue(method, o, prefix).then((r) => ({ type: r.description.type, sdp: r.description.sdp }));
    }

    _stats(selector) {
      if (this._closed) return Promise.resolve(statsReport([], this._hideAddresses));

      return this._call('getStats', JSON.stringify(selector), where('RTCPeerConnection', 'getStats'))
        .then((r) => statsReport(r.stats, this._hideAddresses));
    }

    // an operation outside the chain (getStats, setParameters)
    _call(method, json, prefix) {
      return new Promise((resolve, reject) => {
        const op = nextOp++;
        this._ops.set(op, { resolve, reject, prefix });
        lh.rtcCall(this._id, op, method, json);
      });
    }

    // createOffer, createAnswer, setLocalDescription, setRemoteDescription and addIceCandidate run one at a time
    _enqueue(method, args, prefix, nothing) {
      if (this._closed) return Promise.reject(closedError('RTCPeerConnection', method));

      return new Promise((resolve, reject) => {
        this._queue.push({ method, args, prefix, resolve, reject, nothing });
        if (this._queue.length === 1) this._runNext();
      });
    }

    _chained(fn) {
      return this._enqueue('', fn, '');
    }

    _runNext() {
      const job = this._queue[0];
      if (!job) {
        this._chainEmpty();
        return;
      }

      if (this._closed) return;

      if (!job.method) {
        // a page-side step in the chain (replaceTrack)
        Promise.resolve().then(job.args).then((v) => this._finish(job, true, v), (e) => this._finish(job, false, e));
        return;
      }

      if (job.nothing) {
        Promise.resolve().then(() => this._finish(job, true, undefined));
        return;
      }

      const op = nextOp++;
      this._ops.set(op, { job });
      lh.rtcCall(this._id, op, job.method, JSON.stringify(job.args));
    }

    _finish(job, ok, value) {
      if (this._queue[0] === job) this._queue.shift();

      if (ok) job.resolve(value);
      else job.reject(value);

      if (!this._closed) this._runNext();
    }

    _chainEmpty() {
      const id = this._negotiation;
      if (!id) return;

      this._negotiation = 0;
      this._negotiationNeeded(id);
    }

    _negotiationNeeded(id) {
      lh.queueTask(() => {
        if (this._closed) return;

        if (this._queue.length) {
          this._negotiation = id;
          return;
        }

        if (!lh.rtcNegotiation(this._id, id)) return;

        lh.dispatch(this, trust(new Event('negotiationneeded')));
      });
    }

    // the engine's state now, for a method that changed it synchronously (addTrack, addTransceiver, removeTrack)
    _refresh() {
      const st = parse(lh.rtcQuery(this._id, 'state', '{}'));
      if (st) this._apply(st, false);
    }

    _transport(d) {
      if (!d) return null;

      let t = this._dtls.get(d.key);
      if (!t) {
        t = new RTCDtlsTransport(KEY);
        this._dtls.set(d.key, t);
      }

      return t;
    }

    // a state snapshot: attributes first, then the events for what changed, in Chrome's order
    _apply(st, fire) {
      if (!st || this._closed) return;

      for (const k of Object.keys(this._desc))
        this._desc[k] = st[k] || null;

      if (st.canTrickleIceCandidates !== undefined) this._canTrickle = st.canTrickleIceCandidates;

      const order = new Map();
      for (const x of st.transceivers || []) {
        let t = this._transceivers.get(x.id);
        if (!t) {
          t = new RTCRtpTransceiver(KEY, this, x.id, x.kind);
          t._receiverTrackId = x.receiver && x.receiver.track;
        }

        order.set(x.id, t);
        t._mid = x.mid;
        t._current = x.currentDirection;
        if (!t._stopping) t._direction = x.direction;

        if (x.stopped && !t._stopped) {
          t._stopped = true;
          t._stopping = true;
          t._direction = 'stopped';
          t._current = null;
          if (t._receiver._track) lh.trackEnded(t._receiver._track);
        }

        const d = st.dtls && st.dtls[x.id];
        t._senderTransport = d ? this._transport(d.sender) : null;
        t._receiverTransport = d ? this._transport(d.receiver) : null;
      }

      // stopped transceivers leave the list once a description removed them
      this._transceivers = order;

      // a snapshot read outside an event (addTrack) leaves the states to their events, which are still on the way
      if (!fire) return;

      let sctpChanged = false;
      if (st.sctp) {
        if (!this._sctp) this._sctp = new RTCSctpTransport(KEY);
        const s = this._sctp;
        s._transport = this._transport(st.sctp.dtls);
        s._maxMessageSize = st.sctp.maxMessageSize;
        s._maxChannels = st.sctp.maxChannels;

        if (s._state !== st.sctp.state) {
          s._state = st.sctp.state;
          sctpChanged = true;
        }
      }

      const sig = st.signalingState;
      const gathering = st.iceGatheringState;
      const ice = st.iceConnectionState;
      const conn = st.connectionState;

      const changed = [];
      if (sig && sig !== this._sig) {
        this._sig = sig;
        changed.push('signalingstatechange');
      }
      if (gathering && gathering !== this._gathering) {
        this._gathering = gathering;
        changed.push('icegatheringstatechange');
      }
      if (ice && ice !== this._iceState) {
        this._iceState = ice;
        changed.push('iceconnectionstatechange');
      }
      if (conn && conn !== this._conn) {
        this._conn = conn;
        changed.push('connectionstatechange');
      }

      // the transports' own events come first, as Chrome's
      const seen = new Set();
      for (const x of st.transceivers || []) {
        const d = st.dtls && st.dtls[x.id];
        for (const side of d ? [d.sender, d.receiver] : []) {
          if (!side || seen.has(side.key)) continue;

          seen.add(side.key);
          this._transport(side)._update(side);
        }
      }

      if (st.sctp && st.sctp.dtls && !seen.has(st.sctp.dtls.key)) this._transport(st.sctp.dtls)._update(st.sctp.dtls);
      if (sctpChanged) lh.dispatch(this._sctp, trust(new Event('statechange')));

      for (const type of changed) {
        if (this._closed) return;

        lh.dispatch(this, trust(new Event(type)));

        if (type === 'icegatheringstatechange' && this._gathering === 'complete') {
          lh.dispatch(this, trust(new RTCPeerConnectionIceEvent('icecandidate', { candidate: null })));
        }
      }
    }

    // A remote description's new tracks, as Chrome: every track joins its streams first, then a track event fires for
    // each, then the promise settles; so e.streams[0] in the first ontrack already has the audio and the video track
    // (pages set srcObject or make a MediaStreamAudioSourceNode right there)
    _flushTracks() {
      const batch = this._trackBatch;
      if (!batch.length) return;

      this._trackBatch = [];

      const events = [];
      const added = [];

      for (const j of batch) {
        if (j.state) this._apply(j.state, true);

        const t = this._transceivers.get(j.transceiver);
        if (!t) continue;

        const track = t._receiver.track;
        const streams = [];
        for (const id of j.streams || []) {
          if (!id || id === '-') continue;

          let s = this._streams.get(id);
          const fresh = !s;
          if (fresh) {
            s = new global.MediaStream();
            lh.setStreamId(s, id);
            this._streams.set(id, s);
            added.push(s);
          }

          if (!s.getTracks().includes(track)) lh.streamAddTrack(s, track, !fresh);
          streams.push(s);
        }

        events.push({ receiver: t._receiver, track, streams, transceiver: t });
      }

      // the legacy "addstream" (onaddstream, e.stream) for each new remote stream, before the track events as Blink
      for (const stream of added) {
        if (this._closed) return;

        if (global.MediaStreamEvent) lh.dispatch(this, trust(new global.MediaStreamEvent('addstream', { stream })));
      }

      for (const init of events) {
        if (this._closed) return;

        lh.dispatch(this, trust(new RTCTrackEvent('track', init)));
      }
    }

    _event(type, op, channel, data, number, json) {
      switch (type) {
        case 'frame': {
          // an encoded frame: op 1 = of the sender, channel = the transceiver, number = the frame's id
          const route = this._routes.get(channel * 2 + op);
          const j = route && parse(json);

          // the transform was taken off meanwhile: the frame goes on as it is
          if (!j) {
            lh.rtcFrame(this._id, channel, op === 1, number, data);
            return;
          }

          route.push(frameState(this._id, channel, op === 1, number, data, j));
          return;
        }

        case 'done': {
          const r = parse(data) || { ok: false, error: { name: 'OperationError', message: 'Bad answer' } };
          const entry = this._ops.get(op);
          if (!entry) return;

          this._ops.delete(op);
          if (r.state) this._apply(r.state, true);
          this._flushTracks();

          if (entry.job) {
            if (r.ok) this._finish(entry.job, true, r);
            else this._finish(entry.job, false, errorOf(r.error, entry.job.prefix));
          } else if (r.ok) entry.resolve(r);
          else entry.reject(errorOf(r.error, entry.prefix));

          return;
        }

        case 'state':
          this._apply(parse(data), true);
          return;

        case 'candidate': {
          const j = parse(data);
          if (!j) return;

          if (/ [0-9a-f-]{36}\.local /i.test(j.candidate)) this._hideAddresses = true;

          const c = new RTCIceCandidate({
            candidate: j.candidate,
            sdpMid: j.sdpMid,
            sdpMLineIndex: j.sdpMLineIndex,
            usernameFragment: j.usernameFragment
          });
          if (j.url) c._url = j.url;

          // the local description now lists it: the engine sends it along (an older engine doesn't, then it is asked for)
          if ('pendingLocalDescription' in j) {
            this._desc.currentLocalDescription = j.currentLocalDescription || null;
            this._desc.pendingLocalDescription = j.pendingLocalDescription || null;
          } else {
            this._refreshDescriptions();
          }

          lh.dispatch(this, trust(new RTCPeerConnectionIceEvent('icecandidate', { candidate: c, url: j.url || null })));
          return;
        }

        case 'candidateerror': {
          const j = parse(data);
          if (!j) return;

          lh.dispatch(this, trust(new RTCPeerConnectionIceErrorEvent('icecandidateerror', {
            address: j.address || null,
            port: j.address ? j.port : null,
            url: j.url,
            errorCode: j.errorCode,
            errorText: j.errorText,
          })));
          return;
        }

        case 'negotiationneeded':
          if (this._queue.length) {
            this._negotiation = number;
            return;
          }

          this._negotiationNeeded(number);
          return;

        case 'track': {
          // held until the description that made it is done: see _flushTracks
          const j = parse(data);
          if (j) this._trackBatch.push(j);
          return;
        }

        case 'removetrack': {
          const j = parse(data);
          const t = j && this._transceivers.get(j.transceiver);
          if (!t || !t._receiver._track) return;

          const track = t._receiver._track;
          lh.trackMuted(track, true);

          for (const [id, s] of this._streams) {
            if (!s.getTracks().includes(track)) continue;

            lh.streamRemoveTrack(s, track, true);
            if (s.getTracks().length) continue;

            this._streams.delete(id);
            if (global.MediaStreamEvent) lh.dispatch(this, trust(new global.MediaStreamEvent('removestream', { stream: s })));
          }

          return;
        }

        case 'unmute': {
          const j = parse(data);
          const t = j && this._transceivers.get(j.transceiver);
          if (t && t._receiver._track) lh.trackMuted(t._receiver._track, false);
          return;
        }

        case 'datachannel': {
          const props = parse(data) || {};
          const open = props.readyState === 'open';
          if (open) props.readyState = 'connecting';

          const ch = new RTCDataChannel(KEY, this, channel, props);
          this._channels.set(channel, ch);

          lh.dispatch(this, trust(new RTCDataChannelEvent('datachannel', { channel: ch })));
          if (open) ch._setState('open', props);
          return;
        }

        case 'dcstate': {
          const ch = this._channels.get(channel);
          const j = parse(data);
          if (ch && j) ch._setState(j.readyState, j);
          return;
        }

        case 'dcmessage': {
          const ch = this._channels.get(channel);
          if (ch) ch._message(data, typeof data !== 'string');
          return;
        }

        case 'dcbuffered': {
          const ch = this._channels.get(channel);
          if (ch) ch._bufferedFell(number);
          return;
        }
      }
    }

    _refreshDescriptions() {
      const st = parse(lh.rtcQuery(this._id, 'state', '{}'));
      if (st) {
        for (const k of Object.keys(this._desc))
          this._desc[k] = st[k] || null;
      }
    }
  }

  lh.rtcEvent = function (peer, type, op, channel, data, number, json) {
    const pc = peers.get(peer);
    if (pc && !pc._closed) pc._event(type, op, channel, data, number, json);
  };

  // Chrome's constructor message when called without new; subclasses construct the real class
  function RTCPeerConnection(config) {
    if (new.target === undefined) {
      throw new TypeError(
        "Failed to construct 'RTCPeerConnection': Please use the 'new' operator, this DOM object constructor cannot be called as a function."
      );
    }

    return Reflect.construct(RTCPeerConnectionImpl, arguments, new.target);
  }

  RTCPeerConnection.prototype = RTCPeerConnectionImpl.prototype;
  defProp(RTCPeerConnection, 'prototype', { writable: false, enumerable: false, configurable: false });
  defProp(RTCPeerConnectionImpl.prototype, 'constructor', {
    value: RTCPeerConnection,
    writable: true,
    enumerable: false,
    configurable: true
  });
  Object.setPrototypeOf(RTCPeerConnection, EventTarget);

  for (const k of ['generateCertificate', 'startDiagnosticLogging', 'stopDiagnosticLogging', 'cancelDiagnosticLogging']) {
    defProp(RTCPeerConnection, k, { value: RTCPeerConnectionImpl[k], writable: true, enumerable: true, configurable: true });
  }

  defProp(RTCPeerConnection, 'length', { value: 0, configurable: true });

  const classes = {
    RTCPeerConnection, RTCSessionDescription, RTCIceCandidate, RTCRtpTransceiver, RTCRtpSender, RTCRtpReceiver, RTCDtlsTransport,
    RTCIceTransport, RTCSctpTransport, RTCDataChannel, RTCStatsReport, RTCCertificate, RTCDTMFSender, RTCError, RTCErrorEvent,
    RTCTrackEvent, RTCPeerConnectionIceEvent, RTCPeerConnectionIceErrorEvent, RTCDataChannelEvent, RTCDTMFToneChangeEvent,
    RTCEncodedVideoFrame, RTCEncodedAudioFrame, RTCRtpScriptTransform,
  };
  for (const [name, cls] of Object.entries(classes)) {
    defProp(cls.prototype, Symbol.toStringTag, { value: name, configurable: true });
    defProp(global, name, { value: cls, writable: true, configurable: true });
  }

  global.webkitRTCPeerConnection = RTCPeerConnection;

  // A dedicated worker (06-worker calls this): RTCRtpScriptTransformer and the rtctransform event, which fires when a
  // page's RTCRtpScriptTransform names this worker. RTCRtpScriptTransform itself is the window's.
  lh.rtcWorkerInit = function () {
    delete global.RTCRtpScriptTransform;

    class RTCRtpScriptTransformer {
      constructor(key, d) {
        if (key !== KEY) throw new TypeError('Illegal constructor');

        this._readable = d.readable;
        this._writable = d.writable;
        this._options = d.options;
        this._port = d.port;
        this._waits = new Map();
        this._seq = 0;
        if (d.port) {
          d.port.onmessage = (e) => {
            const m = e.data;
            const w = this._waits.get(m.id);
            if (!w) return;

            this._waits.delete(m.id);
            if (m.error) w[1](new DOMException(m.error.message, m.error.name));
            else w[0](m.value);
          };
        }
      }

      get readable() { return this._readable; }
      get writable() { return this._writable; }
      get options() { return this._options; }

      generateKeyFrame(rid = undefined) {
        return this._ask({ t: 'key', rid: rid === undefined ? undefined : String(rid) });
      }

      sendKeyFrameRequest() {
        return this._ask({ t: 'request' });
      }

      _ask(m) {
        return new Promise((resolve, reject) => {
          if (!this._port) return reject(new DOMException('Not attached to a sender or receiver', 'InvalidStateError'));

          const id = ++this._seq;
          this._waits.set(id, [resolve, reject]);
          this._port.postMessage(Object.assign({ id }, m));
        });
      }
    }

    class RTCTransformEvent extends Event {
      constructor(key, transformer) {
        if (key !== KEY) throw new TypeError("Failed to construct 'RTCTransformEvent': Illegal constructor");

        super('rtctransform');
        this._transformer = transformer;
      }

      get transformer() { return this._transformer; }
    }

    for (const [name, cls] of Object.entries({ RTCRtpScriptTransformer, RTCTransformEvent })) {
      defProp(cls.prototype, Symbol.toStringTag, { value: name, configurable: true });
      defProp(global, name, { value: cls, writable: true, configurable: true });
    }

    let handler = null;
    defProp(global, 'onrtctransform', {
      get: () => handler,
      set: (v) => {
        handler = typeof v === 'function' ? v : null;
      },
      configurable: true,
      enumerable: true
    });

    lh.rtcTransformArrived = (d) => {
      const t = new RTCRtpScriptTransformer(KEY, d);
      lh.dispatch(global, trust(new RTCTransformEvent(KEY, t)));
    };

    lh.rtcTransformKey = TRANSFORM_MSG;
  };
})(globalThis);
