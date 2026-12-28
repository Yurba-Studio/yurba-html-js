// A track holds its device until stop() or until the page goes away.
'use strict';
(function (global) {
  // recorder_call in js_codes.h
  const RECORDER_CALL = { start: 0, flush: 1, pause: 2, resume: 3, stop: 4 };

  const lh = global.__yh;
  const { setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame } = lh.ownTimers;
  if (!lh.captureOpen) return;

  const defProp = Object.defineProperty;
  const { trust } = lh;
  const DOMException = global.DOMException;
  const Event = global.Event;
  const EventTarget = global.EventTarget;

  const KEY = {};
  const DEVICE_KIND = ['videoinput', 'audioinput', 'audiooutput'];

  function uuid() {
    return lh.randomUUID();
  }

  function illegal(name) {
    return new TypeError(`Failed to construct '${name}': Illegal constructor`);
  }

  class OverconstrainedError extends DOMException {
    constructor(constraint, message) {
      super(message || '', 'OverconstrainedError');
      this._constraint = String(constraint);
    }

    get constraint() { return this._constraint; }
  }

  class MediaDeviceInfo {
    constructor(key, kind, id, label, group) {
      if (key !== KEY) throw illegal('MediaDeviceInfo');
      this._kind = kind;
      this._id = id;
      this._label = label;
      this._group = group;
    }

    get deviceId() { return this._id; }
    get kind() { return this._kind; }
    get label() { return this._label; }
    get groupId() { return this._group; }

    toJSON() {
      return { deviceId: this._id, kind: this._kind, label: this._label, groupId: this._group };
    }
  }

  class InputDeviceInfo extends MediaDeviceInfo {
    getCapabilities() {
      if (!this._id) return {};

      return this._kind === 'videoinput'
        ? {
          deviceId: this._id,
          groupId: this._group,
          width: { min: 1, max: 4096 },
          height: { min: 1, max: 2160 },
          frameRate: { min: 1, max: 60 },
          aspectRatio: { min: 1 / 2160, max: 4096 },
          facingMode: [],
          resizeMode: ['none', 'crop-and-scale']
        }
        : {
          deviceId: this._id,
          groupId: this._group,
          autoGainControl: [true, false],
          channelCount: { min: 1, max: 2 },
          echoCancellation: [true, false],
          latency: { min: 0.01, max: 0.012 },
          noiseSuppression: [true, false],
          sampleRate: { min: 8000, max: 48000 },
          sampleSize: { min: 16, max: 16 }
        };
    }
  }

  // without permission the host gives no ids, and the page sees one unnamed device per kind
  function devices() {
    let list = [];
    try {
      list = lh.captureDevices() || [];
    } catch (e) { }

    const out = [];

    for (let k = 0; k < 3; k++) {
      const of = list.filter((d) => d[0] === k);
      if (!of.length) continue;

      if (!of[0][1]) {
        out.push([k, '', '', '', false]);
        continue;
      }

      // the default microphone and speaker are also listed first as "default"
      const def = of.find((d) => d[4]);
      if (k > 0 && def) out.push([k, 'default', 'Default - ' + def[2], def[3], true]);

      for (const d of of)
        out.push(d);
    }

    return out;
  }

  const liveTracks = new Set();
  let endedPoll = 0;

  // polled every second while any track is live
  function watchEnded() {
    if (endedPoll || !liveTracks.size) return;

    endedPoll = setInterval(() => {
      for (const t of [...liveTracks]) {
        const info = lh.captureInfo(t._id);
        if (!info || info[1]) t._end(true);
      }

      if (!liveTracks.size) {
        clearInterval(endedPoll);
        endedPoll = 0;
      }
    }, 1000);
  }

  lh.capturing = () => liveTracks.size > 0;

  lh.captureStopAll = () => {
    for (const t of [...liveTracks])
      t._end(true);
  };

  class MediaStreamTrack extends EventTarget {
    // remote: a peer connection's incoming track (its id comes from the connection; muted until media flows)
    constructor(key, id, kind, constraints, remote) {
      if (key !== KEY) throw illegal('MediaStreamTrack');

      super();

      this._id = id;
      this._kind = kind;
      this._uuid = remote ? remote.uuid : uuid();
      this._enabled = true;
      this._state = 'live';
      this._constraints = constraints || {};
      this._hint = '';
      this._remote = !!remote && !remote.fed;
      this._muted = this._remote;

      this.onended = null;
      this.onmute = null;
      this.onunmute = null;

      // fed by the page (canvas.captureStream(), a MediaStreamAudioDestinationNode): no device to watch
      if (remote && remote.fed) {
        this._fed = true;
        // what feeds it, kept alive with the track (a MediaStreamAudioDestinationNode)
        this._owner = remote.owner || null;

        const info = lh.captureInfo(id);
        this._label = info ? info[6] : '';
        return;
      }

      if (remote) {
        this._label = 'remote ' + kind;
        this._device = remote.device || uuid();
        return;
      }

      const info = lh.captureInfo(id);
      this._label = info ? info[6] : '';
      liveTracks.add(this);
      watchEnded();
    }

    get kind() { return this._kind; }
    get id() { return this._uuid; }
    get label() { return this._label; }
    get enabled() { return this._enabled; }

    set enabled(v) {
      this._enabled = !!v;
      if (this._state === 'live' && lh.captureEnable) lh.captureEnable(this._id, this._enabled);
    }

    get muted() { return this._muted; }
    get readyState() { return this._state; }
    get contentHint() { return this._hint; }

    set contentHint(v) {
      v = String(v);
      const ok = this._kind === 'video' ? ['', 'motion', 'detail', 'text'] : ['', 'speech', 'speech-recognition', 'music'];

      if (!ok.includes(v) || v === this._hint) return;

      this._hint = v;
      if (lh.trackHintChanged) lh.trackHintChanged(this);
    }

    get stats() { return undefined; }

    stop() {
      this._end(false);
    }

    // a microphone opened as the default device says 'default' as its deviceId, as Chrome (enumerateDevices lists it)
    _asDefault() {
      this._default = true;
      return this;
    }

    // event is true when the device went away; stop() fires no 'ended'
    _end(event) {
      if (this._state === 'ended') return;

      this._state = 'ended';
      liveTracks.delete(this);
      lh.captureStop(this._id);

      for (const s of streamsOf(this))
        s._trackEnded();

      if (event) lh.dispatch(this, trust(new Event('ended')));
    }

    clone() {
      if (this._state === 'ended') {
        // a copy of the state only: listeners and on* handlers stay with the original
        const t = Object.create(MediaStreamTrack.prototype);
        for (const k of Object.getOwnPropertyNames(this))
          if (k[0] === '_') t[k] = this[k];

        // fields hidden by 23-shape.js live in the state object
        const state = this[lh.privateSymbol('lh.state', true)];
        if (state) {
          for (const k of Object.keys(state))
            if (k[0] === '_') t[k] = state[k];
        }

        t._uuid = uuid();
        t.onended = null;
        t.onmute = null;
        t.onunmute = null;

        return t;
      }

      const id = lh.captureClone ? lh.captureClone(this._id) : 0;
      if (!id) return this;

      const t = new MediaStreamTrack(
        KEY,
        id,
        this._kind,
        this._constraints,
        this._remote
          ? { uuid: uuid(), device: this._device }
          : this._fed ? { uuid: uuid(), fed: true, owner: this._owner } : null
      );

      t._muted = this._muted;
      t.enabled = this._enabled;
      if (this._controls) t._controls = Object.assign({}, this._controls);

      return this._default ? t._asDefault() : t;
    }

    getSettings() {
      if (this._remote) return this._remoteSettings();

      const i = lh.captureInfo(this._id);
      if (!i) return this._settings || {};

      // i[15] is set for a screen or window from getDisplayMedia. A microphone goes through audio processing (echo
      // cancellation on), which in Chrome makes it mono at 48 kHz whatever the device is.
      const s = i[15]
        ? {
          aspectRatio: i[3] ? i[2] / i[3] : 0,
          cursor: 'always',
          deviceId: i[5],
          displaySurface: i[15],
          frameRate: i[4],
          height: i[3],
          logicalSurface: true,
          resizeMode: 'crop-and-scale',
          width: i[2]
        }
        : this._kind === 'video'
          ? sortKeys(Object.assign({
            aspectRatio: i[3] ? i[2] / i[3] : 0,
            deviceId: i[5],
            frameRate: i[4],
            groupId: i[7],
            height: i[3],
            resizeMode: 'none',
            width: i[2]
          }, this._cameraControls(i)))
          : {
            autoGainControl: true,
            channelCount: 1,
            deviceId: this._default ? 'default' : i[5],
            echoCancellation: true,
            groupId: i[7],
            latency: 0.01,
            noiseSuppression: true,
            sampleRate: 48000,
            sampleSize: 16,
            voiceIsolation: false
          };

      this._settings = s;
      return Object.assign({}, s);
    }

    // exposure and focus as the page set them (i[16..23]: exposure time and focus distance min, max, step, value)
    _cameraControls(i) {
      if (!this._controls) {
        this._controls = {};

        if (i[18] > 0) Object.assign(this._controls, { exposureMode: 'manual', exposureTime: i[19] });
        if (i[22] > 0) Object.assign(this._controls, { focusDistance: i[23], focusMode: 'manual' });
      }

      return this._controls;
    }

    // applyConstraints for the camera controls; an exact value the camera can't take rejects
    _applyControls(c) {
      const i = lh.captureInfo(this._id);
      if (!i || this._kind !== 'video' || i[15]) return null;

      const ctl = Object.assign({}, this._cameraControls(i));
      const next = Object.assign({}, ctl);

      const ranges = { exposureTime: [i[16], i[17], i[18]], focusDistance: [i[20], i[21], i[22]] };
      const modes = { exposureMode: 'exposureTime', focusMode: 'focusDistance' };
      const sets = [c].concat(Array.isArray(c.advanced) ? c.advanced : []);

      for (let n = 0; n < sets.length; n++) {
        const set = sets[n];
        if (!set || typeof set !== 'object') continue;

        for (const key of ['exposureMode', 'exposureTime', 'focusDistance', 'focusMode']) {
          let v = set[key];
          if (v === undefined) continue;

          const exact = v && typeof v === 'object' && v.exact !== undefined;
          if (v && typeof v === 'object') v = v.exact !== undefined ? v.exact : v.ideal;
          if (v === undefined) continue;

          const has = key in ctl;

          if (key in modes) {
            const ok = has && (v === 'manual' || v === 'continuous');
            if (!ok) {
              if (n === 0 && exact) return new OverconstrainedError(key, 'Cannot satisfy constraints');
              continue;
            }

            next[key] = v;
            continue;
          }

          const [min, max, step] = ranges[key];
          const x = Number(v);

          if (!has || !isFinite(x) || (exact && (x < min || x > max))) {
            if (n === 0 && exact) return new OverconstrainedError(key, 'Cannot satisfy constraints');
            continue;
          }

          next[key] = Math.min(max, Math.max(min, min + Math.round((x - min) / step) * step));
        }
      }

      this._controls = next;
      this._settings = null;

      return null;
    }

    getCapabilities() {
      if (this._remote) {
        return this._kind === 'audio'
          ? {
            autoGainControl: [false],
            deviceId: this._device,
            echoCancellation: [false],
            noiseSuppression: [false],
            sampleSize: { max: 16, min: 16 },
            voiceIsolation: [false]
          }
          : { deviceId: this._device };
      }

      const i = lh.captureInfo(this._id);
      if (!i) return {};

      if (i[15]) {
        return {
          aspectRatio: range(1 / Math.max(1, i[3]), Math.max(1, i[2])),
          cursor: ['always'],
          deviceId: i[5],
          displaySurface: i[15],
          frameRate: range(0, 60),
          height: range(1, i[3]),
          logicalSurface: true,
          resizeMode: ['none', 'crop-and-scale'],
          width: range(1, i[2])
        };
      }

      if (this._kind === 'video') {
        const c = {
          aspectRatio: range(1 / Math.max(1, i[13]), Math.max(1, i[11])),
          deviceId: i[5],
          facingMode: [],
          frameRate: range(0, i[14] || i[4]),
          groupId: i[7],
          height: range(1, i[13] || i[3]),
          resizeMode: ['none', 'crop-and-scale'],
          width: range(1, i[11] || i[2])
        };

        if (i[18] > 0) Object.assign(c, { exposureMode: ['manual', 'continuous'], exposureTime: range(i[16], i[17], i[18]) });
        if (i[22] > 0) Object.assign(c, { focusDistance: range(i[20], i[21], i[22]), focusMode: ['manual', 'continuous'] });

        return sortKeys(c);
      }

      // the device's own rate and channels next to the 48 kHz mono of audio processing, as Chrome reports them
      return {
        autoGainControl: [true, false],
        channelCount: range(1, Math.max(1, i[9])),
        deviceId: this._default ? 'default' : i[5],
        echoCancellation: [true, false, 'remote-only', 'all'],
        groupId: i[7],
        latency: range(0.01, 0.01),
        noiseSuppression: [true, false],
        sampleRate: range(Math.min(i[8] || 48000, 48000), Math.max(i[8] || 48000, 48000)),
        sampleSize: range(16, 16),
        voiceIsolation: [false]
      };
    }

    getConstraints() {
      return Object.assign({}, this._constraints);
    }

    // what Chrome reports for a received track: the decoded size and rate for video, little for audio
    _remoteSettings() {
      if (this._kind === 'audio') return { deviceId: this._device, sampleSize: 16 };

      const i = this._state === 'live' ? lh.captureInfo(this._id) : null;
      const s = { deviceId: this._device };

      if (i && i[2] && i[3]) Object.assign(s, {
        aspectRatio: i[2] / i[3],
        frameRate: i[4],
        height: i[3],
        resizeMode: 'none',
        width: i[2]
      });

      return s;
    }

    // a new camera size reopens the device; the track and its streams continue
    applyConstraints(c) {
      c = c && typeof c === 'object' ? c : {};
      if (this._state === 'ended') return Promise.resolve();

      if (!this._remote) {
        const bad = this._applyControls(c);
        if (bad) return Promise.reject(bad);
      }

      const want = parseTrack(c, this._kind === 'video');

      // a track the page feeds has no device to open again
      if (this._fed || this._kind !== 'video' || (!want.width && !want.height && !want.frameRate)) {
        this._constraints = c;
        return Promise.resolve();
      }

      const cur = lh.captureInfo(this._id);
      if (
        cur &&
        (!want.width || want.width === cur[2]) &&
        (!want.height || want.height === cur[3]) &&
        (!want.frameRate || Math.abs(want.frameRate - cur[4]) < 1)
      ) {
        this._constraints = c;
        return Promise.resolve();
      }

      return openDevice(0, cur ? cur[5] : '', want).then((id) => {
        const fail = unsatisfied(id, want);
        if (fail) {
          lh.captureStop(id);
          throw new OverconstrainedError(fail, 'Cannot satisfy constraints');
        }

        // stopped while the device opened
        if (this._state === 'ended') {
          lh.captureStop(id);
          return;
        }

        lh.captureStop(this._id);
        this._id = id;
        if (!this._enabled && lh.captureEnable) lh.captureEnable(id, false);
        this._constraints = c;

        for (const s of streamsOf(this))
          s._reattach();
      });
    }
  }

  // canvas.captureStream(frameRate): the canvas's pixels on each animation frame, at most frameRate a second; with
  // frameRate 0 only when requestFrame() asks. 2D canvases; a WebGL canvas gives no frames.
  class CanvasCaptureMediaStreamTrack extends MediaStreamTrack {
    get canvas() { return this._canvas; }

    requestFrame() {
      this._wanted = true;
    }

    _feed(canvas, rate) {
      this._canvas = canvas;
      this._rate = rate;
      this._last = -1e9;
      this._wanted = true;
      this._tainted = false;
    }
  }

  function feedCanvas(t) {
    if (t._state === 'ended') return;

    const c = t._canvas;
    const now = global.performance.now();
    const due = t._rate === undefined || (t._rate === 0 ? t._wanted : now - t._last >= 1000 / t._rate - 2);
    const id = c._canvasId;

    if (due && id && c.width && c.height && !t._tainted) {
      t._wanted = false;
      t._last = now;
      // a canvas that stopped being origin-clean gives no more frames
      if (!lh.canvasFrame(t._id, id, c.width, c.height)) t._tainted = true;
    }

    requestAnimationFrame(() => feedCanvas(t));
  }

  if (global.HTMLCanvasElement) Object.defineProperty(global.HTMLCanvasElement.prototype, 'captureStream', {
    configurable: true,
    writable: true,
    enumerable: true,
    value: function captureStream(frameRate) {
      let rate;
      if (arguments.length && frameRate !== undefined) {
        rate = Number(frameRate);
        if (!(rate >= 0)) {
          throw new DOMException(
            "Failed to execute 'captureStream' on 'HTMLCanvasElement': Given frame rate is not supported.",
            'NotSupportedError'
          );
        }
      }

      const id = this._canvasId;
      if (id && lh.canvasTainted && lh.canvasTainted(id)) {
        throw new DOMException(
          "Failed to execute 'captureStream' on 'HTMLCanvasElement': Canvas is not origin-clean.",
          'SecurityError'
        );
      }

      const label = uuid();
      const t = new CanvasCaptureMediaStreamTrack(KEY, lh.captureCanvas(label, rate || 0), 'video', {}, { uuid: label, fed: true });
      t._feed(this, rate);
      feedCanvas(t);

      return new MediaStream([t]);
    }
  });

  // video.captureStream(): the element's picture through a canvas of its own, a new frame whenever the element shows
  // one. Before the element has a picture the stream is empty and gets its track (with an "addtrack" event, as Chrome)
  // once it does. No audio track yet.
  function feedVideo(t, v) {
    if (t._state === 'ended') return;

    const w = v.videoWidth;
    const h = v.videoHeight;
    const c = t._canvas;

    // frames come while it plays, as Chrome's (a paused element gives none, not even the one it shows)
    if (w && h && !v.paused && v.readyState >= 2 && (v.currentTime !== t._time || c.width !== w || c.height !== h)) {
      if (c.width !== w) c.width = w;
      if (c.height !== h) c.height = h;
      t._time = v.currentTime;

      try {
        t._ctx.drawImage(v, 0, 0, w, h);
      } catch (e) {
        // not decodable yet
      }

      if (c._canvasId && !lh.canvasFrame(t._id, c._canvasId, w, h)) {
        t._end(true);
        return;
      }
    }

    requestAnimationFrame(() => feedVideo(t, v));
  }

  if (global.HTMLMediaElement) Object.defineProperty(global.HTMLMediaElement.prototype, 'captureStream', {
    configurable: true,
    writable: true,
    enumerable: true,
    value: function captureStream() {
      const v = this;
      const stream = new MediaStream([]);
      if (v.localName !== 'video') return stream;

      const start = (fire) => {
        if (!v.videoWidth || !v.videoHeight) return false;

        const label = uuid();
        const t = new MediaStreamTrack(KEY, lh.captureCanvas(label, 0), 'video', {}, { uuid: label, fed: true });

        t._canvas = global.document.createElement('canvas');
        t._ctx = t._canvas.getContext('2d');
        t._time = -1;

        lh.streamAddTrack(stream, t, fire);
        feedVideo(t, v);

        return true;
      };

      if (!start(false)) {
        const later = () => {
          if (start(true)) {
            for (const e of ['loadeddata', 'resize', 'playing'])
              v.removeEventListener(e, later);
          }
        };

        for (const e of ['loadeddata', 'resize', 'playing'])
          v.addEventListener(e, later);
      }

      return stream;
    }
  });

  // MediaStreamTrackGenerator: a track the page writes into (VideoFrames or AudioData on .writable). Video goes through a
  // canvas like canvas.captureStream(); audio plays through a Web Audio graph into a MediaStreamAudioDestinationNode
  // whose track this one shares.
  class MediaStreamTrackGenerator extends MediaStreamTrack {
    constructor(init) {
      if (!arguments.length) {
        throw lh.bindingError(TypeError, "Failed to construct 'MediaStreamTrackGenerator': ", "1 argument required, but only 0 present.");
      }

      const kind = typeof init === 'string' ? init : init && typeof init === 'object' ? init.kind : undefined;

      if (kind === undefined && typeof init === 'object') {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'MediaStreamTrackGenerator': ",
          "Failed to read the 'kind' property from 'MediaStreamTrackGeneratorInit': Required member is undefined."
        );
      }
      if (kind !== 'audio' && kind !== 'video') {
        throw new TypeError("Failed to construct 'MediaStreamTrackGenerator': Invalid track generator kind");
      }

      const label = uuid();

      if (kind === 'video') {
        super(KEY, lh.captureCanvas(label, 0), 'video', {}, { uuid: label, fed: true });

        const canvas = global.document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        this._writable = new global.WritableStream({
          write: (frame) => {
            if (!global.VideoFrame || !(frame instanceof global.VideoFrame)) throw new TypeError('Invalid video frame');

            const w = frame.displayWidth;
            const h = frame.displayHeight;

            if (this._state !== 'ended' && w && h) {
              if (canvas.width !== w) canvas.width = w;
              if (canvas.height !== h) canvas.height = h;
              ctx.drawImage(frame, 0, 0, w, h);
              if (canvas._canvasId) lh.canvasFrame(this._id, canvas._canvasId, w, h);
            }

            frame.close();
          },
        });
        return;
      }

      const actx = new global.AudioContext({ sampleRate: 48000 });
      const dest = actx.createMediaStreamDestination();
      super(KEY, dest.stream.getAudioTracks()[0]._id, 'audio', {}, { uuid: label, fed: true, owner: dest });

      // queued samples per channel, played in order; a gap plays silence
      const queue = [];
      let at = 0;
      const node = actx.createScriptProcessor(512, 1, 2);

      node.onaudioprocess = (e) => {
        const out = e.outputBuffer;
        const n = out.length;
        const chans = out.numberOfChannels;
        const planes = [];

        for (let c = 0; c < chans; c++) {
          planes.push(out.getChannelData(c));
          planes[c].fill(0);
        }

        let i = 0;
        while (i < n && queue.length) {
          const q = queue[0];
          const take = Math.min(n - i, q[0].length - at);
          for (let c = 0; c < chans; c++)
            planes[c].set(q[Math.min(c, q.length - 1)].subarray(at, at + take), i);

          i += take;
          at += take;

          if (at >= q[0].length) {
            queue.shift();
            at = 0;
          }
        }
      };

      node.connect(dest);
      actx.resume().catch(() => { });

      this._audio = { actx, node };
      this._writable = new global.WritableStream({
        write: (data) => {
          if (!global.AudioData || !(data instanceof global.AudioData)) throw new TypeError('Invalid audio data');

          if (this._state !== 'ended') {
            const planes = [];
            for (let c = 0; c < data.numberOfChannels; c++) {
              const p = new Float32Array(data.numberOfFrames);
              data.copyTo(p, { planeIndex: c, format: 'f32-planar' });
              planes.push(resample(p, data.sampleRate, actx.sampleRate));
            }

            // a writer far ahead of the clock (over half a second queued) loses the oldest
            queue.push(planes);

            let total = 0;
            for (const q of queue)
              total += q[0].length;

            while (queue.length > 1 && total > actx.sampleRate / 2) {
              total -= queue[0][0].length;
              queue.shift();
              at = 0;
            }
          }

          data.close();
        },
      });
    }

    get writable() { return this._writable; }

    _end(event) {
      super._end(event);
      if (this._audio) {
        this._audio.node.onaudioprocess = null;
        this._audio.actx.close().catch(() => { });
        this._audio = null;
      }
    }
  }

  function resample(p, from, to) {
    if (!from || from === to) return p;

    const n = Math.max(1, Math.round(p.length * to / from));
    const out = new Float32Array(n);
    const k = from / to;

    for (let i = 0; i < n; i++) {
      const x = i * k;
      const j = Math.floor(x);
      const f = x - j;
      out[i] = (p[j] || 0) * (1 - f) + (p[Math.min(j + 1, p.length - 1)] || 0) * f;
    }

    return out;
  }

  lh.resampleAudio = resample;
  // a MediaStreamAudioDestinationNode's stream (11-audio.js)
  lh.fedAudioStream = (track, owner) => new MediaStream([
    new MediaStreamTrack(KEY, track, 'audio', {}, { uuid: uuid(), fed: true, owner })
  ]);

  // peer connections: their received tracks and the streams they arrive in
  lh.remoteTrack = (id, kind, trackId) => new MediaStreamTrack(KEY, id, kind, {}, { uuid: trackId });
  // ends a received track without an 'ended' event (its transceiver stopped, its connection closed)
  lh.trackEnded = (t) => t._end(false);

  lh.trackMuted = (t, muted) => {
    if (t._muted === muted || t._state === 'ended') return;

    t._muted = muted;
    lh.dispatch(t, trust(new Event(muted ? 'mute' : 'unmute')));
  };

  class MediaStreamTrackEvent extends Event {
    constructor(type, init) {
      if (arguments.length < 2) {
        throw new TypeError(`Failed to construct 'MediaStreamTrackEvent': 2 arguments required, but only ${arguments.length} present.`);
      }

      const track = init ? init.track : undefined;
      if (track === undefined) {
        throw new TypeError(
          "Failed to construct 'MediaStreamTrackEvent': Failed to read the 'track' property from 'MediaStreamTrackEventInit': Required member is undefined."
        );
      }
      if (!(track instanceof MediaStreamTrack)) {
        throw new TypeError(
          "Failed to construct 'MediaStreamTrackEvent': Failed to read the 'track' property from 'MediaStreamTrackEventInit': Failed to convert value to 'MediaStreamTrack'."
        );
      }

      super(type, init);
      this._track = track;
    }

    get track() { return this._track; }
  }

  // the legacy event of RTCPeerConnection's onaddstream/onremovestream
  class MediaStreamEvent extends Event {
    constructor(type) {
      const init = arguments[1];
      if (!arguments.length) {
        throw new TypeError("Failed to construct 'MediaStreamEvent': 1 argument required, but only 0 present.");
      }

      const stream = init && init.stream !== undefined ? init.stream : null;
      if (stream !== null && !(stream instanceof MediaStream)) {
        throw new TypeError(
          "Failed to construct 'MediaStreamEvent': Failed to read the 'stream' property from 'MediaStreamEventInit': Failed to convert value to 'MediaStream'."
        );
      }

      super(type, init);
      this._stream = stream;
    }

    get stream() { return this._stream; }
  }

  const trackStreams = new WeakMap();

  function streamsOf(t) {
    return [...(trackStreams.get(t) || [])];
  }

  lh.streamsOfTrack = streamsOf;
  lh.setStreamId = (s, id) => { s._uuid = String(id); };

  // a remote peer added or removed a track: the stream says so with an event, as Chrome's
  lh.streamAddTrack = (s, t, fire) => {
    if (!s._add(t)) return;

    s._reattach();

    if (fire) lh.dispatch(s, trust(new MediaStreamTrackEvent('addtrack', { track: t })));
  };

  lh.streamRemoveTrack = (s, t, fire) => {
    const i = s._tracks.indexOf(t);
    if (i < 0) return;

    s._tracks.splice(i, 1);

    const set = trackStreams.get(t);
    if (set) set.delete(s);

    s._reattach();
    if (fire) lh.dispatch(s, trust(new MediaStreamTrackEvent('removetrack', { track: t })));
  };

  class MediaStream extends EventTarget {
    constructor(arg) {
      super();
      this._uuid = uuid();
      this._tracks = [];
      this._els = new Set();

      this.onaddtrack = null;
      this.onremovetrack = null;
      this.onactive = null;
      this.oninactive = null;

      const list = arg instanceof MediaStream ? arg.getTracks() : Array.isArray(arg) ? arg : [];
      for (const t of list)
        if (t instanceof MediaStreamTrack) this._add(t);
    }

    _add(t) {
      if (this._tracks.includes(t)) return false;

      this._tracks.push(t);
      if (!trackStreams.has(t)) trackStreams.set(t, new Set());
      trackStreams.get(t).add(this);

      return true;
    }

    get id() { return this._uuid; }
    get active() { return this._tracks.some((t) => t.readyState === 'live'); }

    // Chrome lists the audio tracks first, then the video tracks, each in the order they joined
    getTracks() {
      return this.getAudioTracks().concat(this.getVideoTracks());
    }

    getVideoTracks() {
      return this._tracks.filter((t) => t.kind === 'video');
    }

    getAudioTracks() {
      return this._tracks.filter((t) => t.kind === 'audio');
    }

    getTrackById(id) {
      return this._tracks.find((t) => t.id === String(id)) || null;
    }

    addTrack(t) {
      if (!(t instanceof MediaStreamTrack)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'addTrack' on 'MediaStream': ",
          "parameter 1 is not of type 'MediaStreamTrack'."
        );
      }

      if (this._add(t)) this._reattach();
    }

    removeTrack(t) {
      if (!(t instanceof MediaStreamTrack)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'removeTrack' on 'MediaStream': ",
          "parameter 1 is not of type 'MediaStreamTrack'."
        );
      }

      const i = this._tracks.indexOf(t);
      if (i < 0) return;

      this._tracks.splice(i, 1);
      const set = trackStreams.get(t);
      if (set) set.delete(this);
      this._reattach();
    }

    clone() {
      return new MediaStream(this._tracks.map((t) => t.clone()));
    }

    // a track came or went: the element gets a new player, which goes on playing if the old one played (Chrome keeps
    // playing; pc.ontrack sets srcObject on the first track and the stream gets the others after)
    _reattach() {
      for (const el of [...this._els]) {
        if (el.srcObject !== this) continue;

        const was = !el.paused;

        attach(el, this);
        if (was && el._media && el._media.id) lh.mediaCall(el._media.id, lh.MEDIA_CALL.play);
      }
    }

    _trackEnded() {
      this._reattach();
      if (!this.active) lh.dispatch(this, trust(new Event('inactive')));
    }
  }

  function attach(el, stream) {
    const s = el._media;
    if (!s || !s.id) return false;

    const live = (list) => list.find((t) => t.readyState === 'live' && t._enabled !== false) || list.find((t) => t.readyState === 'live');
    const v = live(stream.getVideoTracks());
    const a = live(stream.getAudioTracks());

    stream._els.add(el);
    if (!lh.mediaStream(s.id, v ? v._id : 0, a ? a._id : 0)) return false;

    if (lh.mediaSettings) lh.mediaSettings(el);
    return true;
  }

  lh.attachStream = attach;
  lh.trackOf = (t) => (t instanceof MediaStreamTrack && t.readyState === 'live' ? t._id : 0);

  // Chrome lists a dictionary's members by name: ranges are { max, min, step }, settings and capabilities a-z
  function range(min, max, step) {
    return step === undefined ? { max, min } : { max, min, step };
  }

  function sortKeys(o) {
    const r = {};
    for (const k of Object.keys(o).sort())
      r[k] = o[k];

    return r;
  }

  // def: what Chrome aims at when only bounds are given (640x480 at 30 fps), kept inside them
  function numberOf(v, def) {
    if (typeof v === 'number') return { ideal: v };

    if (v && typeof v === 'object') {
      let ideal = v.ideal !== undefined
        ? +v.ideal
        : v.exact !== undefined ? +v.exact : undefined;
      if (ideal === undefined && (v.min !== undefined || v.max !== undefined)) {
        ideal = def !== undefined
          ? def
          : v.max !== undefined ? +v.max : +v.min;
        if (v.min !== undefined) ideal = Math.max(ideal, +v.min);
        if (v.max !== undefined) ideal = Math.min(ideal, +v.max);
      }

      return { ideal, exact: v.exact, min: v.min, max: v.max };
    }

    return {};
  }

  function stringsOf(v) {
    if (typeof v === 'string') return { ideal: [v] };
    if (Array.isArray(v)) return { ideal: v.map(String) };

    if (v && typeof v === 'object') {
      const list = (x) => (x === undefined
        ? undefined
        : Array.isArray(x) ? x.map(String) : [String(x)]);
      return { exact: list(v.exact), ideal: list(v.ideal) };
    }

    return {};
  }

  // Advanced constraint sets are taken as ideals.
  function parseTrack(c, video) {
    const o = c === true || !c || typeof c !== 'object' ? {} : c;
    const adv = Array.isArray(o.advanced) ? o.advanced : [];

    const pick = (name) => {
      for (const a of adv)
        if (a && a[name] !== undefined) return a[name];

      return o[name];
    };

    const r = { device: stringsOf(o.deviceId) };

    if (video) {
      r.w = numberOf(pick('width'), 640);
      r.h = numberOf(pick('height'), 480);
      r.f = numberOf(pick('frameRate'), 30);

      lh.ro(r, 'width').width = r.w.ideal > 0 ? Math.round(r.w.ideal) : 0;
      lh.ro(r, 'height').height = r.h.ideal > 0 ? Math.round(r.h.ideal) : 0;
      r.frameRate = r.f.ideal > 0 ? r.f.ideal : 0;
    }

    return r;
  }

  function unsatisfied(id, want) {
    const i = lh.captureInfo(id);
    if (!i || !want.w) return '';

    const bad = (n, v) => n && (
      (n.exact !== undefined && Math.abs(v - n.exact) > (n === want.f ? 1 : 0)) ||
      (n.min !== undefined && v < n.min) ||
      (n.max !== undefined && v > n.max)
    );

    if (bad(want.w, i[2])) return 'width';
    if (bad(want.h, i[3])) return 'height';
    if (bad(want.f, i[4])) return 'frameRate';
    return '';
  }

  let nextOpen = 1;
  const opens = new Map();

  // kind: 0 camera, 1 microphone, 3 screen, 4 system audio
  function openDevice(kind, deviceId, want) {
    return new Promise((resolve, reject) => {
      const req = nextOpen++;
      opens.set(req, { resolve, reject, kind });

      lh.captureOpen(req, kind, deviceId === 'default' ? '' : deviceId || '', want.width || 0, want.height || 0, want.frameRate || 0);
    });
  }

  lh.captureEvent = function (type, req, track, error) {
    const o = opens.get(req);
    if (!o) {
      if (track) lh.captureStop(track);
      return;
    }

    opens.delete(req);
    if (track) {
      o.resolve(track);
      return;
    }

    const what = o.kind === 0 || o.kind === 3 ? 'video' : 'audio';

    if (error === 'NotFoundError') o.reject(new DOMException('Requested device not found', 'NotFoundError'));
    else if (error === 'NotAllowedError') o.reject(new DOMException('Permission denied', 'NotAllowedError'));
    else o.reject(new DOMException(`Could not start ${what} source`, 'NotReadableError'));
  };

  function chooseDevice(kind, want) {
    const ids = want.device.exact || want.device.ideal;
    if (!ids || !ids.length) return '';

    const known = devices().filter((d) => d[0] === kind && d[1]).map((d) => d[1]);
    const found = ids.find((id) => known.includes(id) || id === 'default');
    if (found) return found;

    if (want.device.exact) throw new OverconstrainedError('deviceId', '');
    return '';
  }

  function getUserMedia(constraints) {
    const c = constraints && typeof constraints === 'object' ? constraints : null;
    const wantVideo = !!(c && c.video);
    const wantAudio = !!(c && c.audio);
    if (!c || (!wantVideo && !wantAudio)) {
      return Promise.reject(lh.bindingError(
        TypeError,
        "Failed to execute 'getUserMedia' on 'MediaDevices': ",
        "At least one of audio and video must be requested"
      ));
    }

    const v = wantVideo ? parseTrack(c.video, true) : null;
    const a = wantAudio ? parseTrack(c.audio, false) : null;

    const names = [];
    if (wantVideo) names.push('camera');
    if (wantAudio) names.push('microphone');

    if (names.some((n) => lh.policyAllows(n) === false)) {
      return Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
    }

    // NotFoundError before any prompt
    const have = devices();
    if ((wantVideo && !have.some((d) => d[0] === 0)) || (wantAudio && !have.some((d) => d[0] === 1))) {
      return Promise.reject(new DOMException('Requested device not found', 'NotFoundError'));
    }

    return lh.askPermission(names).then((states) => {
      if (states.some((st) => st !== 1)) {
        throw new DOMException(
          states.some((st) => st === 0) ? 'Permission dismissed' : 'Permission denied',
          'NotAllowedError'
        );
      }

      // both devices are chosen before either opens, so an OverconstrainedError leaves nothing open
      const videoDevice = wantVideo ? chooseDevice(0, v) : '';
      const audioDevice = wantAudio ? chooseDevice(1, a) : '';

      const opened = [];
      let failed = false;

      // a device that opens after the other one failed is released at once
      const open = (kind, device, want) => openDevice(kind, device, want).then((id) => {
        if (failed) lh.captureStop(id);
        else opened.push(id);
        return id;
      });

      return Promise.all([
        wantVideo ? open(0, videoDevice, v) : 0,
        wantAudio ? open(1, audioDevice, a) : 0
      ]).then(([vid, aid]) => {
        const fail = vid ? unsatisfied(vid, v) : '';
        if (fail) throw new OverconstrainedError(fail, '');

        const tracks = [];
        if (vid) tracks.push(new MediaStreamTrack(KEY, vid, 'video', typeof c.video === 'object' ? c.video : {}));
        if (aid) {
          const t = new MediaStreamTrack(KEY, aid, 'audio', typeof c.audio === 'object' ? c.audio : {});
          tracks.push(audioDevice === '' || audioDevice === 'default' ? t._asDefault() : t);
        }

        return new MediaStream(tracks);
      }).catch((e) => {
        failed = true;

        for (const id of opened)
          if (![...liveTracks].some((t) => t._id === id)) lh.captureStop(id);
        throw e;
      });
    });
  }

  const displayAsks = new Map();
  let displayAskIds = 0;

  lh.displayEvent = function (id, video, audio, error) {
    const o = displayAsks.get(id);
    displayAsks.delete(id);

    if (o) o(video, audio, error);
  };

  function getDisplayMedia(options) {
    const fail = (m, T) => Promise.reject(T ? new T("Failed to execute 'getDisplayMedia' on 'MediaDevices': " + m) : m);

    const o = options === undefined ? {} : options;
    if (!o || typeof o !== 'object') return fail("The provided value is not of type 'DisplayMediaStreamOptions'.", TypeError);

    const video = o.video === undefined ? true : o.video;
    const audio = o.audio === undefined ? false : o.audio;

    if (!video) return fail('Audio only requests are not supported', TypeError);

    for (const c of [video, audio]) {
      if (!c || typeof c !== 'object') continue;
      if (c.advanced !== undefined) return fail('Advanced constraints are not supported', TypeError);

      for (const k in c) {
        const v = c[k];
        if (v && typeof v === 'object' && (v.min !== undefined || v.exact !== undefined)) {
          return fail('min/exact constraints are not supported', TypeError);
        }
      }
    }

    if (!lh.userActivation()) {
      return fail(new DOMException('getDisplayMedia() requires transient activation (user gesture).', 'InvalidStateError'));
    }

    const want = parseTrack(video, true);
    const withAudio = !!audio && o.systemAudio !== 'exclude';

    return new Promise((resolve, reject) => {
      const id = ++displayAskIds;

      displayAsks.set(id, (vid, aid, error) => {
        if (!vid) {
          reject(new DOMException(
            error === 'NotReadableError' ? 'Could not start video source' : 'Permission denied',
            error || 'NotAllowedError'
          ));
          return;
        }

        const opened = [];
        let failed = false;

        const open = (kind, dev, w) => openDevice(kind, dev, w).then((t) => {
          if (failed) lh.captureStop(t);
          else opened.push(t);
          return t;
        });

        Promise.all([
          open(3, vid, { frameRate: want.frameRate || 30 }),
          aid ? open(4, aid, {}).catch(() => 0) : 0
        ]).then(([v, a]) => {
          const tracks = [new MediaStreamTrack(KEY, v, 'video', typeof video === 'object' ? video : {})];
          if (a) tracks.push(new MediaStreamTrack(KEY, a, 'audio', typeof audio === 'object' ? audio : {}));

          resolve(new MediaStream(tracks));
        }, (e) => {
          failed = true;

          for (const t of opened)
            lh.captureStop(t);
          reject(e);
        });
      });

      let started = false;
      const surface = video && typeof video === 'object' && typeof video.displaySurface === 'string' ? video.displaySurface : '';

      try {
        started = lh.requestDisplay(id, withAudio, surface);
      } catch (e) { }

      if (!started) {
        displayAsks.delete(id);
        reject(new DOMException('Permission denied', 'NotAllowedError'));
      }
    });
  }

  // focus behaviour is accepted and ignored
  class CaptureController extends EventTarget {
    constructor() {
      super();
      this._focus = 'focus-captured-surface';
      this.oncapturedmousechange = null;
    }

    setFocusBehavior(b) {
      this._focus = String(b);
    }

    setZoomLevel() {
      return Promise.reject(new DOMException('Not supported', 'NotSupportedError'));
    }

    getSupportedZoomLevels() {
      return [];
    }

    get zoomLevel() { return null; }

    forwardWheel() {
      return Promise.resolve();
    }
  }

  global.CaptureController = CaptureController;

  class MediaDevices extends EventTarget {
    constructor(key) {
      if (key !== KEY) throw illegal('MediaDevices');

      super();
      this.ondevicechange = null;
    }

    getUserMedia(constraints) {
      return getUserMedia(constraints);
    }

    enumerateDevices() {
      // Chrome lists microphones, then cameras, then speakers
      const order = { 1: 0, 0: 1, 2: 2 };

      return Promise.resolve(
        devices()
          .slice()
          .sort((a, b) => (order[a[0]] ?? 3) - (order[b[0]] ?? 3))
          .map(([k, id, label, group]) => new (k === 2 ? MediaDeviceInfo : InputDeviceInfo)(KEY, DEVICE_KIND[k], id, label, group))
      );
    }

    getSupportedConstraints() {
      return {
        aspectRatio: true,
        autoGainControl: true,
        brightness: true,
        channelCount: true,
        colorTemperature: true,
        contrast: true,
        deviceId: true,
        displaySurface: true,
        echoCancellation: true,
        exposureCompensation: true,
        exposureMode: true,
        exposureTime: true,
        facingMode: true,
        focusDistance: true,
        focusMode: true,
        frameRate: true,
        groupId: true,
        height: true,
        iso: true,
        latency: true,
        noiseSuppression: true,
        pan: true,
        pointsOfInterest: true,
        resizeMode: true,
        restrictOwnAudio: true,
        sampleRate: true,
        sampleSize: true,
        saturation: true,
        sharpness: true,
        suppressLocalAudioPlayback: true,
        tilt: true,
        torch: true,
        voiceIsolation: true,
        whiteBalanceMode: true,
        width: true,
        zoom: true
      };
    }

    getDisplayMedia(options) {
      return getDisplayMedia(options);
    }

    setCaptureHandleConfig() { }
  }

  if (global.isSecureContext !== false) {
    const md = new MediaDevices(KEY);
    defProp(global.navigator, 'mediaDevices', { value: md, writable: true, enumerable: true, configurable: true });

    const legacy = function (c, ok, fail) {
      getUserMedia(c).then((s) => {
        if (typeof ok === 'function') ok(s);
      }, (e) => {
        if (typeof fail === 'function') fail(e);
      });
    };

    defProp(global.navigator, 'webkitGetUserMedia', { value: legacy, writable: true, configurable: true });
    defProp(global.navigator, 'getUserMedia', { value: legacy, writable: true, configurable: true });
  }

  // MP4 only: Media Foundation has no WebM writer
  class BlobEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};
      this._data = init.data;
      this._timecode = init.timecode || 0;
    }

    get data() { return this._data; }
    get timecode() { return this._timecode; }
  }

  const recorders = new Map();

  function recorderType(stream, requested) {
    if (requested) return requested;
    return stream.getVideoTracks().length ? 'video/mp4' : 'audio/mp4';
  }

  function recordedType(type, stream) {
    const base = type.split(';')[0].trim().toLowerCase();
    if (/codecs=/i.test(type)) return type;

    const video = base === 'video/mp4' && stream.getVideoTracks().length;
    const audio = stream.getAudioTracks().length;

    const codecs = [video ? 'avc1.42E01F' : '', audio ? 'mp4a.40.2' : ''].filter(Boolean).join(',');
    return codecs ? base + ';codecs=' + codecs : base;
  }

  class MediaRecorder extends EventTarget {
    constructor(stream, options) {
      if (!(stream instanceof MediaStream)) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'MediaRecorder': ",
          "parameter 1 is not of type 'MediaStream'."
        );
      }

      options = options || {};
      const type = options.mimeType === undefined ? '' : String(options.mimeType);
      if (type && !lh.recorderSupported(type)) {
        throw new DOMException(`Failed to construct 'MediaRecorder': Unsupported mimeType: ${type}`, 'NotSupportedError');
      }

      super();
      this._stream = stream;
      this._type = type;
      this._state = 'inactive';
      this._id = 0;
      this._parts = [];
      this._timer = 0;

      const bits = options.bitsPerSecond;
      this._vbits = options.videoBitsPerSecond !== undefined
        ? +options.videoBitsPerSecond
        : bits !== undefined ? Math.max(0, +bits - 128000) : 2500000;
      this._abits = options.audioBitsPerSecond !== undefined ? +options.audioBitsPerSecond : 128000;

      this.onstart = null;
      this.onstop = null;
      this.ondataavailable = null;
      this.onpause = null;
      this.onresume = null;
      this.onerror = null;
    }

    get stream() { return this._stream; }
    get mimeType() { return this._type; }
    get state() { return this._state; }
    get videoBitsPerSecond() { return this._vbits; }
    get audioBitsPerSecond() { return this._abits; }
    get audioBitrateMode() { return 'variable'; }

    static isTypeSupported(type) {
      return !!lh.recorderSupported(String(type));
    }

    start(timeslice) {
      if (this._state !== 'inactive') {
        throw new DOMException(
          "Failed to execute 'start' on 'MediaRecorder': The MediaRecorder's state is '" + this._state + "'.",
          'InvalidStateError'
        );
      }

      const live = (l) => l.find((t) => t.readyState === 'live');
      const v = live(this._stream.getVideoTracks());
      const a = live(this._stream.getAudioTracks());

      if (!v && !a) {
        throw new DOMException(
          "Failed to execute 'start' on 'MediaRecorder': The MediaRecorder cannot start because there are no audio or video tracks available.",
          'NotSupportedError'
        );
      }

      const type = recorderType(this._stream, this._type);
      const id = lh.recorderCreate(v ? v._id : 0, a ? a._id : 0, type, this._vbits, this._abits);
      if (!id) {
        throw new DOMException(
          "Failed to execute 'start' on 'MediaRecorder': There was an error starting the MediaRecorder.",
          'NotSupportedError'
        );
      }

      this._id = id;
      this._state = 'recording';
      this._parts = [];
      this._sliced = timeslice !== undefined && +timeslice >= 0;
      this._type = recordedType(type, this._stream);

      recorders.set(id, this);
      lh.recorderCall(id, RECORDER_CALL.start);

      if (this._sliced) this._timer = setInterval(() => lh.recorderCall(id, RECORDER_CALL.flush), Math.max(100, +timeslice || 0));

      lh.queueTask(() => lh.dispatch(this, trust(new Event('start'))));
    }

    stop() {
      if (this._state === 'inactive') return;

      this._state = 'inactive';
      if (this._timer) {
        clearInterval(this._timer);
        this._timer = 0;
      }

      lh.recorderCall(this._id, RECORDER_CALL.stop);
    }

    pause() {
      if (this._state === 'inactive') {
        throw new DOMException(
          "Failed to execute 'pause' on 'MediaRecorder': The MediaRecorder's state is 'inactive'.",
          'InvalidStateError'
        );
      }

      if (this._state === 'paused') return;

      this._state = 'paused';
      lh.recorderCall(this._id, RECORDER_CALL.pause);
      lh.queueTask(() => lh.dispatch(this, trust(new Event('pause'))));
    }

    resume() {
      if (this._state === 'inactive') {
        throw new DOMException(
          "Failed to execute 'resume' on 'MediaRecorder': The MediaRecorder's state is 'inactive'.",
          'InvalidStateError'
        );
      }

      if (this._state === 'recording') return;

      this._state = 'recording';
      lh.recorderCall(this._id, RECORDER_CALL.resume);
      lh.queueTask(() => lh.dispatch(this, trust(new Event('resume'))));
    }

    requestData() {
      if (this._state === 'inactive') {
        throw new DOMException(
          "Failed to execute 'requestData' on 'MediaRecorder': The MediaRecorder's state is 'inactive'.",
          'InvalidStateError'
        );
      }

      this._requested = true;
      lh.recorderCall(this._id, RECORDER_CALL.flush);
    }

    _deliver(parts) {
      const blob = new global.Blob(parts, { type: this._type });
      lh.dispatch(this, trust(new BlobEvent('dataavailable', { data: blob, timecode: global.performance.now() })));
    }
  }

  lh.recorderEvent = function (kind, id, data) {
    const r = recorders.get(id);
    if (!r) return;

    if (kind === 'data') {
      r._parts.push(data);
      // a stopped recorder's last bytes go out with its end
      if ((r._sliced || r._requested) && r._state !== 'inactive') {
        r._requested = false;

        const p = r._parts;
        r._parts = [];
        r._deliver(p);
      }

      return;
    }

    recorders.delete(id);
    if (r._timer) {
      clearInterval(r._timer);
      r._timer = 0;
    }

    r._state = 'inactive';

    if (data) {
      const ev = trust(new Event('error'));
      lh.ro(ev, 'error').error = new DOMException(String(data), 'UnknownError');
      lh.dispatch(r, ev);
    }

    const p = r._parts;
    r._parts = [];
    r._deliver(p);

    lh.dispatch(r, trust(new Event('stop')));
  };

  for (const [name, cls] of Object.entries({
    MediaStream,
    MediaStreamTrack,
    CanvasCaptureMediaStreamTrack,
    MediaStreamTrackGenerator,
    MediaStreamTrackEvent,
    MediaStreamEvent,
    MediaDevices,
    MediaDeviceInfo,
    InputDeviceInfo,
    OverconstrainedError,
    MediaRecorder,
    BlobEvent
  })) {
    defProp(cls.prototype, Symbol.toStringTag, { value: name, configurable: true });
    defProp(global, name, { value: cls, writable: true, configurable: true });
  }

  global.webkitMediaStream = MediaStream;
})(globalThis);
