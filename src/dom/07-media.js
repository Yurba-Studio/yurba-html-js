'use strict';
(function (global) {
  const lh = global.__yh;
  // media_call and mse_call in js_codes.h
  const MEDIA_CALL = { play: 0, pause: 1, seek: 2, volume: 3, muted: 4, rate: 5, loop: 6, preload: 7 };
  const MSE_CALL = {
    removeBuffer: 0, abort: 1, timestampOffset: 2, appendWindow: 3, sequenceMode: 4, removeRange: 5, duration: 6, endOfStream: 7,
    sourceState: 8
  };
  lh.MEDIA_CALL = MEDIA_CALL;

  // the element's own attribute methods, not a page's replacements: Chrome's property setters run no page code
  const attrSet = (el, n, v) => (lh.ownAttr ? lh.ownAttr.set : el.setAttribute).call(el, n, v);
  const attrRemove = (el, n) => (lh.ownAttr ? lh.ownAttr.remove : el.removeAttribute).call(el, n);
  const attrGet = (el, n) => (lh.ownAttr ? lh.ownAttr.get : el.getAttribute).call(el, n);
  const attrHas = (el, n) => (lh.ownAttr ? lh.ownAttr.has : el.hasAttribute).call(el, n);

  if (!global.HTMLMediaElement || !lh.mediaCreate) return;

  const defProp = Object.defineProperty;
  const { trust, resolveUrl } = lh;
  const DOMException = global.DOMException;
  const Event = global.Event;
  const EventTarget = global.EventTarget;
  const HTMLMediaElement = global.HTMLMediaElement;
  const HTMLVideoElement = global.HTMLVideoElement;

  // must match yurba/html/media.h
  const EVENTS = [
    undefined, 'loadstart', 'progress', 'suspend', 'abort', 'error', 'emptied', 'stalled', 'play', 'pause',
    'loadedmetadata', 'loadeddata', 'waiting', 'playing', 'canplay', 'canplaythrough', 'seeking', 'seeked', 'timeupdate',
    'ended', 'ratechange', 'durationchange', 'volumechange'
  ];
  const EV_FORMAT = 30;
  const EV_FRAME = 31;
  const EV_LOAD_FAILED = 99;

  class TimeRanges {
    constructor(flat) {
      this._r = flat || [];
    }

    get length() { return this._r.length / 2; }

    _check(i) {
      i = i >>> 0;
      if (i >= this.length) {
        throw new DOMException(
          `The index provided (${i}) is greater than or equal to the maximum bound (${this.length}).`,
          'IndexSizeError'
        );
      }

      return i;
    }

    start(i) {
      return this._r[this._check(i) * 2];
    }

    end(i) {
      return this._r[this._check(i) * 2 + 1];
    }
  }

  defProp(TimeRanges.prototype, Symbol.toStringTag, { value: 'TimeRanges', configurable: true });

  // [n, (start, end) x n]
  function readRanges(a, at) {
    const n = a[at] || 0;
    const out = [];

    for (let i = 0; i < n; i++)
      out.push(a[at + 1 + i * 2], a[at + 2 + i * 2]);

    return [out, at + 1 + n * 2];
  }

  const ERROR_MESSAGES = [
    '',
    'MEDIA_ELEMENT_ERROR: Aborted',
    'MEDIA_ELEMENT_ERROR: Network error',
    'PIPELINE_ERROR_DECODE: Decoding failed',
    'MEDIA_ELEMENT_ERROR: Format error'
  ];

  class MediaError {
    constructor(code, message) {
      this._code = code;
      this._message = message !== undefined ? message : ERROR_MESSAGES[code] || '';
    }

    get code() { return this._code; }
    get message() { return this._message; }
  }

  const ERROR_CODES = { MEDIA_ERR_ABORTED: 1, MEDIA_ERR_NETWORK: 2, MEDIA_ERR_DECODE: 3, MEDIA_ERR_SRC_NOT_SUPPORTED: 4 };
  for (const [k, v] of Object.entries(ERROR_CODES)) {
    defProp(MediaError, k, { value: v, enumerable: true });
    defProp(MediaError.prototype, k, { value: v, enumerable: true });
  }

  defProp(MediaError.prototype, Symbol.toStringTag, { value: 'MediaError', configurable: true });

  const players = new Map(); // id -> WeakRef(element)
  const freePlayers = new FinalizationRegistry((id) => players.delete(id));

  // what keeps an element no one holds alive: a detached new Audio() plays to its end, and a load or a seek ends with its events
  const playing = new Set();
  const loading = new Set();

  const mediaSources = new Map();

  function state(el) {
    let s = el._media;
    if (!s) {
      s = el._media = {
        id: 0, currentSrc: '', srcObject: null, source: null, error: null, deferred: false, loaded: false,
        volume: 1, muted: lh.getAttr(el, 'muted') !== null, rate: 1, defaultRate: 1, preservesPitch: true,
        promises: [], startTime: 0, status: null, statusAt: -1, width: 0, height: 0, frames: 0,
        vfc: null, vfcTick: false, newFrame: false, // requestVideoFrameCallback
        sourceNode: null, noSource: false, // the <source> tried last; none of them loads
        hasMetadata: false, loadStarted: false, skipEvents: false,
      };
    }

    return s;
  }

  // cached briefly: scripts read currentTime many times per frame
  function status(el) {
    const s = state(el);
    if (!s.id) return null;

    const t = lh.now();
    if (s.status && t - s.statusAt < 4) return s.status;

    lh.ro(s, 'status').status = lh.mediaStatus(s.id);
    s.statusAt = t;
    return s.status;
  }

  function fresh(s) {
    lh.ro(s, 'status').status = null;
  }

  function fire(el, type) {
    lh.dispatch(el, trust(new Event(type)));
  }

  function queueFire(el, type) {
    lh.queueTask(() => fire(el, type));
  }

  function settlePlay(s, ok, name, message) {
    const list = s.promises;
    if (!list.length) return;

    s.promises = [];
    for (const p of list) {
      if (ok) p.resolve();
      else p.reject(new DOMException(message, name));
    }
  }

  function mayUseSource(c, url) {
    if (!url) return false;

    const type = lh.getAttr(c, 'type');
    if (type && !lh.mediaCanPlay(type, false)) return false;

    const media = lh.getAttr(c, 'media');
    return !(media && lh.matchMedia && !lh.matchMedia(media));
  }

  const triedSources = new WeakSet(); // a new src doesn't bring these back without load()

  // the URL of the first usable <source> after the node, null if there is none; the unusable ones on the way get an error event
  function nextSource(el, s, after, complain) {
    const list = lh.childNodes(el);

    for (let i = after ? list.indexOf(after) + 1 : 0; i < list.length; i++) {
      const c = list[i];
      if (lh.nodeType(c) !== 1 || lh.tagName(c) !== 'source') continue;

      const u = lh.getAttr(c, 'src');
      s.sourceNode = c;
      if (mayUseSource(c, u)) return resolveUrl(u);
      if (u) triedSources.add(c);
      if (complain) queueFire(c, 'error');
    }

    return null;
  }

  // goes on after the node, when its load failed or a <source> was added
  function tryNextSource(el, s, after) {
    const url = nextSource(el, s, after, true);
    if (url === null) return;

    const wantsPlay = playing.has(el) || s.playWhenLoaded;

    s.noSource = false;
    if (s.id) lh.mediaUnload(s.id);

    // the page has seen the load start, and nothing of the failed source is its business
    s.skipEvents = s.loadStarted;
    startLoad(el, s, null, url, wantsPlay || s.id !== 0, false);

    if (!wantsPlay || !s.loaded) return;

    s.playWhenLoaded = false;
    playing.add(el);
    lh.mediaCall(s.id, MEDIA_CALL.play);
    fresh(s);
  }

  // The element itself gets no error for a <source>: with none left it waits for another one, and so do its play() promises
  function sourceFailed(el, s) {
    const node = s.sourceNode;

    lh.ro(s, 'loaded').loaded = false;
    s.noSource = true;
    fresh(s);

    triedSources.add(node);
    queueFire(node, 'error');

    lh.queueTask(() => {
      if (s.noSource && s.sourceNode === node) tryNextSource(el, s, node);
    });
  }

  function dataUrl(url) {
    const comma = url.indexOf(',');
    if (comma < 0) return null;

    const head = url.slice(5, comma);
    const body = url.slice(comma + 1);
    const type = head.split(';')[0] || 'text/plain';

    let bytes;
    if (/;base64$/i.test(head)) {
      const bin = lh.atob(decodeURIComponent(body).replace(/\s/g, ''));
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++)
        bytes[i] = bin.charCodeAt(i);
    } else {
      // %FF is a byte, not a character: decodeURIComponent() refuses what is no UTF-8
      const text = new global.TextEncoder().encode(body);
      const out = [];
      for (let i = 0; i < text.length; i++) {
        const hex = text[i] === 0x25 ? String.fromCharCode(text[i + 1], text[i + 2]) : '';
        if (/^[0-9a-f]{2}$/i.test(hex)) {
          out.push(parseInt(hex, 16));
          i += 2;
        } else out.push(text[i]);
      }

      bytes = new Uint8Array(out);
    }

    return [bytes, type];
  }

  function bufferOf(bytes) {
    return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  // settings go to a new player; the player's events for them aren't the page's
  function applySettings(el, s) {
    s.quiet = { volumechange: 0, ratechange: 0 };

    if (s.volume !== 1) {
      lh.mediaCall(s.id, MEDIA_CALL.volume, s.volume);
      s.quiet.volumechange++;
    }
    if (s.muted) {
      lh.mediaCall(s.id, MEDIA_CALL.muted, 1);
      s.quiet.volumechange++;
    }
    if (s.rate !== 1) {
      lh.mediaCall(s.id, MEDIA_CALL.rate, s.rate);
      s.quiet.ratechange++;
    }

    lh.mediaCall(s.id, MEDIA_CALL.loop, lh.getAttr(el, 'loop') !== null ? 1 : 0);
    lh.mediaCall(s.id, MEDIA_CALL.preload, preloadOf(el));
  }

  lh.mediaSettings = (el) => {
    const s = state(el);
    if (s.id) applySettings(el, s);
  };

  function preloadOf(el) {
    const p = (lh.getAttr(el, 'preload') || '').toLowerCase();

    return p === 'none' ? 0
      : p === 'metadata' ? 1
      : p === 'auto' || p === '' && lh.getAttr(el, 'preload') !== null ? 2
      : 1;
  }

  // offscreen videos get a player only near the viewport, unless they have preload="auto" or a script waits for their
  // data: each player has its own decoders and threads
  let lazyObserver = null;
  const lazyVideos = new Set(); // WeakRefs of the videos put off
  const waitedLoads = new Set(); // those loading because of a script
  const WAITED_EVENTS = ['loadedmetadata', 'loadeddata', 'durationchange', 'canplay', 'canplaythrough'];

  function scriptWaits(el, s) {
    if (s.vfc && s.vfc.size) return true;

    // frameworks and player libraries listen to every event of every video, which says nothing about this one
    if (lh.hasListeners(el, 'emptied') && lh.hasListeners(el, 'stalled')) return false;

    return WAITED_EVENTS.some((t) => lh.hasListeners(el, t) || typeof el['on' + t] === 'function');
  }

  let waitedQueued = false;

  function queueWaited() {
    if (waitedQueued) return;

    waitedQueued = true;
    lh.queueTask(loadWaited);
  }

  // a few at a time, so that a page of videos doesn't start all their decoders at once
  function loadWaited() {
    waitedQueued = false;

    for (const ref of lazyVideos) {
      const el = ref.deref();
      const s = el && state(el);

      if (!s || !s.lazy || !s.deferred) {
        lazyVideos.delete(ref);
        if (s) s.lazyRef = null;
        continue;
      }

      if (waitedLoads.size >= 4) return;
      if (!scriptWaits(el, s)) continue;

      lazyObserver.unobserve(el);
      loadMedia(el, false, true);
      if (s.loaded) waitedLoads.add(el);
    }

    if (!lazyVideos.size) lh.watchListeners(null);
  }

  function waitedDone(el) {
    if (waitedLoads.delete(el)) queueWaited();
  }

  function watchLazy(el, s) {
    if (!s.lazyRef) lazyVideos.add(s.lazyRef = new WeakRef(el));

    lh.watchListeners((type) => {
      if (WAITED_EVENTS.includes(type)) queueWaited();
    });

    queueWaited();

    if (!lazyObserver) {
      lazyObserver = new lh.IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          lazyObserver.unobserve(e.target);
          const s = state(e.target);
          if (s.lazy && s.deferred) loadMedia(e.target, false, true);
        }
      }, { rootMargin: '100% 0px 100% 0px' });
    }

    lazyObserver.observe(el);
  }

  // force skips the preload="none" wait; near skips the wait for the viewport
  function loadMedia(el, force, near) {
    const s = state(el);
    const hadSource = s.loaded || s.deferred || s.noSource;
    const seen = s.deferred; // its <source>s have had their error events

    streamAutoplay.delete(el);
    stopAutoplayWhenVisible(el);
    settlePlay(s, false, 'AbortError', 'The play() request was interrupted by a new load request. https://goo.gl/LdLk22');

    if (s.source) {
      s.source._detach();
      lh.ro(s, 'source').source = null;
    }

    lh.ro(s, 'error').error = null;
    lh.ro(s, 'loaded').loaded = s.deferred = false;
    s.noSource = s.hasMetadata = s.loadStarted = s.skipEvents = false;
    s.sourceNode = null;

    s.currentSrc = '';
    loading.delete(el);
    waitedDone(el);
    fresh(s);

    if (hadSource && s.id) {
      lh.mediaUnload(s.id);
      queueFire(el, 'emptied');
    }

    playing.delete(el);

    const obj = s.srcObject;
    const src = obj ? null : lh.getAttr(el, 'src');
    const url = obj ? ''
      : src === null ? nextSource(el, s, null, !seen)
      : src === '' ? ''
      : resolveUrl(src);

    // without a <source> networkState stays NETWORK_EMPTY
    if (!obj && url === null) {
      s.noSource = s.sourceNode !== null;
      return;
    }

    if (!obj && url === '') {
      failLoad(el, s, 'MEDIA_ELEMENT_ERROR: Empty src attribute');
      return;
    }

    startLoad(el, s, obj, url, force, near);
  }

  function startLoad(el, s, obj, url, force, near) {
    s.lazy = false;

    if (!force && !obj && preloadOf(el) === 0 && lh.getAttr(el, 'autoplay') === null) {
      s.deferred = true;
      s.currentSrc = url;
      return;
    }

    // a MediaSource doesn't wait for the viewport, since its page buffers it
    if (!force && !near && !obj &&
      lh.tagName(el) === 'video' &&
      lh.getAttr(el, 'autoplay') === null &&
      preloadOf(el) !== 2 &&
      lh.connected(el) &&
      !(url.startsWith('blob:') && mediaSources.has(url.split('#')[0]))) {
      s.deferred = true;
      s.lazy = true;
      s.currentSrc = url;
      watchLazy(el, s);
      return;
    }

    if (!s.id) {
      s.id = lh.mediaCreate(el);
      if (!s.id) {
        failLoad(el, s, 'MEDIA_ELEMENT_ERROR: Media playback is not supported');
        return;
      }

      players.set(s.id, new WeakRef(el));
      freePlayers.register(el, s.id);
      applySettings(el, s);
      if (el._waSource && lh.mediaTap) lh.mediaTap(el, s.id);
    }

    lh.ro(s, 'loaded').loaded = true;
    loading.add(el);

    const ms = obj instanceof MediaSource ? obj
      : url && url.startsWith('blob:') ? mediaSources.get(url.split('#')[0])
      : null;

    if (ms) {
      s.currentSrc = url || '';
      if (ms._el) {
        failLoad(el, s, 'MEDIA_ELEMENT_ERROR: The MediaSource is attached to another element');
        return;
      }

      lh.ro(s, 'source').source = ms;
      ms._attach(el, s.id);

      if (!lh.mediaAttach(s.id)) {
        ms._detach();
        lh.ro(s, 'source').source = null;
        failLoad(el, s, 'MEDIA_ELEMENT_ERROR: MediaSource is not supported');
      }
      return;
    }

    if (global.MediaStream && obj instanceof global.MediaStream) {
      s.currentSrc = '';
      if (!lh.attachStream(el, obj)) {
        failLoad(el, s, 'MEDIA_ELEMENT_ERROR: The MediaStream can not be played');
        return;
      }

      // a stream stays at HAVE_NOTHING until it has a track (and a video track its first frame), so autoplay waits
      // for canplaythrough, like Chrome
      if (lh.getAttr(el, 'autoplay') !== null) streamAutoplay.add(el);
      return;
    }

    if (obj instanceof global.Blob) {
      s.currentSrc = '';

      obj.arrayBuffer().then((b) => {
        if (s.srcObject === obj && s.id) lh.mediaLoad(s.id, 'blob:', b, obj.type);
      });

      return;
    }

    if (obj) {
      failLoad(el, s, 'MEDIA_ELEMENT_ERROR: The srcObject is not supported');
      return;
    }

    s.currentSrc = url;
    if (url.startsWith('blob:')) {
      const b = lh.blobForUrl ? lh.blobForUrl(url) : null;
      if (!b) {
        failLoad(el, s, 'MEDIA_ELEMENT_ERROR: The blob URL is unknown');
        return;
      }

      lh.mediaLoad(s.id, url, bufferOf(b[0]), b[1] || '');
    } else if (url.startsWith('data:')) {
      let d = null;
      try {
        d = dataUrl(url);
      } catch (e) { }

      if (!d) {
        failLoad(el, s, 'MEDIA_ELEMENT_ERROR: Format error');
        return;
      }
      lh.mediaLoad(s.id, url, bufferOf(d[0]), d[1]);
    } else {
      lh.mediaLoad(s.id, url, null, '');
    }

    if (lh.getAttr(el, 'autoplay') !== null) autoplay(el, s);
  }

  function failLoad(el, s, message) {
    loading.delete(el);

    if (s.sourceNode) {
      sourceFailed(el, s);
      return;
    }

    lh.ro(s, 'error').error = new MediaError(4, message);
    lh.ro(s, 'loaded').loaded = false;

    lh.queueTask(() => {
      if (s.error && s.error.code === 4) {
        settlePlay(s, false, 'NotSupportedError', 'The element has no supported sources.');
        fire(el, 'error');
      }
    });
  }

  // sound needs user activation or a live camera or microphone capture
  function mayPlay(el, s) {
    return s.muted || s.volume === 0 || (lh.stickyActivation && lh.stickyActivation()) || (lh.capturing && lh.capturing());
  }

  function autoplay(el, s) {
    if (!mayPlay(el, s)) return;
    if (autoplayWhenVisible(el, s)) return;

    playing.add(el);
    lh.mediaCall(s.id, MEDIA_CALL.play);
    fresh(s);
  }

  // elements whose autoplay waits for their srcObject stream to have data
  const streamAutoplay = new WeakSet();

  // Chrome starts a muted autoplay video only while it is on screen, pauses it when it leaves and goes on when it comes
  // back, until the page calls play() or pause() itself (AutoplayPolicy's "autoplay muted when visible")
  const autoVisible = new WeakMap(); // video -> playing because it is on screen
  let visibleObserver = null;

  function autoplayWhenVisible(el, s) {
    if (lh.tagName(el) !== 'video' || !s.muted || !lh.connected(el)) return false;

    if (!visibleObserver) {
      visibleObserver = new lh.IntersectionObserver((entries) => {
        for (const e of entries) {
          const v = e.target;
          const on = autoVisible.get(v);
          const st = state(v);
          if (on === undefined || !st.id) continue;

          if (e.isIntersecting && !on) {
            autoVisible.set(v, true);
            playing.add(v);
            lh.mediaCall(st.id, MEDIA_CALL.play);
            fresh(st);
          } else if (!e.isIntersecting && on) {
            autoVisible.set(v, false);
            playing.delete(v);
            lh.mediaCall(st.id, MEDIA_CALL.pause);
            fresh(st);
          }
        }
      });
    }

    if (!autoVisible.has(el)) {
      autoVisible.set(el, false);
      visibleObserver.observe(el);
    }

    return true;
  }

  function stopAutoplayWhenVisible(el) {
    if (!autoVisible.delete(el)) return;

    if (visibleObserver) visibleObserver.unobserve(el);
  }

  const NETWORK = { NETWORK_EMPTY: 0, NETWORK_IDLE: 1, NETWORK_LOADING: 2, NETWORK_NO_SOURCE: 3 };
  const READY = { HAVE_NOTHING: 0, HAVE_METADATA: 1, HAVE_CURRENT_DATA: 2, HAVE_FUTURE_DATA: 3, HAVE_ENOUGH_DATA: 4 };

  for (const [k, v] of Object.entries({ ...NETWORK, ...READY })) {
    defProp(HTMLMediaElement, k, { value: v, enumerable: true });
    defProp(HTMLMediaElement.prototype, k, { value: v, enumerable: true });
  }

  // a new source plays at the default rate
  function resetRate(el, s) {
    if (s.rate === s.defaultRate) return;

    s.rate = s.defaultRate;
    if (s.id) lh.mediaCall(s.id, MEDIA_CALL.rate, s.rate);
    else queueFire(el, 'ratechange');
  }

  function getter(proto, name, get, set) {
    defProp(proto, name, { get, set, enumerable: true, configurable: true });
  }

  function method(proto, name, fn) {
    defProp(proto, name, { value: fn, writable: true, enumerable: true, configurable: true });
  }

  const P = HTMLMediaElement.prototype;

  getter(P, 'src', function () {
    const v = lh.getAttr(this, 'src');
    return v === null || v === '' ? '' : resolveUrl(v);
  }, function (v) {
    attrSet(this, 'src', v);
  });

  getter(P, 'currentSrc', function () { return state(this).currentSrc; });

  getter(P, 'srcObject', function () {
    return state(this).srcObject;
  }, function (v) {
    const s = state(this);
    s.srcObject = v || null;

    resetRate(this, s);
    loadMedia(this, false);
  });

  getter(P, 'error', function () {
    const s = state(this);
    if (s.error) return s.error;
    if (s.sourceNode && !s.hasMetadata) return null; // the <source>'s failure, not the element's

    const st = status(this);
    if (st && st[7]) {
      lh.ro(s, 'error').error = new MediaError(st[7]);
      return s.error;
    }

    return null;
  });

  getter(P, 'networkState', function () {
    const s = state(this);
    if (s.noSource || s.error && s.error.code === 4) return 3;
    if (s.deferred) return 1;

    const st = status(this);
    return st && s.loaded ? st[6] : 0;
  });

  getter(P, 'readyState', function () {
    const st = status(this);
    return st && state(this).loaded ? st[5] : 0;
  });

  getter(P, 'seeking', function () {
    const st = status(this);
    return !!(st && st[4]);
  });

  getter(P, 'currentTime', function () {
    const s = state(this);
    const st = status(this);
    return st && s.loaded ? st[0] : s.startTime;
  }, function (v) {
    v = Number(v);
    if (!isFinite(v)) {
      throw lh.bindingError(
        TypeError,
        "Failed to set the 'currentTime' property on 'HTMLMediaElement': ",
        "The provided double value is non-finite."
      );
    }

    const s = state(this);
    if (s.deferred) loadMedia(this, true);

    if (!s.id || !s.loaded || this.readyState === 0) {
      s.startTime = v;
      return;
    }

    loading.add(this);
    lh.mediaCall(s.id, MEDIA_CALL.seek, Math.max(0, v), 0);
    fresh(s);
  });

  method(P, 'fastSeek', function (v) {
    if (arguments.length < 1) {
      throw lh.bindingError(TypeError, "Failed to execute 'fastSeek' on 'HTMLMediaElement': ", "1 argument required, but only 0 present.");
    }

    v = Number(v);
    if (!isFinite(v)) {
      throw lh.bindingError(TypeError, "Failed to execute 'fastSeek' on 'HTMLMediaElement': ", "The provided double value is non-finite.");
    }

    const s = state(this);

    if (!s.id || !s.loaded || this.readyState === 0) {
      s.startTime = v;
      return;
    }

    loading.add(this);
    lh.mediaCall(s.id, MEDIA_CALL.seek, Math.max(0, v), 1);
    fresh(s);
  });

  getter(P, 'duration', function () {
    const st = status(this);
    return st && state(this).loaded && st[5] > 0 ? st[1] : NaN;
  });

  getter(P, 'paused', function () {
    const st = status(this);
    return st && state(this).loaded ? !!st[2] : !playing.has(this);
  });

  getter(P, 'ended', function () {
    const st = status(this);
    return !!(st && st[3]);
  });

  getter(P, 'buffered', function () {
    const st = status(this);
    return new TimeRanges(st ? readRanges(st, 10)[0] : []);
  });

  getter(P, 'seekable', function () {
    const st = status(this);
    return new TimeRanges(st ? readRanges(st, readRanges(st, 10)[1])[0] : []);
  });

  getter(P, 'played', function () {
    const t = this.currentTime;
    return new TimeRanges(t > 0 ? [0, t] : []);
  });

  getter(P, 'volume', function () { return state(this).volume; }, function (v) {
    v = Number(v);
    if (!isFinite(v)) {
      throw lh.bindingError(
        TypeError,
        "Failed to set the 'volume' property on 'HTMLMediaElement': ",
        "The provided double value is non-finite."
      );
    }
    if (v < 0 || v > 1) {
      throw new DOMException(
        `Failed to set the 'volume' property on 'HTMLMediaElement': The volume provided (${v}) is outside the range [0, 1].`,
        'IndexSizeError'
      );
    }

    const s = state(this);
    if (s.volume === v) return;

    s.volume = v;

    if (s.id) lh.mediaCall(s.id, MEDIA_CALL.volume, v);
    else queueFire(this, 'volumechange');
  });

  getter(P, 'muted', function () { return state(this).muted; }, function (v) {
    const s = state(this);
    v = !!v;
    if (s.muted === v) return;

    s.muted = v;
    if (s.id) lh.mediaCall(s.id, MEDIA_CALL.muted, v ? 1 : 0);
    else queueFire(this, 'volumechange');
  });

  getter(P, 'defaultMuted', function () {
    return lh.getAttr(this, 'muted') !== null;
  }, function (v) {
    if (v) attrSet(this, 'muted', '');
    else attrRemove(this, 'muted');
  });

  getter(P, 'playbackRate', function () { return state(this).rate; }, function (v) {
    v = Number(v);
    if (!isFinite(v)) {
      throw lh.bindingError(
        TypeError,
        "Failed to set the 'playbackRate' property on 'HTMLMediaElement': ",
        "The provided double value is non-finite."
      );
    }
    if (v !== 0 && (Math.abs(v) < 0.0625 || Math.abs(v) > 16)) {
      throw new DOMException(
        `Failed to set the 'playbackRate' property on 'HTMLMediaElement': The provided playback rate (${v}) is not in the supported playback range.`,
        'NotSupportedError'
      );
    }

    const s = state(this);
    if (s.rate === v) return;

    s.rate = v;
    if (s.id) lh.mediaCall(s.id, MEDIA_CALL.rate, v);
    else queueFire(this, 'ratechange');
  });

  getter(P, 'defaultPlaybackRate', function () {
    return state(this).defaultRate;
  }, function (v) {
    v = Number(v);
    if (!isFinite(v)) {
      throw lh.bindingError(
        TypeError,
        "Failed to set the 'defaultPlaybackRate' property on 'HTMLMediaElement': ",
        'The provided double value is non-finite.'
      );
    }

    const s = state(this);
    if (s.defaultRate === v) return;

    s.defaultRate = v;
    queueFire(this, 'ratechange');
  });

  getter(P, 'preservesPitch', function () { return state(this).preservesPitch; }, function (v) {
    state(this).preservesPitch = !!v;
  });

  getter(P, 'textTracks', function () {
    const list = this._textTracks || (this._textTracks = new TextTrackList());

    for (const c of this.children) {
      if (c.localName === 'track' && !list._t.includes(c.track)) list._add(c.track);
    }

    return list;
  });

  // matches Chrome: players feature-test these
  delete P.audioTracks;
  delete P.videoTracks;
  getter(P, 'sinkId', function () { return ''; });
  method(P, 'setSinkId', function () { return Promise.resolve(); });

  getter(P, 'remote', function () {
    return this._remote || (this._remote = Object.assign(new EventTarget(), {
      state: 'disconnected',
      watchAvailability() {
        return Promise.reject(new DOMException('Remote playback is not supported', 'NotSupportedError'));
      },
      cancelWatchAvailability() {
        return Promise.resolve();
      },
      prompt() {
        return Promise.reject(new DOMException('Remote playback is not supported', 'NotSupportedError'));
      }
    }));
  });

  getter(P, 'disableRemotePlayback', function () {
    return lh.getAttr(this, 'disableremoteplayback') !== null;
  }, function (v) {
    if (v) attrSet(this, 'disableremoteplayback', '');
    else attrRemove(this, 'disableremoteplayback');
  });

  // Chrome 158's answers (canPlayType for both elements, MediaSource.isTypeSupported) for the types pages and bot checks
  // ask about (read from Chrome, tools/compat); Media Foundation's own answers (lh.mediaCanPlay) differ by machine and
  // from Chrome's codec table. Other types: Chrome's rules for what it never plays, then Media Foundation.
  const chromeMediaKey = (t) => t.trim().replace(/\s*([;,=])\s*/g, '$1');
  const chromeMediaAnswers = {
    __proto__: null,
    "audio/ogg;codecs=\"vorbis\"": ["probably", 0], "audio/mpeg": ["probably", 1], "audio/mpegurl": ["maybe", 0],
    "audio/wav;codecs=\"1\"": ["probably", 0], "audio/x-m4a": ["maybe", 0], "audio/aac": ["probably", 1],
    "audio/mp4;codecs=\"mp4a.40.2\"": ["probably", 1], "audio/webm;codecs=\"vorbis\"": ["probably", 1],
    "audio/flac": ["probably", 0], "audio/x-mpegurl": ["maybe", 0], "audio/mp3": ["probably", 0], "audio/3gpp": ["", 0],
    "audio/mp4;codecs=ec-3": ["", 0], "audio/mp4;codecs=ac-3": ["", 0], "audio/mp4;codecs=\"ec-3\"": ["", 0],
    "audio/mp4;codecs=\"ac-3\"": ["", 0], "audio/webm;codecs=opus": ["probably", 1],
    "audio/webm;codecs=\"opus\"": ["probably", 1], "audio/ogg;codecs=opus": ["probably", 0],
    "audio/ogg;codecs=\"opus\"": ["probably", 0], "audio/ogg;codecs=flac": ["probably", 0], "audio/wav": ["maybe", 0],
    "audio/x-wav": ["maybe", 0], "audio/mp4;codecs=\"mp4a.40.5\"": ["probably", 1],
    "audio/mp4;codecs=\"mp4a.40.29\"": ["probably", 1], "audio/mp4;codecs=\"mp4a.67\"": ["probably", 1],
    "audio/mp4;codecs=\"mp4a.69\"": ["probably", 0], "audio/mp4;codecs=\"mp4a.6B\"": ["probably", 0],
    "audio/mp4;codecs=opus": ["probably", 1], "audio/mp4;codecs=\"opus\"": ["probably", 1],
    "audio/mp4;codecs=flac": ["probably", 1], "audio/mp4;codecs=\"flac\"": ["probably", 1], "audio/webm": ["maybe", 0],
    "audio/ogg": ["maybe", 0], "audio/mp4": ["maybe", 0], "audio/x-aiff": ["", 0], "audio/basic": ["", 0],
    "audio/x-ms-wma": ["", 0], "audio/amr": ["", 0], "audio/mp4;codecs=\"alac\"": ["", 0], "audio/x-flac": ["", 0],
    "audio/m4a": ["", 0], "video/ogg;codecs=\"theora\"": ["", 0], "video/ogg;codecs=theora": ["", 0],
    "video/quicktime": ["", 0], "video/mp4;codecs=\"avc1.42E01E\"": ["probably", 1],
    "video/webm;codecs=\"vp8\"": ["probably", 1], "video/webm;codecs=\"vp9\"": ["probably", 1],
    "video/webm;codecs=\"vp8,vorbis\"": ["probably", 1], "video/webm;codecs=\"vp9,opus\"": ["probably", 1],
    "video/x-matroska": ["maybe", 0], "video/mp4;codecs=\"avc1.42E01E,mp4a.40.2\"": ["probably", 1],
    "video/mp4;codecs=\"hev1.1.6.L93.B0\"": ["probably", 1], "video/mp4;codecs=\"hvc1.1.6.L93.B0\"": ["probably", 1],
    "video/mp4;codecs=\"av01.0.05M.08\"": ["probably", 1], "video/webm;codecs=\"av01.0.05M.08\"": ["probably", 1],
    "video/webm;codecs=\"vp09.00.10.08\"": ["probably", 1], "video/mp4;codecs=\"vp09.00.10.08\"": ["probably", 1],
    "video/3gpp": ["maybe", 0], "video/mpeg": ["", 0], "video/x-flv": ["", 0], "video/mp2t": ["", 1],
    "application/x-mpegURL": ["maybe", 0], "application/vnd.apple.mpegurl": ["maybe", 0],
    "video/mp4;codecs=\"dvh1.05.06\"": ["", 0], "video/mp4;codecs=\"dvhe.05.06\"": ["", 0],
    "video/webm;codecs=\"av1\"": ["", 0], "video/webm;codecs=av1": ["", 0], "video/mp4": ["maybe", 0],
    "video/webm": ["maybe", 0], "video/ogg": ["maybe", 0], "video/x-msvideo": ["", 0], "video/x-ms-wmv": ["", 0],
    "video/mp4;codecs=\"avc1.640028\"": ["probably", 1], "video/mp4;codecs=\"avc1.4d401e\"": ["probably", 1],
    "video/mp4;codecs=\"mp4v.20.8\"": ["", 0], "video/mp4;codecs=\"avc3.42E01E\"": ["probably", 1],
    "video/webm;codecs=\"vp9.0\"": ["probably", 0], "video/mp4;codecs=\"vp9\"": ["", 0],
    "video/mp4;codecs=\"mp4a.40.2\"": ["probably", 1], "audio/mp4;codecs=\"avc1.42E01E\"": ["", 0],
    "video/x-m4v": ["maybe", 0], "video/mp4;codecs=\"av01.0.08M.10\"": ["probably", 1],
    "video/webm;codecs=\"opus\"": ["probably", 1], "video/mp4;codecs=\"hev1\"": ["", 0], "application/ogg": ["maybe", 0],
    "video/H264": ["", 0]
  };
  const nativeCanPlay = lh.mediaCanPlay;

  lh.mediaCanPlay = (type, mse) => {
    const k = chromeMediaKey(String(type));
    // Windows N has no Media Foundation, and then nothing plays
    if (!k || !nativeCanPlay('', false)) return '';

    const known = chromeMediaAnswers[k];
    if (known) return mse ? (known[1] ? 'probably' : '') : known[0];

    const t = k.toLowerCase();
    // codecs and containers Chrome has no decoder for, whatever the system has
    if (/codecs=.*(ac-3|ec-3|theora|mp4v\.|dvh1|dvhe)/.test(t) || /^audio\/(3gpp|x-flac|amr|x-aiff|basic|x-ms-wma)(;|$)/.test(t)) {
      return '';
    }

    if (/^(audio|video)\/mp4;codecs="?opus"?$/.test(t)) return 'probably';
    if (/^video\/x-matroska(;|$)/.test(t)) return mse ? '' : 'maybe';

    // MediaSource wants the codecs named
    if (mse && !/codecs=/.test(t)) return '';

    return nativeCanPlay(type, mse);
  };

  method(P, 'canPlayType', function (type) { return lh.mediaCanPlay(String(type), false); });

  method(P, 'load', function () {
    resetRate(this, state(this));
    loadMedia(this, false, true);
  });

  method(P, 'play', function () {
    const s = state(this);
    stopAutoplayWhenVisible(this);

    if (s.error && s.error.code === 4) {
      return Promise.reject(new DOMException('The element has no supported sources.', 'NotSupportedError'));
    }

    if (!mayPlay(this, s)) {
      lh.log(lh.LOG.warn, "play() failed because the user didn't interact with the document first. https://goo.gl/xX8pDD");
      return Promise.reject(new DOMException(
        "play() failed because the user didn't interact with the document first. https://goo.gl/xX8pDD",
        'NotAllowedError'
      ));
    }

    if (!s.loaded && !s.noSource) loadMedia(this, true);

    // without a source yet, it plays when one arrives and the promise waits
    if ((!s.id || !s.loaded) && s.error) {
      return Promise.reject(new DOMException('The element has no supported sources.', 'NotSupportedError'));
    }

    const p = new Promise((resolve, reject) => s.promises.push({ resolve, reject }));
    const st = status(this);

    playing.add(this);

    if (s.id && s.loaded) {
      const wasPlaying = st && !st[2] && !st[3];
      if (st && st[3]) lh.mediaCall(s.id, MEDIA_CALL.seek, 0, 0);
      lh.mediaCall(s.id, MEDIA_CALL.play);
      fresh(s);

      // already playing with data, so no event will come
      if (wasPlaying && st[5] >= 3) lh.queueTask(() => settlePlay(s, true));
    } else {
      s.playWhenLoaded = true;
    }

    return p;
  });

  method(P, 'pause', function () {
    const s = state(this);
    stopAutoplayWhenVisible(this);

    if (s.deferred) loadMedia(this, true);

    playing.delete(this);
    s.playWhenLoaded = false;

    if (s.id && s.loaded) {
      lh.mediaCall(s.id, MEDIA_CALL.pause);
      fresh(s);
    }

    settlePlay(s, false, 'AbortError', 'The play() request was interrupted by a call to pause(). https://goo.gl/LdLk22');
  });

  method(P, 'addTextTrack', function (kind, label, language) {
    const t = new TextTrack(String(kind), label === undefined ? '' : String(label), language === undefined ? '' : String(language));

    this.textTracks._add(t);
    return t;
  });

  const V = HTMLVideoElement.prototype;

  getter(V, 'videoWidth', function () {
    const st = status(this);
    return st ? st[8] : 0;
  });

  getter(V, 'videoHeight', function () {
    const st = status(this);
    return st ? st[9] : 0;
  });

  for (const a of ['width', 'height']) {
    getter(V, a, function () {
      const n = parseInt(lh.getAttr(this, a), 10);
      return n >= 0 ? n : 0;
    }, function (v) {
      attrSet(this, a, String(v >>> 0));
    });
  }

  getter(V, 'poster', function () {
    const v = lh.getAttr(this, 'poster');
    return v ? resolveUrl(v) : '';
  }, function (v) {
    attrSet(this, 'poster', v);
  });

  method(V, 'getVideoPlaybackQuality', function () {
    const s = state(this);

    return {
      creationTime: lh.now(),
      totalVideoFrames: s.frames + Math.round((this.currentTime || 0) * 30),
      droppedVideoFrames: 0,
      corruptedVideoFrames: 0
    };
  });

  const PIP_KEY = {};
  let pipElement = null;
  let pipWindow = null;

  class PictureInPictureWindow extends EventTarget {
    constructor(key, w, h) {
      if (key !== PIP_KEY) throw new TypeError('Illegal constructor');

      super();
      this._w = w;
      this._h = h;
      this.onresize = null;
    }

    get width() { return this._w; }
    get height() { return this._h; }
  }

  class PictureInPictureEvent extends Event {
    constructor(type, init) {
      init = lh.evDict(init, new.target);
      if (!init || !(init.pictureInPictureWindow instanceof PictureInPictureWindow)) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'PictureInPictureEvent': ",
          "required member pictureInPictureWindow is undefined."
        );
      }

      super(type, init = lh.evDict(init, new.target));

      this._win = init.pictureInPictureWindow;
    }

    get pictureInPictureWindow() { return this._win; }
  }

  function pipLeave(closeWindow) {
    const el = pipElement;
    const win = pipWindow;
    if (!el) return;

    pipElement = null;
    pipWindow = null;

    const s = state(el);
    lh.pipClose(s.id, closeWindow);

    if (win) {
      win._w = 0;
      win._h = 0;
    }

    lh.queueTask(() => lh.dispatch(el, trust(new PictureInPictureEvent('leavepictureinpicture', {
      bubbles: true,
      pictureInPictureWindow: win || new PictureInPictureWindow(PIP_KEY, 0, 0)
    }))));
  }

  lh.pipEvent = function (type) {
    const el = pipElement;
    if (!el) return;

    if (type === 'toggle') {
      if (el.paused) el.play().catch(() => { });
      else el.pause();
      return;
    }

    pipLeave(false);
  };

  method(V, 'requestPictureInPicture', function () {
    const fail = (name, m) => Promise.reject(new DOMException(m, name));

    if (lh.getAttr(this, 'disablepictureinpicture') !== null) {
      return fail('InvalidStateError', '"disablePictureInPicture" attribute is present.');
    }
    if (this.readyState === 0) return fail('InvalidStateError', 'Metadata for the video element are not loaded yet.');
    if (!pipElement && !lh.userActivation()) {
      return fail('NotAllowedError', "Must be handling a user gesture if there isn't already an element in Picture-in-Picture.");
    }
    if (pipElement === this) return Promise.resolve(pipWindow);

    const s = state(this);
    if (!s.id) return fail('InvalidStateError', 'Metadata for the video element are not loaded yet.');

    if (pipElement) pipLeave(false);
    if (!lh.pipOpen(s.id)) return fail('NotSupportedError', 'Picture-in-Picture is not available.');

    const el = this;
    const win = new PictureInPictureWindow(PIP_KEY, Math.round(this.videoWidth) || 0, Math.round(this.videoHeight) || 0);

    pipElement = el;
    pipWindow = win;

    lh.queueTask(() => lh.dispatch(el, trust(new PictureInPictureEvent('enterpictureinpicture', {
      bubbles: true,
      pictureInPictureWindow: win
    }))));

    return Promise.resolve(win);
  });

  getter(V, 'autoPictureInPicture', function () {
    return lh.getAttr(this, 'autopictureinpicture') !== null;
  }, function (v) {
    if (v) attrSet(this, 'autopictureinpicture', '');
    else attrRemove(this, 'autopictureinpicture');
  });

  getter(V, 'disablePictureInPicture', function () {
    return lh.getAttr(this, 'disablepictureinpicture') !== null;
  }, function (v) {
    if (v) attrSet(this, 'disablepictureinpicture', '');
    else attrRemove(this, 'disablepictureinpicture');
  });

  let vfcNext = 1;

  function runsFrames(el) {
    return !el.paused && !el.ended;
  }

  // A playing video has a new frame at each tick, a paused one after its data came or a seek ended (newFrame)
  function queueVideoFrame(el, s) {
    if (s.vfcTick) return;

    s.vfcTick = true;

    lh.ownTimers.requestAnimationFrame((now) => {
      const runs = runsFrames(el);
      const frame = s.newFrame;
      s.vfcTick = s.newFrame = false;
      if (!s.vfc || !s.vfc.size) return;

      // without data its events bring the next tick, or this loop while it plays
      if ((!runs && !frame) || el.readyState < 2) {
        s.newFrame = frame;
        if (runs) queueVideoFrame(el, s);
        return;
      }

      const cbs = [...s.vfc.values()];
      s.vfc.clear();
      s.frames++;

      const meta = {
        presentationTime: now,
        expectedDisplayTime: now + 16.7,
        width: el.videoWidth,
        height: el.videoHeight,
        mediaTime: el.currentTime,
        presentedFrames: s.frames,
        processingDuration: 0
      };

      for (const f of cbs) {
        try {
          f(now, meta);
        } catch (e) {
          lh.reportError(e);
        }
      }
    });
  }

  method(V, 'requestVideoFrameCallback', function (cb) {
    if (typeof cb !== 'function') {
      throw lh.bindingError(
        TypeError,
        "Failed to execute 'requestVideoFrameCallback' on 'HTMLVideoElement': ",
        "The callback provided as parameter 1 is not a function."
      );
    }

    const s = state(this);
    const id = vfcNext++;

    (s.vfc || (s.vfc = new Map())).set(id, cb);
    if (runsFrames(this)) queueVideoFrame(this, s);
    else if (s.lazy && s.deferred) queueWaited();

    return id;
  });

  method(V, 'cancelVideoFrameCallback', function (id) {
    const s = state(this);
    if (s.vfc) s.vfc.delete(id);
  });

  lh.mediaEvent = function (id, code, sb, value) {
    const ref = players.get(id);
    const el = ref && ref.deref();
    if (!el) return;

    const s = state(el);

    if (code >= 40 && code < 60) {
      if (s.source) s.source._event(code, sb, value);
      return;
    }

    fresh(s);

    if (code === EV_LOAD_FAILED) {
      loading.delete(el);
      waitedDone(el);
      if (s.sourceNode && !s.hasMetadata) {
        sourceFailed(el, s);
        return;
      }

      lh.ro(s, 'error').error = new MediaError(4, 'MEDIA_ELEMENT_ERROR: Format error');
      playing.delete(el);
      settlePlay(s, false, 'NotSupportedError', 'Failed to load because no supported source was found.');
      fire(el, 'error');
      return;
    }

    if (code === EV_FORMAT || code === EV_FRAME) {
      const st = status(el);
      if (st && (st[8] !== s.width || st[9] !== s.height)) {
        lh.ro(s, 'width').width = st[8];
        lh.ro(s, 'height').height = st[9];
        if (lh.tagName(el) === 'video') fire(el, 'resize');
      }
      return;
    }

    const name = EVENTS[code];
    if (!name) return;

    if (s.quiet && s.quiet[name] > 0) {
      s.quiet[name]--;
      return;
    }

    if ((s.noSource || s.skipEvents) && name !== 'volumechange' && name !== 'ratechange' && (s.noSource || name !== 'error')) {
      if (name === 'loadstart') s.skipEvents = false;
      return;
    }

    switch (name) {
      case 'loadstart':
        s.loadStarted = true;
        break;
      case 'suspend':
        loading.delete(el);
        break;
      case 'loadeddata':
      case 'seeked':
        if (name === 'seeked') loading.delete(el);
        if (lh.tagName(el) === 'video') {
          s.newFrame = true;
          queueVideoFrame(el, s);
        }
        break;
      case 'loadedmetadata': {
        s.hasMetadata = true;
        waitedDone(el);
        const st = status(el);

        if (s.startTime > 0) {
          lh.mediaCall(id, MEDIA_CALL.seek, s.startTime, 0);
          s.startTime = 0;
        }

        if (s.playWhenLoaded) {
          s.playWhenLoaded = false;
          lh.mediaCall(id, MEDIA_CALL.play);
        }

        if (st && (st[8] !== s.width || st[9] !== s.height)) {
          lh.ro(s, 'width').width = st[8];
          lh.ro(s, 'height').height = st[9];
          if (s.width && lh.tagName(el) === 'video') {
            fire(el, 'resize');
            fire(el, name);
            return;
          }
        }
        break;
      }
      case 'canplay':
        if (s.newFrame) queueVideoFrame(el, s);
        break;
      case 'canplaythrough':
        loading.delete(el);
        if (streamAutoplay.has(el)) {
          streamAutoplay.delete(el);
          autoplay(el, s);
        }
        break;
      case 'playing':
        settlePlay(s, true);
        if (s.vfc && s.vfc.size) queueVideoFrame(el, s);
        break;
      case 'play':
        playing.add(el);
        if (s.vfc && s.vfc.size) queueVideoFrame(el, s);
        if (el === pipElement) lh.pipState(true);
        break;
      case 'pause':
        playing.delete(el);
        if (el === pipElement) lh.pipState(false);
        settlePlay(s, false, 'AbortError', 'The play() request was interrupted by a call to pause(). https://goo.gl/LdLk22');
        break;
      case 'ended':
        if (lh.getAttr(el, 'loop') === null) playing.delete(el);
        break;
      case 'error': {
        loading.delete(el);
        waitedDone(el);
        if (s.sourceNode && !s.hasMetadata) {
          sourceFailed(el, s);
          return;
        }

        const st = status(el);
        lh.ro(s, 'error').error = new MediaError(st && st[7] ? st[7] : 4);
        playing.delete(el);
        settlePlay(s, false, 'NotSupportedError', 'Failed to load because no supported source was found.');
        break;
      }
      case 'emptied':
        if (!s.loaded) return;
        break;
    }

    fire(el, name);
  };

  // the controls' geometry must match el_media.cpp
  lh.mediaClick = function (el, init) {
    if (!el || !init || lh.nodeType(el) !== 1) return;

    const tag = lh.tagName(el);
    if ((tag !== 'video' && tag !== 'audio') || lh.getAttr(el, 'controls') === null) return;

    const r = el.getBoundingClientRect();
    const x = init.clientX - r.left;
    const y = init.clientY - r.top;
    const w = r.width;
    const h = r.height;

    const toggle = () => {
      if (el.paused || el.ended) el.play().catch(() => { });
      else el.pause();
    };

    const seek = (x0, x1) => {
      const d = el.duration;
      if (d > 0 && isFinite(d)) lh.ro(el, 'currentTime').currentTime = Math.max(0, Math.min(1, (x - x0) / (x1 - x0))) * d;
    };

    if (tag === 'audio') {
      if (x < 44) toggle();
      else if (x >= w - 44) el.muted = !el.muted;
      else if (w >= 200 && x >= 148 && x < w - 52) seek(148, w - 52);
      return;
    }

    if (h >= 60 && y >= h - 58 && y < h - 32) {
      seek(12, w - 12);
      return;
    }

    if (h >= 60 && y >= h - 32) {
      if (x < 44) toggle();
      else if (x >= w - 44) toggleFullscreen(el);
      else if (x >= w - 80 && w >= 120) el.muted = !el.muted;
      return;
    }

    toggle();
  };

  function toggleFullscreen(el) {
    if (global.document.fullscreenElement === el) global.document.exitFullscreen().catch(() => { });
    else el.requestFullscreen().catch(() => { });
  }

  lh.mediaDblClick = function (el) {
    if (el && lh.nodeType(el) === 1 && lh.tagName(el) === 'video' && lh.getAttr(el, 'controls') !== null) toggleFullscreen(el);
  };

  lh.mediaAttr = function (el, tag, name, value) {
    if (tag === 'source') {
      // a <source> src makes a media element without a resource load
      const p = lh.parent(el);
      if (name === 'src' && p &&
        (lh.tagName(p) === 'video' || lh.tagName(p) === 'audio') &&
        lh.getAttr(p, 'src') === null &&
        !state(p).loaded &&
        lh.connected(p)) {
        lh.queueTask(() => {
          const s = state(p);
          if (s.loaded) return;

          if (!s.noSource) loadMedia(p, false);
          // it had no src when it was passed over
          else if (!triedSources.has(el) && lh.parent(el) === p) tryNextSource(p, s, lh.sibling(el, -1));
        });
      }

      return;
    }

    const s = state(el);

    if (name === 'src') {
      if (value !== null) resetRate(el, s);
      loadMedia(el, false);
    } else if (name === 'loop' && s.id) lh.mediaCall(s.id, MEDIA_CALL.loop, value !== null ? 1 : 0);
    else if (name === 'preload' && s.id) lh.mediaCall(s.id, MEDIA_CALL.preload, preloadOf(el));
    else if (name === 'preload' && s.deferred && preloadOf(el) > 0) loadMedia(el, false);
  };

  lh.mediaConnected = function (el) {
    const s = state(el);
    if (s.noSource) {
      tryNextSource(el, s, s.sourceNode);
      return;
    }

    if (!s.loaded && !s.deferred && !s.error &&
      (lh.getAttr(el, 'src') !== null || s.srcObject || lh.queryAll(el, 'source').length)) {
      loadMedia(el, false);
    }
  };

  lh.mediaScan = function () {
    for (const el of lh.queryAll(lh.root(), 'video, audio')) {
      const s = state(el);
      if (!s.loaded && !s.deferred) lh.mediaConnected(el);
    }
  };

  // cues aren't rendered
  class TextTrackCueList {
    constructor() {
      this._c = [];
    }

    get length() {
      return this._c.length;
    }

    getCueById(id) {
      return this._c.find((c) => c.id === id) || null;
    }

    [Symbol.iterator]() {
      return this._c[Symbol.iterator]();
    }
  }

  class TextTrack extends EventTarget {
    constructor(kind, label, language) {
      super();
      this.kind = kind;
      this.label = label;
      this.language = language;
      this.id = '';
      this._mode = 'hidden';
      this._cues = new TextTrackCueList();
      this.oncuechange = null;
    }

    get mode() { return this._mode; }

    set mode(v) {
      if (v === 'disabled' || v === 'hidden' || v === 'showing') this._mode = v;
    }

    get cues() { return this._mode === 'disabled' ? null : this._cues; }
    get activeCues() { return this._mode === 'disabled' ? null : new TextTrackCueList(); }

    addCue(c) {
      this._cues._c.push(c);
      c.track = this;
    }

    removeCue(c) {
      const i = this._cues._c.indexOf(c);
      if (i < 0) throw new DOMException('The specified cue is not listed in the TextTrack\'s list of cues.', 'NotFoundError');

      this._cues._c.splice(i, 1);
      c.track = null;
    }
  }

  class TextTrackList extends EventTarget {
    constructor() {
      super();
      this._t = [];
      this.onaddtrack = this.onremovetrack = this.onchange = null;
    }

    get length() { return this._t.length; }

    getTrackById(id) {
      return this._t.find((t) => t.id === id) || null;
    }

    _add(t) {
      defProp(this, this._t.length, { value: t, configurable: true, enumerable: true });
      this._t.push(t);
      queueFire(this, 'addtrack');
    }

    [Symbol.iterator]() {
      return this._t[Symbol.iterator]();
    }
  }

  // disabled unless "default", so cues are null until the track shows
  {
    const HTMLTrackElement = global.HTMLTrackElement;
    if (HTMLTrackElement) {
      const P = HTMLTrackElement.prototype;
      const kinds = ['subtitles', 'captions', 'descriptions', 'chapters', 'metadata'];

      defProp(P, 'track', {
        configurable: true,
        enumerable: true,
        get() {
          if (!this._track) {
            this._track = new TextTrack(this.kind, this.label, this.srclang);
            this._track._mode = attrHas(this, 'default') ? 'showing' : 'disabled';
          }

          return this._track;
        }
      });

      defProp(P, 'kind', {
        configurable: true,
        enumerable: true,
        get() {
          const k = (attrGet(this, 'kind') || '').toLowerCase();

          return kinds.includes(k) ? k
            : k ? 'metadata'
            : 'subtitles';
        },
        set(v) {
          attrSet(this, 'kind', v);
        }
      });

      for (const a of ['label', 'srclang']) {
        defProp(P, a, {
          configurable: true,
          enumerable: true,
          get() {
            return attrGet(this, a) || '';
          },
          set(v) {
            attrSet(this, a, v);
          }
        });
      }

      defProp(P, 'src', {
        configurable: true,
        enumerable: true,
        get() {
          const s = attrGet(this, 'src');
          return s === null ? '' : resolveUrl(s);
        },
        set(v) {
          attrSet(this, 'src', v);
        }
      });

      defProp(P, 'default', {
        configurable: true,
        enumerable: true,
        get() {
          return attrHas(this, 'default');
        },
        set(v) {
          if (v) attrSet(this, 'default', '');
          else attrRemove(this, 'default');
        }
      });

      defProp(P, 'readyState', { configurable: true, enumerable: true, get() { return 0; } });

      for (const [k, v] of Object.entries({ NONE: 0, LOADING: 1, LOADED: 2, ERROR: 3 })) {
        defProp(P, k, { value: v, enumerable: true });
        defProp(HTMLTrackElement, k, { value: v, enumerable: true });
      }
    }
  }

  // Chrome's VTTCue extends TextTrackCue, which has the cue's timing and track
  const cueToken = lh.privateSymbol('cue');

  class TextTrackCue extends EventTarget {
    constructor(t) {
      if (t !== cueToken) throw lh.bindingError(TypeError, "Failed to construct 'TextTrackCue': ", "Illegal constructor");

      super();
    }
  }

  lh.defineHandlers(TextTrackCue.prototype, ['enter', 'exit'], false);
  lh.docInit(() => lh.idlAttributes(TextTrackCue, ['track', 'id', 'startTime', 'endTime', 'pauseOnExit']));

  class VTTCue extends TextTrackCue {
    constructor(startTime, endTime, text) {
      super(cueToken);
      lh.roAssign(this, {
        id: '',
        startTime: Number(startTime),
        endTime: Number(endTime),
        pauseOnExit: false,
        track: null,
        text: String(text),
        vertical: '',
        snapToLines: true,
        line: 'auto',
        position: 'auto',
        size: 100,
        align: 'center'
      });
    }

    getCueAsHTML() {
      const f = global.document.createDocumentFragment();
      f.textContent = this.text;
      return f;
    }
  }

  // MSE player events arrive through lh.mediaEvent with codes 40..54
  class SourceBufferList extends EventTarget {
    constructor() {
      super();
      this._b = [];
      this.onaddsourcebuffer = this.onremovesourcebuffer = null;
    }

    get length() { return this._b.length; }

    _set(list) {
      for (let i = list.length; i < this._b.length; i++)
        delete this[i];

      this._b = list.slice();
      list.forEach((b, i) => defProp(this, i, { value: b, configurable: true, enumerable: true }));
    }

    [Symbol.iterator]() {
      return this._b[Symbol.iterator]();
    }
  }

  function invalidState(what) {
    return new DOMException(what, 'InvalidStateError');
  }

  class SourceBuffer extends EventTarget {
    constructor(ms, id, type) {
      super();
      this._ms = ms;
      this._id = id;
      this._type = type;
      this._updating = false;
      this._mode = 'segments';
      this._offset = 0;
      this._aws = 0;
      this._awe = Infinity;
      this._startFired = false;
      this._op = 0;
      this._inPlayer = false;
      this._started = false;
      this._skip = 0; // see _begin

      this.onupdatestart = this.onupdate = this.onupdateend = this.onerror = this.onabort = null;
    }

    get updating() { return this._updating; }
    get mode() { return this._mode; }

    set mode(v) {
      if (v !== 'segments' && v !== 'sequence') return;

      this._live('mode');
      this._mode = v;
      lh.mseCall(this._ms._id, this._id, MSE_CALL.sequenceMode, v === 'sequence' ? 1 : 0);
    }

    get buffered() {
      if (!this._ms) {
        throw invalidState(
          "Failed to read the 'buffered' property from 'SourceBuffer': This SourceBuffer has been removed from the parent media source."
        );
      }

      return new TimeRanges(readRanges(lh.mseBuffered(this._ms._id, this._id), 0)[0]);
    }

    get timestampOffset() { return this._offset; }

    set timestampOffset(v) {
      this._live('timestampOffset');
      this._offset = Number(v);
      lh.mseCall(this._ms._id, this._id, MSE_CALL.timestampOffset, this._offset);
    }

    get appendWindowStart() { return this._aws; }

    set appendWindowStart(v) {
      this._live('appendWindowStart');
      v = Number(v);
      if (!(v >= 0) || v >= this._awe) {
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'appendWindowStart' property on 'SourceBuffer': ",
          "The value provided is outside the range."
        );
      }

      this._aws = v;
      lh.mseCall(this._ms._id, this._id, MSE_CALL.appendWindow, this._aws, this._awe);
    }

    get appendWindowEnd() { return this._awe; }

    set appendWindowEnd(v) {
      this._live('appendWindowEnd');
      v = Number(v);
      if (isNaN(v) || v <= this._aws) {
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'appendWindowEnd' property on 'SourceBuffer': ",
          "The value provided is outside the range."
        );
      }

      this._awe = v;
      lh.mseCall(this._ms._id, this._id, MSE_CALL.appendWindow, this._aws, this._awe);
    }

    _live(what) {
      if (!this._ms) {
        throw invalidState(
          `Failed to set the '${what}' property on 'SourceBuffer': This SourceBuffer has been removed from the parent media source.`
        );
      }
      if (this._updating) {
        throw invalidState(`Failed to set the '${what}' property on 'SourceBuffer': This SourceBuffer is still processing an 'appendBuffer' or 'remove' operation.`);
      }
    }

    // An update the player works on (_inPlayer) ends with one updateend event of its own. The page may be told of its end
    // earlier, by abort() or an error: the player's events until that one are then skipped.
    _begin() {
      this._updating = true;
      this._inPlayer = this._started = false;
      this._op++;
    }

    _end() {
      if (this._inPlayer) this._skip++;
      this._inPlayer = this._updating = this._startFired = false;
      this._op++;
    }

    _reopen() {
      const ms = this._ms;
      if (ms._state === 'ended') {
        ms._state = 'open';
        queueFire(ms, 'sourceopen');
      }
    }

    appendBuffer(data) {
      if (!this._ms) {
        throw invalidState(
          "Failed to execute 'appendBuffer' on 'SourceBuffer': This SourceBuffer has been removed from the parent media source."
        );
      }
      if (this._updating) {
        throw invalidState("Failed to execute 'appendBuffer' on 'SourceBuffer': This SourceBuffer is still processing an 'appendBuffer' or 'remove' operation.");
      }

      let view;
      if (data instanceof ArrayBuffer || (global.SharedArrayBuffer && data instanceof global.SharedArrayBuffer)) {
        view = new Uint8Array(data);
      } else if (ArrayBuffer.isView(data)) {
        view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      } else {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'appendBuffer' on 'SourceBuffer': ",
          "The provided value is not of type '(ArrayBuffer or ArrayBufferView)'."
        );
      }

      this._reopen();
      this._begin();

      const r = lh.emeAppend(this._ms._id, this._id, emeKeysId(this._ms._el), view.buffer, view.byteOffset, view.byteLength);

      if (r[0] === 4) {
        this._updating = false;
        throw new DOMException(
          "Failed to execute 'appendBuffer' on 'SourceBuffer': The SourceBuffer is full, and cannot free space to append additional buffers.",
          'QuotaExceededError'
        );
      }

      this._emeResult(r);
    }

    // r[0]: 0 given to the player, 1 waiting for a key, 2 nothing yet, else failed; r[1]: init data
    _emeResult(r) {
      const el = this._ms && this._ms._el;
      const op = this._op;

      if (r[1] && el) {
        const initData = r[1];
        lh.queueTask(() => lh.dispatch(el, trust(new MediaEncryptedEvent('encrypted', { initDataType: 'cenc', initData }))));
      }

      switch (r[0]) {
        case 0:
          emeWaiting.delete(this);
          this._inPlayer = true;
          break;
        case 1:
          if (!emeWaiting.has(this)) {
            emeWaiting.add(this);
            this._startFired = this._started = true;
            queueFire(this, 'updatestart');
            if (el) queueFire(el, 'waitingforkey');
          }
          break;
        case 2:
          emeWaiting.delete(this);
          lh.queueTask(() => {
            if (this._op !== op) return;

            if (!this._startFired) {
              this._started = true;
              fire(this, 'updatestart');
            }

            this._startFired = false;
            if (this._op !== op) return;

            fire(this, 'update');
            if (this._op !== op) return;

            this._updating = false;
            fire(this, 'updateend');
          });
          break;
        default:
          emeWaiting.delete(this);
          lh.queueTask(() => {
            if (this._op === op) this._failed();
          });
          break;
      }
    }

    _emeRetry() {
      if (!this._ms || !emeWaiting.has(this)) return;

      this._emeResult(lh.emeAppend(this._ms._id, this._id, emeKeysId(this._ms._el)));
    }

    remove(start, end) {
      if (!this._ms) {
        throw invalidState(
          "Failed to execute 'remove' on 'SourceBuffer': This SourceBuffer has been removed from the parent media source."
        );
      }
      if (this._updating) {
        throw invalidState(
          "Failed to execute 'remove' on 'SourceBuffer': This SourceBuffer is still processing an 'appendBuffer' or 'remove' operation."
        );
      }

      start = Number(start);
      end = Number(end);

      const d = this._ms.duration;

      if (!(start >= 0) || (!isNaN(d) && start > d)) {
        throw new TypeError(`Failed to execute 'remove' on 'SourceBuffer': The start provided (${start}) is outside the range (0, ${d}).`);
      }
      if (!(end > start)) {
        throw new TypeError(`Failed to execute 'remove' on 'SourceBuffer': The end value provided (${end}) must be greater than the start value provided (${start}).`);
      }

      this._reopen();
      this._begin();
      this._inPlayer = true;

      if (!lh.mseCall(this._ms._id, this._id, MSE_CALL.removeRange, start, end)) {
        this._inPlayer = false;
        this._updating = false;
        throw invalidState("Failed to execute 'remove' on 'SourceBuffer'.");
      }
    }

    abort() {
      if (!this._ms || this._ms._state !== 'open') {
        throw invalidState("Failed to execute 'abort' on 'SourceBuffer': The parent media source's readyState is not 'open'.");
      }

      lh.emeAbort(this._ms._id, this._id);
      emeWaiting.delete(this);

      if (this._updating) {
        // bytes that waited for a key never reached the player
        if (this._inPlayer) lh.mseCall(this._ms._id, this._id, MSE_CALL.abort);
        if (!this._started) queueFire(this, 'updatestart');

        this._end();
        queueFire(this, 'abort');
        queueFire(this, 'updateend');
      }

      this._aws = 0;
      this._awe = Infinity;
    }

    changeType(type) {
      type = String(type);
      if (!type) {
        throw lh.bindingError(TypeError, "Failed to execute 'changeType' on 'SourceBuffer': ", "The type provided is empty.");
      }

      this._live('changeType');

      if (!MediaSource.isTypeSupported(type)) {
        throw new DOMException(
          `Failed to execute 'changeType' on 'SourceBuffer': Changing to the type provided ('${type}') is not supported.`,
          'NotSupportedError'
        );
      }

      this._type = type;
    }

    // error and updateend, then the source ends with a decode error
    _failed() {
      this._end();
      fire(this, 'error');
      fire(this, 'updateend');
      if (this._ms && this._ms._state === 'open') this._ms.endOfStream('decode');
    }

    _event(code, value) {
      if (this._skip) {
        if (code === 52) this._skip--;
        return;
      }

      switch (code) {
        case 50:
          this._started = true;
          if (this._startFired) {
            this._startFired = false;
            break;
          }

          fire(this, 'updatestart');
          break;
        case 51:
          fire(this, 'update');
          break;
        case 52:
          this._updating = this._inPlayer = false;
          fire(this, 'updateend');
          break;
        case 53:
          this._failed();
          break;
        case 54:
          this._end();
          fire(this, 'abort');
          fire(this, 'updateend');
          break;
      }
    }
  }

  class MediaSource extends EventTarget {
    constructor() {
      super();
      this._state = 'closed';
      this._el = null;
      this._id = 0;
      this._buffers = [];
      this._duration = NaN;
      this._list = new SourceBufferList();
      this._active = new SourceBufferList();
      this.onsourceopen = this.onsourceended = this.onsourceclose = null;
    }

    static isTypeSupported(type) {
      type = String(type);
      return !!type && lh.mediaCanPlay(type, true) === 'probably';
    }

    static get canConstructInDedicatedWorker() { return false; }
    get readyState() { return this._state; }
    get sourceBuffers() { return this._list; }
    get activeSourceBuffers() { return this._active; }
    get duration() { return this._state === 'closed' ? NaN : this._duration; }

    set duration(v) {
      v = Number(v);
      if (isNaN(v) || v < 0) {
        throw new TypeError(`Failed to set the 'duration' property on 'MediaSource': The value provided (${v}) is negative or NaN.`);
      }
      if (this._state !== 'open') {
        throw invalidState("Failed to set the 'duration' property on 'MediaSource': The MediaSource's readyState is not 'open'.");
      }
      if (this._buffers.some((b) => b._updating)) {
        throw invalidState("Failed to set the 'duration' property on 'MediaSource': The 'updating' attribute is true on one or more of this MediaSource's SourceBuffers.");
      }

      if (this._duration === v) return;

      this._duration = v;
      lh.mseCall(this._id, -1, MSE_CALL.duration, v);
    }

    addSourceBuffer(type) {
      type = String(type);
      if (!type) {
        throw lh.bindingError(TypeError, "Failed to execute 'addSourceBuffer' on 'MediaSource': ", "The type provided is empty.");
      }
      if (!MediaSource.isTypeSupported(type)) {
        throw new DOMException(
          `Failed to execute 'addSourceBuffer' on 'MediaSource': The type provided ('${type}') is unsupported.`,
          'NotSupportedError'
        );
      }
      if (this._state !== 'open') {
        throw invalidState("Failed to execute 'addSourceBuffer' on 'MediaSource': The MediaSource's readyState is not 'open'.");
      }

      const r = lh.mseAdd(this._id, type);
      if (typeof r === 'string') {
        throw new DOMException(
          `Failed to execute 'addSourceBuffer' on 'MediaSource': This MediaSource has reached the limit of SourceBuffer objects it can handle. No additional SourceBuffer objects may be added.`,
          r
        );
      }

      const sb = new SourceBuffer(this, r, type);

      this._buffers.push(sb);
      this._list._set(this._buffers);
      this._active._set(this._buffers);

      queueFire(this._list, 'addsourcebuffer');
      queueFire(this._active, 'addsourcebuffer');

      return sb;
    }

    removeSourceBuffer(sb) {
      const i = this._buffers.indexOf(sb);
      if (i < 0) {
        throw new DOMException(
          "Failed to execute 'removeSourceBuffer' on 'MediaSource': The SourceBuffer provided is not contained in this MediaSource.",
          'NotFoundError'
        );
      }

      if (sb._updating) {
        sb._end();
        lh.mseCall(this._id, sb._id, MSE_CALL.abort);
        queueFire(sb, 'abort');
        queueFire(sb, 'updateend');
      }

      emeWaiting.delete(sb);
      lh.mseCall(this._id, sb._id, MSE_CALL.removeBuffer);

      sb._ms = null;
      this._buffers.splice(i, 1);
      this._list._set(this._buffers);
      this._active._set(this._buffers);

      queueFire(this._list, 'removesourcebuffer');
      queueFire(this._active, 'removesourcebuffer');
    }

    endOfStream(error) {
      if (this._state !== 'open') {
        throw invalidState("Failed to execute 'endOfStream' on 'MediaSource': The MediaSource's readyState is not 'open'.");
      }
      if (this._buffers.some((b) => b._updating)) {
        throw invalidState("Failed to execute 'endOfStream' on 'MediaSource': The 'updating' attribute is true on one or more of this MediaSource's SourceBuffers.");
      }
      if (error !== undefined && error !== 'network' && error !== 'decode') {
        throw new TypeError(`Failed to execute 'endOfStream' on 'MediaSource': The provided value '${error}' is not a valid enum value of type EndOfStreamError.`);
      }

      this._state = 'ended';
      lh.mseCall(
        this._id,
        -1,
        MSE_CALL.endOfStream,
        error === 'network' ? 1
          : error === 'decode' ? 2
          : 0
      );
    }

    setLiveSeekableRange(start, end) {
      this._live = [Number(start), Number(end)];
    }

    clearLiveSeekableRange() {
      this._live = null;
    }

    _attach(el, id) {
      this._el = el;
      this._id = id;
    }

    _detach() {
      if (!this._el) return;

      this._el = null;

      for (const b of this._buffers) {
        b._ms = null;
        emeWaiting.delete(b);
      }

      this._buffers = [];
      this._list._set([]);
      this._active._set([]);

      const was = this._state;
      this._state = 'closed';
      this._duration = NaN;

      if (was !== 'closed') queueFire(this, 'sourceclose');
    }

    _event(code, sb, value) {
      switch (code) {
        case 40: // the player opened the source
          if (!this._el) return;
          this._state = 'open';
          fire(this, 'sourceopen');
          break;
        case 41:
          if (!this._el) return;
          this._state = 'ended';
          fire(this, 'sourceended');
          break;
        case 42:
          if (this._state === 'closed') return;
          this._state = 'closed';
          fire(this, 'sourceclose');
          break;
        default: {
          const b = this._buffers.find((x) => x._id === sb);
          if (b) b._event(code, value);
        }
      }
    }
  }

  defProp(MediaSource.prototype, Symbol.toStringTag, { value: 'MediaSource', configurable: true });
  defProp(SourceBuffer.prototype, Symbol.toStringTag, { value: 'SourceBuffer', configurable: true });
  defProp(SourceBufferList.prototype, Symbol.toStringTag, { value: 'SourceBufferList', configurable: true });

  const URLc = global.URL;
  const createObjectURL = URLc.createObjectURL;
  const revokeObjectURL = URLc.revokeObjectURL;
  defProp(URLc, 'createObjectURL', {
    value: function createObjectURL_(obj) {
      if (obj instanceof MediaSource) {
        const id = 'blob:' + global.location.origin + '/' + global.crypto.randomUUID();
        mediaSources.set(id, obj);
        return id;
      }

      return createObjectURL.call(this, obj);
    },
    writable: true,
    configurable: true
  });
  defProp(URLc.createObjectURL, 'name', { value: 'createObjectURL' });

  defProp(URLc, 'revokeObjectURL', {
    value: function revokeObjectURL_(url) {
      if (mediaSources.delete(String(url))) return;

      return revokeObjectURL.call(this, url);
    },
    writable: true,
    configurable: true
  });
  defProp(URLc.revokeObjectURL, 'name', { value: 'revokeObjectURL' });

  const doc = global.document;
  if (doc) {
    const D = Object.getPrototypeOf(doc);
    defProp(D, 'pictureInPictureEnabled', { get() { return !lh.detached; }, configurable: true, enumerable: true });
    defProp(D, 'pictureInPictureElement', { get() { return pipElement; }, configurable: true, enumerable: true });

    defProp(D, 'exitPictureInPicture', {
      value: function exitPictureInPicture() {
        if (!pipElement) {
          return Promise.reject(new DOMException('There is no Picture-in-Picture element in this document.', 'InvalidStateError'));
        }

        pipLeave(true);
        return Promise.resolve();
      },
      writable: true,
      configurable: true
    });
  }

  // EME, Clear Key only: source buffers hold encrypted bytes until their key arrives
  const CLEARKEY = 'org.w3.clearkey';
  const EME_KEY = lh.privateSymbol('eme');
  const emeWaiting = new Set();
  let mediaKeysIds = 0;
  let sessionIds = 0;

  function emeKeysId(el) {
    const mk = el && state(el).mediaKeys;
    return mk ? mk._id : 0;
  }

  function bytesOf(src, what) {
    if (src instanceof ArrayBuffer) return new Uint8Array(src);
    if (ArrayBuffer.isView(src)) return new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
    throw new TypeError(`Failed to execute '${what}': The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.`);
  }

  const b64urlDecode = (s) => lh.b64.decode(s) || new Uint8Array(0);
  const b64urlEncode = (u8) => lh.b64.encode(u8, true);
  const hexOf = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');

  function keyIdsOf(type, data) {
    const kids = [];

    if (type === 'cenc') {
      const common = '1077efecc0b24d02ace33c1e52e2fb4b';
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);

      for (let p = 0; p + 32 <= data.length;) {
        const size = dv.getUint32(p);
        if (size < 32 || p + size > data.length) return null;

        const type4 = String.fromCharCode(data[p + 4], data[p + 5], data[p + 6], data[p + 7]);
        if (type4 !== 'pssh') return null;

        const version = data[p + 8];
        if (version > 0 && hexOf(data.subarray(p + 12, p + 28)) === common) {
          const n = dv.getUint32(p + 28);
          for (let i = 0; i < n && p + 32 + i * 16 + 16 <= p + size; i++)
            kids.push(data.slice(p + 32 + i * 16, p + 48 + i * 16));
        }

        p += size;
      }
    } else if (type === 'keyids') {
      let o;
      try {
        o = JSON.parse(new global.TextDecoder().decode(data));
      } catch (e) {
        return null;
      }

      if (!o || !Array.isArray(o.kids)) return null;

      for (const k of o.kids) {
        const u = b64urlDecode(k);
        if (u.length !== 16) return null;
        kids.push(u);
      }
    } else if (type === 'webm') {
      if (data.length < 1 || data.length > 512) return null;
      kids.push(data.slice());
    }

    return kids;
  }

  class MediaKeyStatusMap {
    constructor() {
      this._m = new Map();
    }

    get size() { return this._m.size; }

    has(keyId) {
      return this._m.has(hexOf(bytesOf(keyId, 'MediaKeyStatusMap.has')));
    }

    get(keyId) {
      const e = this._m.get(hexOf(bytesOf(keyId, 'MediaKeyStatusMap.get')));
      return e ? e[1] : undefined;
    }

    forEach(cb, thisArg) {
      for (const [k, v] of this._m.values())
        cb.call(thisArg, v, k, this);
    }

    *entries() {
      for (const [k, v] of this._m.values())
        yield [k, v];
    }

    *keys() {
      for (const [k] of this._m.values())
        yield k;
    }

    *values() {
      for (const [, v] of this._m.values())
        yield v;
    }

    [Symbol.iterator]() {
      return this.entries();
    }

    _set(kid, status) {
      this._m.set(hexOf(kid), [kid.buffer.slice(kid.byteOffset, kid.byteOffset + kid.byteLength), status]);
    }
  }

  class MediaKeyMessageEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      if (!init || !init.message) {
        throw lh.bindingError(TypeError, "Failed to construct 'MediaKeyMessageEvent': ", "required member message is undefined.");
      }

      this._messageType = init.messageType || 'license-request';
      this._message = init.message;
    }

    get messageType() { return this._messageType; }
    get message() { return this._message; }
  }

  class MediaEncryptedEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      this._initDataType = (init && init.initDataType) || '';
      this._initData = (init && init.initData) || null;
    }

    get initDataType() { return this._initDataType; }
    get initData() { return this._initData; }
  }

  class MediaKeySession extends EventTarget {
    constructor(key, keys, type) {
      super();
      if (key !== EME_KEY) throw new TypeError('Illegal constructor');

      this._keys = keys;
      this._type = type;
      this._id = '';
      this._closed = false;
      this._started = false;
      this._statuses = new MediaKeyStatusMap();
      this._closedPromise = new Promise((resolve) => { this._closeResolve = resolve; });
      this.onmessage = this.onkeystatuseschange = null;
    }

    get sessionId() { return this._id; }
    get expiration() { return NaN; }
    get closed() { return this._closedPromise; }
    get keyStatuses() { return this._statuses; }

    generateRequest(initDataType, initData) {
      if (this._closed || this._started) {
        return Promise.reject(invalidState(
          "Failed to execute 'generateRequest' on 'MediaKeySession': The session is already initialized."
        ));
      }

      initDataType = String(initDataType);
      let data;
      try {
        data = bytesOf(initData, 'generateRequest');
      } catch (e) {
        return Promise.reject(e);
      }

      if (!initDataType || !data.length) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'generateRequest' on 'MediaKeySession': ",
          "The initData provided is empty."
        ));
      }
      if (!['cenc', 'keyids', 'webm'].includes(initDataType)) {
        return Promise.reject(new DOMException(
          "Failed to execute 'generateRequest' on 'MediaKeySession': The initialization data type '" + initDataType + "' is not supported.",
          'NotSupportedError'
        ));
      }

      const kids = keyIdsOf(initDataType, data);
      if (!kids || !kids.length) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'generateRequest' on 'MediaKeySession': ",
          "Initialization data did not contain any key ID."
        ));
      }

      this._started = true;
      this._id = String(++sessionIds);
      this._keys._sessions.add(this);

      const message = new global.TextEncoder().encode(JSON.stringify({ kids: kids.map(b64urlEncode), type: this._type })).buffer;
      lh.queueTask(() => lh.dispatch(this, trust(new MediaKeyMessageEvent('message', {
        messageType: 'license-request',
        message
      }))));

      return Promise.resolve();
    }

    load() {
      return Promise.reject(lh.bindingError(
        TypeError,
        "Failed to execute 'load' on 'MediaKeySession': ",
        "The session type is not 'persistent-license'."
      ));
    }

    update(response) {
      if (this._closed || !this._started) {
        return Promise.reject(invalidState("Failed to execute 'update' on 'MediaKeySession': The session is not initialized."));
      }

      let data;
      let o;
      try {
        data = bytesOf(response, 'update');
      } catch (e) {
        return Promise.reject(e);
      }
      try {
        o = JSON.parse(new global.TextDecoder().decode(data));
      } catch (e) {
        o = null;
      }

      if (!o || !Array.isArray(o.keys) || !o.keys.length) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'update' on 'MediaKeySession': ",
          "The response is not a valid JSON Web Key Set."
        ));
      }

      const pairs = [];

      for (const k of o.keys) {
        if (!k || k.kty !== 'oct' || typeof k.k !== 'string' || typeof k.kid !== 'string') {
          return Promise.reject(lh.bindingError(
            TypeError,
            "Failed to execute 'update' on 'MediaKeySession': ",
            "The response is not a valid JSON Web Key Set."
          ));
        }

        const kid = b64urlDecode(k.kid);
        const key = b64urlDecode(k.k);

        if (kid.length !== 16 || key.length !== 16) {
          return Promise.reject(lh.bindingError(
            TypeError,
            "Failed to execute 'update' on 'MediaKeySession': ",
            "A key or a key ID of the response isn't 16 bytes long."
          ));
        }

        pairs.push(kid.buffer, key.buffer);
        this._statuses._set(kid, 'usable');
      }

      lh.emeKeys(this._keys._id, pairs);

      lh.queueTask(() => {
        fire(this, 'keystatuseschange');
        this._keys._retry();
      });

      return Promise.resolve();
    }

    close() {
      if (this._closed) return Promise.resolve();

      this._closed = true;
      this._keys._sessions.delete(this);
      this._statuses._m.clear();
      this._closeResolve('closed-by-application');
      return Promise.resolve();
    }

    remove() {
      if (this._closed || !this._started) {
        return Promise.reject(invalidState("Failed to execute 'remove' on 'MediaKeySession': The session is not initialized."));
      }

      for (const e of this._statuses._m.values())
        e[1] = 'released';

      lh.queueTask(() => fire(this, 'keystatuseschange'));

      return Promise.resolve();
    }
  }

  class MediaKeys {
    constructor(key) {
      if (key !== EME_KEY) throw new TypeError('Illegal constructor');

      this._id = ++mediaKeysIds;
      this._sessions = new Set();
      this._el = null;
    }

    createSession(type = 'temporary') {
      type = String(type);
      if (type !== 'temporary') {
        throw new DOMException(
          `Failed to execute 'createSession' on 'MediaKeys': The session type '${type}' is not supported.`,
          'NotSupportedError'
        );
      }

      return new MediaKeySession(EME_KEY, this, type);
    }

    setServerCertificate(cert) {
      try {
        bytesOf(cert, 'setServerCertificate');
      } catch (e) {
        return Promise.reject(e);
      }

      return Promise.resolve(false);
    }

    getStatusForPolicy() {
      return Promise.resolve('usable');
    }

    _retry() {
      for (const sb of [...emeWaiting]) {
        if (sb._ms && sb._ms._el && state(sb._ms._el).mediaKeys === this) sb._emeRetry();
      }
    }
  }

  class MediaKeySystemAccess {
    constructor(key, keySystem, config) {
      if (key !== EME_KEY) throw new TypeError('Illegal constructor');

      this._ks = keySystem;
      this._config = config;
    }

    get keySystem() { return this._ks; }

    getConfiguration() {
      return JSON.parse(JSON.stringify(this._config));
    }

    createMediaKeys() {
      return Promise.resolve(new MediaKeys(EME_KEY));
    }
  }

  // EME "Get Supported Configuration"
  function supportedConfiguration(c) {
    const out = {
      label: c.label || '',
      initDataTypes: [],
      audioCapabilities: [],
      videoCapabilities: [],
      distinctiveIdentifier: 'not-allowed',
      persistentState: 'not-allowed',
      sessionTypes: ['temporary']
    };

    if (c.distinctiveIdentifier === 'required' || c.persistentState === 'required') return null;
    if (Array.isArray(c.sessionTypes) && c.sessionTypes.some((t) => t !== 'temporary')) return null;
    if (Array.isArray(c.initDataTypes) && c.initDataTypes.length) {
      out.initDataTypes = c.initDataTypes.filter((t) => ['cenc', 'keyids', 'webm'].includes(t));
      if (!out.initDataTypes.length) return null;
    }

    const caps = (list, kind) => {
      if (!Array.isArray(list) || !list.length) return true;

      for (const cap of list) {
        const type = cap && String(cap.contentType || '');
        if (type &&
          (cap.robustness || '') === '' &&
          MediaSource.isTypeSupported(type) &&
          type.split('/')[0] === kind) {
          out[kind + 'Capabilities'].push({
            contentType: type,
            robustness: '',
            encryptionScheme: cap.encryptionScheme === undefined ? null : cap.encryptionScheme
          });
        }
      }

      return out[kind + 'Capabilities'].length > 0;
    };

    if (!caps(c.audioCapabilities, 'audio') || !caps(c.videoCapabilities, 'video')) return null;
    if (!(Array.isArray(c.audioCapabilities) && c.audioCapabilities.length)
      && !(Array.isArray(c.videoCapabilities) && c.videoCapabilities.length)) {
      return null;
    }

    return out;
  }

  lh.requestMediaKeySystemAccess = function (keySystem, configs) {
    keySystem = String(keySystem);

    if (!keySystem) {
      return Promise.reject(lh.bindingError(
        TypeError,
        "Failed to execute 'requestMediaKeySystemAccess' on 'Navigator': ",
        "The keySystem parameter is empty."
      ));
    }
    const list = configs && typeof configs[Symbol.iterator] === 'function' ? [...configs] : [];
    if (!list.length) {
      return Promise.reject(lh.bindingError(
        TypeError,
        "Failed to execute 'requestMediaKeySystemAccess' on 'Navigator': ",
        "The supportedConfigurations parameter is empty."
      ));
    }

    const unsupported = () => Promise.reject(new DOMException('Unsupported keySystem or supportedConfigurations.', 'NotSupportedError'));
    if (keySystem !== CLEARKEY) return unsupported();

    for (const c of list) {
      const ok = c && typeof c === 'object' ? supportedConfiguration(c) : null;
      if (ok) return Promise.resolve(new MediaKeySystemAccess(EME_KEY, keySystem, ok));
    }

    return unsupported();
  };

  getter(P, 'mediaKeys', function () { return state(this).mediaKeys || null; });

  method(P, 'setMediaKeys', function setMediaKeys(mediaKeys) {
    if (mediaKeys !== null && !(mediaKeys instanceof MediaKeys)) {
      return Promise.reject(lh.bindingError(
        TypeError,
        "Failed to execute 'setMediaKeys' on 'HTMLMediaElement': ",
        "parameter 1 is not of type 'MediaKeys'."
      ));
    }

    const s = state(this);

    if (mediaKeys && mediaKeys._el && mediaKeys._el !== this) {
      return Promise.reject(new DOMException(
        "Failed to execute 'setMediaKeys' on 'HTMLMediaElement': The MediaKeys object is already in use by another media element.",
        'QuotaExceededError'
      ));
    }

    if (s.mediaKeys && s.mediaKeys !== mediaKeys) s.mediaKeys._el = null;
    s.mediaKeys = mediaKeys || null;

    if (mediaKeys) {
      mediaKeys._el = this;
      lh.queueTask(() => mediaKeys._retry());
    }

    return Promise.resolve();
  });

  lh.defineHandlers(P, ['encrypted', 'waitingforkey'], true);

  for (const [name, value] of Object.entries({
    MediaKeys,
    MediaKeySession,
    MediaKeySystemAccess,
    MediaKeyStatusMap,
    MediaKeyMessageEvent,
    MediaEncryptedEvent
  })) {
    defProp(global, name, { value, writable: true, configurable: true });
  }

  for (const [name, value] of Object.entries({
    MediaSource,
    SourceBuffer,
    SourceBufferList,
    TimeRanges,
    MediaError,
    TextTrack,
    TextTrackList,
    TextTrackCueList,
    TextTrackCue,
    VTTCue,
    PictureInPictureWindow,
    PictureInPictureEvent
  })) {
    defProp(global, name, { value, writable: true, configurable: true });
  }
})(globalThis);
