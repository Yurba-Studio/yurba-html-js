'use strict';
(function (global) {
  const lh = global.__yh;

  // console_level in engine.h
  lh.LOG = { log: 0, info: 1, warn: 2, error: 3, debug: 4 };
  // watch_* in js_engine_impl.h: what the engine tells this script of
  const WATCH = {
    observers: 1, shadow: 2, ranges: 4, custom: 8, popovers: 16, attrNodes: 32, iterators: 64, names: 128, loaded: 256
  };
  lh.WATCH = WATCH;
  // node_data::k_* in js_engine_impl.h
  const HEARD = { foreign: 4, slotting: 8 };

  // idb_call in js_codes.h
  lh.IDB_CALL = { load: 0, write: 1, remove: 2, names: 3, generation: 4, loadPart: 5 };

  // IDL constants (UPPER_CASE numbers, FLOAT_MAT2x3 too) are non-configurable, as Chrome's, and a non-configurable
  // property can't be moved: until 29-order has put each object's names in Chrome's order, the ones defined while dom.js
  // runs stay configurable and wait in lh.heldLocks (29-order puts Object.defineProperty back)
  lh.realDefineProperty = Object.defineProperty;
  // base64 of bytes for every file here, on our btoa/atob, not the page's (a page that wraps them would see the bytes)
  lh.b64 = {
    // url: base64url without padding
    encode(bytes, url) {
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000)
        s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));

      s = lh.btoa(s);
      return url ? s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : s;
    },
    // base64 or base64url, padded or not, to a Uint8Array; null if invalid. urlOnly takes only the "-_" alphabet.
    decode(s, urlOnly) {
      s = String(s);
      if (urlOnly && !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) return null;

      s = s.replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4)
        s += '=';

      const bin = lh.atob(s);
      if (bin === null || bin === undefined) return null;

      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++)
        out[i] = bin.charCodeAt(i);

      return out;
    },
  };

  lh.heldLocks = [];
  lh.holdingLocks = true;

  // timers of ours (a parser's task, an XHR's timeout, a fetch's settle): numbered apart from the page's (its first
  // setTimeout is 1, as in Chrome) and not seen by a page's wrapper of setTimeout; each file takes these names.
  // The same for animation frames (an observer's check, a scroll event) and microtasks: a page that wraps
  // requestAnimationFrame or queueMicrotask sees only its own calls, as in Chrome.
  const ownThen = Promise.prototype.then;
  const ownResolved = Promise.resolve();
  const ownApply = Reflect.apply;
  lh.ownTimers = {
    requestAnimationFrame: (fn) => lh.raf((ts) => {
      try {
        fn(lh.domTime(ts));
      } catch (e) {
        if (lh.reportError) lh.reportError(e);
      }
    }, true),
    cancelAnimationFrame: (id) => {
      if (id) lh.cancelRaf(+id);
    },
    queueMicrotask: (fn) => {
      ownApply(ownThen, ownResolved, [() => {
        try {
          fn();
        } catch (e) {
          if (lh.reportError) lh.reportError(e);
        }
      }]);
    },
    setTimeout: (fn, delay, ...args) => lh.setTask(() => {
      try {
        fn(...args);
      } catch (e) {
        if (lh.reportError) lh.reportError(e);
      }
    }, +delay || 0, false),
    setInterval: (fn, delay, ...args) => lh.setTask(() => {
      try {
        fn(...args);
      } catch (e) {
        if (lh.reportError) lh.reportError(e);
      }
    }, Math.max(+delay || 0, 4), true),
    clearTimeout: (id) => {
      if (id) lh.clearTimer(+id);
    },
    clearInterval: (id) => {
      if (id) lh.clearTimer(+id);
    },
  };
  const {
    setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame, cancelAnimationFrame, queueMicrotask
  } = lh.ownTimers;

  // the window of a frame its parent removed, which scripts may still hold: Chrome's is closed, with no parent, no size,
  // no storage, and its document hidden ('detach' hook)
  lh.detached = false;
  // what other files change when that happens (navigator, screen)
  lh.detachHooks = [];

  // A brand that holds across realms (frames share the runtime): mark(o) puts this realm's "is my document gone" test on
  // o, of(o) gives it back (undefined for anything else, a proxy included). Chrome's bindings check what a method is
  // called on, not where the method came from: another frame's object works, a look-alike (Object.create of the
  // prototype) is an Illegal invocation, and one of a removed frame's fails as that frame's document is not active.
  lh.realmBrand = (name) => {
    const key = lh.privateSymbol('lh.brand.' + name, true);
    const detached = () => lh.detached;
    return {
      mark(o) {
        Object.defineProperty(o, key, { value: detached });
        return o;
      },
      of(o) {
        if (o === null || (typeof o !== 'object' && typeof o !== 'function')) return undefined;

        const f = o[key];
        return typeof f === 'function' ? f : undefined;
      },
    };
  };

  // randomness of ours, from the system: the page's Math.random and crypto.randomUUID stay the page's (a page that
  // wraps them sees none of our calls, and our calls don't move its Math.random sequence)
  lh.random = () => new Uint32Array(lh.cryptoRandom(4))[0] / 4294967296;

  lh.randomUUID = () => {
    const b = new Uint8Array(lh.cryptoRandom(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;

    let h = '';
    for (let i = 0; i < 16; i++)
      h += (b[i] + 256).toString(16).slice(1);

    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  };

  Object.defineProperty = {
    defineProperty(o, k, d) {
      if (lh.holdingLocks && d && typeof d === 'object' && typeof d.value === 'number' && d.configurable !== true &&
        typeof k === 'string' && /^[A-Z][A-Z0-9_x]*$/.test(k) &&
        (typeof o === 'function' || (o !== null && typeof o === 'object'))) {
        const cur = Reflect.getOwnPropertyDescriptor(o, k);
        if (cur === undefined || cur.configurable) {
          lh.heldLocks.push(o, k);
          return lh.realDefineProperty(o, k, Object.assign({}, d, { configurable: true }));
        }
      }
      return lh.realDefineProperty(o, k, d);
    }
  }.defineProperty;

  // Is self an instance of the interface whose prototype is P (named name), from this window or another (Chrome's
  // bindings accept a same-kind object of any window: brand checks go by the interface, not the realm)?
  const protoOf = Object.getPrototypeOf;
  const ownDesc = Object.getOwnPropertyDescriptor;
  const isProtoOf = Function.prototype.call.bind(Object.prototype.isPrototypeOf);

  lh.isBrand = (self, P, name) => {
    if (self === null || (typeof self !== 'object' && typeof self !== 'function')) return false;
    if (isProtoOf(P, self)) return true;

    for (let p = protoOf(self); p; p = protoOf(p)) {
      const c = ownDesc(p, 'constructor');
      if (c && typeof c.value === 'function' && c.value.name === name && p !== c.value) return true;
    }

    return false;
  };

  // What built-in object v is, from this window or another one (a same-origin frame's objects come from its own
  // constructors): '' for any other object. The tag is a hint anyone can set; the object's internal slot confirms it.
  const tagOf = Function.prototype.call.bind(Object.prototype.toString);
  const ownApplyOf = Reflect.apply;
  const isView = ArrayBuffer.isView;
  const slotReaders = {
    ArrayBuffer: ownDesc(ArrayBuffer.prototype, 'byteLength').get,
    Date: Date.prototype.getTime,
    RegExp: ownDesc(RegExp.prototype, 'source').get,
    Map: ownDesc(Map.prototype, 'size').get,
    Set: ownDesc(Set.prototype, 'size').get,
  };

  const slotHolds = (v, kind) => {
    try {
      ownApplyOf(slotReaders[kind], v, []);
      return true;
    } catch (e) {
      return false;
    }
  };

  const ownKinds = [['Map', Map], ['Set', Set], ['ArrayBuffer', ArrayBuffer], ['Date', Date], ['RegExp', RegExp]];

  lh.builtinKind = (v) => {
    if (v === null || typeof v !== 'object') return '';
    if (isView(v)) return 'View';

    const kind = tagOf(v).slice(8, -1);
    switch (kind) {
      case 'ArrayBuffer':
      case 'Date':
      case 'RegExp':
      case 'Map':
      case 'Set':
        return slotHolds(v, kind) ? kind : '';
      // these have no slot to read: the tag is the engine's own unless the object names itself
      case 'Error':
      case 'Boolean':
      case 'Number':
      case 'String':
        return v[Symbol.toStringTag] === undefined ? kind : '';
    }

    // a subclass with a tag of its own
    for (let i = 0; i < ownKinds.length; i++)
      if (v instanceof ownKinds[i][1]) return slotHolds(v, ownKinds[i][0]) ? ownKinds[i][0] : '';
    return v instanceof Error ? 'Error' : '';
  };

  lh.isBuffer = (v) => v instanceof ArrayBuffer ||
    (v !== null && typeof v === 'object' && tagOf(v) === '[object ArrayBuffer]' && slotHolds(v, 'ArrayBuffer'));

  // An error of Chrome's bindings: V8 makes it with the bare message, which error.stack keeps, and Blink then puts
  // "Failed to execute 'x' on 'Y': " before the message property (e.stack starts "TypeError: 2 arguments
  // required..." while e.message has the prefix). DOMExceptions keep the whole text in both.
  lh.bindingError = (Ctor, prefix, message) => {
    const e = new Ctor(message);
    Object.defineProperty(e, 'message', { value: prefix + message, writable: true, enumerable: false, configurable: true });
    return e;
  };

  // the element's own attribute methods, not a page's replacements: Chrome's property setters run no page code
  const attrSet = (el, n, v) => (lh.ownAttr ? lh.ownAttr.set : el.setAttribute).call(el, n, v);
  const attrRemove = (el, n) => (lh.ownAttr ? lh.ownAttr.remove : el.removeAttribute).call(el, n);
  const attrGet = (el, n) => (lh.ownAttr ? lh.ownAttr.get : el.getAttribute).call(el, n);
  const attrHas = (el, n) => (lh.ownAttr ? lh.ownAttr.has : el.hasAttribute).call(el, n);

  // per-document setup goes in docInit; the rest runs once, into the V8 snapshot
  const docInits = [];
  lh.docInit = (fn) => { docInits.push(fn); };

  global.__yhInit = () => {
    for (const fn of docInits)
      fn();
  };

  // works across frames, unlike instanceof Node
  const isNode = (v) => v !== null && typeof v === 'object' && lh.isNode(v);

  // a per-node cache on a prototype would be shared by every node
  const cacheOwner = (o) => {
    if (o === null || typeof o !== 'object' || (typeof o.constructor === 'function' && o.constructor.prototype === o)) {
      throw new TypeError('Illegal invocation');
    }

    return o;
  };

  const defProp = Object.defineProperty;
  const defGetter = (obj, name, get, set) => defProp(obj, name, { get, set, configurable: true, enumerable: true });

  const rApply = Reflect.apply;
  const foreign = (self, receiver) => self !== null && receiver !== self && receiver !== undefined && receiver !== null;

  // A method named key, with length n, that runs fn. A function whose name or length is redefined gets a map and a
  // property table of its own (170 bytes, and there are thousands), so each length has its literal.
  // min, self: with fewer arguments, or on another receiver than self (null: any), refuse(receiver, count) answers.
  lh.method = (key, n, fn, min = 0, self = null, refuse = undefined) => {
    switch (n) {
      case 0:
        return {
          [key]() {
            if (arguments.length < min || foreign(self, this)) return refuse(this, arguments.length);

            return rApply(fn, this, arguments);
          }
        }[key];

      case 1:
        return {
          [key](a) {
            if (arguments.length < min || foreign(self, this)) return refuse(this, arguments.length);

            return rApply(fn, this, arguments);
          }
        }[key];

      case 2:
        return {
          [key](a, b) {
            if (arguments.length < min || foreign(self, this)) return refuse(this, arguments.length);

            return rApply(fn, this, arguments);
          }
        }[key];

      case 3:
        return {
          [key](a, b, c) {
            if (arguments.length < min || foreign(self, this)) return refuse(this, arguments.length);

            return rApply(fn, this, arguments);
          }
        }[key];

      case 4:
        return {
          [key](a, b, c, d) {
            if (arguments.length < min || foreign(self, this)) return refuse(this, arguments.length);

            return rApply(fn, this, arguments);
          }
        }[key];

      case 5:
        return {
          [key](a, b, c, d, e) {
            if (arguments.length < min || foreign(self, this)) return refuse(this, arguments.length);

            return rApply(fn, this, arguments);
          }
        }[key];

      case 6:
        return {
          [key](a, b, c, d, e, f) {
            if (arguments.length < min || foreign(self, this)) return refuse(this, arguments.length);

            return rApply(fn, this, arguments);
          }
        }[key];
    }

    const f = {
      [key](...args) {
        if (args.length < min || foreign(self, this)) return refuse(this, args.length);

        return rApply(fn, this, args);
      }
    }[key];

    return defProp(f, 'length', { value: n, configurable: true });
  };

  // a CSP without 'unsafe-eval' replaces the global one
  const NativeFunction = Function;

  // V8 without ICU returns normalize() input unchanged
  if (lh.normalize && 'Å'.normalize('NFC') !== 'Å') {
    const forms = { NFC: 0, NFD: 1, NFKC: 2, NFKD: 3 };
    const normalizeNative = lh.normalize;
    defProp(String.prototype, 'normalize', {
      value: {
        normalize(form) {
          if (this === undefined || this === null) throw new TypeError('String.prototype.normalize called on null or undefined');

          const f = form === undefined ? 'NFC' : String(form);
          if (!Object.prototype.hasOwnProperty.call(forms, f)) {
            throw new RangeError('The normalization form should be one of NFC, NFD, NFKC, NFKD.');
          }

          return normalizeNative(String(this), forms[f]);
        }
      }.normalize,
      writable: true, configurable: true, enumerable: false,
    });
  }

  const listenersKey = lh.privateSymbol('listeners', true); // shared: an element may be put in another window's document

  // shared by all realms: frames share the runtime
  const eventBrand = lh.privateSymbol('lh.event', true);

  // The hidden state (23-shape.js stateOf) is under a private symbol, which is an own key only and which a proxy can't
  // hold (V8 reads it as undefined and refuses to write it). A proxy keeps its state here instead; one of ours whose
  // methods run with the proxy as this shares its target's.
  const stateKey = lh.privateSymbol('lh.state', true);
  lh.proxyStates = new WeakMap();

  lh.shareState = (proxy, target) => {
    let s = target[stateKey];
    if (s === undefined) {
      s = {};
      Object.defineProperty(target, stateKey, { value: s, writable: true, configurable: true });
    }

    lh.proxyStates.set(proxy, s);
    return proxy;
  };

  // a private symbol is an own key only: one a prototype holds is found by walking the chain
  lh.protoBrand = (o, key) => {
    for (let p = o; p !== null && (typeof p === 'object' || typeof p === 'function'); p = Object.getPrototypeOf(p)) {
      const v = p[key];
      if (v !== undefined) return v;
    }
    return undefined;
  };

  // Chrome's DOM clock: monotonic ticks clamped to 100 us, minus the time origin, both large numbers in doubles (the
  // subtraction leaves its rounding in the last digits: 2484.0999999996275, not 2484.1). A clean 0.1 grid, or the raw
  // microseconds rAF had, is not what a page sees in Chrome.
  // a random base for the rounding of event times, drawn per document (a value made while dom.js runs would be the same
  // in every document and session the snapshot serves)
  let clockBase = 0;
  let clockOrigin = 0;

  const newClock = () => {
    clockBase = 1e6 + Math.floor(lh.random() * 5e7);
    clockOrigin = Math.floor(clockBase * 10) / 10;
  };

  newClock();
  lh.docInit(newClock);
  const domTime = lh.domTime = (t) => Math.floor((clockBase + t) * 10) / 10 - clockOrigin;
  // The events one input makes (pointer and mouse, boundary ones, keydown and keypress, click) carry the time of that
  // input, as Chrome's do; it is a little before they are handled.
  let inputTime = -1;

  const inputDerived = new Set([
    'pointerrawupdate', 'pointermove', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'pointerdown', 'pointerup',
    'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu',
    'dblclick', 'keydown', 'keypress', 'keyup', 'wheel', 'gotpointercapture', 'lostpointercapture'
  ]);

  // Writes to Chrome's read-only attributes (27-conform.js drops their setters, as Chrome has none): our own code
  // writes them as lh.ro(obj, 'name').name = v, which is the object's hidden state when that attribute lost its setter
  // on the object's prototype chain, else the object itself (tools/compat/rowrites.mjs made those writes).
  const roStripped = new Map(); // name -> prototypes whose accessor of that name has no setter now
  const roHasOwn = Object.hasOwn;
  lh.roStripped = roStripped;
  lh.idlGetters = new WeakSet(); // the accessors 23-shape.js keeps in the hidden state, by the attribute's name

  // decided by the accessor itself (a getter without a setter, where a plain write would throw), so an object of
  // another frame, whose prototypes this frame's table doesn't know, works too
  const roGetOwn = Object.getOwnPropertyDescriptor;

  // The answer per object's prototype and name is kept (each event dispatch writes four of these): an object with a
  // property of that name of its own (a page's shadowing getter, as ShadyDOM's) is looked at again every time
  const roCache = new Map(); // name -> WeakMap(prototype -> true when the hidden state takes the write)

  // lh.stateOf (23-shape.js, defined after this file), kept once found: lh is a large object, and each event dispatch
  // makes several of these calls
  let roStateOf = null;

  lh.ro = (o, k) => {
    if (roStripped.size === 0 || !roStripped.has(k) || o === null || (typeof o !== 'object' && typeof o !== 'function')) return o;

    const own = roHasOwn(o, k);
    const proto = own ? null : Object.getPrototypeOf(o);
    let byProto = proto !== null ? roCache.get(k) : undefined;
    if (byProto !== undefined) {
      const v = byProto.get(proto);
      if (v !== undefined) return v ? (roStateOf || (roStateOf = lh.stateOf))(o) : o;
    }

    let state = false;
    for (let p = o; p; p = Object.getPrototypeOf(p)) {
      if (!roHasOwn(p, k)) continue;
      const d = roGetOwn(p, k);
      state = !!(d.get && !d.set);
      break;
    }

    if (proto !== null) {
      if (byProto === undefined) roCache.set(k, (byProto = new WeakMap()));
      byProto.set(proto, state);
    }

    return state ? lh.stateOf(o) : o;
  };

  // a prototype's accessor changed (23-shape strips a setter, a page redefines one): the kept answers go
  lh.roForget = () => {
    roCache.clear();
    fastEventProtos = new WeakMap();
  };

  // new Event() writes the whole hidden state as one literal, also for the classes over it: growing an object field by
  // field through their constructors cost more than the dispatch. Each of those says its kind right before super().
  const UI = 1;
  const POINTER = 2; // the mouse's too: a MouseEvent has no attribute that shows a pointer's field
  const KEY = 3;
  const CUSTOM = 4; // CustomEvent itself, not a class over it: its init object is read here, not copied
  let nextKind = 0;
  let filledKind = 0; // what the last Event constructor filled

  function asKind(kind, init) {
    if (nextKind === 0) nextKind = kind;
    return init;
  }

  const uiFields = ['view', 'detail'];
  const mouseFields = [
    'clientX', 'clientY', '_pageX', '_pageY', 'screenX', 'screenY', 'x', 'y', 'button', 'buttons', 'ctrlKey', 'shiftKey', 'altKey',
    'metaKey', 'relatedTarget', 'movementX', 'movementY',
  ];
  const pointerFields = [
    'pointerId', 'pointerType', 'isPrimary', 'width', 'height', 'pressure', 'tiltX', 'tiltY', 'twist', 'tangentialPressure',
    'altitudeAngle', 'azimuthAngle',
  ];
  const keyFields = [
    'key', 'code', 'keyCode', 'charCode', 'ctrlKey', 'shiftKey', 'altKey', 'metaKey', 'repeat', 'location', 'isComposing',
  ];

  // the names whose accessors 26-native.js makes, which it can't find in the constructors
  lh.stateFields = { __proto__: null, UIEvent: uiFields, MouseEvent: mouseFields, PointerEvent: pointerFields, KeyboardEvent: keyFields };

  // names whose accessors on proto keep their value in the hidden state by that name
  function inState(proto, names) {
    return names.every(k => {
      for (let p = proto; p; p = Object.getPrototypeOf(p))
        if (roHasOwn(p, k)) return k[0] === '_' || lh.idlGetters.has(roGetOwn(p, k).get);
      return false;
    });
  }

  const shapedKinds = [false, false, false, false, false];

  function kindShaped(kind) {
    if (shapedKinds[kind]) return true;
    if (kind === CUSTOM) return (shapedKinds[kind] = inState(CustomEvent.prototype, ['detail']));

    let ok = inState(UIEvent.prototype, uiFields);
    if (kind === POINTER) ok = ok && inState(MouseEvent.prototype, mouseFields) && inState(PointerEvent.prototype, pointerFields);
    else if (kind === KEY) ok = ok && inState(KeyboardEvent.prototype, keyFields);
    return (shapedKinds[kind] = ok);
  }

  const eventState = (type, init) => ({
    type, bubbles: !!init.bubbles, cancelable: !!init.cancelable, composed: !!init.composed,
    defaultPrevented: false, target: null, currentTarget: null, eventPhase: 0, timeStamp: domTime(lh.now()),
    _stop: false, _stopImmediate: false, _passive: false, _path: null, _targets: null, _flags: null, _dispatched: false,
  });

  const uiState = (type, init) => ({
    type, bubbles: !!init.bubbles, cancelable: !!init.cancelable, composed: !!init.composed,
    defaultPrevented: false, target: null, currentTarget: null, eventPhase: 0, timeStamp: domTime(lh.now()),
    _stop: false, _stopImmediate: false, _passive: false, _path: null, _targets: null, _flags: null, _dispatched: false,
    view: init.view || null, detail: init.detail || 0,
  });

  const pointerState = (type, init) => ({
    type, bubbles: !!init.bubbles, cancelable: !!init.cancelable, composed: !!init.composed,
    defaultPrevented: false, target: null, currentTarget: null, eventPhase: 0, timeStamp: domTime(lh.now()),
    _stop: false, _stopImmediate: false, _passive: false, _path: null, _targets: null, _flags: null, _dispatched: false,
    view: init.view || null, detail: init.detail || 0,

    clientX: init.clientX || 0, clientY: init.clientY || 0,
    _pageX: 'pageX' in init ? init.pageX : null, _pageY: 'pageY' in init ? init.pageY : null,
    screenX: init.screenX || 0, screenY: init.screenY || 0, x: init.clientX || 0, y: init.clientY || 0,
    button: init.button || 0, buttons: init.buttons || 0,
    ctrlKey: !!init.ctrlKey, shiftKey: !!init.shiftKey, altKey: !!init.altKey, metaKey: !!init.metaKey,
    relatedTarget: init.relatedTarget || null, movementX: init.movementX || 0, movementY: init.movementY || 0,

    pointerId: init.pointerId || 0, pointerType: init.pointerType || '', isPrimary: !!init.isPrimary,
    width: init.width || 1, height: init.height || 1, pressure: init.pressure || 0,
    tiltX: init.tiltX || 0, tiltY: init.tiltY || 0, twist: init.twist || 0, tangentialPressure: init.tangentialPressure || 0,
    altitudeAngle: 'altitudeAngle' in init ? +init.altitudeAngle : Math.PI / 2, azimuthAngle: init.azimuthAngle || 0,
  });

  const keyState = (type, init) => ({
    type, bubbles: !!init.bubbles, cancelable: !!init.cancelable, composed: !!init.composed,
    defaultPrevented: false, target: null, currentTarget: null, eventPhase: 0, timeStamp: domTime(lh.now()),
    _stop: false, _stopImmediate: false, _passive: false, _path: null, _targets: null, _flags: null, _dispatched: false,
    view: init.view || null, detail: init.detail || 0,

    key: init.key || '', code: init.code || '', keyCode: init.keyCode || 0, charCode: init.charCode || 0,
    ctrlKey: !!init.ctrlKey, shiftKey: !!init.shiftKey, altKey: !!init.altKey, metaKey: !!init.metaKey,
    repeat: !!init.repeat, location: init.location || 0, isComposing: !!init.isComposing,
  });

  const customState = (type, init) => ({
    type, bubbles: !!init.bubbles, cancelable: !!init.cancelable, composed: !!init.composed,
    defaultPrevented: false, target: null, currentTarget: null, eventPhase: 0, timeStamp: domTime(lh.now()),
    _stop: false, _stopImmediate: false, _passive: false, _path: null, _targets: null, _flags: null, _dispatched: false,
    detail: init.detail ?? null,
  });

  const kindStates = [eventState, uiState, pointerState, keyState, customState];

  // the same fields one by one, for an event Event's constructor didn't fill
  function setFields(ev, kind, names, init) {
    const from = kindStates[kind]('', init || {});
    for (const k of names)
      lh.ro(ev, k)[k] = from[k];
  }

  // The hidden state of an event whose dispatch writes and reads can go straight to it: one new Event() made (it has
  // _dispatched), with the attributes dispatch writes taking their writes in the state (what lh.ro says for each, kept
  // per prototype) and none of them shadowed by a property of the event's own. Dispatch reads type, bubbles and the
  // flags from there too, as Chrome's reads its own fields, not a page's getters. Null: dispatch takes the general path.
  const fastEventKeys = ['target', 'currentTarget', 'eventPhase', 'defaultPrevented', 'type'];
  let fastEventProtos = new WeakMap();

  function fastEventState(ev) {
    const s = ev[stateKey];
    if (s === undefined || s._dispatched === undefined) return null;

    for (let i = 0; i < fastEventKeys.length; i++)
      if (roHasOwn(ev, fastEventKeys[i])) return null;

    const proto = Object.getPrototypeOf(ev);
    let ok = fastEventProtos.get(proto);
    if (ok === undefined) {
      ok = true;
      for (let i = 0; i < fastEventKeys.length && ok; i++)
        ok = lh.ro(ev, fastEventKeys[i]) === s;
      fastEventProtos.set(proto, ok);
    }

    return ok ? s : null;
  }

  // the event being dispatched and its state from fastEventState (null: the general path), for invokeListeners
  let fastEvent = null;
  let fastState = null;

  // Object.assign for an object with read-only attributes
  lh.roAssign = (o, src) => {
    for (const k of Object.keys(src))
      lh.ro(o, k)[k] = src[k];
    return o;
  };

  const trustedEvents = new WeakSet();

  function trust(ev) {
    trustedEvents.add(ev);
    if (inputTime >= 0 && inputDerived.has(ev.type)) lh.ro(ev, 'timeStamp').timeStamp = inputTime;
    if (lh.countEvent) lh.countEvent(ev.type);
    return ev;
  }

  // events dispatched at least once: those with the state new Event() makes say so in it (_dispatched), others here
  const dispatchedEvents = new WeakSet();

  const markDispatched = ev => {
    const s = ev[stateKey];
    if (s !== undefined && s._dispatched === false) s._dispatched = true;
    else if (s === undefined || s._dispatched !== true) dispatchedEvents.add(ev);
  };

  const wasDispatched = ev => {
    const s = ev[stateKey];
    return (s !== undefined && s._dispatched === true) || dispatchedEvents.has(ev);
  };

  // [LegacyUnforgeable]: an own property of every event, with one shared getter
  const isTrustedProp = {
    get: Object.getOwnPropertyDescriptor({
      get isTrusted() {
        return trustedEvents.has(this);
      }
    }, 'isTrusted').get,
    enumerable: true, configurable: false
  };

  // Chrome's bindings check a callback argument first
  lh.callbackArg = (name, args) => {
    if (args.length < 1) {
      throw lh.bindingError(TypeError, "Failed to construct '" + name + "': ", '1 argument required, but only 0 present.');
    }
    if (typeof args[0] !== 'function') {
      throw lh.bindingError(TypeError, "Failed to construct '" + name + "': ", "parameter 1 is not of type 'Function'.");
    }
  };

  // WebIDL dictionaries are read once each, member by member: inherited members first, each level in code-point order,
  // as Chrome's bindings do (a VM passes a Proxy and records the reads). lh.dict copies the members into a plain object
  // (absent ones left out) that the rest of the code reads; a name ending in "!" is required. A copy is not copied again.
  const copyKey = lh.privateSymbol('lh.dictCopy', false); // on each copy
  const dictLists = new Map();

  const dictMembers = (list) => {
    let r = dictLists.get(list);
    if (!r) {
      const names = list.split(',');
      dictLists.set(list, (r = { names: names.map(k => k.replace('!', '')), needed: names.map(k => k.endsWith('!')) }));
    }

    return r;
  };

  lh.dict = (o, list, prefix, dictName) => {
    if (o === undefined || o === null || (typeof o !== 'object' && typeof o !== 'function') || o[copyKey] === true) return o;

    const r = {};
    r[copyKey] = true;

    const { names, needed } = dictMembers(list);
    for (let i = 0; i < names.length; i++) {
      const k = names[i];
      const v = o[k];
      if (v !== undefined) r[k] = v;
      else if (needed[i]) {
        throw lh.bindingError(
          TypeError,
          prefix,
          "Failed to read the '" + k + "' property from '" + dictName + "': Required member is undefined."
        );
      }
    }

    return r;
  };

  // member lists several operations share
  lh.D = (() => {
    const timing = 'delay,direction,duration,easing,endDelay,fill,iterationStart,iterations';
    const effect = timing + ',composite,pseudoElement';
    return {
      timing,
      effect,
      animation: effect + ',id,rangeEnd,rangeStart,timeline',
      context: 'alpha,antialias,colorSpace,colorType,depth,desynchronized,failIfMajorPerformanceCaveat,powerPreference,premultipliedAlpha,preserveDrawingBuffer,stencil,willReadFrequently,xrCompatible',
      request: 'body,cache,credentials,duplex,headers,integrity,keepalive,method,mode,priority,privateToken,redirect,referrer,referrerPolicy,signal,targetAddressSpace',
      imageData: 'colorSpace,pixelFormat',
      matrix2d: 'a,b,c,d,e,f,m11,m12,m21,m22,m41,m42'
    };
  })();
  // the init dictionary of each event interface: [parent, its own members] (parent null: the whole list)
  const eventDicts = {
    "Event": [null, "bubbles,cancelable,composed"],
    "ExtendableEvent": [null, "bubbles,cancelable,composed"],
    "ExtendableMessageEvent": ["ExtendableEvent", "data,lastEventId,origin,ports,source"],
    "FetchEvent": ["ExtendableEvent", "clientId,handled,isReload,preloadResponse,replacesClientId,request!,resultingClientId"],
    "AnimationEvent": [null, "bubbles,cancelable,composed,animation,animationName,elapsedTime,pseudoElement"],
    "AnimationPlaybackEvent": [null, "bubbles,cancelable,composed,currentTime,timelineTime"],
    "AudioProcessingEvent": [null, "bubbles,cancelable,composed,inputBuffer!,outputBuffer,playbackTime"],
    "BeforeInstallPromptEvent": [null, "bubbles,cancelable,composed,platforms"],
    "BlobEvent": [null, "bubbles,cancelable,composed,data!,timecode"],
    "CanvasPaintEvent": [null, "bubbles,cancelable,composed,changedElements"],
    "CharacterBoundsUpdateEvent": [null, "bubbles,cancelable,composed,rangeEnd,rangeStart"],
    "ClipboardEvent": [null, "bubbles,cancelable,composed,clipboardData"],
    "CloseEvent": [null, "bubbles,cancelable,composed,code,reason,wasClean"],
    "CommandEvent": [null, "bubbles,cancelable,composed,command,source"],
    "CompositionEvent": ["UIEvent", "data"],
    "ContentVisibilityAutoStateChangeEvent": [null, "bubbles,cancelable,composed,skipped"],
    "CookieChangeEvent": [null, "bubbles,cancelable,composed,changed,deleted"],
    "CustomEvent": [null, "bubbles,cancelable,composed,detail"],
    "DeviceMotionEvent": [null, "bubbles,cancelable,composed,acceleration,accelerationIncludingGravity,interval,rotationRate"],
    "DeviceOrientationEvent": [null, "bubbles,cancelable,composed,absolute,alpha,beta,gamma"],
    "DocumentPictureInPictureEvent": [null, "bubbles,cancelable,composed,window!"],
    "DragEvent": ["MouseEvent", "dataTransfer"],
    "ElementGeometryUpdateEvent": [null, "bubbles,cancelable,composed,elements"],
    "ErrorEvent": [null, "bubbles,cancelable,composed,colno,error,filename,lineno,message"],
    "FocusEvent": ["UIEvent", "relatedTarget"],
    "FontFaceSetLoadEvent": [null, "bubbles,cancelable,composed,fontfaces"],
    "FormDataEvent": [null, "bubbles,cancelable,composed,formData!"],
    "GPUUncapturedErrorEvent": [null, "bubbles,cancelable,composed,error!"],
    "GamepadEvent": [null, "bubbles,cancelable,composed,gamepad"],
    "HIDConnectionEvent": [null, "bubbles,cancelable,composed,device!"],
    "HashChangeEvent": [null, "bubbles,cancelable,composed,newURL,oldURL"],
    "IDBVersionChangeEvent": [null, "bubbles,cancelable,composed,dataLoss,newVersion,oldVersion"],
    "InputEvent": ["UIEvent", "data,dataTransfer,inputType,isComposing,targetRanges"],
    "InstallResultEvent": [null, "bubbles,cancelable,composed,result"],
    "InterestEvent": [null, "bubbles,cancelable,composed,source"],
    "KeyboardEvent": ["UIEvent", "altKey,ctrlKey,metaKey,modifierAltGraph,modifierCapsLock,modifierFn,modifierNumLock,modifierScrollLock,modifierSymbol,shiftKey,charCode,code,isComposing,key,keyCode,location,repeat"],
    "MIDIConnectionEvent": [null, "bubbles,cancelable,composed,port"],
    "MIDIMessageEvent": [null, "bubbles,cancelable,composed,data"],
    "MediaEncryptedEvent": [null, "bubbles,cancelable,composed,initData,initDataType"],
    "MediaKeyMessageEvent": [null, "bubbles,cancelable,composed,message!,messageType!"],
    "MediaQueryListEvent": [null, "bubbles,cancelable,composed,matches,media"],
    "MediaStreamEvent": [null, "bubbles,cancelable,composed,stream"],
    "MediaStreamTrackEvent": [null, "bubbles,cancelable,composed,track!"],
    "MessageEvent": [null, "bubbles,cancelable,composed,data,lastEventId,origin,ports,source,userActivation"],
    "MouseEvent": ["UIEvent", "altKey,ctrlKey,metaKey,modifierAltGraph,modifierCapsLock,modifierFn,modifierNumLock,modifierScrollLock,modifierSymbol,shiftKey,button,buttons,clientX,clientY,movementX,movementY,region,relatedTarget,screenX,screenY"],
    "NavigateEvent": [null, "bubbles,cancelable,composed,canIntercept,destination!"],
    "NavigationCurrentEntryChangeEvent": [null, "bubbles,cancelable,composed,from!,navigationType"],
    "OfflineAudioCompletionEvent": [null, "bubbles,cancelable,composed,renderedBuffer!"],
    "PageRevealEvent": [null, "bubbles,cancelable,composed,viewTransition"],
    "PageSwapEvent": [null, "bubbles,cancelable,composed,activation,viewTransition"],
    "PageTransitionEvent": [null, "bubbles,cancelable,composed,persisted"],
    "PaymentMethodChangeEvent": ["PaymentRequestUpdateEvent", "methodDetails,methodName"],
    "PaymentRequestUpdateEvent": [null, "bubbles,cancelable,composed"],
    "PictureInPictureEvent": [null, "bubbles,cancelable,composed,pictureInPictureWindow!"],
    "PointerEvent": ["MouseEvent", "altitudeAngle,azimuthAngle,coalescedEvents,height,isPrimary,persistentDeviceId,pointerId,pointerType,predictedEvents,pressure,tangentialPressure,tiltX,tiltY,twist,width"],
    "PopStateEvent": [null, "bubbles,cancelable,composed,hasUAVisualTransition,state"],
    "PresentationConnectionAvailableEvent": [null, "bubbles,cancelable,composed,connection!"],
    "PresentationConnectionCloseEvent": [null, "bubbles,cancelable,composed,message,reason!"],
    "ProgressEvent": [null, "bubbles,cancelable,composed,lengthComputable,loaded,total"],
    "PromiseRejectionEvent": [null, "bubbles,cancelable,composed,promise!,reason"],
    "RTCDTMFToneChangeEvent": [null, "bubbles,cancelable,composed,tone"],
    "RTCDataChannelEvent": [null, "bubbles,cancelable,composed,channel!"],
    "RTCErrorEvent": [null, "bubbles,cancelable,composed,error!"],
    "RTCPeerConnectionIceErrorEvent": [null, "bubbles,cancelable,composed,address,errorCode!,errorText,port,url"],
    "RTCPeerConnectionIceEvent": [null, "bubbles,cancelable,composed,candidate"],
    "RTCTrackEvent": [null, "bubbles,cancelable,composed,receiver!,streams,track!,transceiver!"],
    "SecurityPolicyViolationEvent": [null, "bubbles,cancelable,composed,blockedURI,columnNumber,disposition,documentURI,effectiveDirective,lineNumber,originalPolicy,referrer,sample,sourceFile,statusCode,violatedDirective"],
    "SensorErrorEvent": [null, "bubbles,cancelable,composed,error!"],
    "SpeechRecognitionErrorEvent": [null, "bubbles,cancelable,composed,error,message"],
    "SpeechRecognitionEvent": [null, "bubbles,cancelable,composed,resultIndex,results"],
    "SpeechSynthesisErrorEvent": ["SpeechSynthesisEvent", "error!"],
    "SpeechSynthesisEvent": [null, "bubbles,cancelable,composed,charIndex,charLength,elapsedTime,name,utterance!"],
    "StorageEvent": [null, "bubbles,cancelable,composed,key,newValue,oldValue,storageArea,url"],
    "SubmitEvent": [null, "bubbles,cancelable,composed,submitter"],
    "TaskPriorityChangeEvent": [null, "bubbles,cancelable,composed,previousPriority!"],
    "TextFormatUpdateEvent": [null, "bubbles,cancelable,composed,textFormats"],
    "TextUpdateEvent": [null, "bubbles,cancelable,composed,selectionEnd,selectionStart,text,updateRangeEnd,updateRangeStart"],
    "ToggleEvent": [null, "bubbles,cancelable,composed,newState,oldState,source"],
    "TouchEvent": ["UIEvent", "altKey,ctrlKey,metaKey,modifierAltGraph,modifierCapsLock,modifierFn,modifierNumLock,modifierScrollLock,modifierSymbol,shiftKey,changedTouches,targetTouches,touches"],
    "TrackEvent": [null, "bubbles,cancelable,composed,track"],
    "TransitionEvent": [null, "bubbles,cancelable,composed,animation,elapsedTime,propertyName,pseudoElement"],
    "UIEvent": [null, "bubbles,cancelable,composed,detail,sourceCapabilities,view"],
    "USBConnectionEvent": [null, "bubbles,cancelable,composed,device!"],
    "WebGLContextEvent": [null, "bubbles,cancelable,composed,statusMessage"],
    "WheelEvent": ["MouseEvent", "deltaMode,deltaX,deltaY,deltaZ,momentum,wheelDeltaX,wheelDeltaY"],
    "WindowControlsOverlayGeometryChangeEvent": [null, "bubbles,cancelable,composed,titlebarAreaRect!,visible"],
    "XRInputSourceEvent": [null, "bubbles,cancelable,composed,frame!,inputSource!"],
    "XRInputSourcesChangeEvent": [null, "bubbles,cancelable,composed,added!,removed!,session!"],
    "XRLayerEvent": [null, "bubbles,cancelable,composed,layer!"],
    "XRReferenceSpaceEvent": [null, "bubbles,cancelable,composed,referenceSpace!,transform"],
    "XRSessionEvent": [null, "bubbles,cancelable,composed,session!"],
    "XRVisibilityMaskChangeEvent": [null, "bubbles,cancelable,composed,eye!,index!,indices!,session!,vertices!"],
    "webkitSpeechRecognitionEvent": [null, "bubbles,cancelable,composed,resultIndex,results"]
  };
  const eventDictOf = new WeakMap();
  // Our event interfaces by name, as the window had them before any page script (27-conform.js records them): a page
  // may put its own constructor there. YouTube's ShadyDOM wraps MouseEvent, so window.MouseEvent wasn't ours any more,
  // MouseEvent took UIEvent's dictionary, and every mouse event had clientX, screenX and button 0.
  const ownEventClasses = new Map();

  lh.noteEventClasses = () => {
    for (const n of Object.keys(eventDicts)) {
      const C = global[n];
      if (typeof C === 'function' && !ownEventClasses.has(n)) ownEventClasses.set(n, C);
    }
  };

  const isEventInterface = (n, c) => (ownEventClasses.has(n) ? ownEventClasses.get(n) : global[n]) === c;
  lh.isEventInterface = isEventInterface;

  // an event constructor's init dictionary as Chrome reads it (a page's subclass: its interface's); unknown: as it is
  lh.evDict = (init, nt) => {
    if (init === undefined || init === null || (typeof init !== 'object' && typeof init !== 'function') || init[copyKey] === true) {
      return init;
    }

    let e = nt ? eventDictOf.get(nt) : null;
    if (e === undefined) {
      e = null;
      for (let c = nt; c && c !== Function.prototype; c = Object.getPrototypeOf(c)) {
        const n = c.name;
        if (Object.prototype.hasOwnProperty.call(eventDicts, n) && isEventInterface(n, c)) {
          const parts = [];
          for (let x = n; x; x = eventDicts[x][0])
            parts.unshift(eventDicts[x][1]);
          e = [n, parts.join(',')];
          break;
        }
      }
      eventDictOf.set(nt, e);
    }

    return e ? lh.dict(init, e[1], "Failed to construct '" + e[0] + "': ", e[0] + 'Init') : init;
  };

  class Event {
    constructor(type, init) {
      const kind = nextKind;
      nextKind = 0;

      // a subclass passes its own arguments on (super(type, init)): no type there means the page gave none
      if (init !== undefined && init !== null && typeof init !== 'object' && typeof init !== 'function') {
        const n = new.target && isEventInterface(new.target.name, new.target) ? new.target.name : 'Event';
        throw lh.bindingError(TypeError, "Failed to construct '" + n + "': ", "The provided value is not of type '" + n + "Init'.");
      }

      if (type === undefined && (arguments.length === 0 || new.target !== Event)) {
        const n = new.target && new.target.name && isEventInterface(new.target.name, new.target) ? new.target.name : 'Event';
        throw lh.bindingError(TypeError, "Failed to construct '" + n + "': ", '1 argument required, but only 0 present.');
      }

      if (!lh.defineGetter(this, 'isTrusted', isTrustedProp.get)) defProp(this, 'isTrusted', isTrustedProp);
      // Event's own members are read once each below, in Chrome's order: no copy
      init = (new.target === Event || kind === CUSTOM ? init : lh.evDict(init, new.target)) || {};

      if (lh.eventShaped === true && kind !== 0 && kindShaped(kind)) {
        const s = kindStates[kind](String(type), init);
        lh.freshState(this, s);
        filledKind = kind;
        return;
      }

      filledKind = 0;
      if (lh.eventShaped === true) {
        // same fields as below, written straight into the state behind the accessors
        lh.freshState(this, eventState(String(type), init));
        return;
      }

      lh.ro(this, 'type').type = String(type);
      lh.ro(this, 'bubbles').bubbles = !!init.bubbles;
      lh.ro(this, 'cancelable').cancelable = !!init.cancelable;
      lh.ro(this, 'composed').composed = !!init.composed;
      lh.ro(this, 'defaultPrevented').defaultPrevented = false;
      lh.ro(this, 'target').target = null;
      lh.ro(this, 'currentTarget').currentTarget = null;
      lh.ro(this, 'eventPhase').eventPhase = 0;
      lh.ro(this, 'timeStamp').timeStamp = domTime(lh.now());

      this._stop = false;
      this._stopImmediate = false;
      this._passive = false;
      this._path = null;
      this._targets = null;
      this._flags = null;
    }

    preventDefault() {
      if (this.cancelable && !this._passive) lh.ro(this, 'defaultPrevented').defaultPrevented = true;
    }

    stopPropagation() {
      this._stop = true;
    }

    stopImmediatePropagation() {
      this._stop = this._stopImmediate = true;
    }

    composedPath() {
      if (typeof this._path === 'number') buildPath(this, this._path);
      return this._path ? composedPathOf(this) : [];
    }

    initEvent(type, bubbles, cancelable) {
      lh.ro(this, 'type').type = String(type);
      lh.ro(this, 'bubbles').bubbles = !!bubbles;
      lh.ro(this, 'cancelable').cancelable = !!cancelable;
    }

    get returnValue() { return !this.defaultPrevented; }

    set returnValue(v) {
      if (!v) this.preventDefault();
    }

    get cancelBubble() { return this._stop; }

    set cancelBubble(v) {
      if (v) this._stop = true;
    }

    get srcElement() { return this.target; }
  }

  // lets another realm's dispatch drop the trust of an event this realm fired
  Object.defineProperty(Event.prototype, eventBrand, {
    value: ev => {
      if (wasDispatched(ev)) trustedEvents.delete(ev);
    }
  });

  Event.NONE = 0;
  Event.CAPTURING_PHASE = 1;
  Event.AT_TARGET = 2;
  Event.BUBBLING_PHASE = 3;

  class CustomEvent extends Event {
    constructor(type, init) {
      super(type, new.target === CustomEvent ? asKind(CUSTOM, init) : (init = lh.evDict(init, new.target)));
      if (filledKind !== CUSTOM) lh.ro(this, 'detail').detail = init ? init.detail ?? null : null;
    }

    initCustomEvent(type, bubbles, cancelable, detail) {
      this.initEvent(type, bubbles, cancelable);
      lh.ro(this, 'detail').detail = detail;
    }
  }

  class UIEvent extends Event {
    constructor(type, init) {
      super(type, asKind(UI, init = lh.evDict(init, new.target)));
      if (filledKind === 0) setFields(this, UI, uiFields, init);
      if (init && init.sourceCapabilities) this._caps = init.sourceCapabilities;
    }

    // one getter on UIEvent.prototype, as Chrome's: a key's code, a mouse button + 1, else 0
    get which() {
      if (this instanceof KeyboardEvent) return this.keyCode;
      return this instanceof MouseEvent && !noButton(this) ? this.button + 1 : 0;
    }
  }

  // A mouse event's fields as its attributes keep them: the event's own code reads no getter a page can see or replace
  // (Chrome's MouseEvent reads none; Google's BotGuard makes one and watches)
  const mouseField = (ev, k) => lh.ro(ev, k)[k];

  // the user's moves with no button held
  const buttonless = new Set(['mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'wheel']);
  const noButton = ev => trustedEvents.has(ev) && !mouseField(ev, 'buttons') && buttonless.has(mouseField(ev, 'type'));

  function mousePage(ev, k) {
    const v = ev[k === 'x' ? '_pageX' : '_pageY'];
    return v !== null ? v : mouseField(ev, k === 'x' ? 'clientX' : 'clientY') + lh.viewport(false)[k === 'x' ? 2 : 3];
  }

  function mouseOffset(ev, k) {
    const t = mouseField(ev, 'target');

    if (mouseField(ev, 'eventPhase') !== 0 && t && lh.nodeTypeOf(t) === 1) {
      const r = lh.rect(t, true);
      const vp = lh.viewport();
      return k === 'x' ? mouseField(ev, 'clientX') - (r[0] - vp[2]) : mouseField(ev, 'clientY') - (r[1] - vp[3]);
    }

    return mousePage(ev, k);
  }

  lh.mouseField = mouseField;
  lh.mousePage = mousePage;

  class MouseEvent extends UIEvent {
    constructor(type, init) {
      super(type, asKind(POINTER, init = lh.evDict(init, new.target)));
      if (filledKind !== POINTER) setFields(this, POINTER, mouseFields, init);
    }

    get pageX() { return mousePage(this, 'x'); }
    get pageY() { return mousePage(this, 'y'); }
    get offsetX() { return mouseOffset(this, 'x'); }
    get offsetY() { return mouseOffset(this, 'y'); }

    getModifierState(k) {
      const f = k === 'Control' ? 'ctrlKey'
        : k === 'Shift' ? 'shiftKey'
          : k === 'Alt' ? 'altKey'
            : k === 'Meta' ? 'metaKey' : null;

      return f ? mouseField(this, f) : false;
    }
  }

  class PointerEvent extends MouseEvent {
    // Chrome's defaults for a script's event; the engine's own pass the mouse's pointerId, type and isPrimary
    constructor(type, init) {
      super(type, asKind(POINTER, init = lh.evDict(init, new.target)));
      if (filledKind !== POINTER) setFields(this, POINTER, pointerFields, init);
    }

    getCoalescedEvents() {
      return [this];
    }

    getPredictedEvents() {
      return [];
    }
  }

  class WheelEvent extends MouseEvent {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'deltaX').deltaX = init.deltaX || 0;
      lh.ro(this, 'deltaY').deltaY = init.deltaY || 0;
      lh.ro(this, 'deltaZ').deltaZ = init.deltaZ || 0;
      lh.ro(this, 'deltaMode').deltaMode = init.deltaMode || 0;
    }

    // 120 per notch (100px of delta), positive is up
    get wheelDeltaX() { return Math.round(-this.deltaX * 1.2); }
    get wheelDeltaY() { return Math.round(-this.deltaY * 1.2); }
    get wheelDelta() { return this.wheelDeltaY || this.wheelDeltaX; }
  }

  WheelEvent.DOM_DELTA_PIXEL = WheelEvent.prototype.DOM_DELTA_PIXEL = 0;
  WheelEvent.DOM_DELTA_LINE = WheelEvent.prototype.DOM_DELTA_LINE = 1;
  WheelEvent.DOM_DELTA_PAGE = WheelEvent.prototype.DOM_DELTA_PAGE = 2;

  class FocusEvent extends UIEvent {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      lh.ro(this, 'relatedTarget').relatedTarget = (init && init.relatedTarget) || null;
    }
  }

  class KeyboardEvent extends UIEvent {
    constructor(type, init) {
      super(type, asKind(KEY, init = lh.evDict(init, new.target)));
      if (filledKind !== KEY) setFields(this, KEY, keyFields, init);
    }

    getModifierState(k) {
      return k === 'Control' ? this.ctrlKey
        : k === 'Shift' ? this.shiftKey
          : k === 'Alt' ? this.altKey
            : k === 'Meta' ? this.metaKey : false;
    }
  }

  // Chrome's legacy event for typed and pasted text, between beforeinput and input; not constructible by pages
  const textEventToken = {};

  class TextEvent extends UIEvent {
    constructor(...args) {
      if (args[0] !== textEventToken) throw new TypeError('Illegal constructor');
      super(args[1], args[2]);
      this._data = (args[2] && args[2].data) || '';
    }

    get data() { return this._data; }

    initTextEvent(type, bubbles, cancelable, view, data) {
      this.initUIEvent(type, bubbles, cancelable, view, 0);
      this._data = data === undefined ? '' : String(data);
    }
  }

  lh.makeTextEvent = (type, init) => new TextEvent(textEventToken, type, init);

  // one class for the page and the engine's own events (a subclass set on window later made the engine's fail instanceof)
  class InputEvent extends UIEvent {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      lh.ro(this, 'data').data = (init && init.data) || null;
      lh.ro(this, 'inputType').inputType = (init && init.inputType) || '';
      lh.ro(this, 'isComposing').isComposing = !!(init && init.isComposing);
      this._dt = (init && init.dataTransfer) || null;
    }

    get dataTransfer() {
      return this._dt;
    }

    getTargetRanges() {
      return [];
    }
  }

  class ProgressEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'lengthComputable').lengthComputable = !!init.lengthComputable;
      lh.ro(this, 'loaded').loaded = init.loaded || 0;
      lh.ro(this, 'total').total = init.total || 0;
    }
  }

  class ErrorEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'message').message = init.message || '';
      lh.ro(this, 'filename').filename = init.filename || '';
      lh.ro(this, 'lineno').lineno = init.lineno || 0;
      lh.ro(this, 'colno').colno = init.colno || 0;
      lh.ro(this, 'error').error = init.error;
    }
  }

  class PromiseRejectionEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      lh.ro(this, 'promise').promise = init.promise;
      lh.ro(this, 'reason').reason = init.reason;
    }
  }

  class TransitionEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'propertyName').propertyName = init.propertyName || '';
      lh.ro(this, 'elapsedTime').elapsedTime = init.elapsedTime || 0;
      lh.ro(this, 'pseudoElement').pseudoElement = init.pseudoElement || '';
    }
  }

  class AnimationEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'animationName').animationName = init.animationName || '';
      lh.ro(this, 'elapsedTime').elapsedTime = init.elapsedTime || 0;
      lh.ro(this, 'pseudoElement').pseudoElement = init.pseudoElement || '';
    }
  }

  class PageTransitionEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      lh.ro(this, 'persisted').persisted = !!(init && init.persisted);
    }
  }

  class SubmitEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      lh.ro(this, 'submitter').submitter = (init && init.submitter) || null;
    }
  }

  class HashChangeEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'oldURL').oldURL = init.oldURL || '';
      lh.ro(this, 'newURL').newURL = init.newURL || '';
    }
  }

  // prototype getters: feature checks test 'source' in ToggleEvent.prototype
  const eventInit = lh.privateSymbol('init');
  const openPopovers = new Set();

  function retargetSource(ev, source) {
    if (!source || !ev.target) return source;

    const inside = root => {
      if (!ev.currentTarget) return false;
      for (let r = ev.currentTarget.getRootNode(); r; r = r instanceof ShadowRoot ? r.host.getRootNode() : null)
        if (r === root) return true;
      return false;
    };

    for (let root = source.getRootNode(); root instanceof ShadowRoot && !inside(root); root = source.getRootNode())
      source = root.host;
    return source;
  }

  class ToggleEvent extends Event {
    constructor(type, init) {
      if (arguments.length < 1) {
        throw lh.bindingError(TypeError, "Failed to construct 'ToggleEvent': ", "1 argument required, but only 0 present.");
      }

      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      this[eventInit] = [
        init.oldState === undefined ? '' : String(init.oldState),
        init.newState === undefined ? '' : String(init.newState),
        init.source || null
      ];
    }

    get oldState() {
      return this[eventInit][0];
    }

    get newState() {
      return this[eventInit][1];
    }

    get source() {
      return retargetSource(this, this[eventInit][2]);
    }
  }

  class CommandEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      this[eventInit] = [init.command === undefined ? '' : String(init.command), init.source || null];
    }

    get command() { return this[eventInit][0]; }
    get source() { return retargetSource(this, this[eventInit][1]); }
  }

  class PopStateEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      lh.ro(this, 'state').state = init && 'state' in init ? init.state : null;
    }
  }

  class MessageEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'data').data = init.data;
      lh.ro(this, 'origin').origin = init.origin || '';
      lh.ro(this, 'source').source = init.source || null;
      lh.ro(this, 'ports').ports = init.ports || [];
    }
  }

  class StorageEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'key').key = init.key ?? null;
      lh.ro(this, 'oldValue').oldValue = init.oldValue ?? null;
      lh.ro(this, 'newValue').newValue = init.newValue ?? null;
      lh.ro(this, 'url').url = init.url || '';
      lh.ro(this, 'storageArea').storageArea = init.storageArea || null;
    }
  }

  class Touch {
    constructor(init) {
      if (!init || init.identifier === undefined || !init.target) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'Touch': ",
          "Failed to read the 'identifier' property from 'TouchInit': Required member is undefined."
        );
      }

      lh.roAssign(this, Object.assign({
        clientX: 0, clientY: 0, screenX: 0, screenY: 0, pageX: 0, pageY: 0, radiusX: 0, radiusY: 0, rotationAngle: 0, force: 0
      }, init));
    }
  }

  class TouchEvent extends UIEvent {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'touches').touches = init.touches || [];
      lh.ro(this, 'targetTouches').targetTouches = init.targetTouches || [];
      lh.ro(this, 'changedTouches').changedTouches = init.changedTouches || [];

      lh.ro(this, 'ctrlKey').ctrlKey = false;
      lh.ro(this, 'shiftKey').shiftKey = false;
      lh.ro(this, 'altKey').altKey = false;
      lh.ro(this, 'metaKey').metaKey = false;
    }
  }

  const eventClasses = {
    click: PointerEvent, dblclick: MouseEvent, mousedown: MouseEvent, mouseup: MouseEvent, mousemove: MouseEvent,
    mouseover: MouseEvent, mouseout: MouseEvent, mouseenter: MouseEvent, mouseleave: MouseEvent, contextmenu: PointerEvent,
    auxclick: PointerEvent,
    pointerdown: PointerEvent, pointerup: PointerEvent, pointermove: PointerEvent, pointerover: PointerEvent,
    pointerout: PointerEvent, pointerenter: PointerEvent, pointerleave: PointerEvent,
    wheel: WheelEvent, keydown: KeyboardEvent, keyup: KeyboardEvent, keypress: KeyboardEvent, input: InputEvent,
    beforeinput: InputEvent, focus: FocusEvent, blur: FocusEvent, focusin: FocusEvent, focusout: FocusEvent, submit: SubmitEvent,
    scroll: Event, resize: UIEvent,
    animationstart: AnimationEvent, animationiteration: AnimationEvent, animationend: AnimationEvent, animationcancel: AnimationEvent,
    transitionrun: TransitionEvent, transitionstart: TransitionEvent, transitionend: TransitionEvent, transitioncancel: TransitionEvent,
  };

  const bubbling = new Set([
    'click', 'dblclick', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'contextmenu', 'auxclick', 'pointerdown',
    'pointerup', 'pointermove', 'pointerover', 'pointerout', 'wheel', 'keydown', 'keyup', 'keypress', 'input', 'beforeinput',
    'change', 'focusin', 'focusout', 'submit', 'reset', 'touchstart', 'touchend', 'touchmove', 'select', 'selectstart'
  ]);
  const cancelable = new Set([
    'click', 'dblclick', 'mousedown', 'mouseup', 'mousemove', 'contextmenu', 'auxclick', 'pointerdown', 'pointerup', 'wheel',
    'keydown', 'keyup', 'keypress', 'beforeinput', 'submit', 'touchstart', 'touchend', 'touchmove', 'beforeunload', 'selectstart'
  ]);

  // wheel/touch listeners on window, document, <html> and <body> default to passive
  const wheelTypes = new Set(['wheel', 'mousewheel']);

  function defaultPassive(target, type) {
    if (!wheelTypes.has(type) && type !== 'touchstart' && type !== 'touchmove') return false;
    return target === global || target === document ||
      (typeof document !== 'undefined' && (target === document.documentElement || target === document.body));
  }

  function wheelListen(target, passive, delta) {
    if (typeof lh.wheelListen !== 'function') return;

    if (target === global || target === document) lh.wheelListen(null, !passive, delta);
    else if (target && typeof target.nodeType === 'number' && lh.nodeType(target) === 1) lh.wheelListen(target, !passive, delta);
  }

  // the engine skips animation and transition events nobody listens to
  const listenerCounts = Object.create(null);
  let listenerWatch = null; // told of each new listener's type, for a while (07-media.js)
  lh.watchListeners = (fn) => { listenerWatch = fn; };

  // counts the listeners and handlers added: a dispatch in which one was asks every node on the rest of its path (runRoute)
  let listenerAdds = 0;
  let closedRoots = 0;
  let rootsMade = false;

  function newListenerMap(target) {
    return target[listenersKey] = Object.create(null);
  }

  // What lh.eventRoute knows of a node's listeners for a type: HEARS.capture, bubble and handler (an on* handler's slot)
  const HEARS = { capture: 1, bubble: 2, handler: 4, atTarget: 8, root: 16 };

  function bitsOf(list) {
    let bits = 0;
    for (let i = 0; i < list.length; i++)
      bits |= list[i].slot ? 4 : list[i].capture ? 1 : 2;
    return bits;
  }

  function setList(target, map, type, list) {
    const old = map[type];
    map[type] = list;
    if (lh.hears === undefined) return;

    const bits = bitsOf(list);
    if (bits === (old === undefined ? 0 : bitsOf(old))) return;

    if (rootsMade && target instanceof ShadowRoot) lh.hears(target.host, routeType(type), bits, true);
    else lh.hears(target, routeType(type), bits, false);
  }

  // the document's and the window's made with the snapshot
  lh.docInit(() => {
    routeTypes = Object.create(null);

    for (const t of [document, global]) {
      const map = t[listenersKey];
      for (const type in map)
        lh.hears(t, routeType(type), bitsOf(map[type]), false);
    }
  });

  function countListener(type, delta) {
    if (delta > 0) listenerAdds++;
    listenerCounts[type] = (listenerCounts[type] || 0) + delta;
    if (listenerWatch !== null && delta > 0) listenerWatch(type);
  }

  class EventTarget {
    addEventListener(type, listener, options) {
      if (this === undefined || this === null) return lh.listen(global, type, listener, options);

      // As Chrome's bindings: the options dictionary is read before anything else, even for a null listener, each
      // member once and in name order (capture, once, passive, signal). Bot checks (Google's) count the reads of a
      // passive getter in the "passive supported" test.
      let capture = false;
      let once = false;
      let passiveOpt;
      let signal;

      if (options !== null && (typeof options === 'object' || typeof options === 'function')) {
        capture = !!options.capture;
        once = !!options.once;

        const p = options.passive;
        if (p !== undefined) passiveOpt = !!p;

        const s = options.signal;
        if (s !== undefined) {
          if (!(s instanceof AbortSignal)) {
            throw lh.bindingError(
              TypeError,
              "Failed to execute 'addEventListener' on 'EventTarget': ",
              "Failed to read the 'signal' property from 'AddEventListenerOptions': Failed to convert value to 'AbortSignal'."
            );
          }

          signal = s;
        }
      } else capture = !!options;

      if (!listener) return;

      const map = this[listenersKey] || newListenerMap(this);
      const list = map[type];
      if (list !== undefined) {
        for (const l of list)
          if (l.listener === listener && l.capture === capture) return;
      }

      if (signal && signal.aborted) return;

      const passive = passiveOpt !== undefined ? passiveOpt : defaultPassive(this, type);
      const entry = { listener, capture, once, passive, removed: false, slot: false, unfollow: null };

      if (signal) {
        const gone = () => {
          if (!entry.removed) removeEntry(map, type, entry, this);
        };

        lh.listen(signal, 'abort', gone);
        // a long-lived signal doesn't collect the listeners that are gone already
        entry.unfollow = () => lh.unlisten(signal, 'abort', gone);
      }

      // copy-on-write: a running dispatch keeps its snapshot
      setList(this, map, type, list !== undefined ? list.concat(entry) : [entry]);
      countListener(type, 1);
      if (wheelTypes.has(type)) wheelListen(this, passive, 1);
    }

    removeEventListener(type, listener, options) {
      if (this === undefined || this === null) return lh.unlisten(global, type, listener, options);

      // the options first, as addEventListener's: EventListenerOptions has capture alone
      const capture = !!(options !== null && (typeof options === 'object' || typeof options === 'function') ? options.capture : options);

      const map = this[listenersKey];
      if (!map || !map[type]) return;

      for (const l of map[type])
        if (!l.slot && l.listener === listener && l.capture === capture) {
          removeEntry(map, type, l, this);
          return;
        }
    }

    dispatchEvent(event) {
      // one of ours, never dispatched: there is no trust to take away and no dispatch it is in
      const s = event !== null && typeof event === 'object' ? event[stateKey] : undefined;
      if (s !== undefined && s._dispatched === false) return dispatchEvent(this === undefined || this === null ? global : this, event);

      const brand = event && typeof event === 'object' ? lh.protoBrand(event, eventBrand) : undefined;
      if (!brand) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'dispatchEvent' on 'EventTarget': ",
          "parameter 1 is not of type 'Event'."
        );
      }
      if (event._path) {
        throw new DOMException(
          "Failed to execute 'dispatchEvent' on 'EventTarget': The event is already being dispatched.",
          'InvalidStateError'
        );
      }

      if (typeof brand === 'function') brand(event);
      return dispatchEvent(this === undefined || this === null ? global : this, event);
    }
  }

  // The engine's own listeners and events go through the original methods: a page that replaces
  // EventTarget.prototype.addEventListener or dispatchEvent sees only its own calls, as in Chrome, whose internal
  // listeners and events never call them.
  const etAdd = EventTarget.prototype.addEventListener;
  const etRemove = EventTarget.prototype.removeEventListener;
  const etDispatch = EventTarget.prototype.dispatchEvent;
  const etApply = Reflect.apply;

  // an AbortSignal keeps itself alive while it has abort listeners (_retain)
  lh.listen = (t, type, fn, options) => {
    etApply(etAdd, t, [type, fn, options]);
    if (type === 'abort' && typeof t._retain === 'function') t._retain();
  };

  lh.unlisten = (t, type, fn, options) => {
    etApply(etRemove, t, [type, fn, options]);
    if (type === 'abort' && typeof t._retain === 'function') t._retain();
  };

  lh.dispatch = (t, ev) => etApply(etDispatch, t, [ev]);

  function removeEntry(map, type, entry, target) {
    if (wheelTypes.has(type) && target && !entry.removed) wheelListen(target, entry.passive, -1);
    if (!entry.removed) countListener(type, -1);
    entry.removed = true;

    const list = map[type];
    if (list !== undefined) setList(target, map, type, list.filter(l => l !== entry));

    if (entry.unfollow !== null) {
      const unfollow = entry.unfollow;
      entry.unfollow = null;
      unfollow();
    }
  }

  // an on* handler runs where it was first set (slot entry), else before the listeners
  function handlerSlot(target, type, on) {
    const map = target[listenersKey] || (on ? newListenerMap(target) : undefined);
    if (map === undefined) return;

    const list = map[type];
    const slot = list !== undefined ? list.find(l => l.slot) : undefined;

    if (on) {
      if (slot !== undefined) return;
      const entry = {
        listener: null, capture: false, once: false, passive: defaultPassive(target, type), removed: false, slot: true, unfollow: null
      };
      setList(target, map, type, list !== undefined ? list.concat(entry) : [entry]);
      countListener(type, 1);
      if (wheelTypes.has(type)) wheelListen(target, entry.passive, 1);
    } else if (slot !== undefined) removeEntry(map, type, slot, target);
  }

  function hasSlot(list) {
    for (let i = 0; i < list.length; i++)
      if (list[i].slot) return true;
    return false;
  }

  function hasListeners(target, type) {
    const map = target[listenersKey];
    const list = map && map[type];
    if (list) {
      for (const l of list)
        if (!l.slot) return true;
    }
    return false;
  }

  function callHandler(target, event, handler) {
    listenerDepth++;
    try {
      callHandlerNow(target, event, handler);
    } finally {
      listenerDone();
    }
  }

  // window.onerror gets (message, source, lineno, colno, error) and cancels on true
  function callHandlerNow(target, event, handler) {
    const type = event.type;
    try {
      if (type === 'error' && target === global && event instanceof ErrorEvent) {
        if (handler.call(target, event.message, event.filename, event.lineno, event.colno, event.error) === true) event.preventDefault();
        return;
      }

      const r = handler.call(target, event);
      if (r === false && type !== 'mouseover' && type !== 'error') event.preventDefault();
      if (type === 'beforeunload' && r != null) event.preventDefault();
    } catch (e) {
      reportError(e);
    }
  }

  // a target without listeners for a type gets the legacy prefixed type
  const legacyTypes = {
    animationend: 'webkitAnimationEnd', animationiteration: 'webkitAnimationIteration', animationstart: 'webkitAnimationStart',
    transitionend: 'webkitTransitionEnd', wheel: 'mousewheel'
  };
  const handlerTypes = Object.assign(Object.create(null), {
    webkitanimationend: 'webkitAnimationEnd', webkitanimationiteration: 'webkitAnimationIteration',
    webkitanimationstart: 'webkitAnimationStart', webkittransitionend: 'webkitTransitionEnd'
  });
  const handlerProps = Object.create(null);

  for (const n in handlerTypes) {
    handlerProps[handlerTypes[n]] = 'on' + n;
    handlerProps[n] = '';
  }

  // the number lh.eventRoute and lh.hears know a type by, another in each process
  let routeTypes = Object.create(null);

  function routeType(type) {
    const n = routeTypes[type];
    return n !== undefined ? n : (routeTypes[type] = lh.eventType(type));
  }

  // types with a second, prefixed name: every node on the path is asked
  const twoNames = type => legacyTypes[type] !== undefined || (handlerProps[type] !== undefined && handlerProps[type] !== 'on' + type);

  // An event the engine dispatches with no script running (the user's input) calls each listener with an empty stack:
  // what a listener queued as microtasks runs when it returns, before the next listener (HTML's clean up after running a
  // callback), as in Chrome. Listeners of an event a listener dispatches don't.
  let freshDispatch = false;
  let listenerDepth = 0;

  function listenerDone() {
    if (--listenerDepth === 0 && freshDispatch) lh.microtaskCheckpoint();
  }

  // An event the browser makes, a load for one: with no script of the page running its listeners have an empty stack too.
  function dispatchOwn(target, event) {
    const outer = freshDispatch;
    freshDispatch = listenerDepth === 0 && lh.outermostTask();

    try {
      return dispatchEvent(target, event);
    } finally {
      freshDispatch = outer;
    }
  }

  // The getters of the window's and the document's on* handlers by name. Any other name is no handler, nor is what the page
  // put in the property's place (function onclick() {}). Set by 30-fast.js, once all are there.
  let windowHandlers = null;
  let documentHandlers = null;
  const noArgs = [];

  lh.setTopHandlers = (ofWindow, ofDocument) => {
    windowHandlers = ofWindow;
    documentHandlers = ofDocument;
  };

  // Whether a handler of the window or the document for type has a slot among its listeners. The <body>'s attributes for the
  // window's own types make one only when script changes them.
  const slotAtTop = type => windowHandlers !== null && !bodyWindowHandlers.has(type);

  function handlerOf(target, p) {
    if (windowHandlers === null || (target !== global && target !== document)) return target[p];

    const get = (target === global ? windowHandlers : documentHandlers)[p];
    return get === undefined ? null : etApply(get, target, noArgs);
  }

  // which: 1 capture, 2 bubble, 4 the on* handler if there is one
  function invokeListeners(target, event, phase, which) {
    const map = target[listenersKey];
    // capture: no on* handler runs, so a node with no listeners at all has nothing to do (most of a path)
    if (map === undefined && which === 1) return;

    const st = event === fastEvent ? fastState : null;
    const type = st !== null ? st.type : event.type;
    const list = map !== undefined ? map[type] : undefined;
    const legacy = legacyTypes[type];

    if (legacy !== undefined && map !== undefined && map[legacy] !== undefined &&
      (list === undefined || !list.some(l => !l.removed)) &&
      typeof target['on' + type] !== 'function' && event.isTrusted) {
      lh.ro(event, 'type').type = legacy;
      try {
        invokeListeners(target, event, phase, which);
      } finally {
        lh.ro(event, 'type').type = type;
      }
      return;
    }

    let handler = null;
    if (which & 4) {
      let p = handlerProps[type];
      // cached: a fresh 'on' + type string would be hashed again on every node
      if (p === undefined) p = handlerProps[type] = 'on' + type;
      const h = p ? handlerOf(target, p) : null;
      if (typeof h === 'function') handler = h;
    }

    // most nodes on a path have no listeners: skip the field writes
    if (list === undefined && handler === null) return;

    setCurrent(event, target, phase);

    if (handler !== null && (list === undefined || !hasSlot(list))) {
      callHandler(target, event, handler);
      handler = null;
      if (st !== null ? st._stopImmediate : event._stopImmediate) return;
    }

    if (list === undefined) return;

    for (let i = 0; i < list.length; i++) {
      const l = list[i];
      if (l.removed) continue;

      if (l.slot) {
        if (handler !== null) {
          callHandler(target, event, handler);
          handler = null;
          if (event._stopImmediate) return;
        }
        continue;
      }

      if (!(which & (l.capture ? 1 : 2))) continue;

      if (l.once) removeEntry(map, type, l, target);
      if (st !== null) st._passive = l.passive;
      else event._passive = l.passive;

      listenerDepth++;
      try {
        if (typeof l.listener === 'function') l.listener.call(target, event);
        else if (l.listener && typeof l.listener.handleEvent === 'function') l.listener.handleEvent(event);
      } catch (e) {
        reportError(e);
      }

      if (st !== null) st._passive = false;
      else event._passive = false;
      listenerDone();

      if (st !== null ? st._stopImmediate : event._stopImmediate) return;
    }
  }

  // the document made by script that has n as its root element, or null
  function madeDocument(n) {
    const d = detachedRoots.get(n);
    return d !== undefined && d._root === n ? d : null;
  }

  // whether n is in a document made by script. detachedRoots also has elements an XML document made and did not get yet.
  function inMadeDocument(n) {
    for (let p = lh.parent(n); p; p = lh.parent(n))
      n = p;

    const d = detachedRoots.get(n);
    return d !== undefined && (d._tree || d._root) === n;
  }

  // the document over the top node of a tree: the page's, or one made by script
  function treeDocument(n) {
    if (!lh.isNode(n) || lh.nodeType(n) !== 1) return null;

    const d = detachedRoots.get(n);
    if (d !== undefined && d._root === n) return d;
    return lh.connected(n) ? document : null;
  }

  // _targets[i]: listener target for _path[i], retargeted outside shadow trees (null without any).
  // _flags: 1 closed shadow root, 2 slot of a closed tree; null if none.
  function eventPath(target, event) {
    const path = [];
    let n = target;

    if (!shadowRoots) {
      // a node's parents in one native call (null: not a node, or one the loop below has to walk)
      const native = lh.eventPath(target);
      if (native !== null) {
        if (native[native.length - 1] === document && event.type !== 'load') native.push(global);
        event._path = native;
        event._targets = null;
        event._flags = null;
        return;
      }

      while (n) {
        path.push(n);
        if (n === global) break;

        // subresource load events don't reach the window
        if (n === document || (n._root !== undefined && n.nodeType === 9)) {
          n = n === document && event.type !== 'load' ? global : null;
          continue;
        }

        n = n.parentNode || treeDocument(n);
      }

      event._path = path;
      event._targets = null;
      event._flags = null;
      return;
    }

    const targets = [];
    const flags = [];
    let shown = target;
    let closed = false;
    let slotFlag = 0;
    let targetRoot;

    while (n) {
      path.push(n);
      targets.push(shown);

      let flag = slotFlag;
      slotFlag = 0;

      if (n === global) {
        flags.push(flag);
        break;
      }

      if (n === document || (n._root !== undefined && n.nodeType === 9)) {
        flags.push(flag);
        n = n === document && event.type !== 'load' ? global : null;
        continue;
      }

      if (n instanceof ShadowRoot) {
        if (n.mode === 'closed') {
          flag |= 1;
          closed = true;
        }

        flags.push(flag);
        if (!event.composed && (targetRoot === undefined ? (targetRoot = rootNodeOf(target)) : targetRoot) === n) break;
        if (rootNodeOf(shown) === n) shown = n.host;
        n = n.host;
        continue;
      }

      flags.push(flag);
      if (typeof n.nodeType !== 'number') break;

      const p = lh.parent(n);
      if (!p) {
        n = treeDocument(n);
        continue;
      }

      if (p._shadow && !isLightChildOf(p, n)) {
        n = p._shadow;
        continue;
      }

      if (n._slotHost && n._slotHost._shadow && n._slotHost._shadow.mode === 'closed' && isSlot(p)) {
        slotFlag = 2;
        closed = true;
      }

      n = p;
    }

    event._path = path;
    event._targets = targets;
    event._flags = closed ? flags : null;
  }

  function rootNodeOf(n) {
    return n instanceof ShadowRoot ? n : n && typeof n.getRootNode === 'function' ? n.getRootNode() : n;
  }

  function composedPathOf(ev) {
    const path = ev._path;
    const flags = ev._flags;
    if (flags === null) return path.slice();

    const current = ev.currentTarget;
    const out = [current];
    let ci = 0;
    let level = 0;

    for (let i = path.length - 1; i >= 0; i--) {
      if (flags[i] & 1) level++;
      if (path[i] === current) {
        ci = i;
        break;
      }
      if (flags[i] & 2) level--;
    }

    let cur = level;
    let max = level;
    for (let i = ci - 1; i >= 0; i--) {
      if (flags[i] & 1) cur++;
      if (cur <= max) out.unshift(path[i]);
      if (flags[i] & 2) {
        cur--;
        if (cur < max) max = cur;
      }
    }

    cur = max = level;
    for (let i = ci + 1; i < path.length; i++) {
      if (flags[i] & 2) cur++;
      if (cur <= max) out.push(path[i]);
      if (flags[i] & 1) {
        cur--;
        if (cur < max) max = cur;
      }
    }

    return out;
  }

  // counts setCurrent() calls: a dispatch in which none ran (no listener anywhere on the path) needn't reset the fields
  let currentWrites = 0;

  // Dispatch's writes of event fields. A page may shadow a field with an own getter-only property (ShadyDOM does for
  // eventPhase and currentTarget); the write then goes to the prototype's setter (23-shape idlAttributes), like
  // Chrome's internal fields. Named stores keep the usual case an inline-cached setter call.
  function setCurrent(event, target, phase) {
    currentWrites++;
    if (event === fastEvent && fastState !== null) {
      fastState.currentTarget = target;
      fastState.eventPhase = phase;
      return;
    }

    try {
      lh.ro(event, 'currentTarget').currentTarget = target;
      lh.ro(event, 'eventPhase').eventPhase = phase;
    } catch (e) {
      setOnPrototype(event, 'currentTarget', target);
      setOnPrototype(event, 'eventPhase', phase);
    }
  }

  function setTarget(event, target) {
    if (event === fastEvent && fastState !== null) {
      fastState.target = target;
      return;
    }

    try {
      lh.ro(event, 'target').target = target;
    } catch (e) {
      setOnPrototype(event, 'target', target);
    }
  }

  function setOnPrototype(event, name, v) {
    for (let p = Object.getPrototypeOf(event); p; p = Object.getPrototypeOf(p)) {
      const d = Object.getOwnPropertyDescriptor(p, name);
      if (d) {
        if (d.set) d.set.call(event, v);
        return;
      }
    }
  }

  // window.event: the event whose listeners are running
  let currentEvent;
  if (!global.__yhWorker) {
    defProp(global, 'event', {
      get: () => currentEvent,
      set(v) {
        defProp(global, 'event', { value: v, writable: true, configurable: true, enumerable: true });
      },
      configurable: true, enumerable: true
    });
  }

  // whether the last dispatch was stopped: its flags are cleared by then
  let lastStopped = false;
  lh.dispatchStopped = () => lastStopped;

  function dispatchEvent(target, event) {
    const s = fastEventState(event);
    if (s !== null) return dispatchFast(target, event, s);

    const outerFastEvent = fastEvent;
    const outerFastState = fastState;
    fastEvent = null;
    fastState = null;

    try {
      return dispatchGeneral(target, event);
    } finally {
      fastEvent = outerFastEvent;
      fastState = outerFastState;
    }
  }

  // the window has an on* handler for type, perhaps without a slot: one of the <body>'s attributes
  function bodyHandler(type) {
    let p = handlerProps[type];
    if (p === undefined) p = handlerProps[type] = 'on' + type;
    return typeof handlerOf(global, p) === 'function';
  }

  function hearsNow(t, type) {
    const map = t[listenersKey];
    return map !== undefined && ((map[type] !== undefined && map[type].length !== 0) || legacyTypes[type] !== undefined);
  }

  // a listener or an on* handler for type on the document or the window
  const heardAtTop = type => hearsNow(document, type) || (type !== 'load' && (hearsNow(global, type) || bodyHandler(type)));

  // Every node on the path asked for its listeners. at: where to begin, an index of the capture phase or ~index of the
  // bubble phase.
  function runRoute(target, event, s, path, targets, at) {
    for (; at >= 0; at--) {
      if (s._stop) return;

      const t = targets === null ? target : targets[at];
      s.target = t;
      invokeListeners(path[at], event, t === path[at] ? 2 : 1, 1);
    }

    for (let i = ~at; i < path.length && !s._stop; i++) {
      const t = targets === null ? target : targets[i];
      if (t !== path[i] && !s.bubbles) continue;

      s.target = t;
      invokeListeners(path[i], event, t === path[i] ? 2 : 3, 6);
    }
  }

  // Only the nodes with something to call (lh.eventRoute), until a listener adds one
  function runHeard(target, event, s, route) {
    const adds = listenerAdds;

    for (let k = route.length - 3; k >= ROUTE_NODES && !s._stop; k -= 3) {
      const bits = route[k + 2];
      if (!(bits & 1)) continue;

      s.target = route[k + 1];
      invokeListeners(bits & 16 ? route[k]._shadow : route[k], event, bits & 8 ? 2 : 1, 1);
      if (adds !== listenerAdds) return runRest(target, event, s, (bits >> 5) - 1);
    }

    for (let k = ROUTE_NODES; k < route.length && !s._stop; k += 3) {
      const bits = route[k + 2];
      if (!(bits & 6) || !(bits & 8 || s.bubbles)) continue;

      s.target = route[k + 1];
      invokeListeners(bits & 16 ? route[k]._shadow : route[k], event, bits & 8 ? 2 : 3, bits & 6);
      if (adds !== listenerAdds) return runRest(target, event, s, ~((bits >> 5) + 1));
    }
  }

  function runRest(target, event, s, at) {
    if (typeof s._path === 'number') buildPath(s, s._path);
    runRoute(target, event, s, s._path, s._targets, at);
  }

  // The path of the running dispatch (to: its event or state), whose nodes the engine kept: most events are never asked
  function buildPath(to, depth) {
    const [path, targets] = lh.routePath(depth - 1);

    if (targets !== null) {
      for (let i = 0; i < path.length; i++)
        if (path[i] === null) path[i] = targets[i + 1] !== undefined ? path[i + 1]._shadow : rootNodeOf(path[0]);
    }

    to._path = path;
    to._targets = targets;
  }

  // the dispatches running
  let dispatchDepth = 0;
  // lh.eventRoute's array: event.target afterwards, the step of click(), and from here on the nodes
  const ROUTE_NODES = 2;

  // lh.eventRoute's answer for an event of type: a number or one item when nobody on the path hears it, null when
  // dom.js has to walk the path itself
  function routeOf(target, type, composed) {
    if (closedRoots !== 0 || twoNames(type)) return null; // a closed root's flags (composedPathOf) are the JavaScript walk's

    // on <body> these handlers are the window's, without a slot
    const ofBody = bodyWindowHandlers.has(type);
    const flags = (composed ? 1 : 0) | (ofBody && bodyHandler(type) ? 2 : 0) | (ofBody ? 4 : 0) | (type === 'load' ? 8 : 0);
    return lh.eventRoute(target, routeType(type), flags, dispatchDepth);
  }

  const unheard = route => typeof route === 'number' || (route !== null && route.length === 1);

  // One of click()'s events (ownEvent), made only if somebody hears it. False: a listener canceled it.
  function fireOwn(target, kind, type, init, trusted) {
    const route = routeOf(target, type, init.composed);

    if (unheard(route)) {
      lastStopped = false;
      if (trusted && lh.countEvent) lh.countEvent(type);
      return true;
    }

    const ev = ownEvent(kind, type, init);
    if (trusted) trust(ev);

    const s = fastEventState(ev);
    return s !== null ? dispatchFast(target, ev, s, route) : dispatchEvent(target, ev);
  }

  // on the state itself (fastEventState); route: routeOf's answer, if it was asked already
  function dispatchFast(target, event, s, route) {
    const outerEvent = currentEvent;
    const outerFastEvent = fastEvent;
    const outerFastState = fastState;
    const writes = currentWrites;
    const type = s.type;

    if (s._dispatched === false) s._dispatched = true;
    s.target = target;

    if (route === undefined) route = routeOf(target, type, s.composed);

    if (unheard(route)) {
      if (typeof route !== 'number') s.target = route[0];
      lastStopped = s._stop;
      s._stop = s._stopImmediate = false;
      return !s.defaultPrevented;
    }

    currentEvent = event;
    fastEvent = event;
    fastState = s;
    dispatchDepth++;

    try {
      if (route === null) {
        eventPath(target, event);
        runRoute(target, event, s, s._path, s._targets, s._path.length - 1);
      } else {
        s._path = dispatchDepth; // until somebody asks (buildPath)
        runHeard(target, event, s, route);
        s._targets = null;
        s.target = route[0];
      }

      return !s.defaultPrevented;
    } finally {
      dispatchDepth--;

      const targets = s._targets;
      if (targets !== null) s.target = targets[targets.length - 1];

      if (currentWrites !== writes) {
        s.currentTarget = null;
        s.eventPhase = 0;
      }
      s._path = s._targets = s._flags = null;

      // cleared after a dispatch, not before: they may be set on an event that is dispatched later
      lastStopped = s._stop;
      s._stop = s._stopImmediate = false;

      currentEvent = outerEvent;
      fastEvent = outerFastEvent;
      fastState = outerFastState;
    }
  }

  function dispatchGeneral(target, event) {
    const outerEvent = currentEvent;
    const writes = currentWrites;
    currentEvent = event;

    try {
      markDispatched(event);
      setTarget(event, target);
      eventPath(target, event);
      runPath(target, event);
    } finally {
      const targets = event._targets;

      if (currentWrites !== writes) setCurrent(event, null, Event.NONE);
      if (targets) setTarget(event, targets[targets.length - 1]);

      event._path = event._targets = event._flags = null;
      lastStopped = event._stop;
      event._stop = event._stopImmediate = false;

      currentEvent = outerEvent;
    }

    return !event.defaultPrevented;
  }

  function runPath(target, event) {
    const path = event._path;
    const targets = event._targets;

    for (let i = path.length - 1; i >= 0 && !event._stop; i--) {
      if (targets === null && i > 0) {
        invokeListeners(path[i], event, Event.CAPTURING_PHASE, 1);
        continue;
      }

      const t = targets === null ? target : targets[i];
      setTarget(event, t);
      invokeListeners(path[i], event, t === path[i] ? Event.AT_TARGET : Event.CAPTURING_PHASE, 1);
    }

    // retargeted in a shadow tree's capture phase: the target again (without shadow trees it never changed)
    if (targets !== null) setTarget(event, target);
    if (!event._stop) invokeListeners(target, event, Event.AT_TARGET, 6);

    for (let i = 1; i < path.length && !event._stop; i++) {
      if (targets === null) {
        if (!event.bubbles) break;
        invokeListeners(path[i], event, Event.BUBBLING_PHASE, 6);
        continue;
      }

      const t = targets[i];
      if (t !== path[i] && !event.bubbles) continue;

      setTarget(event, t);
      invokeListeners(path[i], event, t === path[i] ? Event.AT_TARGET : Event.BUBBLING_PHASE, 6);
    }
  }

  // kept here because the worker globals are removed after setup
  let workerInit = null;
  let workerMessage = null;
  let workerError = null;
  if (global.__yhWorker) defProp(global, '__yhWorkerInit', { set(fn) { workerInit = fn; }, configurable: true });

  function stackFrames(stack) {
    if (typeof stack !== 'string' || !stack) return '';
    const m = /^\s*at /m.exec(stack);
    return m ? stack.slice(m.index) : '';
  }

  lh.stackFrames = stackFrames;

  function errorLocation(stack) {
    const m = /^\s*at (?:[^\n]*?\()?([^\n()]*?):(\d+):(\d+)\)?\s*$/m.exec(stack);
    return m ? [m[1], +m[2], +m[3]] : ['', 0, 0];
  }

  // errors thrown by an error handler are only logged
  let reportingError = false;

  function reportError(e) {
    let name = '';
    let message;
    let stack = '';

    // anything can be thrown: an object whose fields throw, or one that is no string
    try {
      name = e && e.name ? e.name + ': ' : '';
      message = String(e && e.message !== undefined ? e.message : e);
      stack = stackFrames(e && e.stack);
    } catch (x) {
      if (message === undefined) {
        name = '';
        message = '#<Object>';
      }
    }

    const log = () => lh.log(lh.LOG.error, 'Uncaught ' + name + message + (stack ? '\n' + stack : ''));
    if (reportingError) {
      log();
      return;
    }

    const where = errorLocation(stack);
    const ev = trust(new ErrorEvent('error', {
      message: 'Uncaught ' + name + message,
      filename: where[0],
      lineno: where[1],
      colno: where[2],
      error: e,
      cancelable: true
    }));

    reportingError = true;
    try {
      dispatchEvent(global, ev);
    } catch (x) { } finally {
      reportingError = false;
    }

    if (!ev.defaultPrevented) {
      log();
      if (workerError) workerError('Uncaught ' + name + message);
    }
  }

  lh.reportError = reportError;

  class NodeList extends Array {
    // of a live list: js_engine_lists.cpp
    get length() { return staticLength(this); }

    item(i) {
      return this[i] === undefined ? null : this[i];
    }

    namedItem(name) {
      name = String(name);
      return name && firstNamed(this, name) || null;
    }
  }

  const nodeListProto = NodeList.prototype;

  // the hidden Array methods are for internal use
  const notCopied = new Set(['constructor', 'length', 'toString', 'toLocaleString']);
  for (const k of Reflect.ownKeys(Array.prototype)) {
    if (notCopied.has(k) || Object.prototype.hasOwnProperty.call(nodeListProto, k)) continue;
    const d = Object.getOwnPropertyDescriptor(Array.prototype, k);
    if (typeof d.value === 'function') {
      Object.defineProperty(nodeListProto, k, { value: d.value, writable: true, configurable: true, enumerable: false });
    }
  }

  Object.setPrototypeOf(nodeListProto, Object.prototype);

  // A list that isn't live. No Array: Array.isArray() and concat() must not take it for one, and to define
  // Symbol.isConcatSpreadable for that makes every concat() several times slower (V8 then looks for it each time).
  // Its length is its own property, which loops read much faster than the prototype's getter; the listings leave it
  // out (27-conform, lh.collectionProtos).
  function staticList(items, proto) {
    const list = Object.create(proto);
    const n = items.length;
    lh.realDefineProperty(list, 'length', { value: n });

    for (let i = 0; i < n; i++)
      list[i] = items[i];
    return list;
  }

  lh.staticList = staticList;

  // for the length getter of the prototypes (lh.collectionProtos). A call on null comes here with the window, which has
  // a length of its own.
  function staticLength(list) {
    if (list === null || typeof list !== 'object' || !roHasOwn(list, 'length') || !lh.collectionProtos.has(protoOf(list))) {
      throw new TypeError('Illegal invocation');
    }
    return list.length;
  }

  // no RegExp: hot path
  function isIndexKey(k) {
    if (typeof k !== 'string') return false;
    const n = k.length;
    if (n === 0 || n > 9) return false;
    for (let i = 0; i < n; i++) {
      const c = k.charCodeAt(i);
      if (c < 48 || c > 57) return false;
    }
    return true;
  }

  const makeNodeList = items => staticList(items, nodeListProto);

  // HTMLCollection is its own interface in Chrome ([object HTMLCollection], no forEach of its own): children,
  // getElementsBy*, document.forms/images/scripts. It keeps NodeList's hidden Array methods for internal use.
  const HTMLCollection = { HTMLCollection() { throw new TypeError('Illegal constructor'); } }.HTMLCollection;
  const htmlCollectionProto = Object.create(Object.prototype);

  for (const k of Reflect.ownKeys(nodeListProto)) {
    if (k === 'constructor') continue;
    Object.defineProperty(htmlCollectionProto, k, Object.getOwnPropertyDescriptor(nodeListProto, k));
  }

  // only a collection has it
  delete nodeListProto.namedItem;

  Object.defineProperty(htmlCollectionProto, 'constructor', { value: HTMLCollection, writable: true, configurable: true });
  HTMLCollection.prototype = htmlCollectionProto;

  // an interface that extends one of the two above
  function listInterface(name, parent, members) {
    const cls = { [name]() { throw new TypeError('Illegal constructor'); } }[name];
    cls.prototype = Object.create(parent.prototype, Object.getOwnPropertyDescriptors(members));
    Object.defineProperty(cls.prototype, 'constructor', { value: cls, writable: true, configurable: true });
    Object.setPrototypeOf(cls, parent);
    return cls;
  }

  // the form or the select a list belongs to
  const listOwners = new WeakMap();

  const RadioNodeList = listInterface('RadioNodeList', NodeList, {
    get value() {
      for (const e of this)
        if (e.type === 'radio' && e.checked) return e.value;
      return '';
    },

    set value(v) {
      v = String(v);

      for (const e of this) {
        if (e.type === 'radio' && e.value === v) {
          e.checked = true;
          return;
        }
      }
    },
  });

  const HTMLFormControlsCollection = listInterface('HTMLFormControlsCollection', HTMLCollection, {
    namedItem(name) {
      name = String(name);
      return name && namedControl(listOwners.get(this), this, name) || null;
    },
  });

  const HTMLOptionsCollection = listInterface('HTMLOptionsCollection', HTMLCollection, {
    get length() { return optionsNow(listOwners.get(this)).length; },
    set length(n) { setOptionCount(listOwners.get(this), n); },
    get selectedIndex() { return listOwners.get(this).selectedIndex; },
    set selectedIndex(i) { listOwners.get(this).selectedIndex = i; },
    add(option, before) { listOwners.get(this).add(option, before); },
    remove(i) { listOwners.get(this).remove(Number(i) | 0); },
  });

  // the prototypes of lists with a length of their own (staticList): 27-conform leaves it out of the listings
  lh.collectionProtos = new Set([nodeListProto, htmlCollectionProto]);

  const HTML_NS = 'http://www.w3.org/1999/xhtml';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
  const htmlOnlyTags = new Set(lh.htmlTags().split(' '));
  const svgTagCase = {
    __proto__: null, altglyph: 'altGlyph', altglyphdef: 'altGlyphDef', altglyphitem: 'altGlyphItem',
    animatecolor: 'animateColor', animatemotion: 'animateMotion', animatetransform: 'animateTransform', clippath: 'clipPath',
    feblend: 'feBlend', fecolormatrix: 'feColorMatrix', fecomponenttransfer: 'feComponentTransfer',
    fecomposite: 'feComposite', feconvolvematrix: 'feConvolveMatrix', fediffuselighting: 'feDiffuseLighting',
    fedisplacementmap: 'feDisplacementMap', fedistantlight: 'feDistantLight', fedropshadow: 'feDropShadow',
    feflood: 'feFlood', fefunca: 'feFuncA', fefuncb: 'feFuncB', fefuncg: 'feFuncG', fefuncr: 'feFuncR',
    fegaussianblur: 'feGaussianBlur', feimage: 'feImage', femerge: 'feMerge', femergenode: 'feMergeNode',
    femorphology: 'feMorphology', feoffset: 'feOffset', fepointlight: 'fePointLight',
    fespecularlighting: 'feSpecularLighting', fespotlight: 'feSpotLight', fetile: 'feTile', feturbulence: 'feTurbulence',
    foreignobject: 'foreignObject', glyphref: 'glyphRef', lineargradient: 'linearGradient', radialgradient: 'radialGradient',
    textpath: 'textPath'
  };

  function elementName(el, tag) {
    const given = namesGiven ? el._names : undefined;
    if (given) {
      const name = given.prefix === null ? given.local : given.prefix + ':' + given.local;
      return given.ns === HTML_NS && !(xmlMade && inXmlDoc(el)) ? name.toUpperCase() : name;
    }

    const ns = namespaceOf(el, tag);
    return ns === HTML_NS ? (xmlMade && inXmlDoc(el) ? tag : tag.toUpperCase()) : ns === SVG_NS ? svgTagCase[tag] || tag : tag;
  }

  // tags that are SVG's when nothing around the element says otherwise (createElementNS() makes them without a parent)
  const svgOnlyTags = new Set((
    'animate animatemotion animatetransform circle clippath defs desc ellipse feblend fecolormatrix fecomponenttransfer ' +
    'fecomposite feconvolvematrix fediffuselighting fedisplacementmap fedistantlight fedropshadow feflood fefunca fefuncb ' +
    'fefuncg fefuncr fegaussianblur feimage femerge femergenode femorphology feoffset fepointlight fespecularlighting ' +
    'fespotlight fetile feturbulence filter g line lineargradient marker mask metadata mpath path pattern polygon polyline ' +
    'radialgradient rect set stop switch symbol text textpath tspan use view'
  ).split(' '));

  function makeElement(tag, options) {
    tag = String(tag);

    if (!/^[a-zA-Z_:À-￿][a-zA-Z0-9:_.·À-￿-]*$/.test(tag)) {
      throw new DOMException(
        "Failed to execute 'createElement' on 'Document': The tag name provided ('" + tag + "') is not a valid name.",
        'InvalidCharacterError'
      );
    }

    const el = lh.createElement(tag.toLowerCase());

    if (options && options.is) lh.setAttr(el, 'is', options.is);

    const ctor = customElementRegistry.get(options && options.is ? options.is : tag.toLowerCase());

    if (ctor) upgradeElement(el, ctor);

    return el;
  }

  // what createElementNS() was given, where the tag and the tree don't say it: { ns, prefix, local }
  let namesGiven = false;

  function nameElement(el, ns, name) {
    const colon = name.indexOf(':');
    const prefix = colon < 0 ? null : name.slice(0, colon);
    const local = name.slice(colon + 1);

    if (prefix === null && namespaceOf(el, lh.tagName(el)) === ns && (ns === HTML_NS || el.localName === local)) return;

    namesGiven = true;
    lh.treeWatch(WATCH.names, true);
    el._names = { ns, prefix, local };
    classByNamespace(el, ns);
  }

  // the engine makes an element by its local name, <link> of a feed as HTML's too
  function classByNamespace(el, ns) {
    if (ns !== HTML_NS && ns !== SVG_NS && ns !== MATHML_NS) Object.setPrototypeOf(el, Element.prototype);
  }

  // the engine's copy of a tree has no names of its own
  function copyNames(from, to, deep) {
    if (from._names) {
      to._names = from._names;
      classByNamespace(to, from._names.ns);
    }
    if (!deep) return;

    const copies = lh.childNodes(to);
    lh.childNodes(from).forEach((child, i) => {
      if (!copies[i]) return;
      if (lh.nodeType(child) === 1) copyNames(child, copies[i], true);
      else if (child._kind) setKind(copies[i], child._kind);
    });
  }

  function namespaceOf(el, tag) {
    if (namesGiven && el._names) return el._names.ns;
    if (htmlOnlyTags.has(tag)) return HTML_NS;

    for (let n = el, first = true; n && lh.nodeType(n) === 1; n = lh.parent(n), first = false) {
      const t = first ? tag : lh.tagName(n);
      if (t === 'svg') return SVG_NS;
      if (t === 'math') return MATHML_NS;
      if (t === 'foreignobject' || t === 'foreignObject') return first ? SVG_NS : HTML_NS;
      if (!first && htmlOnlyTags.has(t)) return HTML_NS;
    }
    return svgOnlyTags.has(tag) ? SVG_NS : HTML_NS;
  }

  let allCollection = null; // document.all

  // what an HTMLCollection gives for a name: its first item with this id or name
  function firstNamed(items, name) {
    for (const e of items)
      if (lh.getAttr(e, 'id') === name || lh.getAttr(e, 'name') === name) return e;
  }

  // js_engine_impl.h list_kind
  const LIST_CHILD_NODES = 0;
  const LIST_CHILDREN = 1;
  const LIST_TAG = 2;
  const LIST_CLASS = 3;
  const LIST_DOCUMENT_TAG = 4;
  const LIST_DOCUMENT_CLASS = 5;
  const LIST_SCRIPT = 6;
  const LIST_SCRIPT_NAMED = 7;

  const queryKey = lh.privateSymbol('lh.query', true);

  // a live list of what the query finds, asked again after a change of the document; named: an HTMLCollection
  function queryList(query, named) {
    const list = lh.liveList(null, named ? LIST_SCRIPT_NAMED : LIST_SCRIPT);
    list[queryKey] = query;
    return list;
  }

  const ownLists = lh.privateSymbol('lists');

  // The HTMLCollection an element or a document has one of (table.rows, document.forms), made when first asked for.
  // over: puts something around the list
  function ownList(owner, name, query, over) {
    const lists = cacheOwner(owner)[ownLists] || (owner[ownLists] = { __proto__: null });
    if (lists[name] === undefined) {
      const list = queryList(query, true);
      lists[name] = over === undefined ? list : over(list);
    }
    return lists[name];
  }

  lh.ownList = ownList;

  // what is in a live list, for those the engine doesn't fill itself (js_engine_lists.cpp)
  function listNodes(list, kind, owner, key) {
    if (kind === LIST_CHILD_NODES) return lightChildren(owner);
    if (kind === LIST_CHILDREN) return childElements(owner);
    if (kind === LIST_TAG) return byTag(lightQueryAll(owner, owner, tagSelector(key)), key);
    if (kind !== LIST_DOCUMENT_TAG) return list[queryKey]();

    const root = lh.root();
    if (key.toLowerCase() === 'html') return [root];

    const found = byTag(lightQueryAll(document, root, tagSelector(key)), key);
    return key === '*' ? [root, ...found] : found;
  }

  global.__yhLists = { nodes: nodeListProto, collection: htmlCollectionProto, find: listNodes, instruction: madeInstruction };

  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  const rawTextTags = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext', 'noscript']);

  function escapeText(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
  }

  function escapeAttr(s) {
    return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\xa0/g, "&nbsp;");
  }

  const inlineDisplays = new Set([
    'inline', 'inline-block', 'inline-flex', 'inline-grid', 'inline-table', 'inline-text', 'contents', 'ruby', 'ruby-base', 'ruby-text'
  ]);
  const preformattedTags = new Set(['pre', 'textarea', 'listing', 'xmp', 'plaintext']);

  // text-transform as innerText applies it (Chrome gives the rendered text: "SCROLL DOWN" for uppercase)
  function transformText(s, tt) {
    if (tt === 'uppercase') return s.toUpperCase();
    if (tt === 'lowercase') return s.toLowerCase();
    if (tt === 'capitalize') return s.replace(/(^|[^\p{L}\p{N}\p{M}'’])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
    return s;
  }

  function innerTextOf(root) {
    // an element that is not rendered (display: none on it or above, or not in a document) gives its textContent
    if (!lh.connected(root)) return root.textContent;

    for (let e = root; e && e.nodeType === 1; e = e.parentElement)
      if (lh.computedStyle(e, 'display') === 'none') return root.textContent;

    const parts = []; // text, '\n' line breaks, and required line-break counts as numbers

    // vis: whether the text's element is visible (visibility: visible); tt: its text-transform
    const walk = (node, pre, vis, tt) => {
      if (node.nodeType === 3) {
        if (!vis) return;
        let s = pre ? node.data : node.data.replace(/[ \t\n\r\f]+/g, ' ');
        if (s && tt !== 'none') s = transformText(s, tt);
        if (s) parts.push({ s, pre });
        return;
      }

      if (node.nodeType !== 1) return;

      const tag = node.localName;
      const display = lh.computedStyle(node, 'display');
      if (display === 'none') return;

      const visible = lh.computedStyle(node, 'visibility') === 'visible';
      const transform = lh.computedStyle(node, 'text-transform') || 'none';
      const innerPre = pre || preformattedTags.has(tag);

      // a hidden element adds no text and no line breaks of its own; its visible children still do
      if (!visible) {
        for (const c of childrenNow(node))
          walk(c, innerPre, false, transform);
        return;
      }

      if (tag === 'br') {
        parts.push('\n');
        return;
      }

      const block = !inlineDisplays.has(display) && display !== 'table-cell';
      const breaks = tag === 'p' ? 2 : 1;
      if (block) parts.push(breaks);

      for (const c of childrenNow(node))
        walk(c, innerPre, true, transform);

      if (display === 'table-cell' && node.nextElementSibling) parts.push('\t');
      if (block) parts.push(breaks);
    };

    const rootVisible = lh.computedStyle(root, 'visibility') === 'visible';
    const rootTransform = lh.computedStyle(root, 'text-transform') || 'none';
    for (const c of childrenNow(root))
      walk(c, preformattedTags.has(root.localName), rootVisible, rootTransform);

    // collapsible spaces fold into one across elements and drop at the start and end of a line (Chrome gives "EN" for
    // "<div> <span>EN</span></div>"); space: one waits to be written before the next text
    let out = '';
    let pending = 0;
    let space = false;

    const flush = () => {
      if (pending > 0 && out !== '') {
        out += '\n'.repeat(pending);
        space = false;
      }
      pending = 0;
    };

    for (const p of parts) {
      if (typeof p === 'number') {
        if (p > pending) pending = p;
        space = false;
        continue;
      }
      if (p === '\n') {
        space = false;
        if (out !== '') out += '\n';
        continue;
      }
      if (p === '\t') {
        flush();
        space = false;
        out += p;
        continue;
      }
      if (p.pre) {
        flush();
        if (space) out += ' ';
        space = false;
        out += p.s;
        continue;
      }

      const body = p.s.replace(/^ +| +$/g, '');
      if (!body) {
        if (out !== '') space = true;
        continue;
      }

      flush();
      if ((space || p.s[0] === ' ') && out !== '' && !out.endsWith('\n')) out += ' ';
      out += body;

      space = p.s.endsWith(' ');
    }

    return out;
  }

  // the engine lowercases attribute names
  const svgAttrNames = new Map(('attributeName attributeType baseFrequency baseProfile calcMode clipPathUnits diffuseConstant ' +
    'edgeMode filterUnits glyphRef gradientTransform gradientUnits kernelMatrix kernelUnitLength keyPoints keySplines keyTimes ' +
    'lengthAdjust limitingConeAngle markerHeight markerUnits markerWidth maskContentUnits maskUnits numOctaves pathLength ' +
    'patternContentUnits patternTransform patternUnits pointsAtX pointsAtY pointsAtZ preserveAlpha preserveAspectRatio ' +
    'primitiveUnits refX refY repeatCount repeatDur requiredExtensions requiredFeatures specularConstant specularExponent ' +
    'spreadMethod startOffset stdDeviation stitchTiles surfaceScale systemLanguage tableValues targetX targetY textLength ' +
    'viewBox viewTarget xChannelSelector yChannelSelector zoomAndPan').split(' ').map(n => [n.toLowerCase(), n]));

  // an attribute's name as the page sees it: SVG keeps the case of its names (viewBox), as the parser adjusts them
  const attrNameOf = (el, name) => {
    const svgName = svgAttrNames.get(name);
    return svgName !== undefined && namespaceOf(el, lh.tagName(el)) === SVG_NS ? svgName : name;
  };

  // The engine keeps an attribute under a key: its name in lower case, or for the few with a namespace or a case to keep
  // a space, a kind and the qualified name (attr_key.h): ' 1xlink:href', ' 2xml:lang', ' 3xmlns:xlink', ' 0p:name uri',
  // ' 4Name'. No attribute name holds a space.
  const XLINK_NS = 'http://www.w3.org/1999/xlink';
  const XML_NS = 'http://www.w3.org/XML/1998/namespace';
  const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
  const attrKinds = { __proto__: null, [XLINK_NS]: '1', [XML_NS]: '2', [XMLNS_NS]: '3' };
  const attrKindNs = { __proto__: null, 1: XLINK_NS, 2: XML_NS, 3: XMLNS_NS };
  const isAttrKey = key => key.charCodeAt(0) === 32;

  // what a key says: { name, ns, prefix, local }
  function attrParts(el, key) {
    if (!isAttrKey(key)) {
      const name = el === null ? key : attrNameOf(el, key);
      return { name, ns: null, prefix: null, local: name };
    }

    const kind = key[1];
    let name = key.slice(2);
    let ns = attrKindNs[kind] || null;

    if (kind === '4') return { name, ns, prefix: null, local: name };
    if (kind === '0') {
      const space = name.indexOf(' ');
      ns = name.slice(space + 1);
      name = name.slice(0, space);
    }

    const colon = name.indexOf(':');
    return { name, ns, prefix: colon < 0 ? null : name.slice(0, colon), local: name.slice(colon + 1) };
  }

  // the name in HTML markup: the known namespaces have their own prefixes there
  function attrMarkupName(key, svg) {
    if (!isAttrKey(key)) return svg && svgAttrNames.get(key) || key;

    const p = attrParts(null, key);
    if (p.ns === XLINK_NS) return 'xlink:' + p.local;
    if (p.ns === XML_NS) return 'xml:' + p.local;
    if (p.ns === XMLNS_NS) return p.local === 'xmlns' && p.prefix === null ? 'xmlns' : 'xmlns:' + p.local;
    return p.name;
  }

  const nsArg = ns => (ns === null || ns === undefined || ns === '' ? null : String(ns));

  // A CDATA section is a text and a processing instruction a comment to the engine: { type, target } says which they are.
  function setKind(node, kind) {
    lh.dataKinds(); // nodeType is asked here from now on
    node._kind = kind;
    Object.setPrototypeOf(node, lh.dataClasses[kind.type].prototype);
    return node;
  }

  function dirWord(attr) {
    const word = attr ? attr.toLowerCase() : '';
    return word === 'ltr' || word === 'rtl' || word === 'auto' ? word : '';
  }

  function madeInstruction(node, target) {
    xmlMade = true;
    lh.treeWatch(WATCH.names, true);
    setKind(node, { type: 7, target });
  }

  const CDATA = { type: 4, target: null };

  // the documents of DOMParser and createDocument() that are XML
  let xmlMade = false;
  const xmlDocs = new WeakSet();

  function xmlDocOf(el) {
    if (lh.connected(el)) return undefined;

    let n = el;
    for (let p = lh.parent(n); p; p = lh.parent(n))
      n = p;

    const d = detachedRoots.get(n);
    return d !== undefined && xmlDocs.has(d) ? d : undefined;
  }

  const inXmlDoc = el => xmlDocOf(el) !== undefined;

  // an HTML element in an HTML document: the names given for its attributes are lower-cased
  const lowersAttrNames = el => namespaceOf(el, lh.tagName(el)) === HTML_NS && !inXmlDoc(el);

  // the key of a name without a namespace
  function plainAttrKey(el, name) {
    const low = name.toLowerCase();
    if (isAttrKey(name) || low === name || (el !== null && svgAttrNames.get(low) === name)) return low;
    return ' 4' + name;
  }

  const makeAttrKey = (ns, name) => {
    const kind = attrKinds[ns];
    return kind !== undefined ? ' ' + kind + name : ' 0' + name + ' ' + ns;
  };

  // the key of the element's attribute, or null
  function attrKeyNS(el, ns, local) {
    ns = nsArg(ns);
    local = String(local);

    if (ns !== null) return lh.attrNS(el, ns, local, true);
    return isAttrKey(local) ? null : lh.attrNS(el, null, plainAttrKey(el, local), true);
  }

  function attrKeyNamed(el, name) {
    const low = name.toLowerCase();
    if (low === name || lowersAttrNames(el)) return lh.qualifiedAttr(el, low, true);
    return casedAttrKey(el, name) || (xmlMade && inXmlDoc(el) ? null : lh.qualifiedAttr(el, low, true));
  }

  // the key of an attribute whose name has capitals, for an element that keeps them
  const casedAttrKey = (el, name) => {
    const key = lh.qualifiedAttr(el, name, true);
    return key !== null && !lowersAttrNames(el) ? key : null;
  };

  function setAttrKey(el, key, value) {
    value = String(value);

    if (!isAttrKey(key)) {
      setPlainAttr(el, key, value);
      return;
    }

    namespacedAttrChanged(el, key, lh.setAttribute(el, key, value), value);
  }

  function removeAttrKey(el, key) {
    const old = lh.removeAttr(el, key);

    if (!isAttrKey(key)) {
      attributeChanged(el, key, old, null);
      return;
    }

    lh.attrChanged(el, key, old, null);
    namespacedAttrChanged(el, key, old, null);
  }

  // nothing but observers and custom elements looks at an attribute with a namespace
  function namespacedAttrChanged(el, key, old, value) {
    if (value === null && attrNodesMade) attrNodeRemoved(el, key, old);

    const p = attrParts(el, key);
    if (mutationObservers !== 0) queueMutation('attributes', el, p.local, old, null, null, null, null, p.ns);
    customAttributeChanged(el, p.local, old, value, p.ns);
  }

  function setPlainAttr(el, key, value) {
    const old = lh.setAttribute(el, key, value);

    if (old !== value) {
      attributeChanged(el, key, old, value, true);
      return;
    }

    if (lh.refChanged) lh.refChanged(el, key);
    if (mutationObservers !== 0) queueMutation('attributes', el, key, old, null, null, null, null);
    customAttributeChanged(el, key, old, value);
  }

  // What the properties that reflect an attribute read and write: only the one without a namespace, and no page code, as
  // Chrome's setters run none.
  lh.ownAttr = {
    get(name) { return lh.getAttr(this, name.toLowerCase()); },
    has(name) { return lh.getAttr(this, name.toLowerCase()) !== null; },
    set(name, value) { setPlainAttr(this, name.toLowerCase(), String(value)); },
    remove(name) {
      name = name.toLowerCase();
      const old = lh.removeAttr(this, name);
      if (old !== null) attributeChanged(this, name, old, null);
    },
  };

  const badAttrChar = /[ \t\n\f\r\/=>\0]/;

  // the namespace and the qualified name of a new attribute, checked as the standard's "validate and extract"
  function checkAttrName(ns, name, where) {
    const fail = (what, type) => { throw new DOMException("Failed to execute '" + where + ': ' + what, type); };
    const colon = name.indexOf(':');
    const bad = badAttrChar.exec(name);
    const given = "The qualified name provided ('" + name + "') ";

    if (name === '') fail('The qualified name provided is empty.', 'InvalidCharacterError');
    if (colon === 0) fail(given + 'has an empty namespace prefix.', 'InvalidCharacterError');
    if (colon === name.length - 1) fail(given + 'has an empty local name.', 'InvalidCharacterError');
    if (bad) fail(given + "contains the invalid character '" + bad[0] + "'.", 'InvalidCharacterError');

    const prefix = colon < 0 ? null : name.slice(0, colon);
    const declares = name === 'xmlns' || prefix === 'xmlns';
    if ((prefix !== null && ns === null) || (prefix === 'xml' && ns !== XML_NS) || declares !== (ns === XMLNS_NS)) {
      fail(
        where.startsWith('create')
          ? "The namespace URI provided ('" + (ns || '') + "') is not valid for the qualified name provided ('" + name + "')."
          : "'" + (ns || '') + "' is an invalid namespace for attributes.",
        'NamespaceError'
      );
    }
  }

  function setAttrNode(el, attr, where) {
    if (!(attr instanceof Attr)) {
      throw lh.bindingError(TypeError, "Failed to execute '" + where + ': ', "parameter 1 is not of type 'Attr'.");
    }

    const owner = attr.ownerElement;
    if (owner && owner !== el) {
      throw new DOMException(
        "Failed to execute '" + where +
          ': The node provided is an attribute node that is already an attribute of another Element; attribute nodes must be explicitly cloned.',
        'InUseAttributeError'
      );
    }

    const at = attrKeyNS(el, attr.namespaceURI, attr.localName);
    const old = attrNodeOf(el, at);
    if (old === attr) return attr;

    const key = attr.namespaceURI === null ? plainAttrKey(el, attr.localName) : attr._key;
    const value = attr.value;

    if (old !== null) {
      attrNodeRemoved(el, at, old.value);
      if (at !== key) lh.renameAttr(el, at, key);
    }

    setAttrKey(el, key, value);
    attr._key = key;
    lh.ro(attr, 'ownerElement').ownerElement = el;
    attrNodesOf(el).set(key, attr);

    return old;
  }

  // the Attr objects made for an element's attributes, by key: a page gets the same one each time
  const attrNodes = new WeakMap();
  let attrNodesMade = false;

  function attrNodesOf(el) {
    let nodes = attrNodes.get(el);
    if (nodes === undefined) {
      attrNodes.set(el, nodes = new Map());
      attrNodesMade = true;
      lh.treeWatch(WATCH.attrNodes, true);
    }

    return nodes;
  }

  function attrNodeOf(el, key) {
    if (key === null) return null;

    const nodes = attrNodesOf(el);
    let attr = nodes.get(key);
    if (attr === undefined) nodes.set(key, attr = new Attr(key, '', el));

    return attr;
  }

  // an Attr whose attribute is gone keeps the last value
  function attrNodeRemoved(el, key, value) {
    const nodes = attrNodes.get(el);
    const attr = nodes && nodes.get(key);
    if (!attr) return;

    attr._value = value;
    lh.ro(attr, 'ownerElement').ownerElement = null;
    nodes.delete(key);
  }

  function clientEdge(el, name) {
    const display = lh.computedStyle(el, 'display');
    if (display === 'none' || display === 'inline' || display === 'contents') return 0;
    return Math.round(parseFloat(lh.computedStyle(el, name)) || 0);
  }

  function pageBody(p) {
    return !p || (lh.tagName(p) === 'body' && lh.computedStyle(p, 'position') === 'static');
  }

  // an inline on several lines is placed by its first box, not by all of them together (CSSOM View, as in Chrome)
  function firstBoxShift(el, axis) {
    if (lh.computedStyle(el, 'display') !== 'inline') return 0;

    const boxes = el.getClientRects();
    if (boxes.length < 2) return 0;

    const all = el.getBoundingClientRect();
    return axis ? boxes[0].top - all.top : boxes[0].left - all.left;
  }

  // offsetLeft/offsetTop are places in the layout: where the boxes between an element and its offsetParent (and
  // the offsetParent itself) are scrolled to does not move them. lh.rect() gives the scrolled place.
  function scrollShift(el, p, axis) {
    return lh.scrollShift(el, p || null)[axis];
  }

  // shadows: { serializable, roots } for getHTML()
  function serialize(node, out, shadows) {
    const t = node.nodeType;
    if (t === 3) {
      const p = node.parentNode;
      out.push(p && rawTextTags.has(p.localName) ? node.data : escapeText(node.data));
      return;
    }
    if (t === 8) {
      out.push('<!--' + node.data + '-->');
      return;
    }
    if (t === 7) {
      out.push('<?' + node.target + ' ' + node.data + '?>');
      return;
    }
    if (t === 11 || t === 9) {
      for (const c of childrenNow(node))
        serialize(c, out, shadows);
      return;
    }

    const tag = node.localName;
    out.push('<' + tag);

    const attrs = lh.attrs(node);
    const svg = node.namespaceURI === 'http://www.w3.org/2000/svg';

    for (let i = 0; i < attrs.length; i += 2) {
      out.push(' ' + attrMarkupName(attrs[i], svg) + '="' + escapeAttr(attrs[i + 1]) + '"');
    }

    out.push('>');
    if (voidTags.has(tag)) return;

    if (shadows !== undefined && node._shadow) serializeShadow(node._shadow, out, shadows);

    if (tag === 'script') out.push(lh.data(node));
    else {
      for (const c of childrenNow(node))
        serialize(c, out, shadows);
    }

    out.push('</' + tag + '>');
  }

  function serializeShadow(root, out, shadows) {
    if (!(shadows.serializable && root.serializable) && !shadows.roots.includes(root)) return;

    out.push('<template shadowrootmode="' + root.mode + '"' + (root.delegatesFocus ? ' shadowrootdelegatesfocus=""' : '') +
      (root.serializable ? ' shadowrootserializable=""' : '') + (root.clonable ? ' shadowrootclonable=""' : '') + '>');
    for (const c of root.childNodes)
      serialize(c, out, shadows);
    out.push('</template>');
  }

  const kebab = s => s.replace(/[A-Z]/g, c => '-' + c.toLowerCase()).replace(/^webkit-/, '-webkit-');
  const camel = s => s.replace(/^-webkit-/, 'webkit-').replace(/-([a-z])/g, (m, c) => c.toUpperCase());

  const paintProps = new Set([
    'color', 'background-color', 'background', 'background-image', 'background-position', 'background-size', 'background-repeat',
    'opacity', 'transform', 'visibility', 'box-shadow', 'text-decoration', 'text-decoration-color', 'outline', 'outline-color',
    'cursor', 'filter', 'border-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'transition', 'transition-duration', 'transition-property', 'transition-delay', 'transition-timing-function',
    'animation', 'animation-name', 'animation-play-state', 'pointer-events', 'z-index', 'transform-origin',
    'text-shadow', 'caret-color', 'will-change', 'backface-visibility', 'mix-blend-mode', 'user-select', 'text-fill-color',
    '-webkit-text-fill-color', 'translate', 'rotate', 'scale'
  ]);
  const layerProps = new Set(['opacity', 'transform', 'translate', 'rotate', 'scale']);

  const sideNames = ['top', 'right', 'bottom', 'left'];
  const shorthandLonghands = {
    margin: sideNames.map(s => 'margin-' + s),
    padding: sideNames.map(s => 'padding-' + s),
    inset: sideNames.slice(),
    'border-width': sideNames.map(s => 'border-' + s + '-width'),
    'border-style': sideNames.map(s => 'border-' + s + '-style'),
    'border-color': sideNames.map(s => 'border-' + s + '-color'),
    'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
    border: [],
    gap: ['row-gap', 'column-gap'],
    overflow: ['overflow-x', 'overflow-y'],
    flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
    'flex-flow': ['flex-direction', 'flex-wrap'],
    'grid-row': ['grid-row-start', 'grid-row-end'],
    'grid-column': ['grid-column-start', 'grid-column-end'],
    'grid-area': ['grid-row-start', 'grid-column-start', 'grid-row-end', 'grid-column-end'],
    'grid-template': ['grid-template-rows', 'grid-template-columns', 'grid-template-areas'],
    grid: ['grid-template-rows', 'grid-template-columns', 'grid-template-areas', 'grid-auto-flow', 'grid-auto-rows', 'grid-auto-columns'],
  };
  const gridShorthands = new Set(['grid-row', 'grid-column', 'grid-area', 'grid-template', 'grid']);

  for (const s of sideNames) {
    shorthandLonghands['border-' + s] = [];
    for (const k of ['width', 'style', 'color']) {
      shorthandLonghands.border.push('border-' + s + '-' + k);
      shorthandLonghands['border-' + s].push('border-' + s + '-' + k);
    }
  }

  // border resets border-image too, which is why Chrome can't write border: none back as border
  shorthandLonghands.border.push('border-image');

  const borderSides = /^border-(top|right|bottom|left)$/;
  // widest first
  const shorthandOrder = [
    'border', 'border-width', 'border-style', 'border-color', 'border-top', 'border-right', 'border-bottom', 'border-left',
    'margin', 'padding', 'inset', 'border-radius', 'gap', 'overflow', 'flex', 'flex-flow',
    'grid', 'grid-template', 'grid-area', 'grid-row', 'grid-column'
  ];
  const borderStyles = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);

  function splitValues(v) {
    const out = [];
    let cur = '';
    let depth = 0;

    for (const ch of String(v).trim()) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (depth === 0 && /\s/.test(ch)) {
        if (cur !== '') out.push(cur);
        cur = '';
      } else cur += ch;
    }

    if (cur !== '') out.push(cur);
    return out;
  }

  function boxValues(v) {
    const t = splitValues(v);
    if (t.length < 1 || t.length > 4) return null;

    const [a, b = a, c = a, d = b] = t;
    return [a, b, c, d];
  }

  function borderValues(v) {
    let width = null;
    let style = null;
    let color = null;

    for (const t of splitValues(v)) {
      const l = t.toLowerCase();
      if (borderStyles.has(l)) {
        if (style !== null) return null;
        style = l;
      } else if (/^(thin|medium|thick)$/.test(l) || /^[+-]?(\d|\.\d)/.test(l) || /^(calc|min|max|clamp|var)\(/.test(l)) {
        if (width !== null) return null;
        width = l;
      } else {
        if (color !== null) return null;
        color = t;
      }
    }

    const side = [width || 'medium', style || 'none', color || 'currentcolor'];
    return [...side, ...side, ...side, ...side, 'none'];
  }

  const cssWide = /^(initial|inherit|unset|revert|revert-layer)$/i;
  const cssNumber = /^[+-]?(\d*\.\d+|\d+)(e[+-]?\d+)?$/i;

  function numberValue(text, min) {
    if (/^calc\(/i.test(text)) return lh.supports('(flex-grow: ' + text + ')') ? text : null;
    if (!cssNumber.test(text)) return null;

    const n = Number(text);
    return min !== undefined && n < min ? null : String(n);
  }

  function flexValues(value) {
    const t = splitValues(value);

    if (t.length === 1) {
      const k = t[0].toLowerCase();
      if (k === 'none') return ['0', '0', 'auto'];
      if (k === 'auto') return ['1', '1', 'auto'];
      if (k === 'initial') return ['0', '1', 'auto'];
    }

    const numbers = [];
    let basis = null;
    let ended = false;

    for (const word of t) {
      // A plain 0 after both factors is the basis.
      const n = numbers.length < 2 && !ended ? numberValue(word, 0) : null;
      if (n !== null) {
        numbers.push(n);
        continue;
      }

      if (numbers.length) ended = true;
      if (basis !== null) return null;

      if (/^[+-]?0+(\.0*)?$/.test(word) && numbers.length === 2) {
        basis = '0px';
        continue;
      }

      const k = /[(]/.test(word) ? word : word.toLowerCase();
      if (k === 'none' || cssWide.test(k) || !lh.supports('(flex-basis: ' + k + ')') || /^calc\([^a-z%]*\)$/i.test(k)) return null;

      basis = k;
    }

    if (!numbers.length && basis === null) return null;
    return [numbers.length ? numbers[0] : '1', numbers.length > 1 ? numbers[1] : '1', basis === null ? '0%' : basis];
  }

  const flexDirections = new Set(['row', 'row-reverse', 'column', 'column-reverse']);
  const flexWraps = new Set(['nowrap', 'wrap', 'wrap-reverse']);

  function flexFlowValues(value) {
    let direction = null;
    let wrap = null;

    for (const word of splitValues(value.toLowerCase())) {
      if (flexDirections.has(word) && direction === null) direction = word;
      else if (flexWraps.has(word) && wrap === null) wrap = word;
      else return null;
    }

    return direction === null && wrap === null ? null : [direction || 'row', wrap || 'nowrap'];
  }

  const gridIdent = w => /^(--|-?([a-z_]|[^\x00-\x7f]|\\.))([\w-]|[^\x00-\x7f]|\\.)*$/i.test(w) &&
    !/^(span|auto|initial|inherit|unset|revert|revert-layer|default)$/i.test(w);

  function gridLine(text) {
    const words = splitValues(text);

    if (words.length === 1 && words[0].toLowerCase() === 'auto') return 'auto';

    let span = false;
    let int = null;
    let ident = null;

    // span goes first or last: "first span 1" is invalid.
    const spanAt = words.findIndex(w => w.toLowerCase() === 'span');
    if (spanAt > 0 && spanAt < words.length - 1) return null;

    for (const w of words) {
      if (w.toLowerCase() === 'span' && !span) span = true;
      else if (/^[+-]?\d+$/.test(w) && int === null) int = Number(w);
      else if (gridIdent(w) && ident === null) ident = w;
      else return null;
    }

    if (!words.length || int === 0 || (span && int !== null && int < 0) || (!span && int === null && ident === null)) return null;
    if (span && int === null && ident === null) return null;

    return [span ? 'span' : '', int !== null ? String(int) : '', ident || ''].filter(Boolean).join(' ');
  }

  const gridOmitted = other => (gridIdent(other) ? other : 'auto');

  function gridLines(value, count) {
    const parts = value.split('/').map(s => s.trim());
    if (parts.length > count || parts.some(p => !p)) return null;

    const lines = parts.map(gridLine);
    if (lines.some(l => l === null)) return null;

    if (count === 2) return [lines[0], lines[1] !== undefined ? lines[1] : gridOmitted(lines[0])];

    const [rs, cs = gridOmitted(rs)] = lines;
    const re = lines[2] !== undefined ? lines[2] : gridOmitted(rs);
    const ce = lines[3] !== undefined ? lines[3] : gridOmitted(cs);
    return [rs, cs, re, ce];
  }

  function gridTokens(text) {
    const out = [];
    let i = 0;

    while (i < text.length) {
      const c = text[i];

      if (/\s/.test(c)) {
        i++;
        continue;
      }

      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < text.length && text[j] !== c)
          j += text[j] === '\\' ? 2 : 1;
        out.push({ type: 'string', text: text.slice(i, j + 1), value: text.slice(i + 1, j) });
        i = j + 1;
        continue;
      }

      if (c === '[') {
        const j = text.indexOf(']', i);
        if (j < 0) return null;

        const names = text.slice(i + 1, j).trim().split(/\s+/).filter(Boolean);
        out.push({ type: 'names', names });
        i = j + 1;
        continue;
      }

      if (c === '/') {
        out.push({ type: 'slash' });
        i++;
        continue;
      }

      let j = i;
      let depth = 0;
      while (j < text.length && (depth > 0 || !/[\s\[\]"'\/]/.test(text[j]))) {
        if (text[j] === '(') depth++;
        else if (text[j] === ')') depth--;
        j++;
      }

      out.push({ type: 'size', text: text.slice(i, j) });
      i = j;
    }

    return out;
  }

  const namesText = n => '[' + n.join(' ') + ']';

  function areaString(s) {
    const cells = s.trim().split(/\s+/).filter(Boolean).map(c => (/^\.+$/.test(c) ? '.' : c));
    return '"' + cells.join(' ') + '"';
  }

  const tracksValid = (prop, v) => lh.supports('(' + prop + ': ' + v + ')');

  function canonicalTracks(text) {
    let s = String(text).replace(/\/\*[\s\S]*?\*\//g, ' ');

    // subgrid keeps its empty line names: they count lines.
    const subgrid = /^\s*subgrid(?![\w-])/i.test(s);
    s = s.replace(
      /\[\s*([^\]]*?)\s*\]/g,
      (m, names) => (names.trim() ? '[' + names.trim().split(/\s+/).join(' ') + ']' : subgrid ? '[]' : '')
    );

    s = s.replace(/\s*,\s*/g, ', ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
    s = s.replace(/\s+/g, ' ').trim();

    return s
      .replace(
        /\[[^\]]*\]|[a-z-]+(?=\()|\b(auto|min-content|max-content|none|auto-fill|auto-fit|subgrid|masonry|fit-content|minmax|repeat)\b/gi,
        m => (m[0] === '[' ? m : m.toLowerCase())
      )
      .replace(/\( /g, '(')
      .replace(/ \)/g, ')');
  }

  function gridAutoFlowValue(v) {
    const words = splitValues(v.toLowerCase());
    let dir = null;
    let dense = false;

    for (const w of words) {
      if ((w === 'row' || w === 'column') && dir === null) dir = w;
      else if (w === 'dense' && !dense) dense = true;
      else return null;
    }

    if (!words.length) return null;
    if (dense) return dir === 'column' ? 'column dense' : 'dense';
    return dir;
  }

  function gridTemplateValues(value) {
    const v = value.trim();
    if (v.toLowerCase() === 'none') return ['none', 'none', 'none'];

    const tokens = gridTokens(v);
    if (!tokens) return null;

    if (!tokens.some(t => t.type === 'string')) {
      const parts = splitTop(v, '/');
      if (parts.length !== 3) return null;

      const rows = parts[0].trim();
      const cols = parts[2].trim();
      if (!rows || !cols || !tracksValid('grid-template-rows', rows) || !tracksValid('grid-template-columns', cols)) return null;

      return [canonicalTracks(rows), canonicalTracks(cols), 'none'];
    }

    const rows = [];
    const areas = [];
    let i = 0;
    let pendingNames = null;

    while (i < tokens.length && tokens[i].type !== 'slash') {
      let before = null;
      if (tokens[i].type === 'names') {
        before = tokens[i].names;
        i++;
      }

      if (pendingNames && before) before = pendingNames.concat(before);
      else if (pendingNames) before = pendingNames;
      pendingNames = null;

      if (i >= tokens.length || tokens[i].type !== 'string') return null;
      areas.push(tokens[i].value);
      i++;

      let size = 'auto';
      if (i < tokens.length && tokens[i].type === 'size') {
        size = tokens[i].text;
        if (/^(repeat\(|none$)/i.test(size) || !tracksValid('grid-template-rows', size)) return null;
        i++;
      }

      let after = null;
      if (i < tokens.length && tokens[i].type === 'names') {
        after = tokens[i].names;
        i++;
      }

      rows.push((before ? namesText(before) + ' ' : '') + size);
      if (after) pendingNames = after;
    }

    let rowText = canonicalTracks(rows.join(' ') + (pendingNames ? ' ' + namesText(pendingNames) : ''));
    let cols = 'none';

    if (i < tokens.length) {
      const rest = v.slice(v.lastIndexOf('/') + 1).trim();
      if (!rest || /^none$/i.test(rest) || /\b(auto-fill|auto-fit)\b/i.test(rest) ||
        !tracksValid('grid-template-columns', rest)) return null;

      cols = canonicalTracks(rest);
    }

    const areasText = areas.map(areaString).join(' ');
    if (!lh.supports('(grid-template-areas: ' + areasText + ')')) return null;

    return [rowText, cols, areasText];
  }

  function gridValues(value) {
    const v = value.trim();
    const parts = splitTop(v, '/');
    const flowSide = p => /(^|\s)auto-flow(\s|$)/i.test(p);

    if (parts.length === 3 && (flowSide(parts[0]) || flowSide(parts[2]))) {
      const left = parts[0].trim();
      const right = parts[2].trim();
      if (flowSide(left) && flowSide(right)) return null;

      const side = flowSide(left) ? left : right;
      const words = splitValues(side);

      let dense = false;
      let flow = false;
      const rest = [];

      for (const w of words) {
        const l = w.toLowerCase();
        if (l === 'auto-flow' && !flow && !rest.length) flow = true;
        else if (l === 'dense' && !dense && !rest.length) dense = true;
        else rest.push(w);
      }

      if (!flow) return null;
      const sizes = rest.join(' ') || 'auto';

      if (flowSide(left)) {
        if (!tracksValid('grid-auto-rows', sizes) || !tracksValid('grid-template-columns', right)) return null;
        return ['none', right, 'none', dense ? 'dense' : 'row', sizes, 'auto'];
      }

      if (!tracksValid('grid-auto-columns', sizes) || !tracksValid('grid-template-rows', left)) return null;
      return [left, 'none', 'none', dense ? 'column dense' : 'column', 'auto', sizes];
    }

    const t = gridTemplateValues(v);
    return t ? [...t, 'row', 'auto', 'auto'] : null;
  }

  function gridTemplateText(rows, cols, areas) {
    if (areas !== 'none' && rows === 'none') return null;

    if (areas === 'none') {
      if (rows === 'none' && cols === 'none') return 'none';
      return rows + ' / ' + cols;
    }

    const tokens = gridTokens(rows);
    const strings = gridTokens(areas);
    if (!tokens || !strings || strings.some(s => s.type !== 'string')) return null;

    const out = [];
    let s = 0;

    for (const t of tokens) {
      if (t.type === 'names') {
        out.push(namesText(t.names));
        continue;
      }

      if (t.type !== 'size' || /^repeat\(/i.test(t.text) || s >= strings.length) return null;
      out.push(strings[s++].text);
      if (t.text.toLowerCase() !== 'auto') out.push(t.text);
    }

    if (s !== strings.length) return null;
    return out.join(' ') + (cols !== 'none' ? ' / ' + cols : '');
  }

  function gridShorthandText(name, vals) {
    if (vals.some(v => cssWide.test(v))) return vals.every(v => v === vals[0]) ? vals[0] : null;
    if (name === 'grid-row' || name === 'grid-column') return vals[1] === gridOmitted(vals[0]) ? vals[0] : vals[0] + ' / ' + vals[1];

    if (name === 'grid-area') {
      const [rs, cs, re, ce] = vals;
      const out = [rs, cs, re, ce];

      if (ce === gridOmitted(cs)) {
        out.pop();
        if (re === gridOmitted(rs)) {
          out.pop();
          if (cs === gridOmitted(rs)) out.pop();
        }
      }

      return out.join(' / ');
    }

    if (name === 'grid-template') return gridTemplateText(vals[0], vals[1], vals[2]);

    const [rows, cols, areas, flow, autoRows, autoCols] = vals;
    if (flow === 'row' && autoRows === 'auto' && autoCols === 'auto') return gridTemplateText(rows, cols, areas);
    if (areas !== 'none') return null;

    const dense = /dense/.test(flow);
    if (/^column/.test(flow) && cols === 'none' && autoRows === 'auto') {
      return rows + ' / auto-flow' + (dense ? ' dense' : '') + (autoCols !== 'auto' ? ' ' + autoCols : '');
    }
    if (/^(row|dense)/.test(flow) && rows === 'none' && autoCols === 'auto') {
      return 'auto-flow' + (dense ? ' dense' : '') + (autoRows !== 'auto' ? ' ' + autoRows : '') + ' / ' + cols;
    }

    return null;
  }

  // undefined: not a shorthand; null: invalid value
  function expandShorthand(name, value) {
    const names = shorthandLonghands[name];
    if (!names) return undefined;

    // var() is substituted later, so the shorthand stays whole
    if (/var\(/i.test(value)) return undefined;

    let vals;
    if (gridShorthands.has(name)) {
      if (cssWide.test(value)) vals = names.map(() => value.toLowerCase());
      else if (name === 'grid-row' || name === 'grid-column') vals = gridLines(value, 2);
      else if (name === 'grid-area') vals = gridLines(value, 4);
      else if (name === 'grid-template') vals = gridTemplateValues(value);
      else vals = gridValues(value);
    } else if (name === 'flex' || name === 'flex-flow') {
      if (cssWide.test(value) && value.toLowerCase() !== 'initial' || name === 'flex-flow' && cssWide.test(value)) {
        vals = names.map(() => value.toLowerCase());
      } else vals = name === 'flex' ? flexValues(value) : flexFlowValues(value);
    } else if (cssWide.test(value)) vals = names.map(() => value.toLowerCase());
    else if (name === 'border' || borderSides.test(name)) vals = borderValues(value);
    else if (name === 'gap' || name === 'overflow') {
      const t = splitValues(value);
      vals = t.length === 1 ? [t[0], t[0]] : t.length === 2 ? t : null;
    } else if (name === 'border-radius') {
      // a corner is "horizontal vertical" when the two differ
      const p = splitTop(String(value), '/');
      const h = boxValues(p[0]);
      const v = p.length === 3 ? boxValues(p[2]) : h;
      vals = (p.length !== 1 && p.length !== 3) || !h || !v ? null : h.map((x, i) => (x === v[i] ? x : x + ' ' + v[i]));
    } else vals = boxValues(value);

    return vals ? names.map((n, i) => [n, vals[i]]) : null;
  }

  const borderInitial = ['medium', 'none', 'currentcolor'];

  function compressValue(name, vals) {
    if (gridShorthands.has(name)) return gridShorthandText(name, vals);
    if (vals.length > 1 && cssWide.test(vals[0])) return vals.every(v => v === vals[0]) ? vals[0] : null;

    if (name === 'border' || borderSides.test(name)) {
      // the parts that aren't initial; with none left Chrome writes the longhands
      const side = vals.slice(0, 3);
      if (name === 'border') {
        for (let i = 3; i < 12; i++)
          if (vals[i] !== side[i % 3]) return null;
        if (vals[12] !== 'none') return null;
      }

      const parts = side.filter((x, i) => x !== borderInitial[i]);
      return parts.length ? parts.join(' ') : null;
    }

    if (name === 'border-radius') {
      const pairs = vals.map(v => splitValues(v));
      const h = boxText(pairs.map(p => p[0]));
      const v = boxText(pairs.map(p => p[1] || p[0]));
      return h === v ? h : h + ' / ' + v;
    }

    if (name === 'gap' || name === 'overflow') return vals[0] === vals[1] ? vals[0] : vals[0] + ' ' + vals[1];
    if ((name === 'flex' || name === 'flex-flow') && vals.some(v => cssWide.test(v))) {
      return vals.every(v => v === vals[0]) ? vals[0] : null;
    }
    if (name === 'flex') return vals.join(' ');
    if (name === 'flex-flow') return vals[1] === 'nowrap' ? vals[0] : vals[0] === 'row' ? vals[1] : vals.join(' ');

    return boxText(vals);
  }

  // [top, right, bottom, left] as the fewest values that give the same
  function boxText([t, r, b, l]) {
    if (t === r && t === b && t === l) return t;
    if (t === b && r === l) return t + ' ' + r;
    if (r === l) return t + ' ' + r + ' ' + b;
    return t + ' ' + r + ' ' + b + ' ' + l;
  }

  // [part, separator, part, ...]; + and - split only between spaces
  function splitTop(text, separators) {
    const parts = [];
    let depth = 0;
    let start = 0;

    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (!depth && separators.includes(c) && (c === ',' || c === '*' || c === '/' || (text[i - 1] === ' ' && text[i + 1] === ' '))) {
        parts.push(text.slice(start, i).trim(), c);
        start = i + 1;
      }
    }

    parts.push(text.slice(start).trim());
    return parts;
  }

  const absoluteUnits = { in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 4 / 3, pc: 16 };

  function calcSizeSum(text, em) {
    const parts = splitTop(text, '+-');
    const units = new Map();
    let size = 0;
    let opaque = false;
    const add = (unit, v) => units.set(unit, (units.get(unit) || 0) + v);

    for (let i = 0; i < parts.length; i += 2) {
      const sign = parts[i - 1] === '-' ? -1 : 1;
      const factors = splitTop(parts[i], '*/');

      let k = sign;
      let unit = null;
      let isSize = false;

      for (let j = 0; j < factors.length; j += 2) {
        let f = factors[j];
        const divide = factors[j - 1] === '/';

        if (em && /^(min|max)\(/i.test(f)) {
          const args = splitTop(f.slice(4, -1), ',').filter((x, n) => n % 2 === 0).map(a => calcSizeSum(a, em));
          if (args.every(a => /^-?[\d.]+px$/.test(a))) f = Math[f.slice(0, 3).toLowerCase()](...args.map(parseFloat)) + 'px';
        }

        const m = /^(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([a-z%]*)$/i.exec(f);
        if (f.toLowerCase() === 'size' && !isSize && !divide) isSize = true;
        else if (m && !m[2]) k = divide ? k / +m[1] : k * +m[1];
        else if (m && !unit && !divide) {
          unit = m[2].toLowerCase();
          k *= +m[1];
        } else return text;
      }

      if (unit && isSize) return text;

      if (em && unit === 'em') {
        unit = 'px';
        k *= em;
      }

      if (absoluteUnits[unit]) {
        k *= absoluteUnits[unit];
        unit = 'px';
      }

      if (isSize) size += k;
      else if (unit) add(unit, k);
      else opaque = true;
    }

    if (opaque) return text;
    const out = [];
    if (units.has('%')) {
      out.push(units.get('%') + '%');
      units.delete('%');
    }

    for (const u of [...units.keys()].sort())
      out.push(units.get(u) + u);

    if (size !== 0) {
      const term = size === 1 ? 'size' : size + ' * size';
      out.push(size !== 1 && (out.length || (em && !Number.isInteger(size))) ? `(${term})` : term);
    }

    return out.length ? out.join(' + ').replace(/\+ -/g, '- ') : '0px';
  }

  function canonicalCalcSize(value, em) {
    if (!/^calc-size\(.*\)$/is.test(value)) return value;
    const args = splitTop(value.slice(10, -1), ',');
    if (args.length !== 3) return value;

    const basis = /^calc-size\(/i.test(args[0]) ? canonicalCalcSize(args[0], em)
      : /^[a-z-]+$/i.test(args[0]) ? args[0].toLowerCase()
        : calcSizeSum(args[0], em);
    return `calc-size(${basis}, ${calcSizeSum(args[2], em)})`;
  }

  const boxProps = /^(width|height|(min|max)-(width|height)|top|right|bottom|left|(margin|padding)-(top|right|bottom|left)|interpolate-size)$/;

  function invalidBoxValue(name, value) {
    if (!boxProps.test(name) || name !== 'interpolate-size' && /^-?(\d+\.?\d*|\.\d+)(px|%|em|rem)$/.test(value)) return false;
    if (value.includes('(') && !/\bsize\b/.test(value)) return false;
    return !lh.supports('(' + name + ': ' + value + ')');
  }

  function positionVisibilityValue(value) {
    const words = value.trim().toLowerCase().split(/\s+/).map(w => w.replace(/^anchors-/, 'anchor-'));

    if (/^(initial|inherit|unset|revert|revert-layer|always)$/.test(words[0])) return words[0];
    return ['anchor-valid', 'anchor-visible', 'no-overflow'].filter(w => words.includes(w)).join(' ');
  }

  function shorthandValue(map, name) {
    const names = shorthandLonghands[name];
    if (!names || !names.every(n => map.has(n))) return '';
    return compressValue(name, names.map(n => map.get(n).value)) || '';
  }

  const checkedProps = /^(flex-(basis|direction|wrap)|justify-(content|items|self)|align-(content|items|self))$/;
  const gridTrackProps = /^grid-(template-(rows|columns)|auto-(rows|columns))$/;
  const knownProps = new Map();

  function engineProperty(name) {
    let known = knownProps.get(name);
    if (known === undefined) knownProps.set(name, known = lh.supports('(' + name + ': inherit)'));
    return known;
  }

  const uncheckedFunctions = /(progress|calc|min|max|clamp|round|mod|rem|sin|cos|tan|asin|acos|atan2?|pow|sqrt|hypot|log|exp|abs|sign|color-mix|lab|lch|oklab|oklch|color|light-dark|contrast-color|hwb|device-cmyk|color-layers)\(|\bfrom\s/i;
  const supportedValues = new Map();

  function supportedValue(name, value) {
    const key = name + ':' + value;
    let ok = supportedValues.get(key);
    if (ok === undefined) {
      if (supportedValues.size > 2000) supportedValues.clear();
      supportedValues.set(key, ok = lh.supports('(' + key + ')'));
    }

    return ok;
  }

  // the engine's parsers don't take every valid value of these yet
  const uncheckedProps = /^(font|font-family|background|background-image|mask|mask-image|-webkit-mask|-webkit-mask-image|transform|filter|backdrop-filter|content|src|clip-path|grid-template-areas|grid-template|grid|will-change|transition|animation|animation-duration|offset|offset-path|shape-outside|list-style|list-style-image|cursor|border-image|border-image-source|quotes|counter-reset|counter-increment|counter-set)$/;

  function checkedValue(name, value) {
    if (/var\(/i.test(value)) return value;
    if (cssWide.test(value)) return value.toLowerCase();

    if (gridTrackProps.test(name)) {
      const v = canonicalTracks(value);

      if (/^grid-auto/.test(name) && /(^|\s)(none|\[)/i.test(v)) return null;

      if (/^subgrid\b/.test(v)) {
        return /^(grid-template-(rows|columns))$/.test(name) &&
          /^subgrid(\s+(\[[^\]]*\]|repeat\((\d+|auto-fill), ?(\[[^\]]*\] ?)+\)))*$/.test(v) ? v : null;
      }

      if (/\]\s*\[/.test(v) || !v.replace(/\[[^\]]*\]/g, '').trim()) return null;
      if (!v || /(^|\s)none(\s|$)/.test(v) && v !== 'none') return null;

      if (lh.supports('(' + name + ': ' + v + ')')) return v;
      if (/repeat\(auto-(fill|fit),/.test(v) &&
        lh.supports(
          '(' + name + ': ' + v.replace(/\b(?:auto|min-content|max-content)\b(?!-)|fit-content\([^)]*\)/g, '1px') + ')'
        )) return v;

      return null;
    }

    if (name === 'grid-auto-flow') return gridAutoFlowValue(value);

    // a time has a unit, and so has the angle of rotate: Chrome takes neither as a bare number
    if (/^(transition|animation)-(duration|delay)$/.test(name) && splitWritten(value, ',').some(t => cssNumber.test(t))) return null;
    if (name === 'rotate' && cssNumber.test(value)) return null;

    if (/^grid-(row|column)-(start|end)$/.test(name)) return gridLine(value);
    if (name === 'flex-grow' || name === 'flex-shrink') return numberValue(value, 0);
    if (name === 'order') return /^[+-]?\d+$/.test(value) ? String(Number(value)) : /^calc\(/i.test(value) ? value : null;
    if (checkedProps.test(name)) return lh.supports('(' + name + ': ' + value + ')') ? value : null;
    if (/^place-(self|items|content)$/.test(name)) return placeValue(name, value);

    // the engine doesn't parse these
    const inherits = value.match(/\binherit\([^)]*\)/gi);
    if (inherits) return inherits.every(m => /^inherit\(\s*--[\w-]+\s*(,[^]*)?\)$/i.test(m)) ? value : null;
    if (/\bsibling-(index|count)\(/i.test(value)) return /\bsibling-(index|count)\(\s*[^\s)]/i.test(value) ? null : value;

    const oblique = name === 'font-style' && /^oblique\s+([+-]?[\d.]+)(grad|rad|turn)$/i.exec(value);
    if (oblique) {
      const deg = parseFloat(oblique[1]) * { grad: 0.9, rad: 180 / Math.PI, turn: 360 }[oblique[2].toLowerCase()];
      return lh.supports('(font-style: oblique ' + deg + 'deg)') ? value : null;
    }

    if (!name.startsWith('--') && !uncheckedProps.test(name) && !uncheckedFunctions.test(value) && engineProperty(name) &&
      !supportedValue(name, value)) return null;

    return value;
  }

  function placeValue(name, value) {
    const words = splitValues(value);
    const align = name.replace('place', 'align');
    const justify = name.replace('place', 'justify');
    const ok = (n, v) => checkedValue(n, v.replace(/\bflow-(start|end)\b/gi, '$1')) !== null;

    for (let i = 1; i <= words.length; i++) {
      const a = words.slice(0, i).join(' ');
      const j = words.slice(i).join(' ');
      if (ok(align, a) && (!j || ok(justify, j))) return value;
    }

    return null;
  }

  // [[name, value], ...] for one declaration, or null if invalid. Validation and shorthand expansion depend only
  // on the text, so they're cached.
  const longhandCache = { setter: new Map(), decl: new Map(), size: 0 };

  // background, font, transition and animation are kept as written, not as their longhands. A script that writes
  // style.background = 'red' and reads style.backgroundColor gets the longhand from the text of the shorthand here.
  function splitWritten(text, separator) {
    const out = [];
    let depth = 0;
    let quote = '';
    let cur = '';

    for (const ch of text) {
      if (quote) {
        cur += ch;
        if (ch === quote) quote = '';
        continue;
      }

      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
        continue;
      }

      if (ch === '(') depth++;
      else if (ch === ')') depth--;

      const cut = depth === 0 && (separator === ' ' ? ch === ' ' || ch === '\t' || ch === '\n' : ch === separator);
      if (cut) {
        if (cur.trim() || separator !== ' ') out.push(cur.trim());
        cur = '';
      } else cur += ch;
    }

    if (cur.trim() || separator !== ' ') out.push(cur.trim());
    return out;
  }

  const timeToken = /^[-+]?(?:\d+\.?\d*|\.\d+)m?s$/i;
  const easingToken = /^(?:ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end|(?:cubic-bezier|steps|linear)\(.*\))$/i;
  const fontLonghands = new Set(['font-style', 'font-variant', 'font-weight', 'font-stretch', 'font-size', 'line-height', 'font-family']);
  const shorthandPartCache = new Map();

  function shorthandParts(owner, value) {
    const key = owner + ':' + value;
    let parts = shorthandPartCache.get(key);
    if (parts !== undefined) return parts;

    if (shorthandPartCache.size > 500) shorthandPartCache.clear();
    parts = null;

    // a shorthand with var() has no longhands until the variable is known
    if (/\bvar\(/i.test(value)) {
      shorthandPartCache.set(key, parts);
      return parts;
    }

    if (owner === 'background') {
      const lists = { image: [], repeat: [], attachment: [], position: [], size: [], origin: [], clip: [] };
      let color = 'initial';
      let ok = true;

      for (const layer of splitWritten(value, ',')) {
        const got = { image: 'initial', repeat: [], attachment: 'initial', position: [], size: [], boxes: [] };
        let sizing = false;

        for (const t of splitWritten(layer.replace(/\s*\/\s*/g, ' / '), ' ')) {
          const low = t.toLowerCase();
          const measure = /^(?:left|right|top|bottom|center|auto|cover|contain)$/.test(low) ||
            /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[a-z%]*)$/i.test(t) ||
            /^(?:calc|min|max|clamp)\(/i.test(t);

          if (t === '/') {
            sizing = true;
            continue;
          }
          if (sizing && measure && got.size.length < 2) {
            got.size.push(t);
            continue;
          }

          sizing = false;

          if (low === 'none' || /^(?:url|image-set|-webkit-image-set|cross-fade|element|image|[a-z-]*gradient)\(/i.test(t)) {
            got.image = t.replace(/^url\(\s*([^"')][^)]*?)\s*\)$/i, 'url("$1")');
          } else if (/^(?:repeat-x|repeat-y|repeat|space|round|no-repeat)$/.test(low)) got.repeat.push(low);
          else if (/^(?:scroll|fixed|local)$/.test(low)) got.attachment = low;
          else if (/^(?:border-box|padding-box|content-box|text)$/.test(low)) got.boxes.push(low);
          else if (measure) got.position.push(t);
          else if (lh.supports('(color: ' + t + ')')) color = /^[a-z]+$/i.test(t) ? low : t;
          else ok = false;
        }

        lists.image.push(got.image);
        lists.repeat.push(got.repeat.join(' ') || 'initial');
        lists.attachment.push(got.attachment);
        lists.position.push(got.position.join(' ') || 'initial');
        lists.size.push(got.size.join(' ') || 'initial');
        lists.origin.push(got.boxes[0] || 'initial');
        lists.clip.push(got.boxes[1] || got.boxes[0] || 'initial');
      }

      if (ok) {
        parts = { 'background-color': color };
        for (const k in lists)
          parts['background-' + k] = lists[k].join(', ');
      }
    } else if (owner === 'font') {
      const tokens = splitWritten(value, ' ');
      const got = {
        'font-style': 'normal', 'font-variant': 'normal', 'font-weight': 'normal', 'font-stretch': 'normal', 'line-height': 'normal'
      };
      let i = 0;
      for (; i < tokens.length; i++) {
        const t = tokens[i];
        const low = t.toLowerCase();
        const size = t.split('/')[0];

        if (low === 'normal') continue;

        if (low === 'italic' || low === 'oblique') got['font-style'] = low;
        else if (low === 'small-caps') got['font-variant'] = low;
        else if (/^(?:bold|bolder|lighter|\d{1,4})$/.test(low)) got['font-weight'] = low;
        else if (/^(?:ultra-|extra-|semi-)?(?:condensed|expanded)$/.test(low)) got['font-stretch'] = low;
        else if (size && lh.supports('(font-size: ' + size + ')')) {
          got['font-size'] = size;

          // the slash stands with the size, with the line height, or between them on its own
          let next = i + 1;
          let line = t.slice(size.length);
          if (line === '' && tokens[next] && tokens[next][0] === '/') line = tokens[next++];
          if (line === '/') line += tokens[next++] || '';
          if (line.length > 1) got['line-height'] = line.slice(1);

          const family = tokens.slice(next).join(' ');
          if (family) {
            got['font-family'] = family;
            parts = got;
          }
          break;
        } else break;
      }
    } else {
      const lists = owner === 'transition'
        ? { property: [], duration: [], 'timing-function': [], delay: [], behavior: [] }
        : {
          name: [], duration: [], 'timing-function': [], delay: [],
          'iteration-count': [], direction: [], 'fill-mode': [], 'play-state': []
        };

      for (const item of splitWritten(value, ',')) {
        const got = owner === 'transition'
          ? { property: 'all', duration: '0s', 'timing-function': 'ease', delay: '0s', behavior: 'normal' }
          : {
            name: 'none', duration: '0s', 'timing-function': 'ease', delay: '0s',
            'iteration-count': '1', direction: 'normal', 'fill-mode': 'none', 'play-state': 'running'
          };
        const seen = new Set();

        const put = (k, v) => {
          if (seen.has(k)) return false;
          seen.add(k);
          got[k] = v;
          return true;
        };

        for (const t of splitWritten(item, ' ')) {
          const low = t.toLowerCase();
          if (timeToken.test(t)) {
            if (!put('duration', low)) put('delay', low);
          } else if (easingToken.test(t)) put('timing-function', low);
          else if (owner === 'transition') {
            if (low === 'allow-discrete') put('behavior', low);
            else put('property', t);
          } else if (/^(?:infinite|\d+\.?\d*|\.\d+)$/.test(low) && put('iteration-count', low)) continue;
          else if (/^(?:normal|reverse|alternate|alternate-reverse)$/.test(low) && put('direction', low)) continue;
          else if (/^(?:none|forwards|backwards|both)$/.test(low) && put('fill-mode', low)) continue;
          else if (/^(?:running|paused)$/.test(low) && put('play-state', low)) continue;
          else put('name', t);
        }

        for (const k in lists)
          lists[k].push(got[k]);
      }

      parts = {};
      for (const k in lists)
        parts[owner + '-' + k] = lists[k].join(', ');
    }

    shorthandPartCache.set(key, parts);
    return parts;
  }

  function partOfShorthand(map, name) {
    const owner = name.startsWith('background-') ? 'background'
      : name.startsWith('transition-') ? 'transition'
        : name.startsWith('animation-') ? 'animation'
          : fontLonghands.has(name) ? 'font' : null;
    if (owner === null) return '';

    const d = map.get(owner);
    if (d === undefined) return '';

    const parts = shorthandParts(owner, d.value);
    return parts !== null && parts[name] !== undefined ? parts[name] : '';
  }

  // A map writes a transform and a z-index per marker per frame, each value new, and checking each took most of the
  // write. For these properties whether a value is valid, and how Chrome writes it back, depend only on its text with
  // the numbers taken out (sign and decimal point kept), as long as each number is already written as Chrome writes
  // it: a template the full check gave back unchanged gives back any value of its shape unchanged.
  const templateProps = new Set([
    'transform', 'translate', 'z-index', 'left', 'top', 'right', 'bottom', 'width', 'height',
    'margin-left', 'margin-top', 'margin-right', 'margin-bottom', 'transform-origin'
  ]);
  const templateResults = new Map();
  const plainNumberText = /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;

  // as numText writes it (21-css-values.js): no exponent, at most 6 significant digits, no 7th decimal cut
  function plainNumber(t) {
    if (!plainNumberText.test(t)) return false;

    const n = +t;
    const a = Math.abs(n);

    if (n === 0) return t === '0';
    return a < 1e6 && (Number.isInteger(n) || (a >= 0.1 && t.replace(/^-?0*|\./g, '').length <= 6));
  }

  // each number (/-?[\d.]+/) as # or #.#; null when one isn't written as numText writes it. A scan, not a replace()
  // with a callback: animations write a new value every frame, and this ran on each.
  function valueTemplate(value) {
    let out = '';
    let last = 0;
    const n = value.length;

    for (let i = 0; i < n;) {
      const c = value.charCodeAt(i);
      let j = i;

      if (c === 45) {
        const d = value.charCodeAt(i + 1);
        if (!((d >= 48 && d <= 57) || d === 46)) {
          i++;
          continue;
        }
        j = i + 1;
      } else if (!((c >= 48 && c <= 57) || c === 46)) {
        i++;
        continue;
      }

      let k = j;
      let dot = false;
      for (; k < n; k++) {
        const d = value.charCodeAt(k);
        if (d === 46) dot = true;
        else if (d < 48 || d > 57) break;
      }

      if (!plainNumber(value.slice(i, k))) return null;
      out += value.slice(last, i) + (j > i ? '-' : '') + (dot ? '#.#' : '#');
      last = i = k;
    }

    return last === 0 ? value : out + value.slice(last);
  }

  // The longhands are kept with their keywords in lower case (keywordCase), which was two regular expressions per write.
  function longhandsOf(name, value, fromSetter) {
    // a value seen before (a page toggling between a few) is one look-up, before the template is made. A map per name,
    // not one keyed by name + value: the joined key was a new string to flatten and hash at every write.
    const names = fromSetter ? longhandCache.setter : longhandCache.decl;
    let byName = names.get(name);
    if (byName === undefined) names.set(name, byName = new Map());

    let parts = byName.get(value);
    if (parts !== undefined) return parts;

    let tkey;
    if (fromSetter && templateProps.has(name)) {
      const tpl = valueTemplate(value);
      if (tpl !== null) {
        tkey = name + ':' + tpl;
        // kept for the next write of the same value too (a page toggling between a few)
        if (templateResults.get(tkey) === true) {
          if (++longhandCache.size > 4000) {
            longhandCache.setter.clear();
            longhandCache.decl.clear();
            longhandCache.size = 0;
            names.set(name, byName = new Map());
          }
          byName.set(value, parts = [[name, keywordCase(name, value)]]);
          return parts;
        }
      }
    }

    {
      if (++longhandCache.size > 4000) {
        longhandCache.setter.clear();
        longhandCache.decl.clear();
        longhandCache.size = 0;
        names.set(name, byName = new Map());
      }

      parts = fromSetter && invalidBoxValue(name, value) ? null : computeLonghands(name, fromSetter ? canonicalCalcSize(value) : value);
    }

    if (tkey !== undefined && !templateResults.has(tkey)) {
      if (templateResults.size > 2000) templateResults.clear();
      templateResults.set(tkey, parts !== null && parts.length === 1 && parts[0][0] === name && parts[0][1] === value);
    }

    if (parts) parts = parts.map((p) => (p.length > 2 ? p : [p[0], keywordCase(p[0], p[1])]));
    byName.set(value, parts);
    return parts;
  }

  function computeLonghands(name, value) {
    if (value.includes('calc-size(') && !lh.supports('(' + name + ': ' + value + ')')) return null;

    value = checkedValue(name, value);
    if (value === null) return null;

    if (name === 'position-visibility') {
      if (!lh.supports('(' + name + ': ' + value + ')')) return null;
      value = positionVisibilityValue(value);
    }

    const parts = expandShorthand(name, value);
    // values as Chrome writes them back: 0 -> 0px, #FFF -> rgb(255, 255, 255), ... (21-css-values.js)
    if (parts === undefined) return [writtenPart(name, value)];
    return parts && parts.map(([n, v]) => writtenPart(n, v));
  }

  // The third item, the declaration's text, is made here only when it differs from the value read back: a large number is
  // rounded for the script and whole for the engine. exactWritten: there was one in this document.
  let exactWritten = false;

  function writtenPart(name, value) {
    const shown = lh.cssValueText(name, value);
    const exact = lh.cssExactText(name, value);
    if (exact === undefined) return [name, shown];

    exactWritten = true;
    return [name, shown, declText(name, exact, false)];
  }

  // A keyword is kept in lower case, however it was written: style.color = 'RED' reads back as "red". Only for the
  // properties whose single word is always a keyword: a font, an animation or a grid line has names of the page.
  const keywordProps = new Set((
    'display position float clear visibility overflow overflow-x overflow-y text-align text-transform white-space font-style font-weight '
    + 'font-variant box-sizing pointer-events flex-direction flex-wrap justify-content align-items align-self align-content vertical-align background-repeat '
    + 'background-attachment object-fit resize user-select direction table-layout border-collapse word-break overflow-wrap text-decoration-line text-decoration-style '
    + 'list-style-position border-top-style border-right-style border-bottom-style border-left-style outline-style color fill stroke width height'
  ).split(' '));

  function keywordCase(name, value) {
    if (typeof value !== 'string' || !/[A-Z]/.test(value) || !/^[A-Za-z-]+$/.test(value)) return value;
    return keywordProps.has(name) || name.endsWith('-color') ? value.toLowerCase() : value;
  }

  // each part keeps its declaration's text ([2], made on first use) with the cached parts, so a write that leaves one
  // declaration in the attribute joins no strings
  function setLonghands(map, name, value, important, fromSetter) {
    const parts = longhandsOf(name, value, fromSetter);
    if (parts === null) return false;

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      let text;
      if (!important) {
        text = p[2];
        if (text === undefined) text = p[2] = declText(p[0], p[1], false);
      } else if (exactWritten && p[2] !== undefined) text = p[2].slice(0, -1) + ' !important;';
      map.set(p[0], { value: p[1], important, text });
    }

    return true;
  }

  // A declaration block as Chrome parses one: a property written twice is where it was last written, a later normal
  // value doesn't replace an !important one, and the !important ones come after the others. Nearly every block has
  // none of that, and is the map as written.
  function mapOf(decls) {
    const map = new Map();
    let plain = true;
    let sawImportant = false;

    for (let i = 0; i < decls.length && plain; i++) {
      const d = decls[i];
      if (sawImportant && !d.important) {
        plain = false;
        break;
      }
      if (d.important) sawImportant = true;

      const parts = longhandsOf(d.name, d.value);
      if (parts === null) continue;

      for (let j = 0; j < parts.length; j++)
        if (map.has(parts[j][0])) {
          plain = false;
          break;
        }

      if (!plain) break;
      setLonghands(map, d.name, d.value, d.important);
    }
    if (plain) return map;

    // each longhand as written, then from the last one back: the !important ones first, then the others
    const all = [];
    const one = new Map();

    for (const d of decls) {
      one.clear();
      if (setLonghands(one, d.name, d.value, d.important)) {
        for (const e of one)
          all.push(e);
      }
    }

    const seen = new Set();
    const important = [];
    const normal = [];

    for (let i = all.length - 1; i >= 0; i--)
      if (all[i][1].important && !seen.has(all[i][0])) {
        seen.add(all[i][0]);
        important.push(all[i]);
      }

    for (let i = all.length - 1; i >= 0; i--)
      if (!all[i][1].important && !seen.has(all[i][0])) {
        seen.add(all[i][0]);
        normal.push(all[i]);
      }

    map.clear();
    for (let i = normal.length - 1; i >= 0; i--)
      map.set(normal[i][0], normal[i][1]);
    for (let i = important.length - 1; i >= 0; i--)
      map.set(important[i][0], important[i][1]);

    return map;
  }

  function declText(name, value, important) {
    return name + ': ' + value + (important ? ' !important' : '') + ';';
  }

  const entryText = (k, d) => d.text !== undefined && d.value !== undefined ? d.text : declText(k, d.value, d.important);

  // the value in the text the engine gets
  function exactValue(name, d) {
    return d.text === undefined ? d.value : d.text.slice(name.length + 2, d.important ? -12 : -1);
  }

  // shorthandOrder indexes by longhand, ascending: a serialization looks only at the shorthands its longhands are in
  // (it went through all of them on every style write)
  let shorthandsByLonghand = null;

  function shorthandsIn(map) {
    if (shorthandsByLonghand === null) {
      shorthandsByLonghand = new Map();
      for (let i = 0; i < shorthandOrder.length; i++) {
        for (const n of shorthandLonghands[shorthandOrder[i]]) {
          let list = shorthandsByLonghand.get(n);
          if (list === undefined) shorthandsByLonghand.set(n, list = []);
          list.push(i);
        }
      }
    }

    let out = null;
    for (const k of map.keys()) {
      const list = shorthandsByLonghand.get(k);
      if (list === undefined) continue;
      if (out === null) out = [];

      for (let j = 0; j < list.length; j++)
        if (!out.includes(list[j])) out.push(list[j]);
    }

    if (out !== null && out.length > 1) out.sort((a, b) => a - b);
    return out;
  }

  // shown: the text a script reads, with every number rounded; otherwise the engine's
  function serializeDecls(map, shown) {
    const rounded = exactWritten && shown === true;
    if (map.size < 2) {
      for (const [k, d] of map)
        return rounded ? declText(k, d.value, d.important) : entryText(k, d);
      return '';
    }

    const owner = new Map();
    const candidates = shorthandsIn(map);

    for (let c = 0, cn = candidates === null ? 0 : candidates.length; c < cn; c++) {
      const sh = shorthandOrder[candidates[c]];
      const names = shorthandLonghands[sh];
      const first = map.get(names[0]);
      if (first === undefined || owner.has(names[0])) continue;

      const important = first.important;
      let whole = true;
      for (let j = 1; j < names.length && whole; j++) {
        const d = map.get(names[j]);
        whole = d !== undefined && d.important === important && !owner.has(names[j]);
      }

      if (!whole) continue;
      const value = compressValue(sh, names.map(exactWritten && !rounded ? n => exactValue(n, map.get(n)) : n => map.get(n).value));
      if (value === null) continue;

      const rec = { name: sh, value, important, first: null };
      for (const n of names)
        owner.set(n, rec);
    }

    let out = '';
    for (const [k, d] of map) {
      const rec = owner.size ? owner.get(k) : undefined;
      let text;
      if (!rec) text = rounded ? declText(k, d.value, d.important) : entryText(k, d);
      else if (rec.first === null) {
        rec.first = k;
        text = declText(rec.name, rec.value, rec.important);
      } else continue;

      out = out ? out + ' ' + text : text;
    }

    return out;
  }

  function parseDecls(s) {
    const decls = [];
    let depth = 0;
    let cur = '';
    let quote = null;

    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quote) {
        cur += c;
        if (c === quote) quote = null;
        else if (c === '\\') {
          cur += s[++i] || '';
        }
        continue;
      }

      if (c === '/' && s[i + 1] === '*') {
        const end = s.indexOf('*/', i + 2);
        i = end < 0 ? s.length : end + 1;
        continue;
      }

      if (c === '"' || c === "'") {
        quote = c;
        cur += c;
        continue;
      }

      if (c === '(') depth++;
      else if (c === ')') depth--;

      if (c === ';' && depth <= 0) {
        pushDecl(decls, cur);
        cur = '';
        continue;
      }

      cur += c;
    }

    pushDecl(decls, cur);
    return decls;
  }

  // a style object's Proxy (21-cssom.js) to the object: the methods called through it read their fields on the object, as
  // each field read through the Proxy is a trap call
  const styleTargets = new WeakMap();
  lh.styleTargets = styleTargets;

  // the engine's attribute generations (lh.styleGenerations): [0] style attributes, [1] any attribute; per document
  let styleGenerations = null;
  lh.docInit(() => { styleGenerations = lh.styleGenerations(); });

  class CSSStyleDeclaration {
    // set _rule here too, or every write would hit the styleFallback proxy
    constructor(el) {
      this._el = el;
      this._rule = null;
      this._text = undefined;
      this._raw = null;
      this._parsed = null;
      this._gen = NaN;
    }

    // cached with the attribute text: animations write every frame
    _map(text) {
      if (text !== undefined) return mapOf(parseDecls(text));
      if (this._rule) return this._parsed;

      // no style attribute anywhere changed since the last read: this one is still _raw (NaN before docInit)
      const gen = styleGenerations !== null ? styleGenerations[0] : NaN;
      if (this._gen === gen && this._parsed) return this._parsed;

      const raw = this._el ? lh.getAttr(this._el, 'style') : null;
      const s = raw || '';
      this._raw = raw;
      this._gen = gen;

      if (this._text === s && this._parsed) return this._parsed;

      this._text = s;
      return (this._parsed = mapOf(parseDecls(s)));
    }

    // fresh: _map() just read the attribute into _raw
    _write(map, changedProp, fresh) {
      if (this._rule) {
        this._parsed = map;
        this._rule._styleChanged();
        return;
      }
      if (!this._el) return;

      const text = serializeDecls(map);
      const raw = fresh ? this._raw : lh.getAttr(this._el, 'style');
      const old = raw || '';

      this._text = text;
      this._parsed = map;
      if (text === old) return;

      // visibility: collapse affects table layout
      const layout = !paintProps.has(changedProp) ||
        (changedProp === 'visibility' && (/visibility\s*:\s*collapse/i.test(old) || /visibility\s*:\s*collapse/i.test(text)));

      // transition and animation writes restyle at once: a value written after them in the same task transitions
      // from the value before (the restyle snapshots it only once the element has a transition). One call writes the
      // attribute and tells the document; it returns the style attribute generation of the write.
      const gen = lh.setStyleAttr(this._el, text, layout, !layout && layerProps.has(changedProp),
        !layout && (changedProp.startsWith('transition') || changedProp.startsWith('animation')));

      this._raw = text;
      if (styleGenerations !== null) this._gen = gen;
      if (mutationObservers !== 0) queueMutation('attributes', this._el, 'style', raw, null, null, null, null);
    }

    getPropertyValue(name) {
      return styleValue(styleTargets.get(this) || this, name);
    }

    getPropertyPriority(name) {
      name = propertyName(name);
      const d = (styleTargets.get(this) || this)._map().get(name);
      return d && d.important ? 'important' : '';
    }

    setProperty(name, value, priority) {
      styleSet(styleTargets.get(this) || this, name, value, priority);
    }

    removeProperty(name) {
      return styleRemove(styleTargets.get(this) || this, propertyName(name));
    }

    item(i) {
      return Array.from(this._map().keys())[i] || '';
    }

    get length() { return this._map().size; }
    get cssText() { return serializeDecls(this._map(), true); }

    set cssText(v) {
      if (this._el || this._rule) this._write(this._map(String(v)), 'cssText');
    }

    get parentRule() { return this._rule || null; }

    [Symbol.iterator]() {
      return Array.from(this._map().keys())[Symbol.iterator]();
    }
  }

  // getPropertyValue() and setProperty() of a style object (not its Proxy); the Proxy's named properties call these
  // (21-cssom.js), never a page's replacement of the methods
  function styleValue(self, name) {
    name = propertyName(name);
    const map = self._map();
    return map.has(name) ? map.get(name).value : shorthandValue(map, name) || partOfShorthand(map, name);
  }

  function styleSet(self, name, value, priority) {
    name = propertyName(name);
    if (!name) return;
    const text = value === null || value === undefined ? '' : String(value).trim();
    if (text === '') {
      styleRemove(self, name);
      return;
    }

    // the priority is the third argument, never part of the value
    if (text.includes('!') && /!\s*important$/i.test(text)) return;

    const map = self._map();

    // the only property, with that value already: nothing changes, as in Chrome
    if (map.size === 1 && priority !== 'important') {
      const now = map.get(name);
      if (now !== undefined && now.value === text && !now.important) return;
    }

    if (!setLonghands(map, name, text, priority === 'important', true)) return;
    self._write(map, name, true);
  }

  lh.styleValue = styleValue;
  lh.styleSet = styleSet;

  // removeProperty() of a style object (not its Proxy), name already a property name
  function styleRemove(self, name) {
    const map = self._map();
    const old = map.has(name) ? map.get(name).value : shorthandValue(map, name);

    let removed = map.delete(name);
    for (const n of shorthandLonghands[name] || [])
      removed = map.delete(n) || removed;

    if (!removed) return '';

    self._write(map, name, true);
    return old;
  }

  // Chrome's alias properties (read from Chrome 158): set, read and listed under the property they stand for
  const cssAliases = {
    "-webkit-align-content": "align-content", "-webkit-align-items": "align-items", "-webkit-align-self": "align-self",
    "-webkit-app-region": "app-region", "-webkit-appearance": "appearance",
    "-webkit-backface-visibility": "backface-visibility", "-webkit-background-origin": "background-origin",
    "-webkit-background-size": "background-size", "-webkit-border-after": "border-block-end",
    "-webkit-border-after-color": "border-block-end-color", "-webkit-border-after-style": "border-block-end-style",
    "-webkit-border-after-width": "border-block-end-width", "-webkit-border-before": "border-block-start",
    "-webkit-border-before-color": "border-block-start-color", "-webkit-border-before-style": "border-block-start-style",
    "-webkit-border-before-width": "border-block-start-width", "-webkit-border-end": "border-inline-end",
    "-webkit-border-end-color": "border-inline-end-color", "-webkit-border-end-style": "border-inline-end-style",
    "-webkit-border-end-width": "border-inline-end-width", "-webkit-border-start": "border-inline-start",
    "-webkit-border-start-color": "border-inline-start-color", "-webkit-border-start-style": "border-inline-start-style",
    "-webkit-border-start-width": "border-inline-start-width", "-webkit-border-radius": "border-radius",
    "-webkit-border-top-left-radius": "border-top-left-radius",
    "-webkit-border-top-right-radius": "border-top-right-radius",
    "-webkit-border-bottom-left-radius": "border-bottom-left-radius",
    "-webkit-border-bottom-right-radius": "border-bottom-right-radius", "-webkit-box-shadow": "box-shadow",
    "-webkit-box-sizing": "box-sizing", "-webkit-clip-path": "clip-path", "-webkit-column-count": "column-count",
    "-webkit-column-gap": "column-gap", "-webkit-column-rule": "column-rule",
    "-webkit-column-rule-color": "column-rule-color", "-webkit-column-rule-style": "column-rule-style",
    "-webkit-column-rule-width": "column-rule-width", "-webkit-column-span": "column-span",
    "-webkit-column-width": "column-width", "-webkit-columns": "columns", "-webkit-flex": "flex",
    "-webkit-flex-basis": "flex-basis", "-webkit-flex-direction": "flex-direction", "-webkit-flex-flow": "flex-flow",
    "-webkit-flex-grow": "flex-grow", "-webkit-flex-shrink": "flex-shrink", "-webkit-flex-wrap": "flex-wrap",
    "-webkit-font-feature-settings": "font-feature-settings", "-webkit-hyphenate-character": "hyphenate-character",
    "-webkit-justify-content": "justify-content", "-webkit-logical-height": "block-size",
    "-webkit-logical-width": "inline-size", "-webkit-margin-after": "margin-block-end",
    "-webkit-margin-before": "margin-block-start", "-webkit-margin-end": "margin-inline-end",
    "-webkit-margin-start": "margin-inline-start", "-webkit-max-logical-height": "max-block-size",
    "-webkit-max-logical-width": "max-inline-size", "-webkit-min-logical-height": "min-block-size",
    "-webkit-min-logical-width": "min-inline-size", "-webkit-opacity": "opacity", "-webkit-order": "order",
    "-webkit-padding-after": "padding-block-end", "-webkit-padding-before": "padding-block-start",
    "-webkit-padding-end": "padding-inline-end", "-webkit-padding-start": "padding-inline-start",
    "-webkit-perspective": "perspective", "-webkit-perspective-origin": "perspective-origin",
    "-webkit-text-emphasis": "text-emphasis", "-webkit-text-emphasis-color": "text-emphasis-color",
    "-webkit-text-emphasis-position": "text-emphasis-position", "-webkit-text-emphasis-style": "text-emphasis-style",
    "-webkit-text-size-adjust": "text-size-adjust", "-webkit-transform": "transform",
    "-webkit-transform-origin": "transform-origin", "-webkit-transform-style": "transform-style",
    "-webkit-user-select": "user-select", "-webkit-column-break-after": "break-after",
    "-webkit-column-break-before": "break-before", "-webkit-column-break-inside": "break-inside",
    "word-wrap": "overflow-wrap", "grid-gap": "gap", "grid-row-gap": "row-gap", "grid-column-gap": "column-gap",
    "-webkit-transition": "transition", "-webkit-transition-property": "transition-property",
    "-webkit-transition-duration": "transition-duration", "-webkit-transition-delay": "transition-delay",
    "-webkit-transition-timing-function": "transition-timing-function", "-webkit-animation": "animation",
    "-webkit-animation-name": "animation-name", "-webkit-animation-duration": "animation-duration",
    "-webkit-animation-delay": "animation-delay", "-webkit-animation-iteration-count": "animation-iteration-count",
    "-webkit-animation-direction": "animation-direction", "-webkit-animation-fill-mode": "animation-fill-mode",
    "-webkit-animation-play-state": "animation-play-state",
    "-webkit-animation-timing-function": "animation-timing-function", "-webkit-mask": "mask",
    "-webkit-mask-image": "mask-image", "-webkit-mask-size": "mask-size", "-webkit-mask-position": "mask-position",
    "-webkit-mask-repeat": "mask-repeat", "-webkit-mask-clip": "mask-clip", "-webkit-mask-origin": "mask-origin",
    "-webkit-mask-composite": "mask-composite", "-webkit-filter": "filter", "-webkit-background-clip": "background-clip",
    "-webkit-shape-outside": "shape-outside", "-webkit-print-color-adjust": "print-color-adjust"
  };

  // custom properties are case-sensitive
  function propertyName(name) {
    const n = String(name).trim();
    if (n.startsWith('--')) return n;

    const l = n.toLowerCase();
    return cssAliases[l] || l;
  }

  function pushDecl(decls, text) {
    const i = text.indexOf(':');
    if (i < 0) return;

    const name = propertyName(text.slice(0, i));
    let value = text.slice(i + 1).trim();
    if (!name) return;

    let important = false;
    const m = /\s*!\s*important\s*$/i.exec(value);
    if (m) {
      important = true;
      value = value.slice(0, m.index).trim();
    }

    // a name written twice stays twice: which one wins is mapOf's (an invalid later value doesn't replace a valid one)
    decls.push({ name, value, important });
  }

  const cssProps = [
    'alignContent', 'alignItems', 'alignSelf', 'animation', 'animationDelay', 'animationDirection', 'animationDuration',
    'animationFillMode', 'animationIterationCount', 'animationName', 'animationPlayState', 'animationTimingFunction',
    'accentColor', 'appearance', 'aspectRatio', 'imageRendering', 'writingMode', 'backdropFilter', 'backfaceVisibility',
    'background', 'backgroundAttachment', 'backgroundClip', 'backgroundColor', 'backgroundImage', 'backgroundOrigin',
    'backgroundPosition', 'backgroundPositionX', 'backgroundPositionY', 'backgroundRepeat', 'backgroundSize', 'border',
    'borderBottom', 'borderBottomColor', 'borderBottomLeftRadius', 'borderBottomRightRadius', 'borderBottomStyle',
    'borderBottomWidth', 'borderCollapse', 'borderColor', 'borderImage', 'borderLeft', 'borderLeftColor', 'borderLeftStyle',
    'borderLeftWidth', 'borderRadius', 'borderRight', 'borderRightColor', 'borderRightStyle', 'borderRightWidth', 'borderSpacing',
    'borderStyle', 'borderTop', 'borderTopColor', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderTopStyle',
    'borderTopWidth', 'borderWidth', 'bottom', 'boxShadow', 'boxSizing', 'captionSide', 'caretColor', 'clear', 'clip', 'clipPath',
    'color', 'columnCount', 'columnGap', 'columns', 'content', 'counterIncrement', 'counterReset', 'cursor', 'direction',
    'display', 'emptyCells', 'filter', 'flex', 'flexBasis', 'flexDirection', 'flexFlow', 'flexGrow', 'flexShrink', 'flexWrap',
    'float', 'cssFloat', 'font', 'fontFamily', 'fontFeatureSettings', 'fontSize', 'fontStretch', 'fontStyle', 'fontVariant',
    'fontWeight', 'gap', 'grid', 'gridArea', 'gridAutoColumns', 'gridAutoFlow', 'gridAutoRows', 'gridColumn', 'gridColumnEnd',
    'gridColumnGap', 'gridColumnStart', 'gridGap', 'gridRow', 'gridRowEnd', 'gridRowGap', 'gridRowStart', 'gridTemplate',
    'gridTemplateAreas', 'gridTemplateColumns', 'gridTemplateRows', 'height', 'inset', 'isolation', 'justifyContent',
    'justifyItems', 'justifySelf', 'left', 'letterSpacing', 'lineHeight', 'listStyle', 'listStyleImage', 'listStylePosition',
    'listStyleType', 'margin', 'marginBottom', 'marginLeft', 'marginRight', 'marginTop', 'mask', 'maskImage', 'maxHeight',
    'maxWidth', 'minHeight', 'minWidth', 'mixBlendMode', 'objectFit', 'objectPosition', 'opacity', 'order', 'outline',
    'outlineColor', 'outlineOffset', 'outlineStyle', 'outlineWidth', 'overflow', 'overflowX', 'overflowY', 'overflowWrap',
    'padding', 'paddingBottom', 'paddingLeft', 'paddingRight', 'paddingTop', 'perspective', 'pointerEvents', 'position', 'resize',
    'right', 'rowGap', 'scrollBehavior', 'tabSize', 'tableLayout', 'textAlign', 'textDecoration', 'textDecorationColor',
    'textDecorationLine', 'textDecorationStyle', 'textIndent', 'textOverflow', 'textShadow', 'textTransform', 'top',
    'touchAction', 'transform', 'transformOrigin', 'transformStyle', 'transition', 'transitionDelay', 'transitionDuration',
    'transitionProperty', 'transitionTimingFunction', 'userSelect', 'verticalAlign', 'visibility', 'whiteSpace', 'width',
    'willChange', 'wordBreak', 'wordSpacing', 'wordWrap', 'zIndex', 'zoom', 'webkitTransform', 'webkitTransition',
    'webkitAppearance', 'webkitBoxShadow', 'webkitUserSelect', 'webkitTextFillColor', 'webkitBackgroundClip', 'webkitMask',
    'webkitLineClamp', 'webkitBoxOrient', 'webkitFontSmoothing', 'webkitTapHighlightColor', 'webkitOverflowScrolling',
    'textUnderlineOffset', 'textUnderlinePosition', 'textDecorationSkipInk', 'textDecorationThickness', 'textRendering',
    'textSizeAdjust', 'webkitTextSizeAdjust', 'fontVariantNumeric', 'fontVariantLigatures', 'fontVariantCaps',
    'fontVariantEastAsian', 'fontVariantPosition', 'fontVariantAlternates', 'fontKerning', 'fontSynthesis', 'fontOpticalSizing',
    'overscrollBehavior', 'overscrollBehaviorX', 'overscrollBehaviorY', 'unicodeBidi', 'scrollMargin', 'scrollMarginTop',
    'scrollMarginRight', 'scrollMarginBottom', 'scrollMarginLeft', 'scrollPadding', 'scrollPaddingTop', 'scrollPaddingRight',
    'scrollPaddingBottom', 'scrollPaddingLeft', 'scrollSnapStop', 'quotes', 'perspectiveOrigin', 'transformBox',
    'whiteSpaceCollapse', 'textWrap', 'textWrapMode', 'textWrapStyle', 'textAlignLast', 'boxDecorationBreak',
    'transitionBehavior', 'forcedColorAdjust', 'webkitUserDrag', 'webkitBoxPack', 'webkitBoxAlign', 'webkitBoxFlex',
    'webkitBoxDirection', 'webkitBoxOrdinalGroup'
  ];

  for (const p of cssProps) {
    const name = p === 'cssFloat' ? 'float' : kebab(p);

    defGetter(CSSStyleDeclaration.prototype, p, function () {
      return this.getPropertyValue(name);
    }, function (v) {
      this.setProperty(name, v);
    });
  }

  // names without an accessor; style objects themselves stay plain for speed
  const styleFallback = new Proxy({}, {
    get(t, k, r) {
      if (typeof k === 'symbol' || k in t) return Reflect.get(t, k, r);
      if (!(r instanceof CSSStyleDeclaration)) return undefined;
      if (isIndexKey(k)) return r.item(+k) || undefined;
      if (/^[a-zA-Z-]+$/.test(k)) return r.getPropertyValue(k.includes('-') ? k : kebab(k));
      return undefined;
    },
    set(t, k, v, r) {
      if (typeof k !== 'symbol' && !(k in t) && k[0] !== '_' && r instanceof CSSStyleDeclaration && /^[a-zA-Z-]+$/.test(k)) {
        r.setProperty(k.includes('-') ? k : kebab(k), v);
        return true;
      }
      return Reflect.set(t, k, v, r);
    },
  });
  Object.setPrototypeOf(CSSStyleDeclaration.prototype, styleFallback);

  const COMPUTED_INITIAL = {
    'grid-template-columns': 'none', 'grid-template-rows': 'none', 'grid-template-areas': 'none',
    'will-change': 'auto', 'isolation': 'auto', 'mix-blend-mode': 'normal', 'clip-path': 'none', 'contain': 'none'
  };

  // Chrome's computed font-family: generic and one-identifier names bare, any other name quoted, ", " between them
  const genericFamilies = new Set([
    'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace',
    'ui-rounded', 'emoji', 'math', 'fangsong'
  ]);

  function cssFontFamily(v) {
    const names = [];
    let cur = '';
    let quote = '';

    for (const ch of v) {
      if (quote) {
        if (ch === quote) quote = '';
        else cur += ch;
        continue;
      }

      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }

      if (ch === ',') {
        names.push(cur.trim());
        cur = '';
        continue;
      }

      cur += ch;
    }

    if (cur.trim()) names.push(cur.trim());

    return names
      .filter(Boolean)
      .map(n => (genericFamilies.has(n.toLowerCase()) || n.startsWith('-webkit-') || /^-?[A-Za-z_][\w-]*$/.test(n)
        ? n
        : '"' + n.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'))
      .join(', ');
  }

  // The element's own inline style object, not its `style` property: a custom element may have a `style` of its own
  // (YouTube's yt-attributed-string holds a symbol there), and getComputedStyle threw on it.
  const inlineStyleOf = el => {
    const s = el.style;
    if (s && typeof s.getPropertyValue === 'function') return s;

    for (let p = Object.getPrototypeOf(el); p; p = Object.getPrototypeOf(p)) {
      if (p === HTMLElement.prototype || p === SVGElement.prototype) {
        return Object.getOwnPropertyDescriptor(p, 'style').get.call(el);
      }
    }

    return null;
  };

  lh.inlineStyleOf = inlineStyleOf;

  // Chrome 158 computes flex-start and flex-end in the alignment properties as flow-start and flow-end
  const FLOW_ALIGNED = new Set([
    'justify-content', 'align-content', 'align-items', 'align-self', 'justify-items', 'justify-self',
    'place-content', 'place-items', 'place-self'
  ]);
  const FONT_VARIANTS = ['ligatures', 'caps', 'alternates', 'numeric', 'east-asian', 'position', 'emoji'];
  const FONT_RESET = FONT_VARIANTS.filter((p) => p !== 'caps').map((p) => ['font-variant-' + p, 'normal']).concat([
    ['font-kerning', 'auto'],
    ['font-size-adjust', 'none'],
    ['font-feature-settings', 'normal'],
    ['font-variation-settings', 'normal'],
    ['font-optical-sizing', 'auto'],
    ['font-language-override', 'normal']
  ]);
  const FONT_WIDTHS = {
    '50%': 'ultra-condensed', '62.5%': 'extra-condensed', '75%': 'condensed', '87.5%': 'semi-condensed', '100%': 'normal',
    '112.5%': 'semi-expanded', '125%': 'expanded', '150%': 'extra-expanded', '200%': 'ultra-expanded'
  };

  class ComputedStyle {
    constructor(el, pseudo) {
      this._el = el;
      this._pseudo = pseudo || '';
    }

    getPropertyValue(name) {
      name = propertyName(name);

      if (FLOW_ALIGNED.has(name)) {
        const v = this._value(name);
        return v.includes('flex-') ? v.replace(/\bflex-(start|end)\b/g, 'flow-$1') : v;
      }

      return this._value(name);
    }

    _value(name) {
      if (!this._el || !lh.connected(this._el)) return '';
      const v = lh.computedStyle(this._el, name, this._pseudo);
      if (v !== undefined) {
        if (name === 'font-family') return cssFontFamily(v);

        // marked by the engine: text in no canonical form yet, or a property that says initial
        const mark = v.charCodeAt(0);
        return mark > 2 || mark !== mark ? v
          : mark === 1 ? lh.computedText(name, v.slice(1))
            : lh.computedInitial(this, name);
      }

      const joined = this._shorthand(name);
      if (joined !== undefined) return joined;

      const inline = this._pseudo ? null : inlineStyleOf(this._el);
      let declared = inline ? inline.getPropertyValue(name) : '';

      // a longhand its shorthand did not mention
      if (declared === 'initial') declared = '';
      if (declared) return declared;

      const initial = COMPUTED_INITIAL[name];
      if (initial !== undefined &&
        !(name.startsWith('grid-template') && /grid/.test(lh.computedStyle(this._el, 'display', this._pseudo) || ''))) return initial;

      return declared;
    }

    _shorthand(name) {
      const sides = ['top', 'right', 'bottom', 'left'];

      const box = (fmt) => {
        const [t, r, b, l] = sides.map((s) => this.getPropertyValue(fmt.replace('%', s)));
        if (l !== r) return [t, r, b, l].join(' ');
        if (b !== t) return t + ' ' + r + ' ' + b;
        return r !== t ? t + ' ' + r : t;
      };

      switch (name) {
        case 'padding': return box('padding-%');
        case 'margin': return box('margin-%');
        case 'inset': return box('%');
        case 'border-width': return box('border-%-width');
        case 'border-style': return box('border-%-style');
        case 'border-color': return box('border-%-color');
        case 'border-top':
        case 'border-right':
        case 'border-bottom':
        case 'border-left':
          return [
            this.getPropertyValue(name + '-width'),
            this.getPropertyValue(name + '-style'),
            this.getPropertyValue(name + '-color')
          ].join(' ');
        case 'border': {
          const all = sides.map((s) => this.getPropertyValue('border-' + s));
          return all.every((x) => x === all[0]) ? all[0] : '';
        }
        case 'gap': {
          const r = this.getPropertyValue('row-gap');
          const c = this.getPropertyValue('column-gap');
          return r === c ? r : r + ' ' + c;
        }
        case 'border-radius': {
          const corners = ['top-left', 'top-right', 'bottom-right', 'bottom-left']
            .map((c) => this.getPropertyValue('border-' + c + '-radius').split(' '));

          const join = (a) => {
            const [t, r, b, l] = a;
            return l !== r ? a.join(' ')
              : b !== t ? t + ' ' + r + ' ' + b
                : r !== t ? t + ' ' + r : t;
          };

          const xs = join(corners.map((c) => c[0]));
          const ys = join(corners.map((c) => c[1] || c[0]));
          return xs === ys ? xs : xs + ' / ' + ys;
        }
        case 'font': {
          // empty, as Chrome's, when a property the shorthand can't hold is not at its initial value
          if (FONT_RESET.some(([p, initial]) => this.getPropertyValue(p) !== initial)) return '';

          const caps = this.getPropertyValue('font-variant-caps');
          const width = FONT_WIDTHS[this.getPropertyValue('font-stretch')];
          if (width === undefined || (caps !== 'normal' && caps !== 'small-caps')) return '';

          const weight = this.getPropertyValue('font-weight');
          const line = this.getPropertyValue('line-height');

          return [this.getPropertyValue('font-style'), caps, weight === '400' ? 'normal' : weight, width]
            .filter((x) => x !== 'normal')
            .concat(
              this.getPropertyValue('font-size') + (line === 'normal' ? '' : ' / ' + line),
              this.getPropertyValue('font-family')
            )
            .join(' ');
        }
        case 'font-variant': {
          const set = FONT_VARIANTS.map((p) => this.getPropertyValue('font-variant-' + p)).filter((x) => x !== 'normal');
          // ligatures: none is the shorthand's "none", which takes nothing beside it
          return set.length === 0 ? 'normal' : set.length > 1 && set[0] === 'none' ? '' : set.join(' ');
        }
      }

      return lh.computedShorthand(this, name);
    }

    getPropertyPriority() {
      return '';
    }

    setProperty() { }

    removeProperty() {
      return '';
    }

    item() {
      return '';
    }

    get length() { return 0; }
    get cssText() { return ''; }
  }

  for (const p of cssProps) {
    const name = p === 'cssFloat' ? 'float' : kebab(p);
    defGetter(ComputedStyle.prototype, p, function () { return this.getPropertyValue(name); }, function () { });
  }

  function splitTokens(v) {
    const out = [];
    let start = -1;

    for (let i = 0; i < v.length; i++) {
      const c = v.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 12 || c === 13) {
        if (start >= 0) {
          out.push(v.slice(start, i));
          start = -1;
        }
      } else if (start < 0) start = i;
    }

    if (start >= 0) out.push(start === 0 ? v : v.slice(start));
    return out;
  }

  // tokens are cached per attribute text; index accessors are made when length is read
  const tokenState = lh.privateSymbol('tokens');
  // the tokens supports() knows for a list of a reflected attribute (iframe.sandbox): in its hidden state, as Chrome has
  // supports on the prototype only
  lh.tokenSupported = (list, tokens) => { list[tokenState].supported = tokens; };

  const tokenIndexGetters = [];

  function tokenIndexGetter(i) {
    return tokenIndexGetters[i] || (tokenIndexGetters[i] = function () {
      const t = this._tokens();
      return i < t.length ? t[i] : undefined;
    });
  }

  function checkToken(t, method) {
    const s = String(t);
    if (s === '') {
      throw new DOMException(
        `Failed to execute '${method}' on 'DOMTokenList': The token provided must not be empty.`,
        'SyntaxError'
      );
    }
    if (/[\t\n\f\r ]/.test(s)) {
      throw new DOMException(
        `Failed to execute '${method}' on 'DOMTokenList': The token provided ('${s}') contains HTML space characters, which are not valid in tokens.`,
        'InvalidCharacterError'
      );
    }

    return s;
  }

  // want: 1 add, 0 remove, -1 the other of the two. Whether the class is there now, or -1: nothing was done, the list
  // does it itself (another attribute, a token that is refused, observers, a custom element, indexes to keep)
  const changeClass = (st, token, want) =>
    st.n === 0 && st.attr === 'class' && typeof token === 'string' ? lh.changeClass(st.el, token, want) : -1;

  class DOMTokenList {
    // g: the engine's attribute generation when v was read (styleGenerations[1]): while no attribute of any element
    // changed since, v is still the attribute's text and the call reads nothing
    constructor(el, attr) {
      this[tokenState] = { el, attr, v: '', t: [], n: 0, g: NaN };
    }

    _tokens() {
      const st = this[tokenState];
      if (styleGenerations !== null && st.g === styleGenerations[1]) return st.t;

      const v = lh.getAttr(st.el, st.attr) || '';
      if (v !== st.v) {
        st.v = v;
        st.t = v ? [...new Set(splitTokens(v))] : [];
      }

      if (styleGenerations !== null) st.g = styleGenerations[1];
      return st.t;
    }

    _index(n) {
      const st = this[tokenState];

      for (let i = st.n; i < n; i++)
        defProp(this, i, { get: tokenIndexGetter(i), enumerable: true, configurable: true });
      for (let i = n; i < st.n; i++)
        delete this[i];

      st.n = n;
    }

    // tokens: v's own tokens (no repeats), kept as the cache, so that the next read doesn't split v again
    _set(tokens) {
      this._write(tokens.join(' '), tokens);
    }

    _write(v, tokens) {
      const st = this[tokenState];
      const old = lh.setAttribute(st.el, st.attr, v);

      if (tokens !== undefined) {
        st.v = v;
        st.t = tokens;
        st.g = styleGenerations !== null ? styleGenerations[1] : NaN;
      } else st.g = NaN;

      if (st.n !== 0) this._index(this._tokens().length);

      // the same value changed nothing in the engine, but observers still see a write
      attributeChanged(st.el, st.attr, old, v, old !== v);
    }

    get length() {
      const n = this._tokens().length;
      if (n !== this[tokenState].n) this._index(n);
      return n;
    }

    get value() {
      const st = this[tokenState];
      return lh.getAttr(st.el, st.attr) || '';
    }

    set value(v) { this._write(String(v)); }

    item(i) {
      const t = this._tokens();
      i = Number(i) >>> 0;
      return i < t.length ? t[i] : null;
    }

    contains(t) {
      return this._tokens().includes(String(t));
    }

    add(...ts) {
      if (ts.length === 1 && changeClass(this[tokenState], ts[0], 1) >= 0) return;

      const list = ts.map(t => checkToken(t, 'add'));
      const tokens = this._tokens();
      let next = null;

      for (const s of list) {
        if (!(next || tokens).includes(s)) {
          if (!next) next = tokens.slice();
          next.push(s);
        }
      }

      if (next) this._set(next);
    }

    remove(...ts) {
      if (ts.length === 1 && changeClass(this[tokenState], ts[0], 0) >= 0) return;

      const drop = ts.length === 1 ? null : ts.map(t => checkToken(t, 'remove'));
      const one = ts.length === 1 ? checkToken(ts[0], 'remove') : null;

      const tokens = this._tokens();
      const rest = tokens.filter(t => (drop ? !drop.includes(t) : t !== one));
      if (rest.length !== tokens.length) this._set(rest);
    }

    // one read of the tokens and one write, not contains() and then remove() or add() reading them again
    toggle(t, force) {
      const now = changeClass(this[tokenState], t, force === undefined ? -1 : force ? 1 : 0);
      if (now >= 0) return now === 1;

      t = checkToken(t, 'toggle');
      const tokens = this._tokens();
      const has = tokens.includes(t);

      if (force === undefined ? has : !force) {
        if (has) {
          const rest = [];
          for (let i = 0; i < tokens.length; i++)
            if (tokens[i] !== t) rest.push(tokens[i]);
          this._set(rest);
        }
        return false;
      }

      if (!has) {
        const next = tokens.slice();
        next.push(t);
        this._set(next);
      }

      return true;
    }

    // The first of a and b becomes b; other copies of both go.
    replace(a, b) {
      a = checkToken(a, 'replace');
      b = checkToken(b, 'replace');
      const tokens = this._tokens();
      if (!tokens.includes(a)) return false;

      const out = [];

      for (const t of tokens) {
        if (t !== a && t !== b) out.push(t);
        else if (!out.includes(b)) out.push(b);
      }

      this._set(out);
      return true;
    }

    supports(t) {
      const st = this[tokenState];
      const known = st.supported || supportedTokens[st.attr === 'rel' ? st.el.localName : ''];
      if (!known) throw new TypeError(`Failed to execute 'supports' on 'DOMTokenList': DOMTokenList has no supported tokens.`);
      return known.includes(String(t).toLowerCase());
    }

    forEach(fn, thisArg) {
      this._tokens().slice().forEach((t, i) => fn.call(thisArg, t, i, this));
    }

    entries() {
      return this._tokens().slice().entries();
    }

    keys() {
      return this._tokens().slice().keys();
    }

    values() {
      return this._tokens().slice().values();
    }

    [Symbol.iterator]() {
      return this._tokens().slice()[Symbol.iterator]();
    }

    toString() {
      return this.value;
    }
  }

  Object.setPrototypeOf(DOMTokenList.prototype, new Proxy({}, {
    get(t, k, r) {
      if (typeof k === 'string' && isIndexKey(k) && r instanceof DOMTokenList) {
        const v = r.item(+k);
        return v === null ? undefined : v;
      }
      return Reflect.get(t, k, r);
    },
  }));

  const supportedTokens = {
    link: [
      'alternate', 'dns-prefetch', 'icon', 'manifest', 'modulepreload', 'next', 'pingback', 'preconnect', 'prefetch',
      'preload', 'search', 'stylesheet'
    ],
    a: ['noreferrer', 'noopener', 'opener'],
    area: ['noreferrer', 'noopener', 'opener'],
    form: ['noreferrer', 'noopener', 'opener'],
  };
  const newTokenList = (el, attr) => new DOMTokenList(el, attr);
  const classListKey = lh.privateSymbol('classList');

  class NamedNodeMap {
    constructor(el) {
      this._el = el;
    }

    _list() {
      const a = lh.attrs(this._el);
      const r = [];
      for (let i = 0; i < a.length; i += 2)
        r.push(attrNodeOf(this._el, a[i]));
      return r;
    }

    get length() { return lh.attrCount(this._el); }

    item(i) {
      const a = lh.attrs(this._el);
      i = Number(i) >>> 0;
      return 2 * i < a.length ? attrNodeOf(this._el, a[2 * i]) : null;
    }

    getNamedItemNS(ns, name) {
      return attrNodeOf(this._el, attrKeyNS(this._el, ns, name));
    }

    getNamedItem(name) {
      return attrNodeOf(this._el, attrKeyNamed(this._el, String(name)));
    }

    setNamedItem(attr) {
      return setAttrNode(this._el, attr, "setNamedItem' on 'NamedNodeMap'");
    }

    setNamedItemNS(attr) {
      return setAttrNode(this._el, attr, "setNamedItemNS' on 'NamedNodeMap'");
    }

    removeNamedItem(name) {
      return this._remove(attrKeyNamed(this._el, String(name)), 'removeNamedItem', name);
    }

    removeNamedItemNS(ns, name) {
      return this._remove(attrKeyNS(this._el, ns, name), 'removeNamedItemNS', (nsArg(ns) || '') + '::' + name);
    }

    _remove(key, method, name) {
      if (key === null) {
        throw new DOMException(
          "Failed to execute '" + method + "' on 'NamedNodeMap': No item with name '" + name + "' was found.",
          'NotFoundError'
        );
      }

      const attr = attrNodeOf(this._el, key);
      removeAttrKey(this._el, key);
      return attr;
    }

    [Symbol.iterator]() {
      return this._list()[Symbol.iterator]();
    }
  }

  const namedNodeMapProxy = {
    get(t, k, r) {
      // check members first: loops read length and item()
      if (k === 'length') return t.length;
      if (typeof k === 'string') {
        if (isIndexKey(k)) return t.item(+k);
        if (!(k in t)) return t.getNamedItem(k);
      }

      return Reflect.get(t, k, r);
    },
    has(t, k) {
      if (isIndexKey(k)) return +k < t.length;
      if (Reflect.has(t, k)) return true;
      return typeof k === 'string' && t.getNamedItem(k) !== null;
    },
    ownKeys(t) {
      const n = t.length;
      const keys = [];
      const a = lh.attrs(t._el);
      const low = lowersAttrNames(t._el);

      for (let i = 0; i < n; i++)
        keys.push(String(i));

      // an HTML element's names with capitals can't be asked for
      for (let i = 0; i < a.length; i += 2) {
        const name = attrParts(t._el, a[i]).name;
        if ((!low || name === name.toLowerCase()) && !keys.includes(name)) keys.push(name);
      }

      return keys.concat(Reflect.ownKeys(t).filter(k => typeof k !== 'string' || k[0] !== '_'));
    },
    getOwnPropertyDescriptor(t, k) {
      if (isIndexKey(k)) {
        const v = t.item(+k);
        return v === null ? undefined : { value: v, writable: false, enumerable: true, configurable: true };
      }

      if (typeof k === 'string' && !(k in t)) {
        const v = t.getNamedItem(k);
        if (v !== null) return { value: v, writable: false, enumerable: false, configurable: true };
      }

      return Reflect.getOwnPropertyDescriptor(t, k);
    },
  };

  class Attr {
    constructor(key, value, el) {
      const p = attrParts(el, key);
      lh.ro(this, 'name').name = p.name;
      lh.ro(this, 'localName').localName = p.local;
      this._value = value;
      this._key = key;
      lh.ro(this, 'ownerElement').ownerElement = el;
      lh.ro(this, 'namespaceURI').namespaceURI = p.ns;
      lh.ro(this, 'prefix').prefix = p.prefix;
      lh.ro(this, 'specified').specified = true;
    }

    get value() {
      const el = this.ownerElement;
      const v = el ? lh.attrNS(el, null, this._key) : null;
      return v === null ? this._value : v;
    }

    set value(v) {
      this._value = String(v);
      if (this.ownerElement) setAttrKey(this.ownerElement, this._key, this._value);
    }

    get nodeValue() { return this.value; }
    set nodeValue(v) { this.value = v === null || v === undefined ? '' : v; }
    get textContent() { return this.value; }
    set textContent(v) { this.nodeValue = v; }
    get nodeName() { return this.name; }
    get nodeType() { return 2; }
  }

  // x, y, width and height are accessors on the prototypes (writable ones on DOMRect's), as Chrome's
  class DOMRectReadOnly {
    constructor(x, y, w, h) {
      this._x = +x || 0;
      this._y = +y || 0;
      this._w = +w || 0;
      this._h = +h || 0;
    }

    get x() { return this._x; }
    get y() { return this._y; }
    get width() { return this._w; }
    get height() { return this._h; }
    get left() { return Math.min(this.x, this.x + this.width); }
    get top() { return Math.min(this.y, this.y + this.height); }
    get right() { return Math.max(this.x, this.x + this.width); }
    get bottom() { return Math.max(this.y, this.y + this.height); }

    toJSON() {
      return {
        x: this.x, y: this.y, width: this.width, height: this.height,
        top: this.top, right: this.right, bottom: this.bottom, left: this.left
      };
    }

    static fromRect(r) {
      r = lh.dict(r, 'height,width,x,y') || {};
      return new this(r.x, r.y, r.width, r.height);
    }
  }

  class DOMRect extends DOMRectReadOnly {
    get x() { return this._x; }
    set x(v) { this._x = +v; }
    get y() { return this._y; }
    set y(v) { this._y = +v; }
    get width() { return this._w; }
    set width(v) { this._w = +v; }
    get height() { return this._h; }
    set height(v) { this._h = +v; }
  }

  // Not kebab(): dataset.webkitFoo is data-webkit-foo.
  const dataName = s => s.replace(/-([a-z])/g, (m, c) => c.toUpperCase());
  const dataAttr = k => 'data-' + k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());

  // A data-* attribute is a property of the map (over any inherited one, as Chrome's [LegacyOverrideBuiltIns]); any other
  // name is the prototype's: dataset.constructor is DOMStringMap and String(dataset) is "[object DOMStringMap]"
  const datasetEl = lh.privateSymbol('datasetEl');
  const dataOf = (t, k) => (typeof k === 'string' ? lh.getAttr(t[datasetEl], dataAttr(k)) : null);
  const dataSetProxy = {
    get(t, k, r) {
      const v = dataOf(t, k);
      return v !== null ? v : Reflect.get(t, k, r);
    },
    set(t, k, v) {
      if (typeof k !== 'string') return true;

      if (/-[a-z]/.test(k)) {
        throw new DOMException(
          "Failed to set a named property '" + k + "' on 'DOMStringMap': '" + k + "' is not a valid property name.",
          'SyntaxError'
        );
      }

      t[datasetEl].setAttribute(dataAttr(k), String(v));
      return true;
    },
    has(t, k) { return dataOf(t, k) !== null || Reflect.has(t, k); },
    deleteProperty(t, k) {
      if (typeof k === 'string') t[datasetEl].removeAttribute(dataAttr(k));
      return true;
    },
    ownKeys(t) {
      const a = lh.attrs(t[datasetEl]);
      const r = [];

      for (let i = 0; i < a.length; i += 2)
        if (a[i].startsWith('data-')) r.push(dataName(a[i].slice(5)));
      return r;
    },
    getOwnPropertyDescriptor(t, k) {
      const v = dataOf(t, k);
      return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true };
    },
  };

  // the proxy target is a DOMStringMap so instanceof works
  class DOMStringMap {
    constructor() {
      throw new TypeError('Illegal constructor');
    }
  }

  function newDataset(el) {
    const t = Object.create(DOMStringMap.prototype);
    Object.defineProperty(t, datasetEl, { value: el });
    return new Proxy(t, dataSetProxy);
  }

  // the engine interpolates what it can; other properties go through inline styles
  const engineAnimated = /^(--.*|opacity|transform|translate|rotate|scale|color|background-color|border(-(top|right|bottom|left))?-color|box-shadow|visibility|(min-|max-)?(width|height)|top|right|bottom|left|inset|margin(-(top|right|bottom|left))?|padding(-(top|right|bottom|left))?|(row-|column-)?gap)$/;
  const logicalSizes = {
    'inline-size': 'width', 'block-size': 'height',
    'min-inline-size': 'min-width', 'min-block-size': 'min-height',
    'max-inline-size': 'max-width', 'max-block-size': 'max-height'
  };

  function stepEase(easing, t, before) {
    const m = easing === 'step-start' ? ['', '1', 'start']
      : easing === 'step-end' ? ['', '1', 'end']
        : /^steps\(\s*(\d+)\s*(?:,\s*([a-z-]+)\s*)?\)$/.exec(easing);
    if (!m) return null;

    const steps = +m[1];
    const position = m[2] || 'end';

    let step = Math.floor(t * steps);
    if (/start|both/.test(position)) step++;
    if (before && (t * steps) % 1 === 0) step--;
    if (t >= 0 && step < 0) step = 0;

    const jumps = position === 'jump-none' ? steps - 1 : position === 'jump-both' ? steps + 1 : steps;
    if (t <= 1 && step > jumps) step = jumps;

    return step / jumps;
  }

  function easeAt(easing, t, before) {
    if (easing === 'linear') return t;

    const step = /^step/.test(easing) ? stepEase(easing, t, before) : null;
    return step === null ? lh.waEase(easing, t) : step;
  }

  const cssUnescape = s => s.replace(/\\([0-9a-f]{1,6})\s?/gi, (m, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/\\(.)/g, '$1');

  function checkEasing(easing) {
    const e = cssUnescape(String(easing).trim()).replace(/^[a-z-]+/i, name => name.toLowerCase());
    if (Number.isNaN(lh.waEase(e, 0))) throw new TypeError(`'${easing}' is not a valid easing function`);
    return e;
  }

  function checkComposite(v) {
    v = String(v);
    if (v !== 'replace' && v !== 'add' && v !== 'accumulate' && v !== 'auto') {
      throw new TypeError(`'${v}' is not a valid composite operation`);
    }
    return v;
  }

  function keyframeProperty(key) {
    if (key.startsWith('--')) return key;
    if (key === 'cssFloat') return 'float';
    if (key === 'cssOffset') return 'offset';
    return kebab(key);
  }

  const keyframeKey = prop => (
    prop.startsWith('--') ? prop
      : prop === 'float' ? 'cssFloat'
        : prop === 'offset' ? 'cssOffset'
          : camel(prop)
  );
  const nonNegative = /^(border-image-(outset|width)|tab-size|font-size|line-height|.*-radius|outline-width|border(-(top|right|bottom|left))?-width|column-width|column-rule-width|flex-(grow|shrink|basis)|stroke-width|perspective|background-size)$/;
  const notAnimatable = /^((animation|transition)(-.*)?|interpolate-size|contain|direction|text-combine-upright|text-orientation|unicode-bidi|will-change|writing-mode)$/;
  const isKeyframeMember = key => key === 'offset' || key === 'easing' || key === 'composite';

  function checkOffset(v) {
    if (v === null || v === undefined) return null;

    v = +v;
    if (!(v >= 0 && v <= 1)) throw new TypeError('Offsets must be null or in the range [0,1]');
    return v;
  }

  function processKeyframes(keyframes) {
    if (keyframes === null || keyframes === undefined) return [];
    if (typeof keyframes !== 'object') throw new TypeError('Keyframes must be an object');

    const frames = [];

    if (typeof keyframes[Symbol.iterator] === 'function') {
      for (const k of keyframes) {
        if (k === null || k === undefined) {
          frames.push({ offset: null, easing: 'linear', composite: 'auto', props: {} });
          continue;
        }

        if (typeof k !== 'object') throw new TypeError('Keyframes must be objects');
        const f = {
          offset: checkOffset(k.offset),
          easing: k.easing === undefined ? 'linear' : String(k.easing),
          composite: k.composite === undefined ? 'auto' : checkComposite(k.composite),
          props: {},
        };

        for (const key of Object.keys(k))
          if (!isKeyframeMember(key) && !notAnimatable.test(keyframeProperty(key))) f.props[keyframeProperty(key)] = String(k[key]);

        frames.push(f);
      }

      for (const f of frames)
        f.easing = checkEasing(f.easing);

      let last = -1;
      for (const f of frames) {
        if (f.offset === null) continue;
        if (f.offset < last) throw new TypeError('Offsets must be monotonically non-decreasing');
        last = f.offset;
      }

      return frames;
    }

    const byOffset = new Map();
    const list = v => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

    for (const key of Object.keys(keyframes)) {
      const prop = keyframeProperty(key);
      if (isKeyframeMember(key) || notAnimatable.test(prop)) continue;
      const values = list(keyframes[key]);

      values.forEach((v, i) => {
        const at = values.length === 1 ? 1 : i / (values.length - 1);
        let f = byOffset.get(at);
        if (!f) byOffset.set(at, f = { offset: null, computed: at, easing: 'linear', composite: 'auto', props: {} });

        f.props[prop] = String(v);
      });
    }

    const sorted = [...byOffset.values()].sort((a, b) => a.computed - b.computed);
    const offsets = list(keyframes.offset);
    const easings = list(keyframes.easing);
    const composites = list(keyframes.composite);

    offsets.forEach((v, i) => {
      if (i < sorted.length) sorted[i].offset = checkOffset(v);
    });

    easings.map(checkEasing).forEach((v, i) => {
      if (i < sorted.length) sorted[i].easing = v;
    });

    composites.map(checkComposite).forEach((v, i) => {
      if (i < sorted.length) sorted[i].composite = v;
    });

    if (easings.length) sorted.forEach((f, i) => { f.easing = checkEasing(easings[i % easings.length]); });
    if (composites.length) sorted.forEach((f, i) => { f.composite = checkComposite(composites[i % composites.length]); });

    for (const f of sorted) {
      if (!offsets.length) f.spaced = f.computed;
      delete f.computed;
    }

    return sorted;
  }

  function computeOffsets(frames) {
    const n = frames.length;
    frames.forEach(f => { f.computedOffset = f.offset === null && f.spaced !== undefined ? f.spaced : f.offset; });
    if (!n) return;

    if (frames[0].computedOffset === null) frames[0].computedOffset = n > 1 ? 0 : 1;
    if (frames[n - 1].computedOffset === null) frames[n - 1].computedOffset = 1;

    for (let i = 1, known = 0; i < n; i++) {
      if (frames[i].computedOffset === null) continue;

      const a = frames[known].computedOffset;
      const b = frames[i].computedOffset;
      for (let j = known + 1; j < i; j++)
        frames[j].computedOffset = a + (b - a) * (j - known) / (i - known);

      known = i;
    }
  }

  function timingOptions(t, options, partial) {
    const has = k => options[k] !== undefined;

    if (has('delay')) {
      const v = +options.delay;
      if (!isFinite(v)) throw new TypeError('delay must be finite');
      t.delay = v;
    }

    if (has('endDelay')) {
      const v = +options.endDelay;
      if (!isFinite(v)) throw new TypeError('endDelay must be finite');
      t.endDelay = v;
    }

    if (has('fill')) {
      const v = String(options.fill);
      if (!/^(none|forwards|backwards|both|auto)$/.test(v)) throw new TypeError('Invalid fill');
      t.fill = v;
    }

    if (has('iterationStart')) {
      const v = +options.iterationStart;
      if (!(v >= 0) || !isFinite(v)) throw new TypeError('iterationStart must be non-negative');
      t.iterationStart = v;
    }

    if (has('iterations')) {
      const v = +options.iterations;
      if (!(v >= 0)) throw new TypeError('iterations must be non-negative');
      t.iterations = v;
    }

    if (has('duration')) {
      const v = options.duration;
      if (typeof v === 'string') {
        if (v !== 'auto') throw new TypeError('Invalid duration');
        t.duration = 'auto';
      } else {
        const d = +v;
        if (!(d >= 0)) throw new TypeError('duration must be non-negative');
        t.duration = d;
      }
    }

    if (has('direction')) {
      const v = String(options.direction);
      if (!/^(normal|reverse|alternate|alternate-reverse)$/.test(v)) throw new TypeError('Invalid direction');
      t.direction = v;
    }

    if (has('easing')) t.easing = checkEasing(options.easing);
  }

  // a box value of border-image-width or -outset with its four sides written out, so that sides add and mix with sides
  function boxSides(prop, value) {
    if (!/^border-image-(width|outset)$/.test(prop)) return value;

    const v = String(value).trim().split(/\s+(?![^(]*\))/);
    if (!v[0] || v.length > 3) return value;
    return [v[0], v[1] || v[0], v[2] || v[0], v[1] || v[0]].join(' ');
  }

  function addValues(base, value) {
    const number = /-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/gi;
    const nb = String(base).match(number);
    const nv = value.match(number);
    if (!nb || !nv || nb.length !== nv.length || String(base).replace(number, '0') !== value.replace(number, '0')) return value;

    const color = /^rgba?\(/.test(value);
    let at = 0;

    return value.replace(number, () => {
      const sum = +nb[at] + +nv[at];
      return String(color ? (at++ < 3 ? Math.min(255, sum) : Math.min(1, sum)) : (at++, +sum.toFixed(4)));
    });
  }

  class AnimationEffect {
    constructor() {
      if (new.target === AnimationEffect) throw new TypeError('Illegal constructor');

      this._t = {
        delay: 0,
        endDelay: 0,
        fill: 'auto',
        iterationStart: 0,
        iterations: 1,
        duration: 'auto',
        direction: 'normal',
        easing: 'linear',
      };
      this._animation = null;
    }

    getTiming() {
      return Object.assign({}, this._t);
    }

    updateTiming(options) {
      if (options) timingOptions(this._t, options);
      if (this._animation) {
        this._animation._updateFinished(false, false);
        this._animation._apply();
      }
    }

    _state() {
      const t = this._t;
      const a = this._animation;

      const duration = t.duration === 'auto' ? 0 : t.duration;
      const active = duration === 0 || t.iterations === 0 ? 0 : duration * t.iterations;
      const end = Math.max(t.delay + active + t.endDelay, 0);

      const local = a ? a.currentTime : null;
      const fill = t.fill === 'auto' ? 'none' : t.fill;

      const s = { duration, active, end, local, phase: 'idle', progress: null, iteration: null, transformed: null };
      if (local === null) return s;

      const rate = a._rate;
      const before = Math.max(Math.min(t.delay, end), 0);
      const after = Math.max(Math.min(t.delay + active, end), 0);

      s.phase = local < before || (rate < 0 && local === before) ? 'before'
        : local > after || (rate >= 0 && local === after) ? 'after'
          : 'active';

      let time = null;
      if (s.phase === 'before') {
        if (fill === 'backwards' || fill === 'both') time = Math.max(local - t.delay, 0);
      } else if (s.phase === 'active') time = local - t.delay;
      else if (fill === 'forwards' || fill === 'both') time = Math.max(Math.min(local - t.delay, active), 0);
      if (time === null) return s;

      let overall;
      if (duration === 0) overall = s.phase === 'before' ? t.iterationStart : t.iterationStart + t.iterations;
      else overall = time / duration + t.iterationStart;

      let simple = overall === Infinity ? t.iterationStart % 1 : overall % 1;
      if (simple === 0 && s.phase !== 'before' && t.iterations !== 0 && time === active) simple = 1;

      let iteration = s.phase === 'after' && t.iterations === Infinity ? Infinity
        : simple === 1 ? Math.floor(overall) - 1
          : Math.floor(overall);

      let forwards = t.direction === 'normal';
      if (t.direction === 'alternate' || t.direction === 'alternate-reverse') {
        const even = iteration === Infinity || iteration % 2 === 0;
        forwards = t.direction === 'alternate' ? even : !even;
      }

      s.progress = forwards ? simple : 1 - simple;
      s.iteration = iteration;
      s.transformed = easeAt(t.easing, s.progress, s.phase === (forwards ? 'before' : 'after'));

      return s;
    }

    getComputedTiming() {
      const s = this._state();
      return Object.assign(this.getTiming(), {
        startTime: 0,
        fill: this._t.fill === 'auto' ? 'none' : this._t.fill,
        duration: s.duration,
        endTime: s.end,
        activeDuration: s.active,
        localTime: s.local,
        progress: s.transformed,
        currentIteration: s.iteration,
      });
    }
  }

  class KeyframeEffect extends AnimationEffect {
    constructor(target, keyframes, options) {
      super();

      this._id = ++KeyframeEffect._ids;
      this._installed = false;
      this._progress = null;
      this._inline = null;
      this._written = null;

      if (target instanceof KeyframeEffect) {
        const source = target;
        this._t = source.getTiming();
        this._target = source._target;
        this._pseudo = source._pseudo;
        this._composite = source._composite;
        this._iterationComposite = source._iterationComposite;
        this._frames = source._frames.map(f => Object.assign({}, f, { props: Object.assign({}, f.props) }));
        return;
      }

      if (arguments.length < 2) throw lh.bindingError(TypeError, "Failed to construct 'KeyframeEffect': ", "2 arguments required");
      if (target !== null && !(target instanceof Element)) {
        throw lh.bindingError(TypeError, "Failed to construct 'KeyframeEffect': ", "parameter 1 is not of type 'Element'");
      }

      this._target = target;
      this._pseudo = null;
      this._composite = 'replace';
      this._iterationComposite = 'replace';

      if (options !== null && typeof options === 'object') {
        options = lh.dict(options, lh.D.effect, "Failed to construct 'KeyframeEffect': ", 'KeyframeEffectOptions');
      }
      if (typeof options === 'number') timingOptions(this._t, { duration: options });
      else if (options !== null && options !== undefined) {
        if (typeof options !== 'object') throw new TypeError('Options must be a number or an object');
        timingOptions(this._t, options);
        if (options.composite !== undefined) this.composite = options.composite;
        if (options.iterationComposite !== undefined) this.iterationComposite = options.iterationComposite;
        if (options.pseudoElement !== undefined) lh.ro(this, 'pseudoElement').pseudoElement = options.pseudoElement;
      }

      this._frames = processKeyframes(keyframes);
      computeOffsets(this._frames);
    }

    get target() { return this._target; }

    set target(el) {
      if (el === this._target) return;

      this._uninstall();
      this._target = el;

      if (this._animation) {
        this._animation._apply();
        if (el && !this._animation._task) this._animation._wake();
      }
    }

    get pseudoElement() { return this._pseudo; }

    set pseudoElement(v) {
      if (v !== null && !/^::?[a-z-]+$/i.test(String(v))) {
        throw new DOMException(`'${v}' is not a valid pseudo-element selector`, 'SyntaxError');
      }

      this._uninstall();
      this._pseudo = v === null ? null : String(v).replace(/^:(?=[a-z])/i, '::');

      if (this._animation) this._animation._apply();
    }

    get composite() { return this._composite; }

    set composite(v) {
      v = checkComposite(v);
      if (v === 'auto') throw new TypeError("'auto' is not a valid CompositeOperation");

      this._composite = v;
      this._refresh();
    }

    get iterationComposite() { return this._iterationComposite; }

    set iterationComposite(v) {
      v = String(v);
      if (v !== 'replace' && v !== 'accumulate') throw new TypeError(`'${v}' is not a valid iteration composite operation`);

      this._iterationComposite = v;
      if (this._animation) this._animation._apply();
    }

    getKeyframes() {
      return this._frames.map(f => {
        const out = { offset: f.offset, computedOffset: f.computedOffset, easing: f.easing, composite: f.composite };

        for (const p of Object.keys(f.props).sort())
          out[keyframeKey(p)] = f.props[p];

        return out;
      });
    }

    setKeyframes(keyframes) {
      this._frames = processKeyframes(keyframes);
      computeOffsets(this._frames);
      this._refresh();
    }

    _properties() {
      const set = new Set();

      for (const f of this._frames)
        for (const p of Object.keys(f.props))
          set.add(p);

      return set;
    }

    _refresh() {
      if (!this._installed) return;

      this._uninstall();
      if (this._animation) this._animation._apply();
    }

    _node() {
      return !this._pseudo ? this._target : lh.pseudoNode(this._target, this._pseudo);
    }

    _install() {
      const el = this._node();
      let text = '';
      const own = new Set();

      for (const f of this._frames) {
        let decls = '';
        for (const p of Object.keys(f.props)) {
          const name = logicalSizes[p] || p;
          if (engineAnimated.test(name)) decls += `${name}:${f.props[p]};`;
          else if (!this._pseudo) own.add(p);
        }

        if (!decls) continue;

        const composite = f.composite === 'auto' ? this._composite : f.composite;
        text += `${f.computedOffset * 100}%{${decls}animation-timing-function:${f.easing};animation-composition:${composite}}`;
      }

      this._engine = text ? el : null;
      if (text) lh.waSet(el, this._id, text);

      this._own = [...own];
      this._inline = null;
      this._installed = true;
    }

    _uninstall() {
      if (!this._installed) return;

      this._installed = false;
      this._progress = null;

      if (this._engine) lh.waDrop(this._engine, this._id);
      this._restoreInline();
    }

    _restoreInline() {
      if (!this._inline) return;

      const style = inlineStyleOf(this._target);

      for (const p of Object.keys(this._inline)) {
        // a value the page wrote since (not the one written here) is the underlying value now: it stays
        if (this._written && p in this._written && style.getPropertyValue(p) !== this._written[p]) continue;
        style.setProperty(p, this._inline[p].value, this._inline[p].priority);
      }

      this._inline = null;
      this._written = null;
    }

    _ownValue(prop, progress) {
      const base = this._inline[prop].computed;
      const stops = this._stops[prop].slice();
      if (!stops.length) return base;

      if (stops[0].at > 0) stops.unshift({ at: 0, value: base, easing: 'linear' });
      if (stops[stops.length - 1].at < 1) stops.push({ at: 1, value: base, easing: 'linear' });

      let i = 0;
      while (i + 2 < stops.length && stops[i + 1].at <= progress)
        i++;

      const a = stops[i];
      const b = stops[i + 1] || a;
      const span = b.at - a.at;
      const t = easeAt(a.easing, span > 0 ? (progress - a.at) / span : 1);

      const number = /-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/gi;
      // a length and a percentage mix in calc(), item by item
      const dimension = /(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(px|%)/gi;

      const da = [...a.value.matchAll(dimension)];
      const db = [...b.value.matchAll(dimension)];
      if (
        da.length &&
        da.length === db.length &&
        da.some((m, k) => m[2] !== db[k][2]) &&
        a.value.replace(dimension, '0') === b.value.replace(dimension, '0')
      ) {
        let k = 0;
        return a.value.replace(dimension, () => {
          const x = da[k];
          const y = db[k++];
          const vx = +x[1] * (1 - t);
          const vy = +y[1] * t;

          if (x[2] === y[2]) return String(+(vx + vy).toFixed(4)) + x[2];
          const [p, l] = x[2] === '%' ? [vx, vy] : [vy, vx];
          return 'calc(' + +p.toFixed(4) + '% ' + (l < 0 ? '- ' : '+ ') + +Math.abs(l).toFixed(4) + 'px)';
        });
      }

      const na = a.value.match(number);
      const nb = b.value.match(number);
      if (!na || !nb || na.length !== nb.length || a.value.replace(number, '0') !== b.value.replace(number, '0')) {
        return t < 0.5 ? a.value : b.value;
      }

      let at = 0;
      const color = /^rgba?\(/.test(a.value);
      const positive = nonNegative.test(prop);

      return a.value.replace(number, () => {
        let v = +na[at] + (+nb[at] - +na[at]) * t;

        if (color && at < 3) v = Math.min(255, Math.max(0, Math.round(v)));
        else if (positive) v = Math.max(0, v);

        at++;
        return String(+v.toFixed(4));
      });
    }

    _ownStops(el) {
      const stops = {};
      const computed = global.getComputedStyle(el);

      for (const p of this._own) {
        const saved = this._inline[p];
        stops[p] = [];
        for (const f of this._frames) {
          if (!(p in f.props)) continue;

          inlineStyleOf(el).removeProperty(p);
          inlineStyleOf(el).setProperty(p, f.props[p]);
          if (inlineStyleOf(el).getPropertyValue(p) === '') continue;

          let value = boxSides(p, computed.getPropertyValue(p) || f.props[p]);
          if (/^(initial|unset|revert|revert-layer)$/i.test(value) && saved.computed) value = saved.computed;
          else if (/^currentcolor$/i.test(value)) value = computed.color;
          else if (/^inherit$/i.test(value) && el.parentElement) {
            value = global.getComputedStyle(el.parentElement).getPropertyValue(p) || value;
          }

          const composite = f.composite === 'auto' ? this._composite : f.composite;
          if (composite !== 'replace') value = addValues(saved.computed, value);
          stops[p].push({ at: f.computedOffset, value, easing: f.easing });
        }

        inlineStyleOf(el).removeProperty(p);
        if (saved.value) inlineStyleOf(el).setProperty(p, saved.value, saved.priority);
      }

      return stops;
    }

    _resample() {
      const progress = this._progress;
      this._restoreInline();
      this._progress = undefined;
      this._sample(progress);
    }

    // progress: eased, or null when not in effect
    _sample(progress) {
      const el = this._target;
      if (!el || typeof el.nodeType !== 'number' || (this._pseudo && !this._node())) return;

      if (!this._installed) {
        if (progress === null) return;
        this._install();
      }

      if (progress === this._progress) return;

      this._progress = progress;
      if (this._engine) lh.waProgress(this._engine, this._id, progress === null ? NaN : progress);

      if (!this._own.length) return;
      if (progress === null) {
        this._restoreInline();
        return;
      }

      // the page wrote one of the properties since: its value is the underlying one now, read again with the base below
      if (this._inline && this._written) {
        const style = inlineStyleOf(el);

        if (this._own.some(p => style.getPropertyValue(p) !== this._written[p])) {
          for (const p of this._own)
            if (style.getPropertyValue(p) === this._written[p]) style.setProperty(p, this._inline[p].value, this._inline[p].priority);
          this._inline = null;
        }
      }

      if (!this._inline) {
        // before _inline is set: getComputedStyle resamples the effects that have one, this one too
        const computed = global.getComputedStyle(el);
        this._inline = {};

        for (const p of this._own) {
          this._inline[p] = {
            value: inlineStyleOf(el).getPropertyValue(p),
            priority: inlineStyleOf(el).getPropertyPriority(p),
            computed: boxSides(p, computed.getPropertyValue(p)),
          };
        }

        this._stops = this._ownStops(el);
      }

      this._written = {};

      for (const p of this._own) {
        inlineStyleOf(el).setProperty(p, this._ownValue(p, progress));
        this._written[p] = inlineStyleOf(el).getPropertyValue(p);
      }
    }
  }

  KeyframeEffect._ids = 0;

  class AnimationTimeline {
    constructor() {
      if (new.target === AnimationTimeline) throw new TypeError('Illegal constructor');
    }

    // on this prototype, as in Chrome; a scroll-driven timeline is inactive (below)
    get currentTime() { return this instanceof DocumentTimeline ? lh.now() - this._origin : null; }
    get duration() { return null; }
  }

  class DocumentTimeline extends AnimationTimeline {
    constructor(options) {
      super();
      const origin = options && options.originTime !== undefined ? +options.originTime : 0;
      if (!isFinite(origin)) throw new TypeError('originTime must be finite');

      this._origin = origin;
    }
  }

  const defaultTimeline = new DocumentTimeline();

  // Scroll-driven timelines construct, but stay inactive (currentTime null, as Chrome reports for a source that doesn't
  // scroll): animations on them wait instead of running on the clock. Pages that find the interfaces use them at once:
  // the stubs threw "Illegal constructor" and open.spotify.com's OverlayScrollbars brought up its error screen.
  class ScrollTimeline extends AnimationTimeline {
    constructor(options) {
      super();

      const o = options == null ? {} : options;
      const axis = o.axis === undefined ? 'block' : String(o.axis);
      if (!['block', 'inline', 'x', 'y'].includes(axis)) {
        throw new TypeError(`The provided value '${axis}' is not a valid enum value of type ScrollAxis.`);
      }

      this._source = o.source === undefined ? document.scrollingElement : o.source;
      this._axis = axis;
    }

    get source() { return this._source; }
    get axis() { return this._axis; }
  }

  class ViewTimeline extends ScrollTimeline {
    constructor(options) {
      const o = options == null ? {} : options;
      super({ axis: o.axis });
      this._subject = o.subject === undefined ? null : o.subject;
      this._source = null;
    }

    get subject() { return this._subject; }
    get startOffset() { return null; }
    get endOffset() { return null; }
  }

  function timeValue(v) {
    if (!v || typeof v !== 'object' || typeof v.to !== 'function') return +v;
    if (v.unit === 'number') return v.value;
    if (v.unit !== 'ms' && v.unit !== 's') throw new TypeError('A time is a number or a CSS time');
    return v.to('ms').value;
  }

  let inlineRefreshing = false;

  lh.animatedInline = el => {
    if (inlineRefreshing || !Animation._list.length) return;

    inlineRefreshing = true;

    try {
      for (const a of Animation._list) {
        const e = a._effect;
        if (e && e._target === el && e._inline && e._own.length) e._resample();
      }
    } finally {
      inlineRefreshing = false;
    }
  };

  class AnimationPlaybackEvent extends Event {
    constructor(type, init) {
      if (arguments.length < 1) {
        throw lh.bindingError(TypeError, "Failed to construct 'AnimationPlaybackEvent': ", "1 argument required, but only 0 present.");
      }
      super(type, init = lh.evDict(init, new.target));
      init = init || {};

      lh.ro(this, 'currentTime').currentTime = init.currentTime === undefined ? null : init.currentTime;
      lh.ro(this, 'timelineTime').timelineTime = init.timelineTime === undefined ? null : init.timelineTime;
    }
  }

  class Animation extends EventTarget {
    // in composite order
    static _list = [];
    static _ticking = false;

    constructor(effect, timeline) {
      super();

      this.id = '';
      this.onfinish = null;
      this.oncancel = null;
      this.onremove = null;

      this._effect = null;
      this._timeline = timeline === undefined ? defaultTimeline : timeline;
      this._start = null;
      this._hold = null;
      this._rate = 1;
      this._pendingRate = null;
      this._task = null;
      this._previous = null;
      this._replace = 'active';
      this._finishQueued = false;
      this._isFinished = false;

      this._newReady();
      this._readyResolve(this);
      this._newFinished();

      if (effect !== undefined) this.effect = effect;
    }

    _newReady() {
      this._ready = new Promise((res, rej) => {
        this._readyResolve = res;
        this._readyReject = rej;
      });

      this._ready.catch(() => { });
    }

    _newFinished() {
      this._finished = new Promise((res, rej) => {
        this._finishedResolve = res;
        this._finishedReject = rej;
      });

      this._finished.catch(() => { });
      this._isFinished = false;
    }

    get ready() { return this._ready; }
    get finished() { return this._finished; }
    get pending() { return this._task !== null; }
    get replaceState() { return this._replace; }
    get timeline() { return this._timeline; }

    set timeline(v) {
      if (v === undefined) v = null;
      if (v === this._timeline) return;

      const previous = this.currentTime;
      this._timeline = v;

      if (this._start !== null) this._hold = null;
      if (v === null) {
        if (previous !== null) this._hold = previous;
      } else if (this._hold !== null && this._start === null && this.playState !== 'paused' && !this._task) this._task = 'play';

      this._updateFinished(false, false);
      this._apply();
      if (v) this._wake();
    }

    get effect() { return this._effect; }

    set effect(e) {
      if (e === undefined) e = null;
      if (e === this._effect) return;
      if (e !== null && !(e instanceof AnimationEffect)) {
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'effect' property on 'Animation': ",
          "The provided value is not of type 'AnimationEffect'.",
        );
      }

      if (this._effect) {
        this._effect._uninstall();
        this._effect._animation = null;
      }

      if (e && e._animation) e._animation.effect = null;
      this._effect = e;
      if (e) e._animation = this;

      this._updateFinished(false, false);
      this._apply();
    }

    _timelineTime() {
      const t = this._timeline;
      return t ? t.currentTime : null;
    }

    _end() {
      return this._effect ? this._effect._state().end : 0;
    }

    get startTime() { return this._start; }

    set startTime(v) {
      v = v === null || v === undefined ? null : timeValue(v);
      if (v !== null && !isFinite(v)) throw new TypeError('startTime must be finite');

      const time = this._timelineTime();
      if (time === null && v !== null) this._hold = null;

      const previous = this.currentTime;
      this._applyPendingRate();
      this._start = v;

      if (v !== null) {
        if (this._rate !== 0) this._hold = null;
      } else this._hold = previous;

      if (this._task) {
        this._task = null;
        this._readyResolve(this);
      }

      this._updateFinished(true, false);
      this._apply();
    }

    get currentTime() {
      if (this._hold !== null) return this._hold + 0;

      const time = this._timelineTime();
      if (time === null || this._start === null) return null;

      return (time - this._start) * this._rate + 0;
    }

    _seek(v) {
      const time = this._timelineTime();
      if (this._hold !== null || this._start === null || time === null || this._rate === 0) this._hold = v;
      else this._start = time - v / this._rate;

      if (time === null) this._start = null;
      this._previous = null;
    }

    set currentTime(v) {
      if (v === null || v === undefined) {
        if (this.currentTime !== null) throw new TypeError('The current time of a running animation can\'t be cleared');
        return;
      }

      v = timeValue(v);
      if (!isFinite(v)) throw new TypeError('currentTime must be finite');

      this._seek(v);

      if (this._task === 'pause') {
        this._hold = v;
        this._applyPendingRate();
        this._start = null;
        this._task = null;
        this._readyResolve(this);
      }

      this._updateFinished(true, false);
      this._apply();
    }

    get playbackRate() { return this._rate; }

    set playbackRate(v) {
      v = +v;
      if (!isFinite(v)) throw new TypeError('playbackRate must be finite');

      this._pendingRate = null;
      const previous = this.currentTime;
      this._rate = v;
      if (previous !== null) lh.ro(this, 'currentTime').currentTime = previous;
    }

    _applyPendingRate() {
      if (this._pendingRate !== null) {
        this._rate = this._pendingRate;
        this._pendingRate = null;
      }
    }

    get playState() {
      const time = this.currentTime;
      if (time === null && this._task === null) return 'idle';
      if (this._task === 'pause' || (this._start === null && this._task !== 'play')) return 'paused';

      if (time !== null) {
        const rate = this._pendingRate !== null ? this._pendingRate : this._rate;
        if ((rate > 0 && time >= this._end()) || (rate < 0 && time <= 0)) return 'finished';
      }

      return 'running';
    }

    _track() {
      if (!Animation._list.includes(this)) {
        if (Animation._list.length >= 32) Animation._prune();
        Animation._list.push(this);
      }
    }

    _wake() {
      this._track();
      if (Animation._ticking) return;

      Animation._ticking = true;

      // timers also run in a tab without frames
      const frame = requestAnimationFrame(Animation._tick);
      Animation._timer = setTimeout(() => {
        cancelAnimationFrame(frame);
        Animation._tick();
      }, 250);
    }

    static _tick() {
      clearTimeout(Animation._timer);
      Animation._ticking = false;

      for (const a of Animation._list.slice()) {
        if (a._task) a._commit();
        a._updateFinished(false, false);
        a._apply();
      }

      Animation._replaced();
    }

    static _replaced() {
      const done = Animation._list.filter(a => a._replace === 'active' && a.playState === 'finished' && a._effect && a._effect._target);
      if (done.length < 2) return;

      const covered = new Map();
      const removed = [];

      for (let i = done.length - 1; i >= 0; i--) {
        const a = done[i];
        const target = a._effect._target;
        if (a._effect._state().transformed === null) continue;

        const seen = covered.get(target) || new Set();
        const props = a._effect._properties();

        if (props.size && [...props].every(p => seen.has(p))) {
          a._replace = 'removed';
          a._effect._uninstall();
          a._remove();
          removed.unshift(a);
        }

        for (const p of props)
          seen.add(p);
        covered.set(target, seen);
      }

      for (const a of removed)
        a._queue('remove');
    }

    _relevant() {
      if (!this._effect) return false;
      const s = this._effect._state();
      const rate = this._rate;

      if (s.transformed !== null) return true;
      return (s.phase === 'before' && rate >= 0) || s.phase === 'active' || (s.phase === 'after' && rate < 0) || this._task !== null;
    }

    _remove() {
      const i = Animation._list.indexOf(this);
      if (i >= 0) Animation._list.splice(i, 1);
    }

    static _prune() {
      const list = Animation._list;
      for (let i = list.length - 1; i >= 0; i--) {
        const a = list[i];
        const e = a._effect;
        const el = e && e._target;

        if (el && typeof el.nodeType === 'number' && !lh.connected(el) && (e._t.iterations === Infinity || a.playState !== 'running')) {
          e._uninstall();
          list.splice(i, 1);
        }
      }
    }

    _queue(type) {
      const init = { currentTime: type === 'cancel' ? null : this.currentTime, timelineTime: this._timelineTime() };
      Promise.resolve().then(() => dispatchEvent(this, new AnimationPlaybackEvent(type, init)));
    }

    _apply() {
      const e = this._effect;
      if (!e) return;
      if (!e._sample) return;

      const s = e._state();
      const repeats = e._iterationComposite === 'accumulate' && isFinite(s.iteration) ? s.iteration : 0;
      e._sample(s.transformed === null || Number.isNaN(s.transformed) ? null : s.transformed + repeats);

      const relevant = s.transformed !== null || this._task !== null || this.playState === 'running' || this.playState === 'paused';

      if (relevant) {
        if (this.playState === 'running' || this._task) this._wake();
        else this._track();
      } else if (this._replace === 'active') {
        e._uninstall();
        this._remove();
      }
    }

    _commit() {
      const ready = this._timelineTime();
      if (ready === null) return;

      if (this._task === 'play') {
        if (this._hold !== null) {
          this._applyPendingRate();
          this._start = this._rate === 0 ? ready : ready - this._hold / this._rate;
          if (this._rate !== 0) this._hold = null;
        } else if (this._start !== null && this._pendingRate !== null) {
          const time = (ready - this._start) * this._rate;
          this._applyPendingRate();
          if (this._rate === 0) this._hold = time;
          else this._start = ready - time / this._rate;
        }
      } else if (this._task === 'pause') {
        if (this._start !== null && this._hold === null) this._hold = (ready - this._start) * this._rate;
        this._applyPendingRate();
        this._start = null;
      }

      this._task = null;
      this._readyResolve(this);
    }

    _updateFinished(didSeek, sync) {
      const time = this._timelineTime();
      const unconstrained = didSeek ? this.currentTime : this._start === null || time === null ? null : (time - this._start) * this._rate;
      const end = this._end();

      if (unconstrained !== null && this._start !== null && !this._task) {
        if (this._rate > 0 && unconstrained >= end) {
          this._hold = didSeek ? unconstrained : this._previous === null ? end : Math.max(this._previous, end);
        } else if (this._rate < 0 && unconstrained <= 0) {
          this._hold = didSeek ? unconstrained : this._previous === null ? 0 : Math.min(this._previous, 0);
        } else if (this._rate !== 0 && time !== null) {
          if (didSeek && this._hold !== null) this._start = time - this._hold / this._rate;
          this._hold = null;
        }
      }

      this._previous = this.currentTime;
      const finished = this.playState === 'finished' && !this._task;

      if (finished && !this._finishQueued) {
        this._finishQueued = true;

        const finish = () => {
          this._finishQueued = false;
          if (this.playState !== 'finished' || this._task) return;
          this._isFinished = true;
          this._finishedResolve(this);
          this._queue('finish');
        };

        if (sync) finish();
        else Promise.resolve().then(finish);
      } else if (!finished && this._isFinished) this._newFinished();
    }

    _play(autoRewind) {
      const time = this.currentTime;
      const end = this._end();
      const rate = this._pendingRate !== null ? this._pendingRate : this._rate;

      let seek = null;

      if (rate > 0 && autoRewind && (time === null || time < 0 || time >= end)) seek = 0;
      else if (rate < 0 && autoRewind && (time === null || time <= 0 || time > end)) {
        if (end === Infinity) throw new DOMException('Cannot play a reversed animation of infinite length', 'InvalidStateError');
        seek = end;
      } else if (rate === 0 && time === null) seek = 0;

      // a scroll-driven animation starts where its timeline is, once it is active (Chrome's auto-aligned start time):
      // on the inactive one it stays a pending play with no current time instead of holding 0 (that showed its end
      // state at once, "finished", with fill)
      if (this._timeline instanceof ScrollTimeline) {
        if (this._task === 'play' && this._hold === null) return;
        if (this._task === null) this._newReady();
        this._start = null;
        this._hold = null;
        this._task = 'play';
        this._updateFinished(false, false);
        this._apply();
        return;
      }

      if (seek !== null) {
        this._start = null;
        this._hold = seek;
      }

      const aborted = this._task === 'pause';
      if (this._hold !== null) this._start = null;

      if (this._hold === null && seek === null && !aborted && this._pendingRate === null) return;

      if (this._task === null) this._newReady();
      this._task = 'play';

      this._updateFinished(false, false);
      this._apply();
      this._wake();
    }

    play() {
      this._play(true);
    }

    pause() {
      if (this._task === 'pause' || this.playState === 'paused') return;

      let seek = null;

      if (this.currentTime === null) {
        if (this._rate >= 0) seek = 0;
        else {
          const end = this._end();
          if (end === Infinity) throw new DOMException('Cannot pause a reversed animation of infinite length', 'InvalidStateError');
          seek = end;
        }
      }

      if (seek !== null) this._hold = seek;

      if (this._task === null) this._newReady();
      this._task = 'pause';

      this._updateFinished(false, false);
      this._apply();
      this._wake();
    }

    finish() {
      const rate = this._pendingRate !== null ? this._pendingRate : this._rate;
      const end = this._end();

      if (rate === 0 || (rate > 0 && end === Infinity)) throw new DOMException('Cannot finish this animation', 'InvalidStateError');

      this._applyPendingRate();
      const limit = this._rate > 0 ? end : 0;
      this._seek(limit);

      const time = this._timelineTime();
      if (this._start === null && time !== null) this._start = time - limit / this._rate;

      if (this._task === 'pause' && this._start !== null) {
        this._hold = null;
        this._task = null;
        this._readyResolve(this);
      }

      if (this._task === 'play' && this._start !== null) {
        this._task = null;
        this._readyResolve(this);
      }

      this._updateFinished(true, true);
      this._apply();
    }

    cancel() {
      const wasIdle = this.playState === 'idle';
      if (!wasIdle) {
        if (this._task) {
          this._task = null;
          this._readyReject(new DOMException('The animation was cancelled', 'AbortError'));
          this._newReady();
          this._readyResolve(this);
        }

        this._finishedReject(new DOMException('The animation was cancelled', 'AbortError'));
        this._newFinished();
        this._queue('cancel');
      }

      this._start = null;
      this._hold = null;
      this._previous = null;
      this._remove();

      if (this._effect) {
        this._effect._sample(null);
        this._effect._uninstall();
      }
    }

    updatePlaybackRate(rate) {
      rate = +rate;
      if (!isFinite(rate)) throw new TypeError('playbackRate must be finite');

      this._pendingRate = rate;
      const state = this.playState;
      if (this._task) return;

      if (state === 'idle' || state === 'paused') this._applyPendingRate();
      else if (state === 'finished') {
        const time = this._timelineTime();
        const unconstrained = time === null || this._start === null ? null : (time - this._start) * this._rate;
        this._applyPendingRate();
        if (this._rate === 0) this._start = time;
        else if (unconstrained !== null) this._start = time - unconstrained / this._rate;

        this._updateFinished(false, false);
        this._apply();
      } else this._play(false);
    }

    reverse() {
      if (this._timelineTime() === null) throw new DOMException('The animation has no active timeline', 'InvalidStateError');

      const original = this._pendingRate;
      this._pendingRate = 0 - (original !== null ? original : this._rate);

      try {
        this._play(true);
      } catch (e) {
        this._pendingRate = original;
        throw e;
      }
    }

    commitStyles() {
      const e = this._effect;
      if (!e || !e._target) return;

      const el = e._target;
      if (e._pseudo || !el.style) throw new DOMException('The target has no style attribute', 'NoModificationAllowedError');
      if (!lh.connected(el) || !lh.hasBox(el)) throw new DOMException('Target element is not rendered', 'InvalidStateError');

      const list = Animation._list;
      const over = list.slice(list.indexOf(this) + 1).filter(a => a._effect && a._effect._target === el && a._effect._installed);
      if (list.includes(this)) {
        for (const a of over)
          a._effect._sample(null);
      } else if (e._state().transformed !== null) this._apply();

      const computed = global.getComputedStyle(el);
      const values = [...e._properties()].map(p => [p, computed.getPropertyValue(logicalSizes[p] || p)]);

      for (const a of over)
        a._apply();

      for (const [p, v] of values) {
        if (e._inline && e._inline[p]) e._inline[p] = Object.assign(e._inline[p], { value: v, priority: '' });
        else inlineStyleOf(el).setProperty(p, v);
      }
    }

    persist() {
      const removed = this._replace === 'removed';
      this._replace = 'persisted';

      if (removed) {
        this._track();
        this._apply();
      }
    }

    get overallProgress() {
      if (!this._effect || this.currentTime === null) return null;

      const end = this._end();
      if (end === 0) return this.currentTime < 0 ? 0 : 1;
      return Math.min(Math.max(this.currentTime / end, 0), 1);
    }
  }

  // shadow trees are flattened into their hosts; scripts still see standard light trees.
  // With shadowRoots at 0 the engine tree is the light tree and the fast paths apply.
  let shadowRoots = 0;
  let distributing = false;

  // The engine's own insert and remove, for everything here that is not a page's call of those two methods. A page may
  // replace Node.prototype.insertBefore and removeChild: github.com does, to ignore a call whose node is not a child of
  // `this` by its parentNode. Chrome's other DOM methods never go through such a replacement. Here they did, and since a
  // shadow tree is flattened into its host, a shadow child is removed from the host while its parentNode is the root:
  // replaceChildren() and textContent on a shadow root left every old child in place, and a <relative-time> grew by one
  // more text each minute.
  let ownInsertBefore = null;
  let ownRemoveChild = null;

  // the insert of the Node.insertBefore() below, without its argument checks
  let hookedInsert = null;

  // No ShadowRoot exists while shadowRoots is 0 (attachShadow() counts each it makes), so the instanceof and the _shadow
  // look-ups, an eighth of appendChild() + remove(), are left out then
  function insertInto(p, node, ref) {
    if ((shadowRoots !== 0 && p instanceof ShadowRoot) || p === document) return p.insertBefore(node, ref);
    if (xmlMade && xmlDocs.has(p)) return xmlMethods.insertBefore.call(p, node, ref);
    return (ownInsertBefore || Node.prototype.insertBefore).call(p, node, ref);
  }

  // Before anything is removed: a call that throws leaves the tree as it was. A node without children contains nothing.
  function checkNoCycle(p, node, method, iface) {
    const inner = p instanceof ShadowRoot ? p.host : p;
    if (node === inner || (lh.edgeChild(node, false) !== null && physicallyContains(node, inner))) {
      throw new DOMException(
        `Failed to execute '${method}' on '${iface}': The new child element contains the parent.`,
        'HierarchyRequestError',
      );
    }
  }

  function checkReplace(p, node, old) {
    if (!isNode(node)) {
      throw lh.bindingError(TypeError, "Failed to execute 'replaceChild' on 'Node': ", "parameter 1 is not of type 'Node'.");
    }
    if (!isNode(old)) {
      throw lh.bindingError(TypeError, "Failed to execute 'replaceChild' on 'Node': ", "parameter 2 is not of type 'Node'.");
    }

    checkNoCycle(p, node, 'replaceChild', 'Node');
    if (old.parentNode !== p) {
      throw new DOMException(
        "Failed to execute 'replaceChild' on 'Node': The node to be replaced is not a child of this node.",
        'NotFoundError',
      );
    }
  }

  function removeFrom(p, node) {
    if ((shadowRoots !== 0 && p instanceof ShadowRoot) || p === document) return p.removeChild(node);
    if (xmlMade && xmlDocs.has(p)) return xmlMethods.removeChild.call(p, node);
    return (ownRemoveChild || Node.prototype.removeChild).call(p, node);
  }

  // The focused element leaves the document, or is put elsewhere in it: it gets change, blur and focusout while it is still
  // in its place and activeElement is body already, as in Chrome. What a handler focuses in there loses the focus silently.
  // focusSeen: false while nothing has had the focus since the last look, so a removal costs no native call then.
  let focusSeen = false;
  let keepFocus = false;

  // moveBefore()
  lh.movingKept = (fn) => {
    const was = keepFocus;
    keepFocus = true;
    try {
      return fn();
    } finally {
      keepFocus = was;
    }
  };

  function focusUnder(node, inside) {
    const el = lh.activeElement();
    if (el === null) {
      focusSeen = false;
      return false;
    }

    for (let n = el; n;) {
      if (n === node && !inside) return true;
      const p = shadowRoots !== 0 ? lightParent(n) : lh.parent(n);
      if (p === node) return true;

      n = shadowRoots !== 0 && p instanceof ShadowRoot ? p.host : p;
    }

    return false;
  }

  // inside: only what node contains goes. A host whose light children go keeps the focus of its shadow tree.
  function blurRemoved(node, inside) {
    if (distributing || keepFocus || !focusUnder(node, inside)) return false;

    lh.blurRemoved(false);
    if (focusUnder(node, inside)) lh.blurRemoved(true);

    return true;
  }

  // the method the page called, for the error of the next removeChild()
  let removeName = '';

  function movedByBlur(name) {
    return new DOMException(
      "Failed to execute " + name +
        ": The node to be removed is no longer a child of this node. Perhaps it was moved in a 'blur' event handler?",
      'NotFoundError',
    );
  }

  function isLightChildOf(host, n) {
    return shadowRoots !== 0 && !!host._shadow && host._shadow._light.includes(n);
  }

  function lightParent(n) {
    const p = lh.parent(n);
    if (!shadowRoots || !p) return p;

    const h = n._slotHost;
    if (h && isLightChildOf(h, n)) return h;
    if (p._shadow && !isLightChildOf(p, n)) return p._shadow;

    return p;
  }

  function isSlot(n) {
    return lh.nodeType(n) === 1 && lh.tagName(n) === 'slot';
  }

  function lightChildren(n) {
    if (!shadowRoots) return lh.childNodes(n);
    if (n._shadow) return n._shadow._light.filter(l => lightParent(l) === n);

    const kids = lh.childNodes(n);

    // a slot's own children are its fallback content
    if (isSlot(n)) return kids.filter(k => !(k._slotHost && isLightChildOf(k._slotHost, k)));

    return kids;
  }

  // the child nodes of any node as an Array, which stays as it is while they are moved
  function childrenNow(n) {
    return isNode(n) ? lightChildren(n) : [...n.childNodes];
  }

  lh.childrenNow = childrenNow;

  function lightSensitive(n) {
    if (!shadowRoots) return false;
    if (n._shadow || n._slotHost) return true;

    const p = lh.parent(n);
    return !!p && (!!p._shadow || isSlot(p));
  }

  function lightSibling(n, dir) {
    if (!lightSensitive(n)) return lh.sibling(n, dir);

    const p = lightParent(n);
    if (!p) return null;

    const list = p instanceof ShadowRoot ? p.childNodes : lightChildren(p);
    const i = list.indexOf(n);

    return i < 0 ? null : list[i + dir] || null;
  }

  function inLightTreeOf(scope, n) {
    if (!shadowRoots) return true;
    if (scope === document && !(n instanceof ShadowRoot)) return lh.treeScope(n) === 0;

    for (let c = n; c;) {
      if (c === scope) return true;
      const p = lightParent(c);
      if (p instanceof ShadowRoot) return p === scope;

      c = p;
    }

    return scope === document;
  }

  // the engine's "'x' is not a valid selector." gets Chrome's prefix naming the method and the interface
  function selectorError(e, method, self) {
    if (!(e instanceof DOMException) || e.name !== 'SyntaxError' || !/ is not a valid selector\.$/.test(e.message)) return e;

    const iface = self instanceof Element ? 'Element' : self && self.nodeType === 9 ? 'Document' : 'DocumentFragment';
    return new DOMException("Failed to execute '" + method + "' on '" + iface + "': " + e.message, 'SyntaxError');
  }

  function scopeIdOf(scope) {
    return scope === document ? 0 : scope instanceof ShadowRoot ? scope._scopeId : lh.treeScope(scope);
  }

  function lightQueryAll(scope, root, sel) {
    return shadowRoots ? lh.queryAll(root, sel, false, scopeIdOf(scope)) : lh.queryAll(root, sel, false);
  }

  function lightQueryOne(scope, root, sel) {
    return shadowRoots ? lh.queryAll(root, sel, true, scopeIdOf(scope)) : lh.queryAll(root, sel, true);
  }

  function physicallyContains(a, b) {
    for (let n = b; n; n = lh.parent(n))
      if (n === a) return true;
    return false;
  }

  // slotchange goes to a slot once after its nodes changed, however many of them did
  const slotChanges = new Set();

  function signalSlotChange(slot) {
    if (!slotChanges.size) {
      Promise.resolve().then(() => {
        const list = [...slotChanges];
        slotChanges.clear();
        for (const s of list)
          dispatchEvent(s, trust(new Event('slotchange', { bubbles: true })));
      });
    }
    slotChanges.add(slot);
  }

  function leaveLightTree(n) {
    if (!shadowRoots || distributing) return;

    const p = lh.parent(n);
    if (n._slotHost && p && isSlot(p)) signalSlotChange(p);

    const h = n._slotHost || (p && p._shadow ? p : null);
    if (h && h._shadow) {
      const i = h._shadow._light.indexOf(n);
      if (i >= 0) h._shadow._light.splice(i, 1);
    }

    n._slotHost = undefined;
  }

  // Before node, or what is in it, leaves a shadow tree: the light children in its slots stay the host's, so they go back
  // to it. The root, whose _distribute() then finds them another slot; null when there are none.
  function freeSlotted(node) {
    if (shadowRoots === 0 || distributing) return null;

    const list = lh.slottedIn(node);
    if (list === null) return null;

    const host = list[0]._slotHost;
    if (!host || !host._shadow) return null;

    const freed = new Set(list);
    const light = host._shadow._light;
    let next = null;

    for (let i = light.length - 1; i >= 0; i--) {
      const n = light[i];
      if (freed.has(n)) {
        n._slotHost = undefined;
        lh.shadowMark(n, 0, false);
        lh.insertBefore(host, n, next);
      } else if (lh.parent(n) !== host) continue;

      next = n;
    }

    return host._shadow;
  }

  // Node.insertBefore() after its argument checks; t: the node's type
  function coreInsert(p, node, ref, t) {
    if (ref != null && !isNode(ref)) {
      throw lh.bindingError(TypeError, "Failed to execute 'insertBefore' on 'Node': ", "parameter 2 is not of type 'Node'.");
    }

    let at = ref || null;
    if (at && lh.parent(at) !== p) {
      if (isLightChildOf(p, at)) at = null;
      else {
        throw new DOMException(
          "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.",
          'NotFoundError',
        );
      }
    }

    if (focusSeen && t === 1 && lh.parent(node) && !physicallyContains(node, p)) {
      const from = lh.parent(node);
      if (blurRemoved(node, false)) {
        if (lh.parent(node) !== from) throw movedByBlur("'insertBefore' on 'Node'");

        // a handler took the place away: the node has left the old one all the same
        const lost = at !== null && lh.parent(at) !== p;
        if (lost || physicallyContains(node, p)) {
          removeFrom(from, node);
          throw lost
            ? new DOMException(
              "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.",
              'NotFoundError',
            )
            : new DOMException(
              "Failed to execute 'insertBefore' on 'Node': The new child element contains the parent.",
              'HierarchyRequestError',
            );
        }
      }
    }

    if (openPopovers.size && lh.parent(node)) {
      for (const el of [...openPopovers])
        if (node.contains(el)) hidePopoverEl(el, null, true);
    }

    // moves into slots aren't DOM changes
    let target = null;
    let added = null;
    let prev = null;
    if (mutationObservers !== 0 && !distributing) {
      if (t !== 11 && lh.parent(node)) recordRemoval(node);

      target = p._shadow && p._shadow._inserting ? p._shadow : p;
      added = t === 11 ? lh.childNodes(node) : [node];
      prev = ref ? ref.previousSibling : target.lastChild;
      if (prev === node) prev = node.previousSibling;
    }

    leaveLightTree(node);

    if (shadowRoots) {
      const root = p._shadow && p._shadow._inserting && !distributing ? p._shadow : null;
      const scope = root ? root._scopeId : 0;

      if (t === 11) {
        for (const c of lh.childNodes(node))
          lh.shadowMark(c, scope, distributing);
      } else lh.shadowMark(node, scope, distributing);
    }

    // a fragment is empty after the insert: its scripts are found before
    const fragScripts = t === 11 && !parserInserting && lh.connected(p) ? collectScripts(node) : null;

    const rh = lh.rangeHooks;
    let count = 1;
    if (rh !== null) {
      if (t !== 11 && lh.parent(node)) rh.removing(node);
      if (t === 11) count = lh.childNodes(node).length;
    }

    // distributing: a light child moved into its slot, which the engine restyles as a move into a slot
    const r = lh.insertBefore(p, node, at, distributing);
    if (!r) throw new DOMException('The operation would yield an incorrect node tree.', 'HierarchyRequestError');

    // r: 1 | 2 in the document | 4 a script, link or style may have come (true: a no-op move)
    const connected = r === true ? lh.connected(p) : (r & 2) !== 0;
    const flags = r === true ? (connected ? 6 : 1) : r;
    const scripts = fragScripts !== null ? fragScripts : t === 1 && !parserInserting && (flags & 6) === 6 ? collectScripts(node) : null;

    if (rh !== null && count) rh.inserted(shadowRoots ? lh.parent(at || node) || p : p, at, count);

    if (scripts) {
      for (const s of scripts)
        runScript(s, true);
    }

    if (added !== null && added.length) queueChildList(target, added, null, prev, ref || null);

    // for the insertBefore hook; a script run above may have moved this node
    insertConnected = scripts !== null && scripts.length ? lh.connected(p) : connected;
    insertFlags = flags;

    return node;
  }

  // the root element of each createHTMLDocument() document and the like, the fragment of an XML one -> that document
  const detachedRoots = new WeakMap();
  // an order for trees that have none: it only has to stay the same
  const treeNumbers = new WeakMap();
  let treesSeen = 0;

  function treeNumber(root) {
    let n = treeNumbers.get(root);
    if (n === undefined) treeNumbers.set(root, n = ++treesSeen);
    return n;
  }

  class Node extends EventTarget {
    constructor() {
      super();
      throw new TypeError('Illegal constructor');
    }

    get nodeType() {
      const t = lh.nodeType(this);
      return xmlMade && (t === 3 || t === 8) && this._kind ? this._kind.type : t;
    }

    get nodeName() {
      const t = lh.nodeType(this);
      if (t === 1) return elementName(this, lh.tagName(this));
      if (xmlMade && this._kind) return this._kind.target || '#cdata-section';
      return t === 3 ? '#text' : t === 8 ? '#comment' : '#document-fragment';
    }

    get parentNode() {
      const p = lightParent(this);
      if (p === null) return this === lh.root() ? document : madeDocument(this);
      return xmlMade && lh.isNode(p) && lh.nodeType(p) === 11 ? detachedRoots.get(p) || p : p;
    }

    get parentElement() {
      const p = lightParent(this);
      return p && p.nodeType === 1 ? p : null;
    }

    get childNodes() {
      if (isNode(this)) return lh.liveList(this, LIST_CHILD_NODES);
      cacheOwner(this);
      return queryList(() => [], false);
    }

    get firstChild() {
      if (shadowRoots && (this._shadow || isSlot(this))) {
        const c = lightChildren(this);
        return c.length ? c[0] : null;
      }
      return lh.edgeChild(this, false);
    }

    get lastChild() {
      if (shadowRoots && (this._shadow || isSlot(this))) {
        const c = lightChildren(this);
        return c.length ? c[c.length - 1] : null;
      }
      return lh.edgeChild(this, true);
    }

    get nextSibling() { return lightSibling(this, 1); }
    get previousSibling() { return lightSibling(this, -1); }

    // a node in a document of createHTMLDocument() and the like belongs to that document
    get ownerDocument() {
      // an Attr is no engine node: its element's document
      if (this instanceof Attr) return this.ownerElement ? this.ownerElement.ownerDocument : document;

      if (lh.connected(this)) return document;

      let n = this;
      for (let p = lh.parent(n); p; p = lh.parent(n))
        n = p;

      return detachedRoots.get(n) || document;
    }

    get isConnected() { return lh.connected(this) || inMadeDocument(this); }
    get baseURI() { return document.baseURI; }

    get textContent() {
      const t = lh.nodeType(this);
      if (t === 9) return null;

      if (!shadowRoots) return lh.text(this);

      let text = '';
      for (const c of lightChildren(this))
        if (lh.nodeType(c) !== 8) text += c.textContent;
      return text;
    }

    set textContent(v) {
      v = v == null ? '' : String(v);
      const t = lh.nodeType(this);

      if (t === 3 || t === 8) {
        setCharacterData(this, v);
        return;
      }

      if (shadowRoots && this._shadow) {
        replaceLightChildren(this, v === '' ? [] : [document.createTextNode(v)]);
        return;
      }

      if (focusSeen) blurRemoved(this, true);

      const root = freeSlotted(this);
      const removed = mutationObservers !== 0 ? lh.childNodes(this) : null;
      const gone = customElementRegistry.size ? connectedCustom(lh.childNodes(this)) : null;

      if (lh.rangeHooks !== null) lh.rangeHooks.replaced(this);
      lh.setText(this, v);
      if (root !== null) root._distribute();
      if (openPopovers.size) hideRemovedPopovers();

      fireDisconnected(gone);

      if (removed) queueChildList(this, lh.childNodes(this), removed, null, null);
    }

    get nodeValue() {
      const t = lh.nodeType(this);
      return t === 3 || t === 8 ? lh.data(this) : null;
    }

    set nodeValue(v) {
      const t = lh.nodeType(this);
      if (t === 3 || t === 8) setCharacterData(this, v == null ? '' : String(v));
    }

    hasChildNodes() {
      return this.firstChild !== null;
    }

    appendChild(node) {
      const t = node !== null && typeof node === 'object' ? lh.nodeTypeOf(node) : 0;
      if (t === 0) throw lh.bindingError(TypeError, "Failed to execute 'appendChild' on 'Node': ", "parameter 1 is not of type 'Node'.");

      if (hookedInsert !== null && this !== document && !(shadowRoots !== 0 && this instanceof ShadowRoot)) {
        return hookedInsert(this, node, null, t);
      }

      return insertInto(this, node, null);
    }

    insertBefore(node, ref) {
      const t = node !== null && typeof node === 'object' ? lh.nodeTypeOf(node) : 0;
      if (t === 0) throw lh.bindingError(TypeError, "Failed to execute 'insertBefore' on 'Node': ", "parameter 1 is not of type 'Node'.");

      return coreInsert(this, node, ref, t);
    }

    removeChild(node) {
      const name = removeName;
      removeName = '';
      if (!isNode(node)) {
        throw lh.bindingError(TypeError, "Failed to execute 'removeChild' on 'Node': ", "parameter 1 is not of type 'Node'.");
      }

      const parent = isLightChildOf(this, node) ? lh.parent(node) : this;
      if (!parent || lh.parent(node) !== parent) {
        throw new DOMException(
          "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
          'NotFoundError',
        );
      }

      if (focusSeen && blurRemoved(node, false) && lh.parent(node) !== parent) throw movedByBlur(name || "'removeChild' on 'Node'");

      if (mutationObservers !== 0 && !distributing) recordRemoval(node);
      if (lh.rangeHooks !== null) lh.rangeHooks.removing(node);
      leaveLightTree(node);

      if (!lh.removeChild(parent, node)) {
        throw new DOMException(
          "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
          'NotFoundError',
        );
      }

      if (openPopovers.size) hideRemovedPopovers();

      return node;
    }

    replaceChild(node, old) {
      if (xmlMade && xmlDocs.has(this)) return xmlReplaceChild(this, node, old);

      checkReplace(this, node, old);

      let next = old.nextSibling;
      if (next === node) next = node.nextSibling;

      removeFrom(this, old);
      insertInto(this, node, next);

      return old;
    }

    cloneNode(deep) {
      if (this instanceof Attr) return new Attr(this._key, this.value, null);

      const t = lh.nodeType(this);
      if (xmlMade && this._kind) {
        return t === 3 ? setKind(lh.createText(lh.data(this)), this._kind) : lh.createComment(lh.data(this), this._kind.target);
      }
      if (t === 3) return document.createTextNode(lh.data(this));
      if (t === 8) return document.createComment(lh.data(this));

      // whole subtree natively; null for scripts and templates, which are cloned below
      const copy = t === 11 && (!deep || xmlMade) ? null : lh.cloneTree(this, !!deep);
      // the native clone copies what was typed into the fields too
      if (copy !== null) {
        if (namesGiven) copyNames(this, copy, !!deep);

        if (customElementRegistry.size) {
          for (const e of lh.customCandidates(copy)) {
            const ctor = customElementRegistry.get(lh.getAttr(e, 'is') || lh.tagName(e));
            if (ctor && !e._upgraded) upgradeElement(e, ctor);
          }
        }
        return copy;
      }

      if (t === 11) {
        const f = document.createDocumentFragment();
        if (deep) {
          for (const c of childrenNow(this))
            f.appendChild(c.cloneNode(true));
        }
        return f;
      }

      // attributes first, so attributeChangedCallback sees them
      const tag = lh.tagName(this);
      const el = lh.createElement(tag);
      if (namesGiven) copyNames(this, el, false);

      const a = lh.attrs(this);
      for (let i = 0; i < a.length; i += 2)
        lh.setAttr(el, a[i], a[i + 1]);

      if (tag === 'script') {
        lh.setText(el, lh.data(this));
        if (this._scriptRun) el._scriptRun = true;
      } else if (deep) {
        for (const c of childrenNow(this))
          lh.insertBefore(el, c.cloneNode(true), null);
      }

      if (deep && tag === 'template' && this._content) {
        const to = el.content;
        for (const c of childrenNow(this._content))
          to.appendChild(c.cloneNode(true));
      }

      const ctor = customElementRegistry.size ? customElementRegistry.get(lh.getAttr(el, 'is') || tag) : null;
      if (ctor) upgradeElement(el, ctor);

      return el;
    }

    contains(other) {
      if (other === null || other === undefined) return false;
      if (typeof other !== 'object' || !('nodeType' in other)) {
        throw lh.bindingError(TypeError, "Failed to execute 'contains' on 'Node': ", "parameter 1 is not of type 'Node'.");
      }

      if (!lh.isNode(other)) return other === this;

      let n = other;
      while (n) {
        if (n === this) return true;
        n = lightParent(n);
        if (n instanceof ShadowRoot) return false;
      }
      return false;
    }

    compareDocumentPosition(other) {
      if (other === this) return 0;
      if (!other || typeof other !== 'object' || !('nodeType' in other)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'compareDocumentPosition' on 'Node': ",
          "parameter 1 is not of type 'Node'.",
        );
      }

      const chain = (n) => {
        const a = [];
        for (; n; n = n.nodeType === 2 ? n.ownerElement : n.parentNode)
          a.push(n);
        return a.reverse();
      };

      const a = chain(this);
      const b = chain(other);
      if (!a.length || !b.length || a[0] !== b[0]) return 1 | 32 | (treeNumber(a[0] || this) < treeNumber(b[0] || other) ? 4 : 2);

      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i])
        i++;

      // contained by + following
      if (i === a.length) return 20;
      // contains + preceding
      if (i === b.length) return 10;
      if (a[i].nodeType === 2 || b[i].nodeType === 2) {
        return a[i].nodeType === 2 && b[i].nodeType !== 2 ? 4
          : b[i].nodeType === 2 && a[i].nodeType !== 2 ? 2
            : 4;
      }

      const kids = a[i - 1].childNodes;
      return Array.prototype.indexOf.call(kids, a[i]) < Array.prototype.indexOf.call(kids, b[i]) ? 4 : 2;
    }

    isSameNode(o) {
      return o === this;
    }

    isEqualNode(o) {
      if (!o || o.nodeType !== this.nodeType) return false;

      const t = this.nodeType;
      if (t === 3 || t === 4 || t === 8) return o.data === this.data;
      if (t === 7) return o.target === this.target && o.data === this.data;
      if (t === 10) return o.name === this.name && o.publicId === this.publicId && o.systemId === this.systemId;

      if (t === 11 || t === 9) {
        const a = this.childNodes;
        const b = o.childNodes;
        if (a.length !== b.length) return false;

        for (let i = 0; i < a.length; i++)
          if (!a[i].isEqualNode(b[i])) return false;

        return true;
      }

      if (t === 2) return o.namespaceURI === this.namespaceURI && o.localName === this.localName && o.value === this.value;
      if (o.outerHTML === this.outerHTML && !lh.hasNamespacedAttrs(this) && !lh.hasNamespacedAttrs(o)) return true;

      // the attributes may come in another order
      if (o.localName !== this.localName || o.namespaceURI !== this.namespaceURI) return false;

      const a = lh.attrs(this);
      const b = lh.attrs(o);
      if (a.length !== b.length) return false;

      for (let i = 0; i < a.length; i += 2) {
        let v = lh.attrNS(o, null, a[i]);

        // the prefix, a part of the key, doesn't count
        if (v === null && isAttrKey(a[i])) {
          const p = attrParts(null, a[i]);
          if (p.ns !== null) v = lh.attrNS(o, p.ns, p.local);
        }

        if (v !== a[i + 1]) return false;
      }

      const x = this.childNodes;
      const y = o.childNodes;
      if (x.length !== y.length || (!x.length && this.textContent !== o.textContent)) return false;

      for (let i = 0; i < x.length; i++)
        if (!x[i].isEqualNode(y[i])) return false;

      return true;
    }

    normalize() {
      for (let c = this.firstChild; c;) {
        if (c.nodeType !== 3) {
          if (c.nodeType === 1) c.normalize();
          c = c.nextSibling;
          continue;
        }

        let next = c.nextSibling;
        if (c.data === '') {
          removeFrom(this, c);
          c = next;
          continue;
        }

        let data = c.data;
        const merged = [];
        for (; next && next.nodeType === 3; next = next.nextSibling) {
          data += next.data;
          merged.push(next);
        }

        if (merged.length) {
          lh.ro(c, 'data').data = data;
          for (const n of merged)
            removeFrom(this, n);
        }

        c = next;
      }
    }

    // a slotted light child belongs to its host's tree
    getRootNode(options) {
      const composed = !!(options && options.composed);

      let n = this;
      for (let p; (p = lh.parent(n));) {
        if (n._slotHost && p !== n._slotHost) {
          n = n._slotHost;
          continue;
        }

        if (!composed && p._shadow && !p._shadow._light.includes(n)) return p._shadow;
        n = p;
      }

      if (lh.connected(this)) return document;

      const d = detachedRoots.get(n);
      return d !== undefined && (d._tree || d._root) === n ? d : n;
    }

    lookupNamespaceURI(prefix) {
      return lookupNamespace(this, prefix === null || prefix === undefined ? '' : String(prefix));
    }

    isDefaultNamespace(ns) {
      return lookupNamespace(this, '') === nsArg(ns);
    }

    lookupPrefix(ns) {
      ns = nsArg(ns);
      if (ns === null) return null;

      for (let el = namespaceScope(this); el; el = el.parentElement) {
        const a = lh.attrs(el);
        for (let i = 0; i < a.length; i += 2)
          if (a[i].startsWith(' 3xmlns:') && a[i + 1] === ns) return a[i].slice(8);
      }

      return null;
    }
  }

  // the element whose declarations a node is under
  function namespaceScope(node) {
    const t = node.nodeType;
    return t === 1 ? node : t === 2 ? node.ownerElement : t === 9 ? node.documentElement : t === 11 || t === 10 ? null : node.parentElement;
  }

  // prefix: '' for the default namespace
  function lookupNamespace(node, prefix) {
    const from = namespaceScope(node);
    if (!from) return null;

    if (prefix === 'xml') return XML_NS;
    if (prefix === 'xmlns') return XMLNS_NS;

    const xml = xmlDocOf(from);
    const key = prefix === '' ? ' 3xmlns' : ' 3xmlns:' + prefix;

    // an element's own namespace is only known in an HTML document
    if (prefix === '' && !xml) return from.namespaceURI;

    for (let el = from; el; el = el.parentElement) {
      const v = lh.attrNS(el, null, key);
      if (v !== null) return v || null;
    }

    return null;
  }

  // keeps per-node state out of Object.keys, for-in and JSON.stringify
  for (const k of ['_style', '_dataset', '_attrStyleMap', '_computed', '_cssAnimCache',
    '_sheet', '_sheets', '_relList', '_loadFired', '_scriptRun', '_explicitAsync', '_content',
    '_media', '_textTracks', '_remote', '_muted', '_volume', '_waSource', '_complete', '_failed', '_natural', '_files',
    '_modal', '_returnValue', '_popoverOpen', '_popoverOwner', '_popoverFocused', '_popoverHiding', '_popoverSource',
    '_popoverInvokerOf', '_pendingToggle', '_hrefAnim', '_targetAnim', '_classAnim', '_slotHost', '_scopeId', '_light',
    '_inserting', '_declarative', '_customError', '_attrMap', '_names', '_kind', '_userEdited', '_indeterminate']) {
    defProp(Node.prototype, k, {
      get() { return undefined; },
      set(v) { defProp(cacheOwner(this), k, { value: v, writable: true, configurable: true }); },
      configurable: true,
    });
  }

  // set on each custom element, read each time one comes or goes
  const upgradedKey = lh.privateSymbol('upgraded');
  defProp(Node.prototype, '_upgraded', {
    get() { return this[upgradedKey]; },
    set(v) { this[upgradedKey] = v; },
    configurable: true,
  });

  for (const [k, v] of Object.entries({
    ELEMENT_NODE: 1, ATTRIBUTE_NODE: 2, TEXT_NODE: 3, CDATA_SECTION_NODE: 4, PROCESSING_INSTRUCTION_NODE: 7, COMMENT_NODE: 8,
    DOCUMENT_NODE: 9, DOCUMENT_TYPE_NODE: 10, DOCUMENT_FRAGMENT_NODE: 11,
    DOCUMENT_POSITION_DISCONNECTED: 1, DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4,
    DOCUMENT_POSITION_CONTAINS: 8, DOCUMENT_POSITION_CONTAINED_BY: 16,
  })) {
    Node[k] = v;
    Node.prototype[k] = v;
  }

  function collectScripts(node) {
    const out = [];
    if (lh.tagName(node) === 'script') out.push(node);
    else if (lh.hasElementChild(node)) {
      for (const s of lh.queryAll(node, 'script'))
        if (!inTemplate(s)) out.push(s);
    }

    return out;
  }

  const hasScriptTag = /<script/i;

  function markScriptsStarted(node) {
    if (lh.nodeType(node) !== 3 && lh.nodeType(node) !== 8) {
      for (const s of collectScripts(node))
        s._scriptRun = true;
    }
  }

  let parserInserting = false;

  // set by Node.insertBefore(): whether the parent is in the document, and the flags of the native insert (lh.insertBefore)
  let insertConnected = false;
  let insertFlags = 0;

  function replaceLightChildren(host, nodes) {
    if (focusSeen) blurRemoved(host, true);

    for (const c of lightChildren(host))
      removeFrom(host, c);

    if (!nodes.length) return;
    if (nodes.length === 1) {
      insertInto(host, nodes[0], null);
      return;
    }

    const f = document.createDocumentFragment();
    for (const n of nodes)
      lh.insertBefore(f, n, null);
    insertInto(host, f, null);
  }

  // how many observers watch something
  let mutationObservers = 0;

  class MutationRecord {
    constructor(type, target, name, oldValue, added, removed, prev, next, ns) {
      lh.ro(this, 'type').type = type;
      lh.ro(this, 'target').target = target;

      this.addedNodes = makeNodeList(added || []);
      this.removedNodes = makeNodeList(removed || []);
      this.previousSibling = prev || null;
      this.nextSibling = next || null;
      this.attributeName = name;
      this.attributeNamespace = ns || null;
      lh.ro(this, 'oldValue').oldValue = oldValue;
    }
  }

  function observesSubtree(root, node) {
    if (node instanceof ShadowRoot) return false;
    if (root === document) return lh.connected(node) && inLightTreeOf(document, node);
    return typeof root.contains === 'function' && root.contains(node);
  }

  // On the node, [{ o: observer, r: registration }], all of them and those with subtree: as in the standard a node keeps
  // its observers alive, and an observer doesn't keep its nodes (a registration has a weak reference).
  const mutationRegs = lh.privateSymbol('mutationRegs');
  const subtreeRegs = lh.privateSymbol('subtreeRegs');
  const NodeRef = global.WeakRef;
  let subtreeCount = 0;

  function addReg(target, key, e) {
    const l = target[key];
    if (l === undefined) target[key] = [e];
    else l.push(e);
  }

  function dropReg(target, key, r) {
    const l = target[key];
    if (l === undefined) return;

    const rest = l.filter(e => e.r !== r);
    target[key] = rest.length ? rest : undefined;
  }

  function setSubtree(o, r, target, on) {
    if (r.subtree === on) return;

    r.subtree = on;
    subtreeCount += on ? 1 : -1;

    if (target === undefined) return;
    if (on) addReg(target, subtreeRegs, { o, r });
    else dropReg(target, subtreeRegs, r);
  }

  let mutationObserverSeq = 0;

  function unregisterMutation(o, r) {
    const target = r.target.deref();
    if (target !== undefined) dropReg(target, mutationRegs, r);
    setSubtree(o, r, target, false);
  }

  // 0 not wanted, 1 the record, 2 the record with its old value
  function mutationWanted(type, opts, name, ns) {
    if (type === 'attributes') {
      if (!opts.attributes || (opts.attributeFilter && (ns || !opts.attributeFilter.includes(name)))) return 0;
      return opts.attributeOldValue ? 2 : 1;
    }

    if (type === 'characterData') return !opts.characterData ? 0 : opts.characterDataOldValue ? 2 : 1;
    return opts.childList ? 1 : 0;
  }

  // ns: of an attribute that has a namespace; name is its local name then
  function queueMutation(type, target, name, oldValue, added, removed, prev, next, ns) {
    const own = target[mutationRegs];
    if (own === undefined && subtreeCount === 0) return;

    let hits = null;
    if (own !== undefined) {
      for (const e of own) {
        const w = mutationWanted(type, e.r.options, name, ns);
        if (w === 0) continue;

        if (hits === null) hits = new Map();
        if (w === 2) hits.set(e.o, oldValue);
        else if (!hits.has(e.o)) hits.set(e.o, null);
      }
    }

    if (subtreeCount !== 0) {
      const take = (list) => {
        for (const e of list) {
          const w = mutationWanted(type, e.r.options, name, ns);
          if (w === 0) continue;

          if (hits === null) hits = new Map();
          if (w === 2) hits.set(e.o, oldValue);
          else if (!hits.has(e.o)) hits.set(e.o, null);
        }
      };

      if (!(target instanceof ShadowRoot)) {
        for (let c = lightParent(target); c && c !== document; c = lightParent(c)) {
          const l = c[subtreeRegs];
          if (l !== undefined) take(l);
          if (c instanceof ShadowRoot) break;
        }
      }
      const dl = target !== document ? document[subtreeRegs] : undefined;
      if (dl !== undefined && observesSubtree(document, target)) take(dl);
    }

    if (hits === null) return;

    const observers = [...hits.keys()];
    if (observers.length > 1) observers.sort((a, b) => a._seq - b._seq);

    for (const o of observers)
      o._push(new MutationRecord(type, target, type === 'attributes' ? name : null, hits.get(o), added, removed, prev, next, ns));
  }

  function queueChildList(target, added, removed, prev, next) {
    if ((added && added.length) || (removed && removed.length)) queueMutation('childList', target, null, null, added, removed, prev, next);
  }

  function recordRemoval(node) {
    const parent = lightParent(node);
    if (parent) queueChildList(parent, null, [node], lightSibling(node, -1), lightSibling(node, 1));
  }

  function setCharacterData(node, v) {
    const old = mutationObservers !== 0 ? lh.data(node) : null;
    if (lh.rangeHooks !== null) lh.rangeHooks.data(node, lh.data(node), v);
    lh.setData(node, v);
    if (old !== null) queueMutation('characterData', node, null, old, null, null, null, null);
  }

  function toNodes(args) {
    return args.map(a => isNode(a) ? a : document.createTextNode(String(a)));
  }

  function nodesToNode(args) {
    if (!args.length) return null;

    const nodes = toNodes(args);
    if (nodes.length === 1) return nodes[0];

    const f = document.createDocumentFragment();
    for (const n of nodes)
      f.appendChild(n);
    return f;
  }

  function interfaceOf(node) {
    const t = node.nodeType;
    return t === 1 ? 'Element' : t === 11 ? 'DocumentFragment' : 'CharacterData';
  }

  // The arguments of self's method as one node to put under p. Several have left their places by the time a cycle is found,
  // and have no parent then, as in Chrome. A single one is checked by the insert itself.
  function nodesUnder(p, args, self, method) {
    const n = nodesToNode(args);
    if (args.length > 1) {
      try {
        checkNoCycle(p, n, method, interfaceOf(self));
      } catch (e) {
        lh.removeChildren(n);
        throw e;
      }
    }

    return n;
  }

  const childElements = node => lightChildren(node).filter(n => lh.nodeType(n) === 1);

  // form controls whose click() does nothing while they are disabled, by themselves or by their fieldset

  // the dictionaries of click()'s events, marked as read already (lh.dict)
  const clickInit = { __proto__: null, bubbles: true, cancelable: true, composed: true, view: global, pointerId: -1 };
  const inputInit = { __proto__: null, bubbles: true, composed: true };
  const changeInit = { __proto__: null, bubbles: true };
  for (const init of [clickInit, inputInit, changeInit])
    init[copyKey] = true;

  const shellOf = EventClass => {
    const Shell = function () {};
    Shell.prototype = EventClass.prototype;
    return Shell;
  };

  const PlainShell = shellOf(Event);
  const PointerShell = shellOf(PointerEvent);

  // new Event(type, init) or new PointerEvent(type, init) for one of the dictionaries above: the four constructors with
  // their checks cost more than the dispatch
  function ownEvent(kind, type, init) {
    if (lh.eventShaped !== true || (kind !== 0 && !kindShaped(kind)))
      return kind === POINTER ? new PointerEvent(type, init) : new Event(type, init);

    const ev = kind === POINTER ? new PointerShell() : new PlainShell();
    if (!lh.defineGetter(ev, 'isTrusted', isTrustedProp.get)) defProp(ev, 'isTrusted', isTrustedProp);
    lh.freshState(ev, kindStates[kind](type, init));
    return ev;
  }

  const CLICK = { done: 0, script: 1, actions: 2, turned: 3 };
  const STEP = { click: 1, off: 2, on: 3, input: 4, change: 5 }; // off and on: a checkbox that was so

  // The rest of click() after lh.click's first answer: the route of the next event somebody hears, or one of CLICK
  function runClick(el, next) {
    let step = 0;

    while (typeof next !== 'number') {
      if (next[1] === STEP.change && step !== STEP.input) countOwn('input');
      step = next[1];

      const ev = step < STEP.input ? ownEvent(POINTER, 'click', clickInit)
        : trust(step === STEP.input ? ownEvent(0, 'input', inputInit) : ownEvent(0, 'change', changeInit));
      const s = fastEventState(ev);
      const goesOn = s !== null ? dispatchFast(el, ev, s, next) : dispatchEvent(el, ev);
      next = lh.click(el, goesOn || step >= STEP.input ? step : -step, dispatchDepth);
    }

    if (next === CLICK.turned) {
      if (step !== STEP.input) countOwn('input');
      countOwn('change');
    } else if (next !== CLICK.done) {
      try {
        if (next === CLICK.script) clickByScript(el);
        else clickActions(el);
      } finally {
        lh.clickEnd(el);
      }
    }
  }

  // an event nobody heard, which wasn't made
  function countOwn(type) {
    if (lh.countEvent) lh.countEvent(type);
  }

  // the kinds lh.click leaves alone: radios, mixed checkboxes, documents with a closed shadow root
  function clickByScript(el) {
    if (lh.clickAt(el) & 1) return;

    const tag = el.localName;
    const type = tag === 'input' ? el.type : '';
    if (type === 'checkbox' || type === 'radio') {
      const was = lh.isChecked(el);
      const wasMixed = el._indeterminate;
      let wasRadio = null;
      if (type === 'radio' && el.name) {
        const scope = el.form || document;
        for (const r of scope.querySelectorAll('input[type=radio]'))
          if (r !== el && r.name === el.name && lh.isChecked(r)) wasRadio = r;
      }

      if (wasMixed) el.indeterminate = false;
      lh.setChecked(el, type === 'radio' || !was);
      if (!fireOwn(el, POINTER, 'click', clickInit, false)) {
        lh.setChecked(el, was);
        if (wasMixed) el.indeterminate = true;
        if (wasRadio) lh.setChecked(wasRadio, true);
        return;
      }

      if (lh.isChecked(el) !== was && lh.connected(el)) {
        fireOwn(el, 0, 'input', inputInit, true);
        fireOwn(el, 0, 'change', changeInit, true);
      }

      return;
    }

    if (!fireOwn(el, POINTER, 'click', clickInit, false)) return;

    clickActions(el);
  }

  // what a click that wasn't canceled does by itself
  function clickActions(el) {
    if (lh.clickAt(el) !== 0) {
      invokerAction(el);
      if (resetAction(el)) return;
    }

    if (lh.connected(el)) lh.activate(el);
    else if (el.localName === 'a' && attrHas(el, 'href')) {
      // links never inserted still work: the usual way to save a blob: file
      const href = el.href;
      if (attrHas(el, 'download')) {
        const blob = href.startsWith('blob:') && lh.blobForUrl ? lh.blobForUrl(href) : null;
        if (blob) lh.download(href, attrGet(el, 'download'), blob[0], blob[1]);
        else if (!href.startsWith('blob:')) lh.download(href, attrGet(el, 'download'));
      } else if (/^_blank$/i.test(el.target)) global.open(href);
      else if (!/^javascript:/i.test(href)) global.location.href = href;
    }

    if (el.localName === 'input' && /^(file|color)$/.test(el.type)) lh.openInputDialog(el);
  }

  function adjacentPosition(value, method) {
    const pos = String(value).toLowerCase();
    if (pos === 'beforebegin' || pos === 'afterbegin' || pos === 'beforeend' || pos === 'afterend') return pos;
    throw new DOMException(
      `Failed to execute '${method}' on 'Element': The value provided ('${value}') is not one of 'beforebegin', 'afterbegin', 'beforeend', or 'afterend'.`,
      'SyntaxError',
    );
  }

  const parentNodeMethods = {
    get children() { return lh.liveList(this, LIST_CHILDREN); },

    get firstElementChild() {
      if (shadowRoots && (this._shadow || isSlot(this))) {
        const c = childElements(this);
        return c.length ? c[0] : null;
      }

      let n = lh.edgeChild(this, false);
      while (n && lh.nodeType(n) !== 1)
        n = lh.sibling(n, 1);
      return n;
    },

    get lastElementChild() {
      if (shadowRoots && (this._shadow || isSlot(this))) {
        const c = childElements(this);
        return c.length ? c[c.length - 1] : null;
      }

      let n = lh.edgeChild(this, true);
      while (n && lh.nodeType(n) !== 1)
        n = lh.sibling(n, -1);
      return n;
    },

    get childElementCount() { return this.children.length; },

    append(...nodes) {
      const n = nodesUnder(this, nodes, this, 'append');
      if (n) insertInto(this, n, null);
    },

    prepend(...nodes) {
      const n = nodesUnder(this, nodes, this, 'prepend');
      if (n) insertInto(this, n, this.firstChild);
    },

    replaceChildren(...nodes) {
      const n = nodesUnder(this, nodes, this, 'replaceChildren');

      // before the children go
      if (n !== null && n === nodes[0]) checkNoCycle(this, n, 'replaceChildren', interfaceOf(this));

      if (focusSeen) blurRemoved(this, true);
      if (customElementRegistry.size || (shadowRoots && this._shadow)) {
        for (const c of childrenNow(this))
          removeFrom(this, c);
      } else if (lh.edgeChild(this, false) !== null) {
        const root = freeSlotted(this);
        const removed = mutationObservers !== 0 ? lh.childNodes(this) : null;
        if (lh.rangeHooks !== null) lh.rangeHooks.replaced(this);
        lh.removeChildren(this);
        if (root !== null) root._distribute();
        if (openPopovers.size) hideRemovedPopovers();
        if (removed) queueChildList(this, null, removed, null, null);
      }

      if (n) insertInto(this, n, null);
    },

    querySelector(sel) {
      try {
        return lightQueryOne(this, this, String(sel));
      } catch (e) {
        throw selectorError(e, 'querySelector', this);
      }
    },

    querySelectorAll(sel) {
      try {
        return makeNodeList(lightQueryAll(this, this, String(sel)));
      } catch (e) {
        throw selectorError(e, 'querySelectorAll', this);
      }
    },
  };

  const elementListMethods = {
    getElementsByTagName(tag) { return lh.liveList(this, LIST_TAG, String(tag)); },

    getElementsByTagNameNS(ns, tag) {
      return queryList(() => byTagNS(lightQueryAll(this, this, tagSelector(tag)), ns, tag), true);
    },

    getElementsByClassName(cls) { return lh.liveList(this, LIST_CLASS, String(cls)); },
  };

  const plainTag = /^[a-z][a-z0-9-]*$/;

  function tagSelector(tag) {
    tag = String(tag).toLowerCase();
    return plainTag.test(tag) ? tag : '*';
  }

  function byTag(list, tag) {
    const low = tag.toLowerCase();
    if (tag === '*' || (!namesGiven && !xmlMade && plainTag.test(low))) return list;

    return list.filter(e => {
      const html = e.namespaceURI === HTML_NS && !(xmlMade && inXmlDoc(e));
      if (e._names) return (e.prefix === null ? '' : e.prefix + ':') + e.localName === (html ? low : tag);
      return xmlMade && inXmlDoc(e) ? e.localName === tag : e.localName === low || e.localName === tag;
    });
  }

  function byTagNS(list, ns, tag) {
    ns = nsArg(ns);
    tag = String(tag);
    return list.filter(e => (tag === '*' || e.localName === tag) && (ns === '*' || e.namespaceURI === ns));
  }

  function cssEscape(s) {
    return String(s)
      .replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1')
      .replace(/^(-?)([0-9])/, (m, d, c) => d + '\\3' + c + ' ')
      .replace(/^-$/, '\\-');
  }

  // The parent is the light one: a shadow child's is its root, and a slotted child's is the host, not the host or the
  // slot element they are physically in. before() of a shadow child made the new node a light child of the host.
  const childNodeMethods = {
    remove() {
      const p = lightParent(this);
      if (p) {
        if (focusSeen) removeName = "'remove' on 'Element'";
        removeFrom(p, this);
      }
    },

    // the arguments may include this node's own siblings, so the anchor is the nearest sibling not among them
    before(...nodes) {
      const p = lightParent(this);
      if (!p) return;

      const list = toNodes(nodes);
      const moving = new Set(list);

      let prev = this.previousSibling;
      while (prev && moving.has(prev))
        prev = prev.previousSibling;

      const node = nodesUnder(p, list, this, 'before');
      if (node) insertInto(p, node, prev ? prev.nextSibling : p.firstChild);
    },

    after(...nodes) {
      const p = lightParent(this);
      if (!p) return;

      const list = toNodes(nodes);
      const moving = new Set(list);

      let next = this.nextSibling;
      while (next && moving.has(next))
        next = next.nextSibling;

      const node = nodesUnder(p, list, this, 'after');
      if (node) insertInto(p, node, next);
    },

    replaceWith(...nodes) {
      const p = lightParent(this);
      const physical = lh.parent(this);
      if (!p) return;

      const list = toNodes(nodes);
      let next = this.nextSibling;
      let node;

      if (list.length === 1) {
        node = list[0];
        if (next === node) next = next.nextSibling;
        checkNoCycle(p, node, 'replaceWith', interfaceOf(this));
      } else {
        const moving = new Set(list);
        while (next && moving.has(next))
          next = next.nextSibling;

        node = nodesUnder(p, list, this, 'replaceWith');
      }

      // this node itself may be among the new ones, and then it is in their fragment now
      if (lh.parent(this) === physical) {
        removeFrom(p, this);
        if (node) insertInto(p, node, next);
      } else if (node) {
        insertInto(p, node, next);
      }
    },
  };

  function mixin(proto, methods) {
    for (const d of Object.entries(Object.getOwnPropertyDescriptors(methods))) {
      if (d[0] === 'constructor') continue;
      defProp(proto, d[0], Object.assign(d[1], { enumerable: false }));
    }
  }

  class Element extends Node {
    get tagName() { return elementName(this, lh.tagName(this)); }

    get localName() {
      if (namesGiven && this._names) return this._names.local;

      const t = lh.tagName(this);
      return svgTagCase[t] !== undefined && namespaceOf(this, t) === SVG_NS ? svgTagCase[t] : t;
    }

    get namespaceURI() { return namespaceOf(this, lh.tagName(this)); }
    get prefix() { return namesGiven && this._names ? this._names.prefix : null; }
    get id() { return lh.getAttr(this, 'id') || ''; }
    set id(v) { attrSet(this, 'id', v); }
    get className() { return lh.getAttr(this, 'class') || ''; }
    set className(v) { attrSet(this, 'class', v); }
    get classList() {
      const list = this[classListKey];
      return list !== undefined ? list : (this[classListKey] = newTokenList(cacheOwner(this), 'class'));
    }

    set classList(v) { attrSet(this, 'class', String(v)); }

    // [SameObject]; the map reads attributes lazily
    get attributes() {
      if (this._attrMap) return this._attrMap;

      const m = new NamedNodeMap(this);
      return (this._attrMap = lh.shareState(new Proxy(m, namedNodeMapProxy), m));
    }

    get slot() { return lh.getAttr(this, 'slot') || ''; }
    set slot(v) { attrSet(this, 'slot', v); }
    get shadowRoot() { return this._shadow && this._shadow.mode === 'open' ? this._shadow : null; }

    get assignedSlot() {
      const p = lh.parent(this);
      return p && lh.tagName(p) === 'slot' ? p : null;
    }

    attachShadow(init) {
      if (!init || (init.mode !== 'open' && init.mode !== 'closed')) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'attachShadow' on 'Element': ",
          "" + (init && init.mode !== undefined
            ? "Failed to read the 'mode' property from 'ShadowRootInit': The provided value '" + init.mode +
              "' is not a valid enum value of type ShadowRootMode."
            : "Failed to read the 'mode' property from 'ShadowRootInit': Required member is undefined."),
        );
      }

      if (this._shadow) {
        // a declarative root becomes the component's own, emptied
        if (this._shadow._declarative) {
          const root = this._shadow;
          root._declarative = false;
          for (const c of root.childNodes)
            removeFrom(this, c);
          return root;
        }

        throw new DOMException('Shadow root cannot be created on a host which already hosts a shadow tree.', 'NotSupportedError');
      }

      const root = new ShadowRoot(this, init && init.mode === 'closed' ? 'closed' : 'open', init);
      if (shadowRoots++ === 0) lh.treeWatch(WATCH.shadow, true);
      defProp(this, '_shadow', { value: root, configurable: true });
      return root;
    }

    getAttribute(name) {
      name = String(name);
      const low = name.toLowerCase();
      const v = lh.qualifiedAttr(this, low);
      if (low === name || (v !== null && lowersAttrNames(this))) return v;

      const key = casedAttrKey(this, name);
      return key === null ? v : lh.attrNS(this, null, key);
    }

    getAttributeNS(ns, name) {
      ns = nsArg(ns);
      name = String(name);

      if (ns !== null) return lh.attrNS(this, ns, name);
      return isAttrKey(name) ? null : lh.attrNS(this, null, plainAttrKey(this, name));
    }

    getAttributeNode(name) {
      return attrNodeOf(this, attrKeyNamed(this, String(name)));
    }

    getAttributeNodeNS(ns, name) {
      return attrNodeOf(this, attrKeyNS(this, ns, name));
    }

    getAttributeNames() {
      const a = lh.attrs(this);
      const r = [];

      for (let i = 0; i < a.length; i += 2)
        r.push(attrParts(this, a[i]).name);

      return r;
    }

    hasAttribute(name) {
      return attrKeyNamed(this, String(name)) !== null;
    }

    hasAttributeNS(ns, name) {
      return attrKeyNS(this, ns, name) !== null;
    }

    hasAttributes() {
      return lh.attrs(this).length > 0;
    }

    setAttribute(name, value) {
      // not String(): a symbol is refused
      const given = `${name}`;
      name = given.toLowerCase();
      value = `${value}`;

      if (name !== given && !lowersAttrNames(this)) {
        const key = casedAttrKey(this, given) || plainAttrKey(this, given);
        if (isAttrKey(key) && !badAttrChar.test(given)) {
          setAttrKey(this, key, value);
          return;
        }
      }

      const old = lh.setAttribute(this, name, value, true);
      if (old === undefined) {
        setAttrKey(this, lh.qualifiedAttr(this, name, true), value);
        return;
      }

      if (old === value) {
        if (lh.refChanged) lh.refChanged(this, name);
        if (mutationObservers !== 0) queueMutation('attributes', this, name, old, null, null, null, null);
        customAttributeChanged(this, name, old, value);
        return;
      }

      attributeChanged(this, name, old, value, true);
    }

    setAttributeNS(ns, name, value) {
      ns = nsArg(ns);
      name = String(name);
      value = String(value);

      checkAttrName(ns, name, "setAttributeNS' on 'Element'");

      // one that is there keeps its prefix
      const key = ns === null
        ? plainAttrKey(this, name)
        : lh.attrNS(this, ns, name.slice(name.indexOf(':') + 1), true) || makeAttrKey(ns, name);
      setAttrKey(this, key, value);
    }

    setAttributeNode(attr) {
      return setAttrNode(this, attr, "setAttributeNode' on 'Element'");
    }

    setAttributeNodeNS(attr) {
      return setAttrNode(this, attr, "setAttributeNodeNS' on 'Element'");
    }

    removeAttribute(name) {
      const given = String(name);
      name = given.toLowerCase();

      if (name !== given) {
        const key = casedAttrKey(this, given);
        if (key !== null) {
          removeAttrKey(this, key);
          return;
        }
      }

      const old = lh.removeAttr(this, name, true);
      if (old === null) return;

      if (old === undefined) removeAttrKey(this, lh.qualifiedAttr(this, name, true));
      else attributeChanged(this, name, old, null);
    }

    removeAttributeNS(ns, name) {
      const key = attrKeyNS(this, ns, name);
      if (key !== null) removeAttrKey(this, key);
    }

    removeAttributeNode(attr) {
      if (!(attr instanceof Attr)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'removeAttributeNode' on 'Element': ",
          "parameter 1 is not of type 'Attr'.",
        );
      }

      if (attr.ownerElement !== this) {
        throw new DOMException(
          "Failed to execute 'removeAttributeNode' on 'Element': The node provided is owned by another element.",
          'NotFoundError',
        );
      }

      removeAttrKey(this, attr._key);
      return attr;
    }

    toggleAttribute(name, force) {
      name = String(name);

      if (name === '' || badAttrChar.test(name)) {
        throw new DOMException(
          "Failed to execute 'toggleAttribute' on 'Element': '" + name + "' is not a valid attribute name.",
          'InvalidCharacterError',
        );
      }

      const key = attrKeyNamed(this, name);

      if (force === undefined ? key !== null : !force) {
        if (key !== null) removeAttrKey(this, key);
        return false;
      }

      if (key === null) setAttrKey(this, lowersAttrNames(this) ? name.toLowerCase() : plainAttrKey(this, name), '');

      return true;
    }

    matches(sel) {
      try {
        return lh.matches(this, String(sel));
      } catch (e) {
        throw selectorError(e, 'matches', this);
      }
    }

    webkitMatchesSelector(sel) {
      return this.matches(sel);
    }

    closest(sel) {
      try {
        return lh.closest(this, String(sel));
      } catch (e) {
        throw selectorError(e, 'closest', this);
      }
    }

    get innerHTML() {
      if (xmlMade && inXmlDoc(this)) return childrenNow(this).map(c => xmlText(c, defaultNamespace(this))).join('');

      if (!shadowRoots) {
        const s = lh.innerHTML(this, false);
        if (s !== undefined) return s;
      }

      const out = [];
      for (const c of childrenNow(this))
        serialize(c, out);
      return out.join('');
    }

    set innerHTML(html) {
      html = html == null ? '' : String(html);

      if (xmlMade && inXmlDoc(this)) {
        const nodes = xmlFragment(this, html);
        lh.removeChildren(this);
        for (const n of nodes)
          lh.insertBefore(this, n, null);
        return;
      }

      if (lh.tagName(this) === 'script') {
        lh.removeChildren(this);
        lh.setText(this, html);
        return;
      }

      if (shadowRoots && this._shadow) {
        const nodes = lh.parseHTML(this, html);
        for (const n of nodes)
          markScriptsStarted(n);
        replaceLightChildren(this, nodes);
        return;
      }

      if (focusSeen) blurRemoved(this, true);

      const root = freeSlotted(this);
      const removed = mutationObservers !== 0 ? lh.childNodes(this) : null;
      const gone = customElementRegistry.size ? connectedCustom(lh.childNodes(this)) : null;

      if (lh.rangeHooks !== null) lh.rangeHooks.replaced(this);
      lh.setInnerHTML(this, html);
      if (root !== null) root._distribute();

      // scripts from markup never run, even if a detached element is inserted later
      if (hasScriptTag.test(html)) markScriptsStarted(this);

      if (openPopovers.size) hideRemovedPopovers();
      fireDisconnected(gone);

      if (customElementRegistry.size && lh.connected(this)) {
        for (const n of lh.childNodes(this))
          upgradeNewElements(n);
      }

      if (removed) queueChildList(this, lh.childNodes(this), removed, null, null);
    }

    get outerHTML() {
      if (xmlMade && inXmlDoc(this)) return xmlText(this, this.parentNode.nodeType === 1 ? defaultNamespace(this.parentNode) : null);

      if (!shadowRoots) {
        const s = lh.innerHTML(this, true);
        if (s !== undefined) return s;
      }

      const out = [];
      serialize(this, out);
      return out.join('');
    }

    set outerHTML(html) {
      const p = this.parentNode;
      if (!p) return;

      const next = this.nextSibling;
      html = html === null ? '' : String(html);
      const nodes = lh.parseHTML(p instanceof ShadowRoot ? p.host : p, html);

      if (hasScriptTag.test(html)) {
        for (const n of nodes)
          markScriptsStarted(n);
      }

      removeFrom(p, this);
      for (const n of nodes)
        insertInto(p, n, next);
    }

    insertAdjacentHTML(pos, html) {
      pos = adjacentPosition(pos, 'insertAdjacentHTML');
      const p = pos === 'beforebegin' || pos === 'afterend' ? this.parentNode : this;
      if (!p) {
        throw new DOMException(
          "Failed to execute 'insertAdjacentHTML' on 'Element': The element has no parent.",
          'NoModificationAllowedError',
        );
      }

      html = String(html);
      const nodes = lh.parseHTML(p instanceof ShadowRoot ? p.host : p, html);
      if (!nodes.length) return;

      if (hasScriptTag.test(html)) {
        for (const n of nodes)
          markScriptsStarted(n);
      }

      const ref = pos === 'beforebegin' ? this : pos === 'afterbegin' ? this.firstChild : pos === 'afterend' ? this.nextSibling : null;

      let node = nodes[0];
      if (nodes.length > 1) {
        node = document.createDocumentFragment();
        for (const n of nodes)
          lh.insertBefore(node, n, null);
      }

      insertInto(p, node, ref);
    }

    insertAdjacentElement(pos, el) {
      pos = String(pos);

      if (!(el instanceof Element)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'insertAdjacentElement' on 'Element': ",
          "parameter 2 is not of type 'Element'.",
        );
      }

      pos = adjacentPosition(pos, 'insertAdjacentElement');
      const p = pos === 'beforebegin' || pos === 'afterend' ? this.parentNode : this;
      if (!p) return null;

      if (pos === 'beforebegin') insertInto(p, el, this);
      else if (pos === 'afterbegin') insertInto(p, el, this.firstChild);
      else if (pos === 'beforeend') insertInto(p, el, null);
      else if (pos === 'afterend') insertInto(p, el, this.nextSibling);
      else return null;

      return el;
    }

    insertAdjacentText(pos, text) {
      this.insertAdjacentElement(pos, document.createTextNode(text));
    }

    getBoundingClientRect() {
      const r = lh.rect(this, true);
      if (!r[2] && !r[3] && !lh.connected(this)) return new DOMRect();

      const vp = lh.viewport(true, this);
      return new DOMRect(r[0] - vp[2], r[1] - vp[3], r[2], r[3]);
    }

    getClientRects() {
      const f = lh.clientRects(this);
      const vp = f.length ? lh.viewport(true, this) : null;
      const list = [];

      for (let i = 0; i + 3 < f.length; i += 4)
        list.push(new DOMRect(f[i] - vp[2], f[i + 1] - vp[3], f[i + 2], f[i + 3]));

      if (!f.length) {
        const r = this.getBoundingClientRect();
        if (r.width || r.height || lh.hasBox(this)) list.push(r);
      }

      list.item = i => list[i] || null;
      return list;
    }

    // true: without scrollWidth/scrollHeight, which walk the subtree (YouTube's player reads clientWidth on each progress tick)
    get clientWidth() {
      return this === document.scrollingElement ? Math.floor(lh.viewport(false, this)[0]) : Math.round(lh.scrollInfo(this, true)[4]);
    }

    get clientHeight() {
      return this === document.scrollingElement ? Math.floor(lh.viewport(false, this)[1]) : Math.round(lh.scrollInfo(this, true)[5]);
    }

    get clientLeft() { return clientEdge(this, 'border-left-width'); }
    get clientTop() { return clientEdge(this, 'border-top-width'); }

    get scrollWidth() {
      if (this === document.scrollingElement) {
        const v = lh.viewport();
        return Math.round(Math.max(v[0], v[5]));
      }

      return Math.round(lh.scrollInfo(this)[2]);
    }

    get scrollHeight() {
      if (this === document.scrollingElement) {
        const v = lh.viewport();
        return Math.round(Math.max(v[1], v[6]));
      }

      return Math.round(lh.scrollInfo(this)[3]);
    }

    get scrollLeft() { return this === document.scrollingElement ? lh.viewport()[2] : lh.scrollInfo(this, true)[0]; }
    set scrollLeft(v) { elementScroll(this, +v || 0, this.scrollTop); }
    get scrollTop() { return this === document.scrollingElement ? lh.viewport()[3] : lh.scrollInfo(this, true)[1]; }
    set scrollTop(v) { elementScroll(this, this.scrollLeft, +v || 0); }

    scrollTo(x, y) {
      if (typeof x === 'object' && x) {
        y = x.top;
        x = x.left;
      }

      elementScroll(this, x == null ? this.scrollLeft : +x || 0, y == null ? this.scrollTop : +y || 0);
    }

    scroll(x, y) {
      this.scrollTo(x, y);
    }

    scrollBy(x, y) {
      if (typeof x === 'object' && x) {
        y = x.top;
        x = x.left;
      }

      this.scrollTo(this.scrollLeft + (+x || 0), this.scrollTop + (+y || 0));
    }

    scrollIntoView(arg) {
      if (!lh.connected(this)) return;

      let block = 'start';
      let inline = 'nearest';

      if (arg === false) block = 'end';
      else if (typeof arg === 'object' && arg) {
        block = arg.block || 'start';
        inline = arg.inline || 'nearest';
      }

      const delta = (start, size, viewStart, viewSize, mode) => {
        if (mode === 'start') return start - viewStart;
        if (mode === 'end') return start + size - (viewStart + viewSize);
        if (mode === 'center') return start + size / 2 - (viewStart + viewSize / 2);
        if (start >= viewStart && start + size <= viewStart + viewSize) return 0;
        if (start < viewStart || size > viewSize) {
          return start < viewStart === size <= viewSize
            ? start - viewStart
            : start + size - (viewStart + viewSize);
        }
        return start + size - (viewStart + viewSize);
      };

      // scroll-padding: auto is 0, percentages are of the scrollport
      const sides = ['Top', 'Right', 'Bottom', 'Left'];
      const ms = getComputedStyle(this);
      const margin = sides.map((s) => parseFloat(ms['scrollMargin' + s]) || 0);

      const box = () => {
        const r = lh.rect(this, true);
        return [r[0] - margin[3], r[1] - margin[0], r[2] + margin[1] + margin[3], r[3] + margin[0] + margin[2]];
      };

      const padding = (cs, w, h) => sides.map((s, i) => {
        const v = cs['scrollPadding' + s] || '';
        const n = parseFloat(v) || 0;
        return v.endsWith('%') ? n / 100 * (i % 2 ? w : h) : n;
      });

      // a fixed box moves with nothing around it but a box that contains it
      let fixed = ms.position === 'fixed';

      for (let a = flatParent(this); a && a !== document.documentElement && a !== document.body; a = flatParent(a)) {
        if (a.nodeType !== 1) continue;

        const cs = getComputedStyle(a);

        if (fixed) {
          if (cs.transform === 'none' && cs.filter === 'none' && cs.perspective === 'none') continue;
          fixed = false;
        }

        if (cs.position === 'fixed') fixed = true;
        if (!/(auto|scroll|hidden)/.test(cs.overflow + ' ' + cs.overflowX + ' ' + cs.overflowY)) continue;

        const si = lh.scrollInfo(a);
        if (si[2] <= si[4] && si[3] <= si[5]) continue;

        const er = box();
        const ar = lh.rect(a, true);
        const pad = padding(cs, si[4], si[5]);

        const left = ar[0] + (parseFloat(cs.borderLeftWidth) || 0) + pad[3];
        const top = ar[1] + (parseFloat(cs.borderTopWidth) || 0) + pad[0];

        const dy = delta(er[1], er[3], top, si[5] - pad[0] - pad[2], block);
        const dx = delta(er[0], er[2], left, si[4] - pad[1] - pad[3], inline);

        if (dx || dy) elementScroll(a, si[0] + dx, si[1] + dy);
      }

      if (fixed) return;

      const er = box();
      const vp = lh.viewport();
      const pad = padding(getComputedStyle(document.documentElement), vp[0], vp[1]);

      const dy = delta(er[1], er[3], vp[3] + pad[0], vp[1] - pad[0] - pad[2], block);
      const dx = delta(er[0], er[2], vp[2] + pad[3], vp[0] - pad[1] - pad[3], inline);

      if (dx || dy) windowScroll(vp[2] + dx, vp[3] + dy);
    }

    scrollIntoViewIfNeeded() {
      this.scrollIntoView({ block: 'nearest' });
    }

    focus(options) {
      if (!lh.connected(this)) return;

      if (this._shadow && this._shadow.delegatesFocus) {
        const active = lh.activeElement();
        if (active && shadowIncludes(this, active)) return;
        const delegate = focusDelegate(this._shadow);
        if (delegate) delegate.focus(options);
        return;
      }

      if (lh.focus(this)) return;
      if (lh.activeElement() !== this || (options && options.preventScroll)) return;

      for (let n = this; n; n = n.parentElement)
        if (global.getComputedStyle(n).position === 'fixed') return;

      this.scrollIntoViewIfNeeded();
    }

    blur() {
      if (lh.activeElement() === this) lh.focus(null);
    }

    click() {
      const next = closedRoots === 0 && lh.eventShaped === true ? lh.click(this, 0, dispatchDepth) : 1;
      if (next !== 0) runClick(this, next);
    }

    requestFullscreen(options) {
      return requestFullscreen(this);
    }

    // no pointer lock (the native side has none): Chrome's answer for a document it can't lock, with its error event
    requestPointerLock(options) {
      const doc = this.ownerDocument;

      lh.queueTask(() => {
        if (doc) lh.dispatch(doc, new Event('pointerlockerror'));
      });

      return Promise.reject(new DOMException('The root document of this element is not valid for pointer lock.', 'WrongDocumentError'));
    }

    webkitRequestFullscreen() {
      return requestFullscreen(this);
    }

    webkitRequestFullScreen() {
      return requestFullscreen(this);
    }

    getAnimations(options) {
      const pseudo = options && options.pseudoElement;

      if (pseudo !== undefined && pseudo !== null && !/^::?[a-z-]+$/i.test(String(pseudo))) {
        throw new DOMException(`'${pseudo}' is not a valid pseudo-element selector`, 'SyntaxError');
      }

      const name = pseudo ? String(pseudo).replace(/^:(?=[a-z])/i, '::') : null;
      const subtree = options && options.subtree;

      return Animation._list.filter(a => {
        const e = a._effect;
        if (!e || !e._target || !a._relevant()) return false;
        if (subtree ? !this.contains(e._target) : e._target !== this) return false;
        return subtree && !name ? true : e._pseudo === name;
      });
    }

    animate(keyframes, options) {
      const effect = new KeyframeEffect(this, keyframes, options);
      const o = options && typeof options === 'object' ? options : {};
      const a = new Animation(effect, o.timeline);

      if (o.id !== undefined) a.id = String(o.id);
      a.play();
      return a;
    }

    // the mouse is pointer 1
    setPointerCapture(id) {
      if (Number(id) !== 1) {
        throw new DOMException(
          "Failed to execute 'setPointerCapture' on 'Element': No active pointer with the given id is found.",
          'NotFoundError',
        );
      }
      if (!lh.connected(this)) {
        throw new DOMException("Failed to execute 'setPointerCapture' on 'Element': InvalidStateError", 'InvalidStateError');
      }

      if (!mouseState.pressed) return;
      setCapture(this);
    }

    releasePointerCapture(id) {
      if (Number(id) !== 1) {
        throw new DOMException(
          "Failed to execute 'releasePointerCapture' on 'Element': No active pointer with the given id is found.",
          'NotFoundError',
        );
      }

      if (pointerCapture === this) setCapture(null);
    }

    hasPointerCapture(id) {
      return Number(id) === 1 && pointerCapture === this;
    }

    computedStyleMap() {
      return { get: () => undefined };
    }

    checkVisibility() {
      return lh.computedStyle(this, 'display') !== 'none';
    }
  }

  mixin(Element.prototype, parentNodeMethods);
  mixin(Element.prototype, elementListMethods);
  mixin(Element.prototype, childNodeMethods);

  // images outside the document, kept until load or error
  const detachedImages = new Set();

  // told: lh.setAttribute() already told the document (of anything but style)
  function attributeChanged(el, name, old, value, told) {
    if (value === null && attrNodesMade) attrNodeRemoved(el, name, old);

    if (lh.refChanged) lh.refChanged(el, name);
    if (name === 'style') lh.styleChanged(el, true);
    else if (!told) lh.attrChanged(el, name, old, value);

    // Chrome drops the focus at once when the focused element's own tabindex, contenteditable or hidden, or a disabled
    // fieldset around it, makes it unfocusable; the rest (disabled, inert, href, styles, hidden on an ancestor) waits
    // for the focus fixup task (document::check_focus)
    const fieldset = name === 'disabled' && lh.tagName(el) === 'fieldset';
    if (fieldset || name === 'tabindex' || name === 'contenteditable' || name === 'hidden') {
      const active = lh.activeElement();
      if (active && (fieldset ? shadowIncludes(el, active) : active === el) && !lh.canFocus(active)) lh.focus(null);
    }

    if (name === 'open' && lh.tagName(el) === 'details') detailsToggled(el, old !== null);
    if (name === 'popover' && el._popoverOpen && popoverState(old) !== popoverState(value)) hidePopoverEl(el, null, false, false, true);

    if (name === 'src' && lh.tagName(el) === 'script' && value && lh.connected(el) && !el._scriptRun) runScript(el, true);

    if (name === 'src' && lh.tagName(el) === 'img' && value) {
      el._complete = false;
      el._failed = false;
      if (!lh.connected(el)) detachedImages.add(el);
    }

    if (lh.mediaAttr && (name === 'src' || name === 'loop' || name === 'preload' || name === 'type')) {
      const t = lh.tagName(el);
      if (t === 'video' || t === 'audio' || t === 'source') lh.mediaAttr(el, t, name, value);
    }

    if (name.charCodeAt(0) === 111 && name.charCodeAt(1) === 110 && name in el) {
      const type = name.slice(2);
      if (bodyWindowHandlers.has(type) && lh.tagName(el) === 'body') {
        if (lh.bodyHandlerChanged) lh.bodyHandlerChanged(type, value !== null);
      } else {
        if (el[handlerKey]) delete el[handlerKey][type];
        handlerSlot(el, handlerTypes[type] || type, value !== null);
      }
    }

    if (mutationObservers !== 0) queueMutation('attributes', el, name, old, null, null, null, null);
    customAttributeChanged(el, name, old, value);
  }

  function customAttributeChanged(el, name, old, value, ns) {
    if (el._upgraded && !ns && (name === 'disabled' || name === 'form') && lh.faceAttr) lh.faceAttr(el, name);

    if (!el._upgraded) return;

    const observed = customElementObserved.get(lh.getAttr(el, 'is') || lh.tagName(el));
    if (observed && observed.has(name)) callAttributeChanged(el, name, old, value, ns);
  }

  function callAttributeChanged(el, name, old, value, ns) {
    if (!el._upgraded || typeof el.attributeChangedCallback !== 'function') return;

    try {
      el.attributeChangedCallback(name, old, value, ns || null);
    } catch (e) {
      reportError(e);
    }
  }

  // for the native setAttribute() (js_engine_dom.cpp fast_set_attribute), which knows the observed names
  global.__yhCustomChanged = callAttributeChanged;

  // The window's focus and blur, plain events as Chrome's: the window takes the focus when the page's view gets it, or
  // with the first element focused in a focused view (an autofocus field); losing it blurs the element, then the window
  let viewFocused = false;
  let windowFocused = false;

  function windowFocus(focused) {
    if (focused === windowFocused) return;

    windowFocused = focused;
    dispatchEvent(global, trust(new Event(focused ? 'focus' : 'blur')));
  }

  const focusEvent = (type, bubbles, relatedTarget) =>
    trust(new FocusEvent(type, { bubbles, relatedTarget, composed: true, view: global }));

  // next: what gets the focus after it. Nothing has it during blur; once a handler gave it to something, focusout names
  // no other element.
  function focusLeft(old, next) {
    dispatchEvent(old, focusEvent('blur', false, next));
    dispatchEvent(old, focusEvent('focusout', true, lh.activeElement() === null ? next : null));
  }

  // no focusin once a focus handler moved it on
  function focusGot(el, old) {
    dispatchEvent(el, focusEvent('focus', false, old));
    if (lh.activeElement() === el) dispatchEvent(el, focusEvent('focusin', true, old));
  }

  // scroll fires once on the next frame; scrollend right after
  const pendingScrolls = new Set();
  let scrollFrameQueued = false;

  function queueScrollEvents(target) {
    pendingScrolls.add(target);
    if (scrollFrameQueued) return;

    scrollFrameQueued = true;

    requestAnimationFrame(() => {
      scrollFrameQueued = false;
      const targets = [...pendingScrolls];
      pendingScrolls.clear();
      for (const t of targets)
        dispatchEvent(t, trust(new Event('scroll', { bubbles: t === document })));

      checkObservers();
      setTimeout(() => {
        for (const t of targets)
          dispatchEvent(t, trust(new Event('scrollend', { bubbles: t === document })));
      }, 0);
    });
  }

  function elementScroll(el, x, y) {
    if (el === document.scrollingElement) {
      windowScroll(x, y);
      return;
    }

    const before = lh.scrollInfo(el, true);
    lh.scrollElement(el, x, y);
    const after = lh.scrollInfo(el, true);

    if (before[0] !== after[0] || before[1] !== after[1]) queueScrollEvents(el);
  }

  function windowScroll(x, y) {
    const vp = lh.viewport();

    x = Math.max(0, Math.min(x, vp[5] - vp[0]));
    y = Math.max(0, Math.min(y, vp[6] - vp[1]));
    lh.scrollTo(x, y);

    const now = lh.viewport();
    if (vp[2] !== now[2] || vp[3] !== now[3]) queueScrollEvents(document);
  }

  lh.windowScroll = windowScroll;

  const eventHandlerNames = [
    'abort', 'animationend', 'animationiteration', 'animationstart', 'auxclick', 'beforeinput', 'blur', 'cancel', 'canplay',
    'canplaythrough', 'change', 'click', 'close', 'contextmenu', 'copy', 'cuechange', 'cut', 'dblclick', 'drag', 'dragend',
    'dragenter', 'dragleave', 'dragover', 'dragstart', 'drop', 'durationchange', 'emptied', 'ended', 'error', 'focus', 'formdata',
    'fullscreenchange', 'fullscreenerror', 'gotpointercapture', 'input', 'invalid', 'keydown', 'keypress', 'keyup', 'load',
    'loadeddata', 'loadedmetadata', 'loadstart', 'lostpointercapture', 'mousedown', 'mouseenter', 'mouseleave', 'mousemove',
    'mouseout', 'mouseover', 'mouseup', 'mousewheel', 'paste', 'pause', 'play', 'playing', 'pointercancel', 'pointerdown',
    'pointerenter', 'pointerleave', 'pointermove', 'pointerout', 'pointerover', 'pointerup', 'progress', 'ratechange', 'reset',
    'resize', 'scroll', 'scrollend', 'securitypolicyviolation', 'seeked', 'seeking', 'select', 'selectionchange', 'selectstart',
    'slotchange', 'stalled', 'submit', 'suspend', 'timeupdate', 'toggle', 'transitioncancel', 'transitionend', 'transitionrun',
    'transitionstart', 'volumechange', 'waiting', 'wheel',
  ];

  const handlerKey = lh.privateSymbol('handlers');

  // An event handler attribute's function, compiled as Chrome does: named onclick, its source named by the page's URL, with
  // the document, the form owner and the element on its scope chain. Its frames in error.stack and its toString() are
  // Chrome's ("HTMLDivElement.onclick", "function onclick(event) {...}"), not an eval inside dom.js.
  function compileAttrHandler(el, name, code) {
    const params = name === 'error' && lh.tagName(el) === 'body' ? 'event,source,lineno,colno,error'
      : el.namespaceURI === 'http://www.w3.org/2000/svg' ? 'evt' : 'event';

    if (!lh.compileFunction) {
      const f = new NativeFunction(...params.split(','), code);
      return function (event) {
        return f.apply(this, arguments);
      };
    }

    const form = el.form && lh.tagName(el.form) === 'form' ? el.form : null;
    return form ? lh.compileFunction(code, 'on' + name, params, lh.url(), global.document, form, el)
      : lh.compileFunction(code, 'on' + name, params, lh.url(), global.document, el);
  }

  function defineHandlers(proto, names, fromAttr) {
    for (const name of names) {
      defGetter(proto, 'on' + name, function () {
        const h = this[handlerKey] && this[handlerKey][name];
        if (h !== undefined) return h;

        if (fromAttr && lh.nodeType(this) === 1) {
          const code = lh.getAttr(this, 'on' + name);
          if (code) {
            if (!lh.csp('attr', code)) {
              (this[handlerKey] || (this[handlerKey] = Object.create(null)))[name] = null;
              return null;
            }

            try {
              const fn = compileAttrHandler(this, name, code);
              (this[handlerKey] || (this[handlerKey] = Object.create(null)))[name] = fn;
              return fn;
            } catch (e) {
              lh.log(lh.LOG.error, 'Error in on' + name + ' handler: ' + e.message);
            }
          }
        }

        return null;
      }, function (v) {
        const fn = typeof v === 'function' ? v : null;
        (this[handlerKey] || (this[handlerKey] = Object.create(null)))[name] = fn;
        handlerSlot(this, handlerTypes[name] || name, fn !== null);
      });
    }
  }

  const tabStops = new Set(['a', 'area', 'button', 'input', 'select', 'textarea', 'iframe', 'object', 'embed', 'summary']);

  class HTMLElement extends Element {
    // HTMLSpanElement and the other element interfaces reach here, not the global HTMLElement (a proxy): a customized
    // built-in (class extends HTMLSpanElement, defined with extends: 'span') is constructed and upgraded through them
    // (adobe.com's prices and checkout links: the constructor threw, the elements stayed without their state)
    constructor() {
      return constructHTMLElement(new.target);
    }

    get style() { return this._style || (this._style = lh.styleObject(new CSSStyleDeclaration(cacheOwner(this)))); }
    set style(v) { this.style.cssText = v == null ? '' : String(v); }
    get dataset() { return this._dataset || (this._dataset = newDataset(cacheOwner(this))); }
    set dataset(v) { }
    get title() { return lh.getAttr(this, 'title') || ''; }
    set title(v) { attrSet(this, 'title', v); }
    get lang() { return lh.getAttr(this, 'lang') || ''; }
    set lang(v) { attrSet(this, 'lang', v); }
    get dir() { return dirWord(lh.getAttr(this, 'dir')); }
    set dir(v) { attrSet(this, 'dir', v); }
    get hidden() { return attrHas(this, 'hidden'); }

    set hidden(v) {
      if (v) attrSet(this, 'hidden', '');
      else attrRemove(this, 'hidden');
    }

    // without the attribute, what the keyboard reaches anyway is 0: libraries that keep the focus inside a dialog
    // look for elements whose tabIndex is not negative
    get tabIndex() {
      const v = lh.getAttr(this, 'tabindex');

      if (v !== null) {
        const n = parseInt(v);
        if (!Number.isNaN(n)) return n;
      }

      const tag = lh.tagName(this);
      return tabStops.has(tag) || ((tag === 'video' || tag === 'audio') && lh.getAttr(this, 'controls') !== null) ? 0 : -1;
    }

    set tabIndex(v) { attrSet(this, 'tabindex', v); }
    get accessKey() { return lh.getAttr(this, 'accesskey') || ''; }
    set accessKey(v) { attrSet(this, 'accesskey', v); }

    get draggable() {
      return lh.getAttr(this, 'draggable') === 'true';
    }

    set draggable(v) {
      attrSet(this, 'draggable', v ? 'true' : 'false');
    }

    get contentEditable() {
      return lh.getAttr(this, 'contenteditable') || 'inherit';
    }

    set contentEditable(v) {
      attrSet(this, 'contenteditable', v);
    }

    get isContentEditable() { return lh.getAttr(this, 'contenteditable') === 'true'; }
    get innerText() { return innerTextOf(this); }

    set innerText(v) {
      const lines = (v === null ? '' : String(v)).split(/\r\n|\r|\n/);

      this.textContent = '';

      lines.forEach((line, i) => {
        if (i > 0) this.appendChild(document.createElement('br'));
        if (line !== '') this.appendChild(document.createTextNode(line));
      });
    }

    get outerText() { return this.innerText; }
    get offsetWidth() { return Math.round(lh.rect(this)[2]); }
    get offsetHeight() { return Math.round(lh.rect(this)[3]); }

    // a static <body> counts as the page
    get offsetLeft() {
      const r = lh.rect(this);
      const p = this.offsetParent;
      return Math.round((pageBody(p) ? r[0] : r[0] - lh.rect(p)[0] - p.clientLeft) + scrollShift(this, p, 0) + firstBoxShift(this, 0));
    }

    get offsetTop() {
      const r = lh.rect(this);
      const p = this.offsetParent;
      return Math.round((pageBody(p) ? r[1] : r[1] - lh.rect(p)[1] - p.clientTop) + scrollShift(this, p, 1) + firstBoxShift(this, 1));
    }

    get offsetParent() {
      // null without a box: display: none on the element or an ancestor (myaccount.google.com plays its avatar
      // animation only for the header whose offsetParent isn't null)
      if (!lh.hasBox(this) || lh.computedStyle(this, 'position') === 'fixed') return null;

      let p = lh.parent(this);
      while (p && p.nodeType === 1) {
        if (
          lh.tagName(p) === 'body' ||
          lh.computedStyle(p, 'position') !== 'static' ||
          lh.tagName(p) === 'td' ||
          lh.tagName(p) === 'th' ||
          lh.tagName(p) === 'table'
        ) {
          return p;
        }

        p = lh.parent(p);
      }

      return null;
    }

    get nonce() { return lh.getAttr(this, 'nonce') || ''; }
    set nonce(v) { lh.setAttr(this, 'nonce', String(v)); }
    get inert() { return attrHas(this, 'inert'); }

    set inert(v) {
      if (v) attrSet(this, 'inert', '');
      else attrRemove(this, 'inert');
    }

    get popover() {
      const t = popoverType(this);
      return t;
    }

    set popover(v) {
      if (v == null) attrRemove(this, 'popover');
      else attrSet(this, 'popover', v);
    }

    showPopover(options) {
      showPopoverEl(this, popoverSourceOption(options), true);
    }

    hidePopover() {
      if (popoverValid(this, true, true)) hidePopoverEl(this, null, false, true, true);
    }

    togglePopover(arg) {
      const force = typeof arg === 'boolean' ? arg : arg && typeof arg.force === 'boolean' ? arg.force : undefined;

      if (this._popoverOpen && force !== true) {
        if (popoverValid(this, true, true)) hidePopoverEl(this, null, false, true, true);
      } else if (!this._popoverOpen && force !== false) {
        showPopoverEl(this, typeof arg === 'object' ? popoverSourceOption(arg) : null, true);
      } else popoverValid(this, !!this._popoverOpen, true);

      return !!this._popoverOpen;
    }

    get autofocus() {
      return attrHas(this, 'autofocus');
    }

    set autofocus(v) {
      if (v) attrSet(this, 'autofocus', '');
      else attrRemove(this, 'autofocus');
    }

    get enterKeyHint() { return lh.getAttr(this, 'enterkeyhint') || ''; }
    set enterKeyHint(v) { attrSet(this, 'enterkeyhint', v); }
    get inputMode() { return lh.getAttr(this, 'inputmode') || ''; }
    set inputMode(v) { attrSet(this, 'inputmode', v); }
    get translate() { return lh.getAttr(this, 'translate') !== 'no'; }
    set translate(v) { attrSet(this, 'translate', v ? 'yes' : 'no'); }

    get spellcheck() {
      return lh.getAttr(this, 'spellcheck') !== 'false';
    }

    set spellcheck(v) {
      attrSet(this, 'spellcheck', v ? 'true' : 'false');
    }
  }

  defineHandlers(HTMLElement.prototype, eventHandlerNames, true);

  function resolveUrl(url) {
    url = String(url);

    // big data: URLs aren't parsed on every img.src read
    if (url.startsWith('data:')) return /[\t\n\r]/.test(url) || /^\s|\s$/.test(url) ? url.trim().replace(/[\t\n\r]/g, '') : url;

    try {
      return new URL(url, document.baseURI).href;
    } catch (e) {
      return url;
    }
  }

  function urlAttr(proto, prop, attr) {
    defGetter(proto, prop, function () {
      const v = lh.getAttr(this, attr || prop);
      return v === null ? '' : resolveUrl(v);
    }, function (v) {
      attrSet(this, attr || prop, v);
    });
  }

  function strAttr(proto, prop, attr, def) {
    defGetter(proto, prop, function () {
      const v = lh.getAttr(this, attr || prop.toLowerCase());
      return v === null ? (def === undefined ? '' : def) : v;
    }, function (v) {
      attrSet(this, attr || prop.toLowerCase(), v);
    });
  }

  function boolAttr(proto, prop, attr) {
    defGetter(proto, prop, function () {
      return attrHas(this, attr || prop.toLowerCase());
    }, function (v) {
      if (v) attrSet(this, attr || prop.toLowerCase(), '');
      else attrRemove(this, attr || prop.toLowerCase());
    });
  }

  function numAttr(proto, prop, attr, def) {
    defGetter(proto, prop, function () {
      const v = lh.getAttr(this, attr || prop.toLowerCase());
      const n = parseFloat(v);
      return isNaN(n) ? (def === undefined ? 0 : def) : n;
    }, function (v) {
      attrSet(this, attr || prop.toLowerCase(), v);
    });
  }

  class HTMLAnchorElement extends HTMLElement {
    get href() {
      const v = lh.getAttr(this, 'href');
      return v === null ? '' : resolveUrl(v);
    }

    set href(v) { attrSet(this, 'href', v); }

    toString() {
      return this.href;
    }
  }

  urlFields(HTMLAnchorElement.prototype);
  for (const a of ['target', 'download', 'rel', 'hreflang', 'type', 'name', 'ping', 'referrerPolicy'])
    strAttr(HTMLAnchorElement.prototype, a);

  defGetter(HTMLAnchorElement.prototype, 'relList', function () {
    return this._relList || (this._relList = newTokenList(cacheOwner(this), 'rel'));
  });

  function urlFields(proto) {
    for (const f of ['protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'origin', 'username', 'password']) {
      defGetter(proto, f, function () {
        try {
          return new URL(this.href)[f];
        } catch (e) {
          return '';
        }
      }, function (v) {
        try {
          const u = new URL(this.href);
          u[f] = v;
          this.href = u.href;
        } catch (e) { }
      });
    }
  }

  class HTMLAreaElement extends HTMLAnchorElement { }

  class HTMLImageElement extends HTMLElement {
    get src() {
      const v = lh.getAttr(this, 'src');
      return v === null ? '' : resolveUrl(v);
    }

    set src(v) { attrSet(this, 'src', v); }
    get currentSrc() { return imageUrl(this) || ''; }
    get complete() { return this._complete !== false; }

    // the decoded image's size; a clone or a second element of a cached URL had no load event to keep it (it gave its box)
    get naturalWidth() { return imageNatural(this)[0]; }
    get naturalHeight() { return imageNatural(this)[1]; }

    get width() {
      const v = lh.getAttr(this, 'width');
      return v !== null && /^\d+$/.test(v) ? +v : !lh.connected(this) && this._natural ? this._natural[0] : Math.round(lh.rect(this)[2]);
    }

    set width(v) {
      attrSet(this, 'width', v);
    }

    get height() {
      const v = lh.getAttr(this, 'height');
      return v !== null && /^\d+$/.test(v) ? +v : !lh.connected(this) && this._natural ? this._natural[1] : Math.round(lh.rect(this)[3]);
    }

    set height(v) {
      attrSet(this, 'height', v);
    }

    get x() { return lh.rect(this)[0]; }
    get y() { return lh.rect(this)[1]; }

    decode() {
      return new Promise((resolve, reject) => {
        const fail = () => reject(new DOMException('The source image cannot be decoded.', 'EncodingError'));
        if (lh.getAttr(this, 'src') === null && lh.getAttr(this, 'srcset') === null) return fail();
        if (this._complete !== false) return this._failed ? fail() : resolve();

        const done = (e) => {
          lh.unlisten(this, 'load', done);
          lh.unlisten(this, 'error', done);
          if (e.type === 'load') resolve();
          else fail();
        };

        lh.listen(this, 'load', done);
        lh.listen(this, 'error', done);
      });
    }
  }

  for (const a of ['alt', 'srcset', 'sizes', 'crossOrigin', 'useMap', 'loading', 'decoding', 'referrerPolicy', 'fetchPriority'])
    strAttr(HTMLImageElement.prototype, a, a.toLowerCase());
  boolAttr(HTMLImageElement.prototype, 'isMap');

  class HTMLScriptElement extends HTMLElement {
    get src() {
      const v = lh.getAttr(this, 'src');
      return v === null ? '' : resolveUrl(v);
    }

    set src(v) { attrSet(this, 'src', v); }
    get text() { return lh.data(this); }
    set text(v) { lh.setText(this, String(v)); }
    get innerHTML() { return lh.data(this); }
    set innerHTML(v) { lh.setText(this, String(v)); }
    get textContent() { return lh.data(this); }
    set textContent(v) { lh.setText(this, v == null ? '' : String(v)); }
    get innerText() { return lh.data(this); }
    set innerText(v) { lh.setText(this, String(v)); }

    static supports(type) {
      return type === 'classic' || type === 'module';
    }
  }

  for (const a of ['type', 'charset', 'crossOrigin', 'integrity', 'referrerPolicy', 'nonce'])
    strAttr(HTMLScriptElement.prototype, a, a.toLowerCase());
  for (const a of ['async', 'defer', 'noModule'])
    boolAttr(HTMLScriptElement.prototype, a, a.toLowerCase());

  {
    const desc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'async');
    Object.defineProperty(HTMLScriptElement.prototype, 'async', {
      get: desc.get,
      set(v) {
        this._explicitAsync = !!v;
        desc.set.call(this, v);
      },
      configurable: true,
      enumerable: true,
    });
  }

  class HTMLStyleElement extends HTMLElement {
    get sheet() { return this._sheet || (this._sheet = new CSSStyleSheet(cacheOwner(this))); }
    get media() { return lh.getAttr(this, 'media') || ''; }
    set media(v) { attrSet(this, 'media', v); }

    get disabled() {
      const s = this.sheet;
      return !!s && s.disabled === true;
    }

    set disabled(v) {
      const s = this.sheet;
      if (s) s.disabled = v;
    }
  }

  class HTMLLinkElement extends HTMLElement {
    get href() {
      const v = lh.getAttr(this, 'href');
      return v === null ? '' : resolveUrl(v);
    }

    set href(v) { attrSet(this, 'href', v); }

    get sheet() {
      return lh.getAttr(this, 'rel') === 'stylesheet' ? (this._sheet || (this._sheet = new CSSStyleSheet(cacheOwner(this)))) : null;
    }

    get disabled() {
      const s = this.sheet;
      return !!s && s.disabled === true;
    }

    set disabled(v) {
      const s = this.sheet;
      if (s) s.disabled = v;
    }
  }

  for (const a of [
    'rel', 'media', 'type', 'as', 'crossOrigin', 'integrity', 'hreflang', 'referrerPolicy', 'sizes', 'imageSrcset', 'imageSizes',
  ]) {
    strAttr(HTMLLinkElement.prototype, a, a.toLowerCase());
  }

  defGetter(HTMLLinkElement.prototype, 'relList', function () {
    return this._relList || (this._relList = newTokenList(cacheOwner(this), 'rel'));
  });

  class HTMLMetaElement extends HTMLElement { }
  for (const a of ['name', 'content', 'httpEquiv', 'charset', 'media'])
    strAttr(HTMLMetaElement.prototype, a, a === 'httpEquiv' ? 'http-equiv' : a);

  class HTMLBaseElement extends HTMLElement { }
  urlAttr(HTMLBaseElement.prototype, 'href');
  strAttr(HTMLBaseElement.prototype, 'target');

  class HTMLTitleElement extends HTMLElement {
    get text() { return lh.text(this); }
    set text(v) { this.textContent = v; }
  }

  class HTMLBodyElement extends HTMLElement { }

  // <body> handlers that are really the window's
  const bodyWindowHandlers = new Set([
    'blur', 'error', 'focus', 'load', 'resize', 'scroll', 'afterprint', 'beforeprint', 'beforeunload', 'hashchange', 'languagechange',
    'message', 'messageerror', 'offline', 'online', 'pagehide', 'pageshow', 'popstate', 'rejectionhandled', 'storage',
    'unhandledrejection', 'unload',
  ]);

  for (const n of bodyWindowHandlers) {
    defGetter(HTMLBodyElement.prototype, 'on' + n, function () {
      return global['on' + n];
    }, function (v) {
      global['on' + n] = v;
    });
  }

  const bodyHandlerCache = Object.create(null);

  lh.bodyWindowHandler = function (name) {
    if (!bodyWindowHandlers.has(name)) return null;

    const body = global.document && global.document.body;
    if (!body || lh.tagName(body) !== 'body') return null;

    const code = lh.getAttr(body, 'on' + name);
    if (!code) return null;

    const cached = bodyHandlerCache[name];
    if (cached && cached.code === code) return cached.fn;

    let fn = null;
    if (lh.csp('attr', code)) {
      try {
        fn = compileAttrHandler(body, name, code);
      } catch (e) {
        lh.log(lh.LOG.error, 'Error in on' + name + ' handler: ' + e.message);
      }
    }

    bodyHandlerCache[name] = { code, fn };
    return fn;
  };

  class HTMLHtmlElement extends HTMLElement { }
  class HTMLHeadElement extends HTMLElement { }
  class HTMLDivElement extends HTMLElement { }
  class HTMLSpanElement extends HTMLElement { }
  class HTMLParagraphElement extends HTMLElement { }
  class HTMLHeadingElement extends HTMLElement { }
  class HTMLBRElement extends HTMLElement { }
  class HTMLHRElement extends HTMLElement { }
  class HTMLPreElement extends HTMLElement { }
  class HTMLQuoteElement extends HTMLElement { }
  class HTMLUListElement extends HTMLElement { }

  class HTMLOListElement extends HTMLElement { }
  numAttr(HTMLOListElement.prototype, 'start', 'start', 1);
  boolAttr(HTMLOListElement.prototype, 'reversed');

  class HTMLLIElement extends HTMLElement { }
  numAttr(HTMLLIElement.prototype, 'value');

  class HTMLDListElement extends HTMLElement { }

  class HTMLTableElement extends HTMLElement {
    // the head's rows first, then those of the bodies and the table itself, then the foot's
    get rows() { return ownList(this, 'rows', () => this._allRows()); }

    _allRows() {
      const head = [];
      const body = [];
      const foot = [];

      for (const e of childElements(this)) {
        const tag = e.localName;
        if (tag === 'tr') body.push(e);
        else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
          const to = tag === 'thead' ? head : tag === 'tfoot' ? foot : body;
          for (const row of childElements(e))
            if (row.localName === 'tr') to.push(row);
        }
      }

      return [...head, ...body, ...foot];
    }

    get tBodies() { return ownList(this, 'tBodies', () => childElements(this).filter(e => e.localName === 'tbody')); }
    get tHead() { return childElements(this).find(e => e.localName === 'thead') || null; }
    get tFoot() { return childElements(this).find(e => e.localName === 'tfoot') || null; }
    get caption() { return childElements(this).find(e => e.localName === 'caption') || null; }

    createTBody() {
      const t = document.createElement('tbody');
      this.appendChild(t);
      return t;
    }

    createTHead() {
      return this.tHead || this.insertBefore(document.createElement('thead'), this.firstChild);
    }

    createCaption() {
      return this.caption || this.insertBefore(document.createElement('caption'), this.firstChild);
    }

    deleteTHead() {
      const t = this.tHead;
      if (t) t.remove();
    }

    insertRow(i) {
      const rows = this.rows;
      if (i === undefined) i = -1;
      if (i < -1 || i > rows.length) {
        throw new DOMException(
          "Failed to execute 'insertRow' on 'HTMLTableElement': The index provided (" + i +
            ') is outside the range [-1, ' + rows.length + '].',
          'IndexSizeError',
        );
      }

      const r = document.createElement('tr');

      if (!rows.length) {
        const bodies = this.tBodies;
        (bodies[bodies.length - 1] || this.createTBody()).appendChild(r);
      } else if (i === -1 || i === rows.length) rows[rows.length - 1].parentNode.appendChild(r);
      else rows[i].parentNode.insertBefore(r, rows[i]);

      return r;
    }

    deleteRow(i) {
      const r = this.rows;
      if (r[i < 0 ? r.length + i : i]) r[i < 0 ? r.length + i : i].remove();
    }
  }

  class HTMLTableSectionElement extends HTMLElement {
    get rows() { return ownList(this, 'rows', () => childElements(this).filter(e => e.localName === 'tr')); }

    insertRow(i) {
      const r = document.createElement('tr');
      const rows = this.rows;

      if (i === undefined || i === -1 || i >= rows.length) this.appendChild(r);
      else this.insertBefore(r, rows[i]);

      return r;
    }

    deleteRow(i) {
      const r = this.rows;
      if (r[i < 0 ? r.length + i : i]) r[i < 0 ? r.length + i : i].remove();
    }
  }

  class HTMLTableRowElement extends HTMLElement {
    get cells() {
      return ownList(this, 'cells', () => childElements(this).filter(e => e.localName === 'td' || e.localName === 'th'));
    }

    get rowIndex() {
      const t = this.closest('table');
      return t ? t.rows.indexOf(this) : -1;
    }

    get sectionRowIndex() {
      const p = lh.parent(this);
      return p && p.rows ? p.rows.indexOf(this) : -1;
    }

    insertCell(i) {
      const c = document.createElement('td');
      const cells = this.cells;

      if (i === undefined || i === -1 || i >= cells.length) this.appendChild(c);
      else this.insertBefore(c, cells[i]);

      return c;
    }

    deleteCell(i) {
      const c = this.cells;
      if (c[i < 0 ? c.length + i : i]) c[i < 0 ? c.length + i : i].remove();
    }
  }

  class HTMLTableCellElement extends HTMLElement {
    get cellIndex() {
      const p = lh.parent(this);
      return p && p.cells ? p.cells.indexOf(this) : -1;
    }
  }

  numAttr(HTMLTableCellElement.prototype, 'colSpan', 'colspan', 1);
  numAttr(HTMLTableCellElement.prototype, 'rowSpan', 'rowspan', 1);
  strAttr(HTMLTableCellElement.prototype, 'headers');
  strAttr(HTMLTableCellElement.prototype, 'scope');
  strAttr(HTMLTableCellElement.prototype, 'abbr');

  class HTMLTableCaptionElement extends HTMLElement { }

  class HTMLTableColElement extends HTMLElement { }
  numAttr(HTMLTableColElement.prototype, 'span', 'span', 1);

  class HTMLLabelElement extends HTMLElement {
    get htmlFor() { return lh.getAttr(this, 'for') || ''; }
    set htmlFor(v) { attrSet(this, 'for', v); }

    get control() {
      const f = lh.getAttr(this, 'for');
      return f ? document.getElementById(f) : this.querySelector('input,select,textarea,button');
    }

    get form() { return this.closest('form'); }
  }

  // the document's elements with a form attribute, found again only after a change of the document
  let formMarks = [];
  let formMarksGen = -1;

  function markedForForms() {
    const gen = lh.domGeneration();
    if (gen !== formMarksGen) {
      formMarks = lh.queryAll(lh.root(), '[form]', false);
      formMarksGen = gen;
    }

    return formMarks;
  }

  const listedControls = 'input:not([type=image i]),select,textarea,button,fieldset,output,object';

  // what a form owns: the controls in it, less those that name another form, and those elsewhere that name it
  function formControls(form, more) {
    // a loop over form.elements asks for the same list each time
    const gen = lh.domGeneration();
    if (gen === lastControls.gen && form === lastControls.form && more === lastControls.more) return lastControls.list;

    const list = findControls(form, more);
    lastControls = { gen, form, more, list };
    return list;
  }

  let lastControls = { gen: -1, form: null, more: '', list: null };

  function findControls(form, more) {
    const sel = more ? listedControls + ',' + more : listedControls;
    const inside = lh.queryAll(form, sel, false);
    if (!lh.connected(form)) return inside;

    const root = shadowRoots ? form.getRootNode() : document;
    const marked = root === document ? markedForForms() : root.querySelectorAll('[form]');
    if (!marked.length) return inside;

    const byId = new Set(marked);
    const own = inside.filter(el => !byId.has(el) || formOwnerOf(el) === form);
    const outside = marked.filter(el => !physicallyContains(form, el) && el.matches(sel) && formOwnerOf(el) === form);

    if (!outside.length) return own;
    return own.concat(outside).sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
  }

  // the form-associated custom elements (22-platform)
  function customControls() {
    const names = lh.formAssociatedNames;
    return names !== undefined && names.size !== 0 ? [...names].join(',') : '';
  }

  const groupLists = lh.privateSymbol('groups');

  class HTMLFormElement extends HTMLElement {
    get elements() {
      const more = customControls();
      return ownList(this, 'elements ' + more, () => formControls(this, more), list => withGroups(list, this));
    }

    get length() { return this.elements.length; }

    submit() {
      if (!(lh.fileSubmit && lh.fileSubmit(this, null))) lh.submitForm(this, null);
    }

    requestSubmit(submitter) {
      if (
        dispatchEvent(this, trust(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: submitter || null }))) &&
        !(lh.fileSubmit && lh.fileSubmit(this, submitter || null))
      ) {
        lh.submitForm(this, submitter || null);
      }
    }

    reset() {
      if (dispatchEvent(this, trust(new Event('reset', { bubbles: true, cancelable: true })))) lh.resetForm(this);
    }

    checkValidity() {
      return true;
    }

    reportValidity() {
      return true;
    }
  }

  for (const a of ['action', 'name', 'target', 'autocomplete', 'acceptCharset'])
    strAttr(HTMLFormElement.prototype, a, a === 'acceptCharset' ? 'accept-charset' : a.toLowerCase());

  {
    const encodings = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];
    for (const [prop, attr, words] of [
      ['method', 'method', ['get', 'post', 'dialog']],
      ['enctype', 'enctype', encodings],
      ['encoding', 'enctype', encodings],
    ]) {
      defProp(HTMLFormElement.prototype, prop, {
        get() {
          const v = (lh.getAttr(this, attr) || '').toLowerCase();
          return words.includes(v) ? v : words[0];
        },
        set(v) {
          attrSet(this, attr, v);
        },
        configurable: true,
        enumerable: true,
      });
    }
  }

  boolAttr(HTMLFormElement.prototype, 'noValidate', 'novalidate');

  // What the text of a number, date or time field is as a number: milliseconds since 1970 for a date, a week and a
  // local date and time, since midnight for a time, months since January 1970 for a month. NaN for other text.
  function fieldNumber(type, v) {
    let m;
    // unlike Date.UTC(), years below 100 stay what they are; NaN for a day the month doesn't have
    const day = (year, month, date) => {
      const d = new Date(0);
      d.setUTCFullYear(year, month - 1, date);
      return +year > 0 && d.getUTCMonth() === month - 1 && d.getUTCDate() === +date ? +d : NaN;
    };
    const ms = f => +((f || '0') + '00').slice(0, 3);

    switch (type) {
      case 'number':
      case 'range': {
        const n = Number(v);
        return v.trim() === '' || !isFinite(n) ? NaN : n;
      }
      case 'date': {
        if (!(m = /^(\d{4,})-(\d\d)-(\d\d)$/.exec(v))) return NaN;
        return day(m[1], m[2], m[3]);
      }
      case 'month': return (m = /^(\d{4,})-(\d\d)$/.exec(v)) && +m[2] >= 1 && +m[2] <= 12 ? (+m[1] - 1970) * 12 + +m[2] - 1 : NaN;
      case 'week': {
        if (!(m = /^(\d{4,})-W(\d\d)$/.exec(v)) || +m[2] < 1 || +m[2] > 53) return NaN;

        // week 1 is the one with January 4th; weeks start on Monday
        const jan4 = day(m[1], 1, 4);
        return jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 864e5 + (+m[2] - 1) * 7 * 864e5;
      }
      case 'time':
        return (m = /^(\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(v)) && +m[1] < 24 && +m[2] < 60 && +(m[3] || 0) < 60
          ? ((+m[1] * 60 + +m[2]) * 60 + +(m[3] || 0)) * 1000 + ms(m[4])
          : NaN;
      case 'datetime-local': {
        const [date, time] = v.split(/[T ]/);
        return time === undefined ? NaN : fieldNumber('date', date) + fieldNumber('time', time);
      }
    }

    return NaN;
  }

  // the text of such a field for a number
  function fieldText(type, n) {
    if (!isFinite(n)) return '';

    const p = (x, w) => String(x).padStart(w || 2, '0');
    const date = d => p(d.getUTCFullYear(), 4) + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
    const time = d => p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + (
      d.getUTCSeconds() || d.getUTCMilliseconds()
        ? ':' + p(d.getUTCSeconds()) + (d.getUTCMilliseconds() ? '.' + p(d.getUTCMilliseconds(), 3) : '')
        : ''
    );

    switch (type) {
      case 'date': return date(new Date(n));
      case 'month': return p(1970 + Math.floor(n / 12), 4) + '-' + p(((n % 12) + 12) % 12 + 1);
      case 'week': {
        // the year of a week is the year of its Thursday
        const d = new Date(n);
        const thursday = new Date(+d + (3 - (d.getUTCDay() + 6) % 7) * 864e5);
        const jan4 = Date.UTC(thursday.getUTCFullYear(), 0, 4);
        const first = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 864e5;

        return p(thursday.getUTCFullYear(), 4) + '-W' + p(Math.floor((+d - first) / (7 * 864e5)) + 1);
      }
      case 'time': return time(new Date(((n % 864e5) + 864e5) % 864e5));
      case 'datetime-local': return date(new Date(n)) + 'T' + time(new Date(n));
    }

    return String(n);
  }

  // what step="1" adds, the step without the attribute
  const stepScales = {
    number: [1, 1], range: [1, 1], date: [864e5, 1], month: [1, 1], week: [7 * 864e5, 1], time: [1000, 60], 'datetime-local': [1000, 60]
  };

  // the step of a field and the value its steps are counted from; null with step="any"
  function fieldStep(el, type) {
    const text = (lh.getAttr(el, 'step') || '').trim();
    if (text.toLowerCase() === 'any') return null;

    const [scale, usual] = stepScales[type];
    const given = fieldNumber('number', text);
    const min = fieldNumber(type, lh.getAttr(el, 'min') || '');
    const value = fieldNumber(type, lh.getAttr(el, 'value') || '');

    // weeks count from the one of January 1st 1970, which began on December 29th
    const start = type === 'week' ? -3 * 864e5 : 0;
    return { step: (given > 0 ? given : usual) * scale, base: !isNaN(min) ? min : !isNaN(value) ? value : start };
  }

  // how many steps a value is from the base; a whole number despite the rounding of 0.1 and the like
  function stepsFrom({ step, base }, value) {
    const steps = (value - base) / step;
    const whole = Math.round(steps);
    return Math.abs(steps - whole) <= 1e-7 * Math.max(1, Math.abs(steps)) ? whole : steps;
  }

  function stepField(el, count, method) {
    const type = el.type;
    const refuse = why => {
      throw new DOMException("Failed to execute '" + method + "' on 'HTMLInputElement': This form element " + why, 'InvalidStateError');
    };

    if (!stepScales[type]) refuse('is not steppable.');
    const rule = fieldStep(el, type);
    if (!rule) refuse('does not have an allowed value step.');

    const limit = (name, usual) => {
      const n = fieldNumber(type, lh.getAttr(el, name) || '');
      return isNaN(n) ? usual : n;
    };
    const min = limit('min', type === 'range' || type === 'time' ? 0 : -Infinity);
    const max = limit('max', type === 'range' ? 100 : type === 'time' ? 864e5 - 1 : Infinity);

    const now = fieldNumber(type, el.value) || 0;
    if (!count || min > max || (count > 0 ? now >= max : now <= min)) return;

    const up = count > 0;

    // between two steps, the first one goes to the next of them
    let steps = stepsFrom(rule, now);
    if (!Number.isInteger(steps)) {
      steps = count > 0 ? Math.ceil(steps) : Math.floor(steps);
      count -= Math.sign(count);
    }

    steps += count;
    steps = Math.max(steps, Math.ceil(stepsFrom(rule, min)));
    steps = Math.min(steps, Math.floor(stepsFrom(rule, max)));

    const value = Number((rule.base + steps * rule.step).toPrecision(15));
    if (up ? value < now : value > now && now >= min) return;

    el.value = fieldText(type, value);
  }

  function labelsOf(el) {
    const id = el.id;
    if (!id) return makeNodeList([]);

    const quoted = id.replace(/["\\]/g, '\\$&').replace(/[\n\r\f]/g, c => '\\' + c.charCodeAt(0).toString(16) + ' ');
    return document.querySelectorAll('label[for="' + quoted + '"]');
  }

  const inputOnly = (el) => {
    if (lh.tagName(el) !== 'input') throw new TypeError('Illegal invocation');
    return el;
  };

  class HTMLInputElement extends HTMLElement {
    get type() { return (lh.getAttr(this, 'type') || 'text').toLowerCase(); }
    set type(v) { attrSet(this, 'type', v); }

    get value() {
      const t = this.type;
      if (t === 'checkbox' || t === 'radio') return lh.getAttr(this, 'value') ?? 'on';
      if (t === 'file') return '';

      const v = lh.fieldValue(this);
      const s = v === null ? (lh.getAttr(this, 'value') || '') : v;
      return t === 'color' ? (/^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : '#000000') : s;
    }

    set value(v) {
      const t = this.type;
      if (t === 'checkbox' || t === 'radio' || t === 'hidden' || t === 'submit' || t === 'button' || t === 'reset' || t === 'image') {
        attrSet(this, 'value', v);
        return;
      }

      if (t === 'file') return;

      if (this._userEdited) this._userEdited = false;
      let text = v === null ? '' : String(v);
      if (stepScales[t] && t !== 'range' && isNaN(fieldNumber(t, text))) text = '';
      lh.setFieldValue(this, text);
    }

    get defaultValue() { return lh.getAttr(this, 'value') || ''; }
    set defaultValue(v) { attrSet(this, 'value', v); }
    get checked() { return lh.isChecked(inputOnly(this)); }
    set checked(v) { lh.setChecked(inputOnly(this), !!v); }
    get defaultChecked() { return attrHas(this, 'checked'); }

    set defaultChecked(v) {
      if (v) attrSet(this, 'checked', '');
      else attrRemove(this, 'checked');
    }

    get form() { return formOwnerOf(this); }
    get labels() { return labelsOf(this); }
    get files() { return []; }
    get valueAsNumber() { return fieldNumber(this.type, this.value); }

    set valueAsNumber(v) {
      if (!/^(date|month|week|time|datetime-local|number|range)$/.test(this.type)) {
        throw new DOMException(
          "Failed to set the 'valueAsNumber' property on 'HTMLInputElement': This input element does not support Number values.",
          'InvalidStateError',
        );
      }

      v = Number(v);
      if (v === Infinity || v === -Infinity) {
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'valueAsNumber' property on 'HTMLInputElement': ",
          "The value provided is infinite.",
        );
      }

      this.value = fieldText(this.type, v);
    }

    get valueAsDate() {
      const t = this.type;
      if (t !== 'date' && t !== 'month' && t !== 'week' && t !== 'time') return null;

      const n = fieldNumber(t, this.value);
      return isNaN(n) ? null : new Date(t === 'month' ? Date.UTC(1970, n) : n);
    }

    set valueAsDate(d) {
      const t = this.type;
      if (t !== 'date' && t !== 'month' && t !== 'week' && t !== 'time') {
        throw new DOMException(
          "Failed to set the 'valueAsDate' property on 'HTMLInputElement': This input element does not support Date values.",
          'InvalidStateError',
        );
      }

      if (d === null || d === undefined || isNaN(+d)) {
        this.value = '';
        return;
      }

      this.value = fieldText(t, t === 'month' ? (d.getUTCFullYear() - 1970) * 12 + d.getUTCMonth() : +d);
    }

    get validity() {
      return {
        valid: true,
        valueMissing: false,
        typeMismatch: false,
        patternMismatch: false,
        tooLong: false,
        tooShort: false,
        rangeUnderflow: false,
        rangeOverflow: false,
        stepMismatch: false,
        badInput: false,
        customError: false,
      };
    }

    get validationMessage() { return ''; }
    get willValidate() { return true; }

    get selectionStart() {
      const s = lh.fieldSelection(this);
      return s ? s[0] : null;
    }

    set selectionStart(v) {
      const s = lh.fieldSelection(this) || [0, 0];
      this.setSelectionRange(+v, Math.max(+v, s[1]));
    }

    get selectionEnd() {
      const s = lh.fieldSelection(this);
      return s ? s[1] : null;
    }

    set selectionEnd(v) {
      const s = lh.fieldSelection(this) || [0, 0];
      this.setSelectionRange(Math.min(s[0], +v), +v);
    }

    get selectionDirection() {
      const s = lh.fieldSelection(this);
      return s && s[0] !== s[1] ? (s[2] ? 'forward' : 'backward') : 'none';
    }

    set selectionDirection(v) { }
    get list() { return null; }

    checkValidity() {
      return true;
    }

    reportValidity() {
      return true;
    }

    setCustomValidity() { }

    select() {
      lh.selectField(this);
    }

    setSelectionRange(s, e) {
      lh.setFieldSelection(this, s | 0, e | 0);
    }

    setRangeText(text, start, end) {
      lh.quietSelection(this, () => {
        const s = lh.fieldSelection(this) || [0, 0];
        if (start === undefined) {
          start = s[0];
          end = s[1];
        }

        const v = this.value;
        this.value = v.slice(0, start) + text + v.slice(end);
        lh.setFieldSelection(this, start, start + text.length);
      });
    }

    stepUp(n) {
      stepField(this, n === undefined ? 1 : n | 0, 'stepUp');
    }

    stepDown(n) {
      stepField(this, -(n === undefined ? 1 : n | 0), 'stepDown');
    }

    showPicker() { }
  }

  for (const a of ['name', 'placeholder', 'accept', 'alt', 'autocomplete', 'max', 'min', 'pattern', 'step', 'src', 'dirName', 'inputMode'])
    strAttr(HTMLInputElement.prototype, a, a.toLowerCase());
  for (const a of ['disabled', 'readOnly', 'required', 'multiple', 'autofocus'])
    boolAttr(HTMLInputElement.prototype, a, a.toLowerCase());

  // a state of its own, no attribute
  Object.defineProperty(HTMLInputElement.prototype, 'indeterminate', {
    get() { return !!this._indeterminate; },
    set(v) {
      this._indeterminate = !!v;
      lh.setPseudoClass(this, 'indeterminate', this._indeterminate);
    },
    configurable: true,
    enumerable: true,
  });

  numAttr(HTMLInputElement.prototype, 'maxLength', 'maxlength', -1);
  numAttr(HTMLInputElement.prototype, 'minLength', 'minlength', -1);
  numAttr(HTMLInputElement.prototype, 'size', 'size', 20);

  class HTMLTextAreaElement extends HTMLElement {
    get type() { return 'textarea'; }

    get value() {
      const v = lh.fieldValue(this);
      return v === null ? lh.text(this) : v;
    }

    set value(v) {
      if (this._userEdited) this._userEdited = false;
      lh.setFieldValue(this, v === null ? '' : String(v));
    }

    get defaultValue() { return lh.text(this); }
    set defaultValue(v) { this.textContent = v; }
    get textLength() { return this.value.length; }
    get form() { return formOwnerOf(this); }
    get labels() { return labelsOf(this); }
    get validity() { return { valid: true }; }
    get validationMessage() { return ''; }
    get willValidate() { return true; }

    get selectionStart() {
      const s = lh.fieldSelection(this);
      return s ? s[0] : 0;
    }

    set selectionStart(v) {
      const s = lh.fieldSelection(this) || [0, 0];
      this.setSelectionRange(+v, Math.max(+v, s[1]));
    }

    get selectionEnd() {
      const s = lh.fieldSelection(this);
      return s ? s[1] : 0;
    }

    set selectionEnd(v) {
      const s = lh.fieldSelection(this) || [0, 0];
      this.setSelectionRange(Math.min(s[0], +v), +v);
    }

    get selectionDirection() {
      const s = lh.fieldSelection(this);
      return s && s[0] !== s[1] ? (s[2] ? 'forward' : 'backward') : 'none';
    }

    set selectionDirection(v) { }

    checkValidity() {
      return true;
    }

    reportValidity() {
      return true;
    }

    setCustomValidity() { }

    select() {
      lh.selectField(this);
    }

    setSelectionRange(s, e) {
      lh.setFieldSelection(this, s | 0, e | 0);
    }

    setRangeText(text, start, end) {
      lh.quietSelection(this, () => {
        const s = lh.fieldSelection(this) || [0, 0];
        if (start === undefined) {
          start = s[0];
          end = s[1];
        }

        const v = this.value;
        this.value = v.slice(0, start) + text + v.slice(end);
        lh.setFieldSelection(this, start, start + text.length);
      });
    }
  }

  for (const a of ['name', 'placeholder', 'wrap', 'autocomplete', 'dirName'])
    strAttr(HTMLTextAreaElement.prototype, a, a.toLowerCase());
  for (const a of ['disabled', 'readOnly', 'required', 'autofocus'])
    boolAttr(HTMLTextAreaElement.prototype, a, a.toLowerCase());

  numAttr(HTMLTextAreaElement.prototype, 'rows', 'rows', 2);
  numAttr(HTMLTextAreaElement.prototype, 'cols', 'cols', 20);
  numAttr(HTMLTextAreaElement.prototype, 'maxLength', 'maxlength', -1);
  numAttr(HTMLTextAreaElement.prototype, 'minLength', 'minlength', -1);

  class HTMLButtonElement extends HTMLElement {
    get type() { return (lh.getAttr(this, 'type') || 'submit').toLowerCase(); }
    set type(v) { attrSet(this, 'type', v); }
    get form() { return formOwnerOf(this); }
    get labels() { return makeNodeList([]); }
    get validity() { return { valid: true }; }
    get validationMessage() { return ''; }
    get willValidate() { return true; }

    checkValidity() {
      return true;
    }

    reportValidity() {
      return true;
    }

    setCustomValidity() { }
  }

  for (const a of ['name', 'value', 'formAction', 'formMethod', 'formTarget', 'formEnctype', 'popoverTarget', 'popoverTargetAction'])
    strAttr(HTMLButtonElement.prototype, a, a.toLowerCase());
  for (const a of ['disabled', 'autofocus', 'formNoValidate'])
    boolAttr(HTMLButtonElement.prototype, a, a.toLowerCase());

  // the options of a select as they are now
  const optionsNow = select => makeNodeList(lh.queryAll(select, 'option', false));

  function setOptionCount(select, n) {
    n = Math.min(Number(n) >>> 0, 100000);
    const all = lh.queryAll(select, 'option', false);

    for (let i = all.length - 1; i >= n; i--)
      all[i].remove();
    for (let i = all.length; i < n; i++)
      select.appendChild(document.createElement('option'));
  }

  function setOptionAt(select, i, option) {
    const all = lh.queryAll(select, 'option', false);

    if (option === null || option === undefined) {
      if (all[i]) all[i].remove();
      return;
    }
    if (!(option instanceof HTMLOptionElement)) {
      throw new TypeError(
        "Failed to set an indexed property on 'HTMLOptionsCollection': parameter 2 is not of type 'HTMLOptionElement'.",
      );
    }

    if (i < all.length) {
      if (all[i] !== option) all[i].parentNode.replaceChild(option, all[i]);
      return;
    }

    setOptionCount(select, i);
    select.appendChild(option);
  }

  // select.options: live, and a script also writes to it (options.length = 0, options[i] = new Option(...),
  // options.add(), options.remove()); pages fill their dependent lists this way
  function optionsOf(select) {
    const list = Object.setPrototypeOf(queryList(() => lh.queryAll(select, 'option', false), true), HTMLOptionsCollection.prototype);

    const options = new Proxy(list, {
      getOwnPropertyDescriptor: listedName,

      get(t, k) {
        return Reflect.get(t, k, t);
      },

      set(t, k, v) {
        if (!isIndexKey(k)) return Reflect.set(t, k, v, t);

        setOptionAt(select, +k, v);
        return true;
      },
    });

    listOwners.set(list, select);
    listOwners.set(options, select);
    return options;
  }

  class HTMLSelectElement extends HTMLElement {
    get type() { return this.multiple ? 'select-multiple' : 'select-one'; }

    get options() {
      const o = cacheOwner(this);
      return o._options || (o._options = optionsOf(o));
    }

    get length() { return optionsNow(this).length; }
    set length(n) { setOptionCount(this, n); }
    // made each time: a choice the user makes is no change of the document, so a kept list would miss it
    get selectedOptions() { return queryList(() => optionsNow(this).filter(o => lh.isChecked(o)), true); }
    get selectedIndex() { return lh.selectedIndex(this); }
    set selectedIndex(i) { lh.selectAt(this, Number(i) | 0); }

    get value() {
      const on = optionsNow(this).find(o => lh.isChecked(o));
      return on ? on.value : '';
    }

    set value(v) {
      v = String(v);
      lh.selectAt(this, optionsNow(this).findIndex(o => o.value === v));
    }

    get form() { return formOwnerOf(this); }
    get labels() { return labelsOf(this); }
    get validity() { return { valid: true }; }
    get validationMessage() { return ''; }
    get willValidate() { return true; }

    item(i) {
      return optionsNow(this)[i] || null;
    }

    namedItem(n) {
      return optionsNow(this).find(o => o.id === n || o.name === n) || null;
    }

    add(o, before) {
      if (before == null) this.appendChild(o);
      else {
        const at = typeof before === 'number' ? optionsNow(this)[before] : before;
        if (at) at.parentNode.insertBefore(o, at);
        else this.appendChild(o);
      }
    }

    remove(i) {
      if (i === undefined) {
        childNodeMethods.remove.call(this);
        return;
      }

      const o = optionsNow(this)[i];
      if (o) o.remove();
    }

    checkValidity() {
      return true;
    }

    reportValidity() {
      return true;
    }

    setCustomValidity() { }
    showPicker() { }
  }

  for (const a of ['name', 'autocomplete'])
    strAttr(HTMLSelectElement.prototype, a);
  for (const a of ['disabled', 'multiple', 'required', 'autofocus'])
    boolAttr(HTMLSelectElement.prototype, a);

  numAttr(HTMLSelectElement.prototype, 'size', 'size', 0);

  const isNamed = (e, name) => lh.getAttr(e, 'name') === name || lh.getAttr(e, 'id') === name;

  // The form's controls with this name or id: one, a live list of several (the radio buttons of a group) or none.
  // items: where to look
  function namedControl(form, items, name) {
    let first;

    for (const e of items) {
      if (!isNamed(e, name)) continue;

      if (first !== undefined) {
        const lists = cacheOwner(form)[groupLists] || (cacheOwner(form)[groupLists] = new Map());
        let group = lists.get(name);

        if (group === undefined) {
          group = queryList(() => formControls(form, customControls()).filter(e => isNamed(e, name)), false);
          Object.setPrototypeOf(group, RadioNodeList.prototype);
          lists.set(name, group);
        }

        return group;
      }

      first = e;
    }

    return first;
  }

  // form.name: an image only when no control has the name
  function namedInForm(form, name) {
    const items = formControls(form, 'img');
    const control = namedControl(form, items.filter(e => lh.tagName(e) !== 'img'), name);
    return control !== undefined ? control : items.find(e => isNamed(e, name));
  }

  // form.elements: a name several controls have gives all of them
  // Object.keys() of form.elements and select.options has the names, that of any other collection doesn't
  function listedName(t, k) {
    const d = Reflect.getOwnPropertyDescriptor(t, k);
    if (d !== undefined && !d.enumerable && d.configurable && typeof k === 'string' && isNode(d.value)) d.enumerable = true;
    return d;
  }

  function withGroups(list, form) {
    Object.setPrototypeOf(list, HTMLFormControlsCollection.prototype);
    listOwners.set(list, form);

    const elements = lh.shareState(new Proxy(list, {
      getOwnPropertyDescriptor: listedName,

      get(t, k) {
        if (typeof k === 'string' && !isIndexKey(k) && !(k in htmlCollectionProto)) {
          const v = namedControl(form, t, k);
          if (v !== undefined) return v;
        }

        return Reflect.get(t, k, t);
      },
    }), list);

    listOwners.set(elements, form);
    return elements;
  }

  // select[1], form[0], form.fieldName. The proxy stands between the class and HTMLElement, so what the element has
  // itself is found first: a field named "submit" does not hide form.submit() here, though the standard says it does.
  function legacyAccess(cls, lookup, store) {
    const traps = {
      get(t, k, r) {
        if (typeof k === 'string' && !(k in t) && r instanceof cls) {
          const v = lookup(r, k);
          if (v !== undefined) return v;
        }

        return Reflect.get(t, k, r);
      },
    };

    if (store) traps.set = (t, k, v, r) => (r instanceof cls && store(r, k, v)) || Reflect.set(t, k, v, r);

    Object.setPrototypeOf(cls.prototype, new Proxy(Object.create(HTMLElement.prototype), traps));
  }

  legacyAccess(HTMLSelectElement, (el, k) => isIndexKey(k) ? optionsNow(el)[+k] : undefined,
    (el, k, v) => {
      if (!isIndexKey(k)) return false;
      setOptionAt(el, +k, v);
      return true;
    });

  // asked of every node on the way up; a form has no shadow root, and must not look for a control of that name
  defProp(HTMLFormElement.prototype, '_shadow', { value: undefined, writable: true, configurable: true });
  legacyAccess(HTMLFormElement, (el, k) => isIndexKey(k) ? el.elements[+k] : namedInForm(el, k));

  class HTMLOptionElement extends HTMLElement {
    get value() {
      const v = lh.getAttr(this, 'value');
      return v === null ? lh.text(this).trim() : v;
    }

    set value(v) {
      attrSet(this, 'value', v);
    }

    get text() { return lh.text(this).trim().replace(/\s+/g, ' '); }
    set text(v) { this.textContent = v; }
    get label() { return lh.getAttr(this, 'label') || this.text; }
    set label(v) { attrSet(this, 'label', v); }

    get selected() { return lh.isChecked(this); }
    set selected(v) { lh.setChecked(this, !!v); }
    get defaultSelected() { return attrHas(this, 'selected'); }

    set defaultSelected(v) {
      if (v) attrSet(this, 'selected', '');
      else attrRemove(this, 'selected');
    }

    get index() {
      const s = this.closest('select');
      return s ? optionsNow(s).indexOf(this) : 0;
    }

    get form() { return formOwnerOf(this); }
  }

  boolAttr(HTMLOptionElement.prototype, 'disabled');

  class HTMLOptGroupElement extends HTMLElement { }
  strAttr(HTMLOptGroupElement.prototype, 'label');
  boolAttr(HTMLOptGroupElement.prototype, 'disabled');

  class HTMLFieldSetElement extends HTMLElement {
    get elements() {
      return ownList(this, 'elements', () => lh.queryAll(this, listedControls, false));
    }

    get form() {
      return formOwnerOf(this);
    }

    get type() {
      return 'fieldset';
    }

    checkValidity() {
      return true;
    }

    reportValidity() {
      return true;
    }
  }

  boolAttr(HTMLFieldSetElement.prototype, 'disabled');
  strAttr(HTMLFieldSetElement.prototype, 'name');

  class HTMLLegendElement extends HTMLElement {
    get form() { return this.closest('form'); }
  }

  class HTMLOutputElement extends HTMLElement {
    get value() { return lh.text(this); }
    set value(v) { this.textContent = v; }
    get form() { return formOwnerOf(this); }
    get type() { return 'output'; }
    get labels() { return labelsOf(this); }

    // the list is kept where a link keeps its relList: an output has none
    get htmlFor() {
      return this._relList || (this._relList = newTokenList(cacheOwner(this), 'for'));
    }

    set htmlFor(v) {
      attrSet(this, 'for', v);
    }
  }

  strAttr(HTMLOutputElement.prototype, 'name');

  class HTMLProgressElement extends HTMLElement {
    get labels() {
      return labelsOf(this);
    }
  }

  numAttr(HTMLProgressElement.prototype, 'value');
  numAttr(HTMLProgressElement.prototype, 'max', 'max', 1);

  class HTMLMeterElement extends HTMLElement {
    get labels() {
      return labelsOf(this);
    }
  }

  numAttr(HTMLMeterElement.prototype, 'value');
  numAttr(HTMLMeterElement.prototype, 'max', 'max', 1);
  numAttr(HTMLMeterElement.prototype, 'min');

  class HTMLDataListElement extends HTMLElement {
    get options() { return ownList(this, 'options', () => lh.queryAll(this, 'option', false)); }
  }

  const crossOriginWindows = new WeakMap();

  function portsOf(t) {
    if (t && typeof t === 'object' && !Array.isArray(t)) t = t.transfer;
    return Array.isArray(t) ? t.filter(p => p && p.__yhPort) : [];
  }

  // Window.postMessage(message, targetOrigin, transfer) or (message, options): any object in the second place is the
  // options, so an array there transfers nothing (reCAPTCHA checks this with the call a worker or a port would take)
  const windowPostArgs = lh.windowPostArgs = (origin, transfer) => {
    if (origin !== null && (typeof origin === 'object' || typeof origin === 'function')) {
      return {
        target: origin.targetOrigin === undefined ? '/' : String(origin.targetOrigin),
        transfer: origin.transfer,
        ports: portsOf(origin.transfer),
      };
    }

    return { target: origin === undefined ? '/' : String(origin), transfer, ports: portsOf(transfer) };
  };

  // A window or location of another origin, as HTML's CrossOriginProperties lets a page see it, with Chrome's
  // exceptions: a few members (non-enumerable, configurable), "then" and three symbols as undefined, frames by index;
  // anything else throws a SecurityError, the prototype is null and it can't be frozen. Pages probe this (Google's
  // sign-in reads its accounts.youtube.com frame); a plain object here was told apart at once.
  const crossOriginObjects = lh.crossOriginObjects = new WeakSet();
  const blockedFrame = () => 'Blocked a frame with origin "' + (lh.documentOrigin ? lh.documentOrigin() : location.origin) +
    '" from accessing a cross-origin frame.';
  const securityError = message => new DOMException(message, 'SecurityError');
  const isArrayIndex = key => typeof key === 'string' && /^(0|[1-9]\d{0,9})$/.test(key) && +key < 4294967295;

  // how Chrome names the property in the message: a symbol as [Symbol.iterator], except @@toPrimitive (none)
  const crossOriginRead = (iface, key) => {
    if (isArrayIndex(key)) return securityError(`Failed to read an indexed property [${key}] from '${iface}': ${blockedFrame()}`);
    if (key === Symbol.toPrimitive) return securityError(`Failed to read a named property from '${iface}': ${blockedFrame()}`);

    const name = typeof key === 'symbol' ? '[' + key.description + ']' : key;
    return securityError(`Failed to read a named property '${name}' from '${iface}': ${blockedFrame()}`);
  };

  const crossOriginWrite = (iface, key) => isArrayIndex(key)
    ? securityError(`Failed to set an indexed property [${key}] on '${iface}': ${blockedFrame()}`)
    : securityError(
      `Failed to set a named property '${typeof key === 'symbol' ? '[' + key.description + ']' : key}' on '${iface}': ${blockedFrame()}`,
    );

  const crossOriginFallback = new Set(['then', Symbol.toStringTag, Symbol.hasInstance, Symbol.isConcatSpreadable]);
  const namedGetter = (name, fn) => Object.getOwnPropertyDescriptor({ get [name]() { return fn(); } }, name).get;
  const namedSetter = (name, fn) => Object.getOwnPropertyDescriptor({ set [name](v) { fn(v); } }, name).set;

  // members: name -> { get, set } or { value }; frames: [count(), at(i)] for a window
  function crossOriginObject(iface, members, frames) {
    const names = Object.keys(members);

    const keys = () => {
      const out = [];
      if (frames) {
        for (let i = 0, n = frames[0](); i < n; i++)
          out.push(String(i));
      }

      return out.concat(names, ['then', Symbol.toStringTag, Symbol.hasInstance, Symbol.isConcatSpreadable]);
    };

    const frameIndex = key => (frames && isArrayIndex(key) && +key < frames[0]() ? +key : -1);

    const proxy = new Proxy(Object.create(null), {
      get(t, key) {
        const i = frameIndex(key);
        if (i >= 0) return frames[1](i);

        if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(members, key)) {
          const m = members[key];
          if ('value' in m) return m.value;
          if (m.get) return m.get();
          throw crossOriginRead(iface, key);
        }

        if (crossOriginFallback.has(key)) return undefined;
        throw crossOriginRead(iface, key);
      },

      getOwnPropertyDescriptor(t, key) {
        const i = frameIndex(key);
        if (i >= 0) return { value: frames[1](i), writable: false, enumerable: true, configurable: true };

        if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(members, key)) {
          const m = members[key];
          return 'value' in m ? { value: m.value, writable: false, enumerable: false, configurable: true }
            : { get: m.get, set: m.set, enumerable: false, configurable: true };
        }

        if (crossOriginFallback.has(key)) return { value: undefined, writable: false, enumerable: false, configurable: true };
        throw crossOriginRead(iface, key);
      },

      has(t, key) {
        if (frameIndex(key) >= 0) return true;
        if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(members, key)) return true;
        if (frames && isArrayIndex(key)) throw crossOriginRead(iface, key);
        throw securityError(blockedFrame());
      },

      set(t, key, value) {
        if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(members, key) && members[key].set) {
          members[key].set(value);
          return true;
        }

        throw crossOriginWrite(iface, key);
      },

      ownKeys: () => keys(),
      getPrototypeOf: () => null,
      setPrototypeOf() { throw securityError(blockedFrame()); },
      isExtensible: () => true,
      preventExtensions() { throw securityError(blockedFrame()); },
      defineProperty() { throw securityError(blockedFrame()); },
      deleteProperty() { throw securityError(blockedFrame()); },
    });

    crossOriginObjects.add(proxy);
    return proxy;
  }

  // o: post(message, targetOrigin, transfer), closed(), length(), frame(i), top(), parent(), navigate(url, replace)
  const crossOriginWindowOf = lh.crossOriginWindowOf = (o) => {
    let w;
    let loc;

    const location = () => loc || (loc = crossOriginObject('Location', {
      href: { set: namedSetter('href', v => o.navigate(String(v), false)) },
      replace: { value: { replace(url) { o.navigate(String(url), true); } }.replace },
    }));

    w = crossOriginObject('Window', {
      window: { get: namedGetter('window', () => w) },
      self: { get: namedGetter('self', () => w) },
      location: { get: namedGetter('location', location), set: namedSetter('location', v => o.navigate(String(v), false)) },
      closed: { get: namedGetter('closed', () => o.closed()) },
      frames: { get: namedGetter('frames', () => w) },
      length: { get: namedGetter('length', () => o.length()) },
      top: { get: namedGetter('top', () => o.top()) },
      opener: { get: namedGetter('opener', () => null) },
      parent: { get: namedGetter('parent', () => o.parent()) },
      blur: { value: { blur() { } }.blur },
      close: {
        value: {
          close() {
            if (o.close) o.close();
          }
        }.close
      },
      focus: { value: { focus() { } }.focus },
      postMessage: { value: { postMessage(message) { o.post(message, arguments[1], arguments[2]); } }.postMessage },
    }, [() => o.length(), i => o.frame(i)]);

    return w;
  };

  function crossOriginWindow(el) {
    let w = crossOriginWindows.get(el);
    if (!w) {
      w = crossOriginWindowOf({
        post(data, origin, transfer) { lh.postToFrame(el, data, windowPostArgs(origin, transfer)); },
        // open while in the document, its frame made or not yet
        closed: () => !lh.connected(el),
        // its own frames are in its process; none are reachable from here
        length: () => 0,
        frame: () => undefined,
        parent: () => {
          const p = lh.frameOwner(el);
          return p === null ? global : iframeWindow(p);
        },
        top: () => global.top,
        // a javascript: URL runs only in a document of its caller's origin, which this one is not
        navigate(url) {
          if (!lh.isScriptUrl(url)) el.src = url;
        },
      });
      crossOriginWindows.set(el, w);
    }

    return w;
  }

  // an iframe's window for our own code: never through the page's contentWindow getter, which it may have replaced (and
  // would see us call). An iframe in the document has a window at once, as in Chrome, also while the browser has not
  // made its frame yet (one with a src: at its next frame update, not before the page's scripts ran); messages posted to it
  // then are lost, as those to Chrome's initial about:blank are (www.daum.net posts to every iframe: null threw, blank page)
  lh.iframeWindow = iframeWindow;

  function iframeWindow(el) {
    const w = lh.frameWindow(el);
    if (w) return w;
    return lh.connected(el) ? crossOriginWindow(el) : null;
  }

  // window[i] (indexed: always a window, maybe one without a document) and window[name] (js_engine.cpp)
  global.__yhFrameWindow = (el, indexed) => iframeWindow(el) || (indexed ? crossOriginWindow(el) : null);

  class HTMLIFrameElement extends HTMLElement {
    get contentWindow() { return iframeWindow(this); }

    get contentDocument() {
      const w = lh.frameWindow(this);
      return w ? w.document : null;
    }

    getSVGDocument() {
      return null;
    }
  }

  for (const a of ['src', 'srcdoc', 'name', 'sandbox', 'allow', 'width', 'height', 'loading', 'referrerPolicy'])
    strAttr(HTMLIFrameElement.prototype, a, a.toLowerCase());

  class HTMLEmbedElement extends HTMLElement { }

  class HTMLObjectElement extends HTMLElement {
    get contentDocument() {
      return null;
    }

    get contentWindow() {
      return null;
    }
  }

  let fullscreenEl = null;
  // those it went over, which stay fullscreen
  const fullscreenBelow = [];

  function fullscreenChanged(el) {
    const target = el && lh.connected(el) ? el : document;

    lh.queueTask(() => {
      dispatchEvent(target, trust(new Event('fullscreenchange', { bubbles: true, composed: true })));
      dispatchEvent(target, trust(new Event('webkitfullscreenchange', { bubbles: true, composed: true })));
    });
  }

  // the root's scrollbars go while another element covers the screen (master_css.h)
  function markFullscreenRoot() {
    const root = lh.root();
    if (root) lh.setPseudoClass(root, '-webkit-full-screen-ancestor', !!fullscreenEl && fullscreenEl !== root);
  }

  function leaveFullscreen(tellHost) {
    const el = fullscreenEl;
    if (!el) return;

    fullscreenEl = fullscreenBelow.pop() || null;
    lh.setPseudoClass(el, 'fullscreen', false);

    if (el !== lh.root()) {
      lh.setBackdrop(el, false);
      lh.topLayer(el, false);
    }

    markFullscreenRoot();
    if (tellHost && !fullscreenEl) lh.fullscreen(false);
    if (lh.tagName(el) === 'iframe') lh.frameFullscreenExit(el);
    fullscreenChanged(el);
  }

  function enterFullscreen(el) {
    if (fullscreenEl === el) return;

    hidePopoversOutside(el);
    if (fullscreenEl) fullscreenBelow.push(fullscreenEl);

    fullscreenEl = el;
    lh.setPseudoClass(el, 'fullscreen', true);

    // the root stays put; the viewport becomes the screen
    if (el !== lh.root()) {
      lh.setBackdrop(el, true);
      lh.topLayer(el, true);
    }

    markFullscreenRoot();
    lh.fullscreen(true);
    fullscreenChanged(el);
  }

  function requestFullscreen(el) {
    const fail = (message) => {
      lh.queueTask(() => dispatchEvent(
        lh.connected(el) ? el : document,
        trust(new Event('fullscreenerror', { bubbles: true, composed: true })),
      ));
      return Promise.reject(new TypeError(message));
    };

    if (!lh.fullscreenAllowed()) return fail('Disallowed by permissions policy');
    if (!lh.connected(el)) return fail('Element is not connected');
    if (el._popoverOpen || el._modal) return fail('A shown popover or a modal dialog can\'t be fullscreen');
    if (!lh.userActivation()) return fail('Permissions check failed');
    if (fullscreenEl === el) return Promise.resolve();

    enterFullscreen(el);
    return new Promise((resolve) => setTimeout(resolve, 50));
  }

  function exitFullscreen() {
    if (!fullscreenEl) return Promise.reject(new TypeError('Document not active'));

    leaveFullscreen(true);
    return new Promise((resolve) => setTimeout(resolve, 50));
  }

  lh.fullscreenExited = () => {
    while (fullscreenEl)
      leaveFullscreen(false);
  };

  class HTMLMediaElement extends HTMLElement {
    constructor() {
      super();
    }

    get paused() {
      return true;
    }

    get ended() {
      return false;
    }

    get muted() {
      return this._muted || false;
    }

    set muted(v) {
      this._muted = !!v;
    }

    get volume() { return this._volume === undefined ? 1 : this._volume; }
    set volume(v) { this._volume = v; }

    get currentTime() {
      return 0;
    }

    set currentTime(v) { }

    get duration() {
      return NaN;
    }

    get readyState() {
      return 0;
    }

    get networkState() {
      return 0;
    }

    get playbackRate() { return 1; }
    set playbackRate(v) { }
    get defaultPlaybackRate() { return 1; }
    set defaultPlaybackRate(v) { }

    get seeking() {
      return false;
    }

    get buffered() {
      return {
        length: 0,
        start() {
          return 0;
        },
        end() {
          return 0;
        },
      };
    }

    get played() {
      return this.buffered;
    }

    get seekable() {
      return this.buffered;
    }

    get error() { return null; }
    get textTracks() { return []; }
    get audioTracks() { return []; }
    get videoTracks() { return []; }
    get srcObject() { return null; }
    set srcObject(v) { }

    play() {
      return Promise.reject(new DOMException('Media playback is not supported', 'NotSupportedError'));
    }

    pause() { }
    load() { }

    canPlayType() {
      return '';
    }

    addTextTrack() {
      return {};
    }

    fastSeek() { }
  }

  for (const a of ['src', 'preload', 'crossOrigin', 'currentSrc', 'poster'])
    strAttr(HTMLMediaElement.prototype, a, a.toLowerCase());
  for (const a of ['autoplay', 'controls', 'loop', 'defaultMuted', 'playsInline'])
    boolAttr(HTMLMediaElement.prototype, a, a === 'defaultMuted' ? 'muted' : a.toLowerCase());

  class HTMLVideoElement extends HTMLMediaElement {
    get videoWidth() {
      return 0;
    }

    get videoHeight() {
      return 0;
    }

    get width() {
      return Math.round(lh.rect(this)[2]);
    }

    get height() {
      return Math.round(lh.rect(this)[3]);
    }

    requestPictureInPicture() {
      return Promise.reject(new Error('unsupported'));
    }

    getVideoPlaybackQuality() {
      return {};
    }
  }

  class HTMLAudioElement extends HTMLMediaElement { }

  class HTMLSourceElement extends HTMLElement { }
  for (const a of ['src', 'srcset', 'sizes', 'type', 'media'])
    strAttr(HTMLSourceElement.prototype, a);

  class HTMLTrackElement extends HTMLElement { }

  class HTMLPictureElement extends HTMLElement { }

  class HTMLCanvasElement extends HTMLElement {
    get width() {
      const m = /^[ \t\n\f\r]*\+?(\d+)/.exec(lh.getAttr(this, 'width') || '');
      return m ? +m[1] : 300;
    }

    set width(v) {
      attrSet(this, 'width', v);
    }

    get height() {
      const m = /^[ \t\n\f\r]*\+?(\d+)/.exec(lh.getAttr(this, 'height') || '');
      return m ? +m[1] : 150;
    }

    set height(v) {
      attrSet(this, 'height', v);
    }

    getContext() {
      return null;
    }

    toDataURL() {
      return 'data:,';
    }

    toBlob(cb) {
      if (cb) setTimeout(() => cb(null), 0);
    }

    captureStream() {
      return null;
    }

    transferControlToOffscreen() {
      return null;
    }
  }

  class HTMLTemplateElement extends HTMLElement {
    get content() {
      if (!this._content) {
        this._content = document.createDocumentFragment();
        for (const c of childrenNow(this))
          this._content.appendChild(c);
      }

      return this._content;
    }

    get innerHTML() {
      const out = [];
      for (const c of childrenNow(this.content))
        serialize(c, out);
      return out.join('');
    }

    set innerHTML(html) {
      const f = this.content;
      while (f.firstChild)
        f.removeChild(f.firstChild);
      for (const n of lh.parseHTML(this, html == null ? '' : String(html)))
        lh.insertBefore(f, n, null);
      markScriptsStarted(f);
    }
  }

  // The nodes a slot was given are its children in the engine's tree, marked as light children of the host; its own
  // children are its fallback. assignedNodes() answered [] for every slot: a component that asks its slot whether the
  // page passed something (to hide its own default) always saw nothing.
  function assignedTo(slot) {
    return shadowRoots ? lh.childNodes(slot).filter(k => k._slotHost && isLightChildOf(k._slotHost, k)) : [];
  }

  function flattenedOf(slot) {
    const given = assignedTo(slot);
    const list = given.length ? given : lh.childNodes(slot).filter(n => lh.nodeType(n) === 1 || lh.nodeType(n) === 3);
    const out = [];

    for (const n of list) {
      if (isSlot(n) && lh.treeScope(n) !== 0) out.push(...flattenedOf(n));
      else out.push(n);
    }

    return out;
  }

  class HTMLSlotElement extends HTMLElement {
    assignedNodes(options) {
      return options && options.flatten ? flattenedOf(this) : assignedTo(this);
    }

    assignedElements(options) {
      return this.assignedNodes(options).filter(n => lh.nodeType(n) === 1);
    }

    assign() { }
  }

  class HTMLDialogElement extends HTMLElement {
    get open() { return attrHas(this, 'open'); }

    set open(v) {
      if (v) attrSet(this, 'open', '');
      else attrRemove(this, 'open');
    }

    show() {
      if (this.open) return;

      this.open = true;
      hidePopoversOutside(this);
      lh.setPseudoClass(this, 'open', true);
    }

    showModal() {
      if (this.open && this._modal) return;
      if (this.open) throw new DOMException('The dialog is already open as a non-modal dialog', 'InvalidStateError');
      if (!lh.connected(this)) throw new DOMException('The dialog is not connected', 'InvalidStateError');
      if (this._popoverOpen) throw new DOMException('The dialog is already open as a popover', 'InvalidStateError');

      this.open = true;
      this._modal = true;
      hidePopoversOutside(this);

      lh.setPseudoClass(this, 'open', true);
      lh.setPseudoClass(this, 'modal', true);
      lh.setBackdrop(this, true);
      lh.topLayer(this, true);
      modalDialogs.push(this);

      const f = this.querySelector('[autofocus]') || this.querySelector('button, input, select, textarea, a[href], [tabindex]');
      if (f && f.focus) f.focus();
      else {
        lh.focus(this);
        if (lh.activeElement() !== this && lh.activeElement()) lh.focus(null);
      }
    }

    close(v) {
      if (!this.open) return;

      if (v !== undefined) this.returnValue = String(v);
      this.open = false;
      lh.setPseudoClass(this, 'open', false);
      lh.setPseudoClass(this, 'modal', false);

      if (this._modal) {
        lh.topLayer(this, false);
        lh.setBackdrop(this, false);
      }
      this._modal = false;

      const i = modalDialogs.indexOf(this);
      if (i >= 0) modalDialogs.splice(i, 1);

      setTimeout(() => dispatchEvent(this, new Event('close')), 0);
    }

    requestClose(v) {
      if (!this.open) return;

      const ev = trust(new Event('cancel', { cancelable: true }));
      dispatchEvent(this, ev);

      if (!ev.defaultPrevented) this.close(v);
    }

    get returnValue() { return this._returnValue || ''; }
    set returnValue(v) { this._returnValue = String(v); }
  }

  const modalDialogs = [];

  // shown auto popovers; showing one hides all but its ancestors
  const popoverStack = [];
  // shown hint popovers; _popoverOwner is the auto popover the bottom hint is in
  const hintStack = [];

  function popoverState(v) {
    if (v === null || v === undefined) return null;

    const t = String(v).toLowerCase();
    return t === '' || t === 'auto' ? 'auto' : t === 'hint' ? 'hint' : 'manual';
  }

  function popoverType(el) {
    return popoverState(lh.getAttr(el, 'popover'));
  }

  const flatParent = n => (n._slotHost ? n._slotHost : lh.parent(n) || n.host || null);

  function popoverAncestor(node, list) {
    for (let n = node; n; n = flatParent(n))
      if (lh.nodeType(n) === 1 && n._popoverOpen && list.includes(n)) return n;
    return null;
  }

  // in a form, a submit button only submits; commands need type=button
  function invokedPopover(n) {
    const tag = lh.nodeType(n) === 1 ? lh.tagName(n) : '';
    if ((tag !== 'button' && tag !== 'input') || lh.getAttr(n, 'disabled') !== null || inDisabledFieldset(n)) return null;

    const type = String(lh.getAttr(n, 'type') || '').toLowerCase();
    const form = formOwnerOf(n);
    if (tag === 'input' && !/^(button|submit|reset|image)$/.test(type)) return null;

    const submits = tag === 'button' ? type !== 'button' && type !== 'reset' : type === 'submit' || type === 'image';
    if (n.popoverTargetElement) return form && submits ? null : n.popoverTargetElement;
    if (tag !== 'button' || (form && type !== 'button')) return null;
    return /^(toggle|show|hide)-popover$/.test(String(lh.getAttr(n, 'command') || '').toLowerCase()) ? n.commandForElement : null;
  }

  const topmostOf = (list, a, b) => (list.indexOf(b) > list.indexOf(a) ? b : a);

  function clickedPopover(node, list) {
    let target = null;
    for (let n = node; n && !target; n = flatParent(n)) {
      const invoked = invokedPopover(n);
      if (invoked && invoked._popoverOpen && list.includes(invoked)) target = invoked;
    }

    return topmostOf(list, popoverAncestor(node, list), target);
  }

  function hidePopoversAbove(list, keep) {
    while (list.length && list[list.length - 1] !== keep) {
      const top = list[list.length - 1];
      hidePopoverEl(top);
      if (list[list.length - 1] === top) break;
    }
  }

  function hidePopoversOutside(el) {
    const hint = popoverAncestor(lh.parent(el), hintStack);
    if (hint) {
      hidePopoversAbove(hintStack, hint);
      hidePopoversAbove(popoverStack, hint._popoverOwner || null);
    } else hidePopoverLists(popoverAncestor(lh.parent(el), popoverStack));
  }

  function hidePopoverLists(keep) {
    hidePopoversAbove(hintStack, null);
    hidePopoversAbove(popoverStack, keep);
  }

  function queueToggle(el, oldState, newState, source) {
    // consecutive toggles coalesce, unless it stopped being a popover meanwhile
    if (el._pendingToggle && (popoverType(el) !== null || lh.tagName(el) === 'details')) {
      el._pendingToggle.newState = newState;
      lh.ro(el._pendingToggle, 'source').source = source;
      return;
    }

    const toggle = el._pendingToggle = { oldState, newState, source };
    setTimeout(() => {
      if (el._pendingToggle === toggle) el._pendingToggle = null;
      dispatchEvent(el, trust(new ToggleEvent('toggle', toggle)));
    }, 0);
  }

  function popoverValid(el, showing, throwing) {
    if (popoverType(el) === null) {
      if (throwing) throw new DOMException('Element does not have the popover attribute', 'NotSupportedError');
      return false;
    }

    if (!!el._popoverOpen !== showing) return false;
    if (!lh.connected(el) || (!showing && (el._modal || fullscreenEl === el))) {
      if (throwing) {
        throw new DOMException(
          lh.connected(el) ? 'Invalid on a modal dialog or a fullscreen element' : 'Invalid on disconnected popover elements',
          'InvalidStateError',
        );
      }
      return false;
    }

    return true;
  }

  function popoverSourceOption(options) {
    if (options === null || options === undefined || options.source === undefined) return null;
    if (!(options.source instanceof HTMLElement)) {
      throw new TypeError("Failed to read the 'source' property: it is not of type 'HTMLElement'.");
    }

    return options.source;
  }

  function popoverFocus(el) {
    if (lh.tagName(el) === "dialog" && lh.getAttr(el, 'autofocus') === null) {
      const f = el.querySelector("[autofocus]") || el.querySelector("button, input, select, textarea, a[href], [tabindex]");
      if (f) f.focus();
      return;
    }

    if (lh.getAttr(el, 'autofocus') !== null) {
      el.focus();
      return;
    }

    for (const candidate of el.querySelectorAll('[autofocus]')) {
      if (candidate.getRootNode() !== el.getRootNode()) continue;
      candidate.focus();
      if (lh.activeElement() === candidate) return;
    }
  }

  function focusDelegate(root) {
    const all = [...root.querySelectorAll('*')];

    for (const el of [...all.filter(e => lh.getAttr(e, 'autofocus') !== null), ...all]) {
      if (lh.canFocus(el)) return el;
      if (el._shadow && el._shadow.delegatesFocus) {
        const inner = focusDelegate(el._shadow);
        if (inner) return inner;
      }
    }

    return null;
  }

  function activeIn(root) {
    let el = lh.activeElement();
    if (!el || !shadowRoots) return root === document ? el : null;

    for (; ;) {
      const r = el.getRootNode();
      if (r === root) return el;
      if (!(r instanceof ShadowRoot)) return null;
      el = r.host;
    }
  }

  function shadowIncludes(root, node) {
    for (let n = node; n; n = lh.parent(n) || n.host || null)
      if (n === root) return true;
    return false;
  }

  let popoversClosing = 0;

  function showPopoverEl(el, source, throwing) {
    if (!popoverValid(el, false, throwing)) return;

    if (popoversClosing) {
      if (throwing) throw new DOMException('A popover is closing', 'InvalidStateError');
      return;
    }

    const focused = lh.activeElement();
    const ev = trust(new ToggleEvent('beforetoggle', { cancelable: true, oldState: 'closed', newState: 'open', source }));
    dispatchEvent(el, ev);

    if (ev.defaultPrevented || !popoverValid(el, false, throwing)) return;

    const type = popoverType(el);
    let stack = null;
    let owner = null;
    let restoreFocus = false;

    if (type !== 'manual') {
      const ancestor = list => topmostOf(list, popoverAncestor(lh.parent(el), list), source ? popoverAncestor(source, list) : null);
      const hint = ancestor(hintStack);
      const auto = ancestor(popoverStack);

      if (hint) {
        hidePopoversAbove(hintStack, hint);
        stack = hintStack;
        owner = hint._popoverOwner;
      } else if (type === 'hint') {
        hidePopoversAbove(hintStack, null);
        stack = hintStack;
        owner = auto;
      } else {
        hidePopoverLists(auto);
        stack = popoverStack;
      }

      if (!popoverValid(el, false, throwing)) return;
      restoreFocus = !popoverStack.length && !hintStack.length;
    }

    if (popoverType(el) !== type) {
      if (throwing) throw new DOMException('The popover type changed while it was being shown', 'InvalidStateError');
      return;
    }

    el._popoverOpen = true;
    el._popoverOwner = owner;
    openPopovers.add(el);
    lh.treeWatch(WATCH.popovers, true);

    if (source) {
      el._popoverSource = source;
      source._popoverInvokerOf = el;
      lh.popoverInvoker(el, source);
    }

    if (stack) stack.push(el);
    lh.setPseudoClass(el, 'popover-open', true);
    lh.setBackdrop(el, true);
    lh.topLayer(el, true);

    el._popoverFocused = null;
    popoverFocus(el);
    if (restoreFocus && popoverType(el) !== null) el._popoverFocused = focused;

    queueToggle(el, 'closed', 'open', source);
  }

  // silent: removed from the document, no events. focusBack: restore the focus from before
  function hidePopoverEl(el, source, silent, throwing, focusBack) {
    if (!el._popoverOpen || el._popoverHiding) return;

    el._popoverHiding = true;

    try {
      const list = hintStack.includes(el) ? hintStack : popoverStack;
      const i = list.indexOf(el);
      if (i >= 0) {
        if (list === popoverStack) {
          const first = hintStack.findIndex(h => h._popoverOwner === el);
          while (first >= 0 && hintStack.length > first)
            hidePopoverEl(hintStack[hintStack.length - 1], null, silent, false, focusBack);
        }

        while (list.length > i + 1)
          hidePopoverEl(list[list.length - 1], null, silent, false, focusBack);

        list.splice(list.indexOf(el), 1);
      }

      if (!silent) {
        popoversClosing++;
        try {
          dispatchEvent(el, trust(new ToggleEvent('beforetoggle', { oldState: 'open', newState: 'closed', source: source || null })));
        } finally {
          popoversClosing--;
        }
        if (!el._popoverOpen) return;
      }

      el._popoverOpen = false;
      openPopovers.delete(el);
      if (openPopovers.size === 0) lh.treeWatch(WATCH.popovers, false);

      if (el._popoverSource) {
        el._popoverSource._popoverInvokerOf = null;
        el._popoverSource = null;
        lh.popoverInvoker(el, null);
      }

      const previous = el._popoverFocused;
      el._popoverFocused = null;

      const active = lh.activeElement();

      lh.setPseudoClass(el, 'popover-open', false);
      lh.topLayer(el, false);
      lh.setBackdrop(el, false);

      if (focusBack && previous && active && shadowIncludes(el, active)) previous.focus({ preventScroll: true });

      const left = lh.activeElement();
      if (left && shadowIncludes(el, left)) lh.focus(null);

      if (!silent) queueToggle(el, 'open', 'closed', source || null);
    } finally {
      el._popoverHiding = false;
    }

    if (throwing && !lh.connected(el)) throw new DOMException('Invalid on disconnected popover elements', 'InvalidStateError');
  }

  function hideRemovedPopovers() {
    for (const el of [...openPopovers])
      if (!lh.connected(el)) hidePopoverEl(el, null, true);
  }

  function popoverBetween(target, popover, invoker) {
    if (popover === invoker) return false;

    for (let n = target; n && n !== invoker; n = lh.parent(n) || n.host || null)
      if (n === popover) return true;

    return false;
  }

  function formOwnerOf(el) {
    const id = lh.getAttr(el, 'form');

    if (id === null || !lh.connected(el)) return el.closest('form');

    const root = el.getRootNode();
    const form = root.getElementById ? root.getElementById(id) : null;

    return form && lh.tagName(form) === 'form' ? form : null;
  }

  function inDisabledFieldset(el) {
    for (let f = el.closest('fieldset[disabled]'); f; f = f.parentElement && f.parentElement.closest('fieldset[disabled]')) {
      const legend = f.querySelector(':scope > legend');
      if (!legend || !legend.contains(el)) return true;
    }

    return false;
  }

  function resetAction(target) {
    const n = target && lh.nodeType(target) === 1 ? lh.controlAbove(target) : null;
    if (
      n === null ||
      String(lh.getAttr(n, 'type') || '').toLowerCase() !== 'reset' ||
      !n.form ||
      lh.getAttr(n, 'disabled') !== null ||
      inDisabledFieldset(n)
    ) {
      return false;
    }

    n.form.reset();
    return true;
  }

  function invokerAction(target) {
    for (let e = target; e && lh.nodeType(e) === 1;) {
      const n = lh.controlAbove(e);
      if (n === null) return;
      e = lh.parent(n);

      const tag = lh.tagName(n);
      if (tag !== 'button' && !(tag === 'input' && /^(button|submit|reset|image)$/i.test(lh.getAttr(n, 'type') || ''))) continue;

      // most buttons have no command and no popover: the fieldset and the form needn't be looked for
      if (lh.getAttr(n, 'commandfor') === null && lh.getAttr(n, 'popovertarget') === null) return;
      if (lh.getAttr(n, 'disabled') !== null || inDisabledFieldset(n)) return;

      const buttonType = String(lh.getAttr(n, 'type') || '').toLowerCase();

      if (n.form && buttonType !== 'button') return;

      const root = lh.treeScope ? n.getRootNode() : document;
      const byId = id => (root && root.getElementById ? root.getElementById(id) : null) || document.getElementById(id);

      const commandFor = lh.getAttr(n, 'commandfor');
      if (commandFor !== null) {
        const t = n.commandForElement || byId(commandFor);
        const command = String(lh.getAttr(n, 'command') || '').toLowerCase();

        if (!t) return;
        if (popoverBetween(target, t, n)) return;

        const ev = trust(new CommandEvent('command', { cancelable: true, command, source: n }));
        dispatchEvent(t, ev);

        if (ev.defaultPrevented) return;

        if (command === 'toggle-popover') {
          if (t._popoverOpen) hidePopoverEl(t, n, false, false, true);
          else showPopoverEl(t, n);
        } else if (command === 'show-popover') showPopoverEl(t, n);
        else if (command === 'hide-popover') hidePopoverEl(t, n, false, false, true);
        else if (command === 'show-modal' && t.showModal) {
          try {
            t.showModal();
          } catch (e) { }
        } else if (command === 'close' && t.close) t.close();
        else if (command === 'request-close' && t.requestClose) t.requestClose();

        return;
      }

      const id = lh.getAttr(n, 'popovertarget');
      if (id === null) return;

      const t = n.popoverTargetElement || byId(id);
      if (!t || popoverType(t) === null || popoverBetween(target, t, n)) return;

      const action = String(lh.getAttr(n, 'popovertargetaction') || 'toggle').toLowerCase();

      if (action === 'show') showPopoverEl(t, n);
      else if (action === 'hide') hidePopoverEl(t, n, false, false, true);
      else if (t._popoverOpen) hidePopoverEl(t, n, false, false, true);
      else showPopoverEl(t, n);

      return;
    }
  }

  // light dismiss: press and release must land in the same popover
  let popoverPressed = null;
  let popoverPressedOn = null;

  function popoverPointer(down, target) {
    const nearest = clickedPopover(target, hintStack) || clickedPopover(target, popoverStack);

    if (down) {
      popoverPressed = nearest;
      popoverPressedOn = target;
      return;
    }

    const same = nearest === popoverPressed && (!popoverPressedOn || lh.connected(popoverPressedOn));

    popoverPressed = popoverPressedOn = null;

    if (same) popoverLightDismiss(target);
  }

  function popoverLightDismiss(target) {
    const hint = clickedPopover(target, hintStack);

    if (hint) {
      hidePopoversAbove(hintStack, hint);
      hidePopoversAbove(popoverStack, hint._popoverOwner || null);
    } else hidePopoverLists(clickedPopover(target, popoverStack));
  }

  // A <details> was opened or closed, by its summary or by a script: the others of its name in the tree close, and
  // the toggle event follows.
  function detailsToggled(el, wasOpen) {
    const open = lh.getAttr(el, 'open') !== null;
    if (open === wasOpen) return;

    const name = open ? lh.getAttr(el, 'name') : null;

    if (name) {
      let top = el;
      for (let p = lh.parent(top); p; p = lh.parent(p))
        top = p;

      for (const other of lh.queryAll(top, 'details[open]', false))
        if (other !== el && lh.getAttr(other, 'name') === name) other.removeAttribute('open');
    }

    queueToggle(el, wasOpen ? 'open' : 'closed', open ? 'open' : 'closed', null);
  }

  class HTMLDetailsElement extends HTMLElement {
    get open() {
      return attrHas(this, 'open');
    }

    set open(v) {
      if (v) attrSet(this, 'open', '');
      else attrRemove(this, 'open');
    }
  }

  class HTMLTimeElement extends HTMLElement { }
  strAttr(HTMLTimeElement.prototype, 'dateTime', 'datetime');

  class HTMLDataElement extends HTMLElement { }
  strAttr(HTMLDataElement.prototype, 'value');

  class HTMLModElement extends HTMLElement { }
  class HTMLMapElement extends HTMLElement { }
  class HTMLMenuElement extends HTMLElement { }
  class HTMLFontElement extends HTMLElement { }
  class HTMLFrameSetElement extends HTMLElement { }
  class HTMLMarqueeElement extends HTMLElement { }
  class HTMLUnknownElement extends HTMLElement { }

  // boxes are [x, y, w, h] in user space, or null when nothing is drawn
  const svgNum = (el, name, def = 0) => {
    const v = lh.getAttr(el, name);

    if (v === null || v === '') return def;

    const n = parseFloat(v);

    return Number.isFinite(n) ? (/em\s*$/.test(v) ? n * 16 : n) : def;
  };

  function svgTransform(el) {
    const text = lh.getAttr(el, 'transform');
    let m = [1, 0, 0, 1, 0, 0];
    if (!text) return m;

    const mul = (p, q) => [
      p[0] * q[0] + p[2] * q[1],
      p[1] * q[0] + p[3] * q[1],
      p[0] * q[2] + p[2] * q[3],
      p[1] * q[2] + p[3] * q[3],
      p[0] * q[4] + p[2] * q[5] + p[4],
      p[1] * q[4] + p[3] * q[5] + p[5]
    ];

    for (const [, fn, args] of text.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
      const a = (args.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []).map(Number);

      let t = null;

      if (fn === 'matrix' && a.length === 6) t = a;
      else if (fn === 'translate') t = [1, 0, 0, 1, a[0] || 0, a[1] || 0];
      else if (fn === 'scale') t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0];
      else if (fn === 'rotate') {
        const r = (a[0] || 0) * Math.PI / 180;
        const c = Math.cos(r);
        const s = Math.sin(r);
        const cx = a[1] || 0;
        const cy = a[2] || 0;
        t = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
      } else if (fn === 'skewX') t = [1, 0, Math.tan((a[0] || 0) * Math.PI / 180), 1, 0, 0];
      else if (fn === 'skewY') t = [1, Math.tan((a[0] || 0) * Math.PI / 180), 0, 1, 0, 0];

      if (t) m = mul(m, t);
    }

    return m;
  }

  function boxOfPoints(pts) {
    if (!pts.length) return null;

    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;

    for (const [x, y] of pts) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }

    return [x0, y0, x1 - x0, y1 - y0];
  }

  function pathPoints(d) {
    const tokens = String(d || '').match(/[a-df-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || [];
    const pts = [];

    let i = 0;
    let cmd = '';
    let x = 0;
    let y = 0;
    let sx = 0;
    let sy = 0;
    let cx = 0;
    let cy = 0;
    let prev = '';

    const isCmd = t => /^[a-df-z]$/i.test(t);
    const num = () => Number(tokens[i++]);
    // a flag is one digit and may stand right before the next number: a1 1 0 01.5.5
    const flag = () => {
      const t = tokens[i];
      if (t !== undefined && t.length > 1 && /^[01]/.test(t)) tokens.splice(i, 1, t[0], ...t.slice(1).match(/^[01](?=.)|(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi));

      return num();
    };
    const more = () => i < tokens.length && !isCmd(tokens[i]);

    const extremes = (p0, p1, p2, p3) => {
      const a = -p0 + 3 * p1 - 3 * p2 + p3;
      const b = 2 * (p0 - 2 * p1 + p2);
      const c = p1 - p0;
      const ts = [];

      if (Math.abs(a) < 1e-12) {
        if (Math.abs(b) > 1e-12) ts.push(-c / b);
      } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
          const s = Math.sqrt(disc);
          ts.push((-b + s) / (2 * a), (-b - s) / (2 * a));
        }
      }

      return ts.filter(t => t > 0 && t < 1);
    };

    const cubic = (x1, y1, x2, y2, ex, ey) => {
      const at = (t, p0, p1, p2, p3) => {
        const u = 1 - t;
        return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
      };

      for (const t of [...extremes(x, x1, x2, ex), ...extremes(y, y1, y2, ey)])
        pts.push([at(t, x, x1, x2, ex), at(t, y, y1, y2, ey)]);

      pts.push([ex, ey]);
    };

    const arc = (rx, ry, phi, large, sweep, ex, ey) => {
      rx = Math.abs(rx);
      ry = Math.abs(ry);
      if (!rx || !ry || (x === ex && y === ey)) {
        pts.push([ex, ey]);
        return;
      }

      const p = phi * Math.PI / 180;
      const cp = Math.cos(p);
      const sp = Math.sin(p);

      const dx = (x - ex) / 2;
      const dy = (y - ey) / 2;

      const x1 = cp * dx + sp * dy;
      const y1 = -sp * dx + cp * dy;

      const l = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry);

      if (l > 1) {
        rx *= Math.sqrt(l);
        ry *= Math.sqrt(l);
      }

      let k = Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1) / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
      if (large === sweep) k = -k;

      const ccx = k * rx * y1 / ry;
      const ccy = -k * ry * x1 / rx;

      const mx = cp * ccx - sp * ccy + (x + ex) / 2;
      const my = sp * ccx + cp * ccy + (y + ey) / 2;

      const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);

      const t1 = ang(1, 0, (x1 - ccx) / rx, (y1 - ccy) / ry);
      let dt = ang((x1 - ccx) / rx, (y1 - ccy) / ry, (-x1 - ccx) / rx, (-y1 - ccy) / ry);

      if (!sweep && dt > 0) dt -= 2 * Math.PI;
      else if (sweep && dt < 0) dt += 2 * Math.PI;

      for (let s = 1; s <= 64; s++) {
        const t = t1 + dt * s / 64;
        const ux = rx * Math.cos(t);
        const uy = ry * Math.sin(t);
        pts.push([cp * ux - sp * uy + mx, sp * ux + cp * uy + my]);
      }
    };

    while (i < tokens.length) {
      if (isCmd(tokens[i])) cmd = tokens[i++];
      else if (!cmd) {
        i++;
        continue;
      }

      const rel = cmd === cmd.toLowerCase();
      const C = cmd.toUpperCase();

      if (C === 'Z') {
        x = sx;
        y = sy;
        prev = 'Z';
        continue;
      }

      if (!more()) continue;

      const ox = rel ? x : 0;
      const oy = rel ? y : 0;

      if (C === 'M') {
        x = ox + num();
        y = oy + num();
        sx = x;
        sy = y;
        pts.push([x, y]);
        cmd = rel ? 'l' : 'L';
      } else if (C === 'L') {
        x = ox + num();
        y = oy + num();
        pts.push([x, y]);
      } else if (C === 'H') {
        x = ox + num();
        pts.push([x, y]);
      } else if (C === 'V') {
        y = oy + num();
        pts.push([x, y]);
      } else if (C === 'C' || C === 'S') {
        let x1;
        let y1;
        if (C === 'C') {
          x1 = ox + num();
          y1 = oy + num();
        } else {
          x1 = /[CS]/.test(prev) ? 2 * x - cx : x;
          y1 = /[CS]/.test(prev) ? 2 * y - cy : y;
        }

        const x2 = ox + num();
        const y2 = oy + num();
        const ex = ox + num();
        const ey = oy + num();

        cubic(x1, y1, x2, y2, ex, ey);

        cx = x2;
        cy = y2;

        x = ex;
        y = ey;
      } else if (C === 'Q' || C === 'T') {
        let qx;
        let qy;
        if (C === 'Q') {
          qx = ox + num();
          qy = oy + num();
        } else {
          qx = /[QT]/.test(prev) ? 2 * x - cx : x;
          qy = /[QT]/.test(prev) ? 2 * y - cy : y;
        }

        const ex = ox + num();
        const ey = oy + num();

        cubic(x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y), ex + 2 / 3 * (qx - ex), ey + 2 / 3 * (qy - ey), ex, ey);

        cx = qx;
        cy = qy;

        x = ex;
        y = ey;
      } else if (C === 'A') {
        const rx = num();
        const ry = num();
        const phi = num();
        const large = flag();
        const sweep = flag();

        const ex = ox + num();
        const ey = oy + num();

        arc(rx, ry, phi, large, sweep, ex, ey);

        x = ex;
        y = ey;
      } else {
        i++;
        continue;
      }

      prev = C;
    }

    return pts;
  }

  let svgMeasure = null;

  function svgTextWidth(text, size, family) {
    if (!svgMeasure) {
      try {
        svgMeasure = document.createElement('canvas').getContext('2d');
      } catch (e) { }
    }

    if (!svgMeasure) return text.length * size * 0.55;

    svgMeasure.font = size + 'px ' + (family || 'sans-serif');
    return svgMeasure.measureText(text).width;
  }

  const svgContainers = new Set(['svg', 'g', 'a', 'switch']);
  const svgNotDrawn = new Set(['defs', 'clippath', 'mask', 'marker', 'pattern', 'lineargradient', 'radialgradient', 'filter', 'style',
    'title', 'desc', 'metadata', 'script', 'symbol']);

  const svgUseActive = new Set();

  function svgBBox(el) {
    const tag = lh.tagName(el);

    if (lh.getAttr(el, 'display') === 'none') return null;

    switch (tag) {
      case 'rect':
      case 'image':
      case 'foreignobject':
        return [svgNum(el, 'x'), svgNum(el, 'y'), Math.max(0, svgNum(el, 'width')), Math.max(0, svgNum(el, 'height'))];
      case 'circle': {
        const r = Math.max(0, svgNum(el, 'r'));
        return [svgNum(el, 'cx') - r, svgNum(el, 'cy') - r, 2 * r, 2 * r];
      }
      case 'ellipse': {
        const len = name => {
          const v = lh.getAttr(el, name);
          return v === null || v === 'auto' ? null : Math.max(0, parseFloat(v) || 0);
        };

        let rx = len('rx');
        let ry = len('ry');

        if (rx === null) rx = ry || 0;
        if (ry === null) ry = rx;

        return [svgNum(el, 'cx') - rx, svgNum(el, 'cy') - ry, 2 * rx, 2 * ry];
      }
      case 'line':
        return boxOfPoints([[svgNum(el, 'x1'), svgNum(el, 'y1')], [svgNum(el, 'x2'), svgNum(el, 'y2')]]);
      case 'polyline':
      case 'polygon': {
        const n = (lh.getAttr(el, 'points') || '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || [];
        const pts = [];

        for (let k = 0; k + 1 < n.length; k += 2)
          pts.push([Number(n[k]), Number(n[k + 1])]);

        return boxOfPoints(pts);
      }
      case 'path':
        return boxOfPoints(pathPoints(lh.getAttr(el, 'd')));
      case 'text':
      case 'tspan':
      case 'textpath': {
        const text = el.textContent || '';
        if (!text) return null;

        const cs = getComputedStyle(el);
        const size = parseFloat(lh.getAttr(el, 'font-size')) || parseFloat(cs.fontSize) || 16;

        const w = svgTextWidth(text, size, lh.getAttr(el, 'font-family') || cs.fontFamily);

        let x = svgNum(el, 'x');
        const anchor = lh.getAttr(el, 'text-anchor') || cs.textAnchor;

        if (anchor === 'middle') x -= w / 2;
        else if (anchor === 'end') x -= w;

        return [x, svgNum(el, 'y') - size * 0.8, w, size];
      }
      case 'use': {
        const href = lh.getAttr(el, 'href') || lh.getAttr(el, 'xlink:href') || '';
        const ref = href.startsWith('#') ? document.getElementById(href.slice(1)) : null;

        // a <use> that ends up referencing itself would recurse forever
        if (!ref || svgUseActive.has(el)) return null;

        svgUseActive.add(el);

        let b;
        try {
          b = svgBBox(ref);
        } finally {
          svgUseActive.delete(el);
        }

        return b && [b[0] + svgNum(el, 'x'), b[1] + svgNum(el, 'y'), b[2], b[3]];
      }
    }

    if (!svgContainers.has(tag)) return null;

    const pts = [];
    for (const child of childElements(el)) {
      if (svgNotDrawn.has(lh.tagName(child))) continue;

      const b = svgBBox(child);

      if (!b) continue;

      const m = svgTransform(child);

      for (const [px, py] of [
        [b[0], b[1]],
        [b[0] + b[2], b[1]],
        [b[0], b[1] + b[3]],
        [b[0] + b[2], b[1] + b[3]]
      ]) {
        pts.push([m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]]);
      }
    }

    return boxOfPoints(pts);
  }

  // an <svg> in foreignObject uses its width/height attributes as px
  function svgBoxSizes(el) {
    const bb = svgBBox(el) || [0, 0, 0, 0];
    let w = bb[2];
    let h = bb[3];

    if (lh.tagName(el) === 'svg') {
      const px = name => {
        const v = lh.getAttr(el, name);
        return v !== null && /^\s*[\d.]+(px)?\s*$/.test(v) ? parseFloat(v) : null;
      };

      const aw = px('width');
      const ah = px('height');
      if (aw !== null) w = aw;
      if (ah !== null) h = ah;
    }

    return [w, h, 0, 0, w, h, 0];
  }

  function svgWithoutBox(el) {
    if (!(el instanceof SVGElement)) return false;
    if (lh.tagName(el) !== 'svg') return true;
    return el.parentNode instanceof SVGElement;
  }

  class SVGElement extends Element {
    get style() { return this._style || (this._style = lh.styleObject(new CSSStyleDeclaration(cacheOwner(this)))); }
    get dataset() { return this._dataset || (this._dataset = newDataset(cacheOwner(this))); }

    get ownerSVGElement() {
      const p = this.parentElement;
      return p ? p.closest('svg') : null;
    }

    get viewportElement() {
      const p = this.parentElement;
      return p ? p.closest('svg') : null;
    }

    getBBox() {
      const b = svgBBox(this);
      return b ? new DOMRect(b[0], b[1], b[2], b[3]) : new DOMRect(0, 0, 0, 0);
    }

    getScreenCTM() {
      return null;
    }

    getCTM() {
      return null;
    }

    createSVGPoint() {
      return { x: 0, y: 0, matrixTransform() { return this; } };
    }

    get className() { return this._classAnim || (this._classAnim = animatedString(cacheOwner(this), 'class')); }
    set className(v) { attrSet(this, 'class', v); }
  }

  class SVGAnimatedString {
    constructor() {
      throw new TypeError('Illegal constructor');
    }

    get baseVal() {
      const a = this._attr;
      return (a === 'href' ? lh.getAttr(this._el, 'href') ?? lh.getAttr(this._el, 'xlink:href') : lh.getAttr(this._el, a)) || '';
    }

    set baseVal(v) { this._el.setAttribute(this._attr, String(v)); }
    get animVal() { return this.baseVal; }
  }

  function animatedString(el, attr) {
    const o = Object.create(SVGAnimatedString.prototype);
    o._el = el;
    o._attr = attr;
    return o;
  }

  defineHandlers(SVGElement.prototype, eventHandlerNames, true);

  class SVGSVGElement extends SVGElement {
    get width() {
      return { baseVal: { value: lh.rect(this)[2] } };
    }

    get height() {
      return { baseVal: { value: lh.rect(this)[3] } };
    }
  }

  class SVGGraphicsElement extends SVGElement { }
  class SVGGeometryElement extends SVGGraphicsElement { }
  class SVGCircleElement extends SVGGeometryElement { }
  class SVGEllipseElement extends SVGGeometryElement { }
  class SVGLineElement extends SVGGeometryElement { }
  class SVGPathElement extends SVGGeometryElement { }
  class SVGPolygonElement extends SVGGeometryElement { }
  class SVGPolylineElement extends SVGGeometryElement { }
  class SVGRectElement extends SVGGeometryElement { }
  class SVGGElement extends SVGGraphicsElement { }
  class SVGDefsElement extends SVGGraphicsElement { }

  class SVGUseElement extends SVGGraphicsElement {
    get href() {
      return this._hrefAnim || (this._hrefAnim = animatedString(cacheOwner(this), 'href'));
    }
  }

  class SVGImageElement extends SVGGraphicsElement {
    get href() {
      return this._hrefAnim || (this._hrefAnim = animatedString(cacheOwner(this), 'href'));
    }
  }

  class SVGForeignObjectElement extends SVGGraphicsElement { }
  class SVGSwitchElement extends SVGGraphicsElement { }

  class SVGTextContentElement extends SVGGraphicsElement {
    getComputedTextLength() {
      const b = svgBBox(this);
      return b ? b[2] : 0;
    }
  }

  class SVGTextElement extends SVGTextContentElement { }
  class SVGTSpanElement extends SVGTextContentElement { }
  class SVGSymbolElement extends SVGElement { }
  class SVGLinearGradientElement extends SVGElement { }
  class SVGRadialGradientElement extends SVGElement { }
  class SVGStopElement extends SVGElement { }
  class SVGClipPathElement extends SVGElement { }
  class SVGMaskElement extends SVGElement { }
  class SVGPatternElement extends SVGElement { }
  class SVGMarkerElement extends SVGElement { }
  class SVGFilterElement extends SVGElement { }

  class SVGAElement extends SVGGraphicsElement {
    get href() {
      return this._hrefAnim || (this._hrefAnim = animatedString(cacheOwner(this), 'href'));
    }

    get target() {
      return this._targetAnim || (this._targetAnim = animatedString(this, 'target'));
    }
  }

  const svgProtos = {
    circle: SVGCircleElement,
    ellipse: SVGEllipseElement,
    line: SVGLineElement,
    path: SVGPathElement,
    polygon: SVGPolygonElement,
    polyline: SVGPolylineElement,
    rect: SVGRectElement,
    g: SVGGElement,
    defs: SVGDefsElement,
    use: SVGUseElement,
    image: SVGImageElement,
    foreignobject: SVGForeignObjectElement,
    switch: SVGSwitchElement,
    text: SVGTextElement,
    tspan: SVGTSpanElement,
    symbol: SVGSymbolElement,
    lineargradient: SVGLinearGradientElement,
    radialgradient: SVGRadialGradientElement,
    stop: SVGStopElement,
    clippath: SVGClipPathElement,
    mask: SVGMaskElement,
    pattern: SVGPatternElement,
    marker: SVGMarkerElement,
    filter: SVGFilterElement,
    a: SVGAElement,
  };

  // style elements and adopted sheets style only their tree scope
  let documentSheets = null; // the document's list (adoptedState)
  let shadowScopeIds = 0;

  function sheetApply(s, scope) {
    if (!s._ids) s._ids = new Map();

    const old = s._ids.get(scope);
    if (old) lh.removeStyleSheet(old);

    const id = lh.newStyleSheet();
    s._ids.set(scope, id);

    // a disabled sheet stays in its place with no rules
    let text = s._off ? '' : s._rules.map(r => (r._text ? r._text(true) : r.cssText)).join('\n');
    if (text && s._mediaText) text = '@media ' + s._mediaText + ' {\n' + text + '\n}';

    if (text) lh.addStyleSheet(text, undefined, scope, id);

    // the engine's id of the sheet as it is now in a shadow tree, for lh.sheetsLike()
    if (scope > 0) s._like = text ? id : 0;
  }

  function sheetDrop(s, scope) {
    const id = s._ids && s._ids.get(scope);

    if (id) {
      lh.removeStyleSheet(id);
      s._ids.delete(scope);
    }
  }

  // The adoptedStyleSheets of a tree. sheets: what scripts put there; applied: what the engine has, in cascade order.
  // scope -1: a document without a window, which can have no sheet of this one.
  const adoptedState = scope => ({ scope, sheets: [], applied: [], list: null });

  const notAllowed = (prefix, message) => new DOMException(prefix + message, 'NotAllowedError');

  function toSheet(v, prefix) {
    if (v instanceof CSSStyleSheet && v._rules) return v;

    // another window's
    if (Object.prototype.toString.call(v) === '[object CSSStyleSheet]') {
      throw notAllowed(prefix, 'Sharing constructed stylesheets in multiple documents is not allowed');
    }

    throw lh.bindingError(TypeError, prefix, "Failed to convert value to 'CSSStyleSheet'.");
  }

  function checkAdopted(state, s, prefix) {
    if (s.ownerNode || s._ownerRule) throw notAllowed(prefix, "Can't adopt non-constructed stylesheets.");
    if (state.scope < 0) throw notAllowed(prefix, 'Sharing constructed stylesheets in multiple documents is not allowed');
  }

  // Lists that trees adopted, for the next trees given the same sheets (a component's instances): checked, no sheet twice.
  // first: the engine's id of the first sheet in the last of those trees, the other ids follow it; trees: pairs of a tree
  // and its first id that the sheets don't know of yet
  const sharedLists = [];

  function settleShared(list) {
    const { sheets, trees } = list;
    for (let at = 0; at < trees.length; at += 2) {
      for (let i = 0; i < sheets.length; i++) {
        sheets[i]._scopes.add(trees[at]);
        sheets[i]._ids.set(trees[at], (sheets[i]._like = trees[at + 1] + i));
      }
    }

    trees.length = 0;
  }

  // the trees that adopted the sheet, if any
  function adoptersOf(s) {
    sharedLists.forEach(settleShared);
    return s._scopes;
  }

  function sameSheets(a, b) {
    if (a.length !== b.length) return false;

    for (let i = 0; i < a.length; i++)
      if (a[i] !== b[i]) return false;

    return true;
  }

  function shareList(sheets, first) {
    const known = sharedLists.find(l => sameSheets(l.sheets, sheets));
    if (known) {
      known.first = first;
      return;
    }

    if (sharedLists.length === 8) sharedLists.shift();
    sharedLists.push({ sheets, first, trees: [] });
  }

  // a tree without sheets gets a shared list; false: not one, or it is not in the engine as it was
  function adoptShared(state, v) {
    for (const list of sharedLists) {
      if (!sameSheets(list.sheets, v)) continue;

      const first = lh.adoptAgain(state.scope, list.first, list.sheets.length);
      if (first === 0) return false;

      for (const s of list.sheets)
        state.sheets.push(s);

      state.applied = list.sheets;
      list.first = first;
      list.trees.push(state.scope, first);
      return true;
    }

    return false;
  }

  // from the first difference on, sheets are taken out and put in again: the engine adds a sheet after the tree's others
  function syncAdopted(state) {
    sharedLists.forEach(settleShared);

    const { scope, sheets, applied } = state;
    // the last of equal ones counts
    const wanted = sheets.length === 1 ? [sheets[0]] : sheets.filter((s, i) => sheets.lastIndexOf(s) === i);

    let same = 0;
    while (same < applied.length && applied[same] === wanted[same]) same++;

    for (const s of applied.slice(same)) {
      s._scopes.delete(scope);
      sheetDrop(s, scope);
    }

    // sheets another tree has: one call for all of them, without their text
    const fresh = same === 0 ? wanted : wanted.slice(same);
    const like = scope > 0 && fresh.length !== 0 ? fresh.map(s => s._like || 0) : null;
    const first = like !== null && !like.includes(0) ? lh.sheetsLike(scope, ...like) : 0;

    for (let i = 0; i < fresh.length; i++) {
      const s = fresh[i];
      if (!s._scopes) s._scopes = new Set();
      s._scopes.add(scope);

      if (first === 0) sheetApply(s, scope);
      else s._ids.set(scope, (s._like = first + i));
    }

    if (first !== 0 && same === 0) shareList(wanted, first);
    state.applied = wanted;
  }

  function adoptedOf(scope) {
    if (scope === 0) return documentSheets;

    const host = lh.treeHost(scope);
    return host && host._shadow ? host._shadow._adopted || null : null;
  }

  // The rules of an adopted sheet changed: its trees get them in its place. added: the text of a rule put after the others,
  // when that is all that changed
  function sheetChanged(s, added) {
    const scopes = adoptersOf(s);
    if (!scopes) return;

    s._like = 0; // what a tree has under it is the old text
    for (const scope of [...scopes]) {
      const state = adoptedOf(scope);
      const at = state === null ? -1 : state.applied.indexOf(s);
      if (at < 0) {
        scopes.delete(scope); // the tree is gone
        sheetDrop(s, scope);
        continue;
      }

      const id = s._ids.get(scope);
      if (added !== undefined && id && at === state.applied.length - 1) {
        lh.addStyleSheet(added, undefined, scope, id);
        continue;
      }

      // the engine puts a sheet after the tree's others: those after this one come again too
      for (const other of state.applied.slice(at)) {
        other._scopes.delete(scope);
        sheetDrop(other, scope);
      }

      state.applied = state.applied.slice(0, at);
      syncAdopted(state);
    }
  }

  function setAdopted(state, i, v) {
    if (i > state.sheets.length) return false;

    const s = toSheet(v, '');
    checkAdopted(state, s, '');
    state.sheets[i] = s;
    syncAdopted(state);
    return true;
  }

  function setAdoptedLength(state, v) {
    const n = v >>> 0;
    if (n !== +v) throw new RangeError('The provided length is invalid.');
    if (n > state.sheets.length) return false;

    state.sheets.length = n;
    syncAdopted(state);
    return true;
  }

  const refuses = (d, k, value) => k in d && d[k] !== value;

  // WebIDL's ObservableArray. As in Chrome each change is a trap's, so the array methods work through them.
  function adoptedList(state) {
    if (state.list !== null) return state.list;

    state.list = new Proxy(state.sheets, {
      set(sheets, k, v) {
        if (isArrayIndex(k)) return setAdopted(state, +k, v);
        if (k === 'length') return setAdoptedLength(state, v);
        return Reflect.set(sheets, k, v);
      },

      defineProperty(sheets, k, d) {
        const index = isArrayIndex(k);
        if (!index && k !== 'length') return Reflect.defineProperty(sheets, k, d);

        if ('get' in d || 'set' in d || refuses(d, 'configurable', index) || refuses(d, 'enumerable', index) || refuses(d, 'writable', true)) {
          return false;
        }

        if (!('value' in d)) return true;
        return index ? setAdopted(state, +k, d.value) : setAdoptedLength(state, d.value);
      },

      deleteProperty(sheets, k) {
        if (k === 'length') return false;
        if (!isArrayIndex(k)) return Reflect.deleteProperty(sheets, k);
        return +k === sheets.length - 1 && setAdoptedLength(state, +k);
      },

      preventExtensions() { return false; },
    });

    return state.list;
  }

  function replaceAdopted(state, v, iface) {
    const prefix = "Failed to set the 'adoptedStyleSheets' property on '" + iface + "': ";
    if (v === null || (typeof v !== 'object' && typeof v !== 'function')) {
      throw lh.bindingError(TypeError, prefix, 'The provided value cannot be converted to a sequence.');
    }
    // an array is read by its indexes, whatever its iterator is, as in Chrome
    const array = Array.isArray(v);
    if (array && (sameSheets(state.sheets, v) || (state.sheets.length === 0 && adoptShared(state, v)))) return;

    if (!array && typeof v[Symbol.iterator] !== 'function') {
      throw lh.bindingError(TypeError, prefix, 'The object must have a callable @@iterator property.');
    }

    const wanted = [];
    if (array) {
      for (let i = 0; i < v.length; i++)
        wanted.push(toSheet(v[i], prefix));
    } else {
      for (const s of v)
        wanted.push(toSheet(s, prefix));
    }

    // those before a refused one stay, as in Chrome
    state.sheets.length = 0;
    try {
      for (const s of wanted) {
        checkAdopted(state, s, prefix);
        state.sheets.push(s);
      }
    } finally {
      syncAdopted(state);
    }
  }

  const otherAdopted = new WeakMap(); // of documents without a window

  function documentAdopted(d) {
    if (d === document) return documentSheets || (documentSheets = adoptedState(0));

    let state = otherAdopted.get(d);
    if (!state) otherAdopted.set(d, (state = adoptedState(-1)));
    return state;
  }

  // outer templates first: inner ones are inside the content they move
  function attachDeclarativeShadowRoots(top) {
    if (!top) return;

    for (const t of lh.queryAll(top, 'template[shadowrootmode]', false)) {
      if (inTemplate(t)) continue;

      const host = lh.parent(t);
      const mode = String(lh.getAttr(t, 'shadowrootmode') || '').toLowerCase();

      if (!host || lh.nodeType(host) !== 1 || host._shadow || (mode !== 'open' && mode !== 'closed')) continue;

      lh.removeChild(host, t);

      const root = host.attachShadow({
        mode,
        delegatesFocus: lh.getAttr(t, 'shadowrootdelegatesfocus') !== null,
        serializable: lh.getAttr(t, 'shadowrootserializable') !== null,
        clonable: lh.getAttr(t, 'shadowrootclonable') !== null
      });

      root._declarative = true;

      const nodes = lh.childNodes(t);
      if (nodes.length) {
        const f = document.createDocumentFragment();
        for (const n of nodes)
          lh.insertBefore(f, n, null);

        // its scripts run with the markup's, not as inserted ones
        parserInserting = true;
        try {
          root.appendChild(f);
        } finally {
          parserInserting = false;
        }
      }
    }
  }

  class CSSStyleSheet {
    constructor(owner) {
      const node = owner instanceof Node ? owner : null;
      lh.ro(this, 'ownerNode').ownerNode = node;
      this._rules = [];
      lh.ro(this, 'parentStyleSheet').parentStyleSheet = null;
      this.disabled = !node && !!(owner && owner.disabled);

      if (!node && owner && owner.media != null) {
        this._mediaText = String(
          typeof owner.media === 'object' && owner.media.mediaText !== undefined ? owner.media.mediaText : owner.media
        );
      }
    }

    get cssRules() { return this._rules; }
    get rules() { return this._rules; }

    insertRule(rule, index) {
      index = index || 0;

      this._rules.splice(index, 0, {
        cssText: String(rule),
        type: 1,
        selectorText: String(rule).split('{')[0].trim(),
        style: {}
      });

      if (this.ownerNode) {
        lh.addStyleSheet(String(rule), undefined, lh.treeScope(this.ownerNode), lh.styleSheetId(this.ownerNode, false));
      } else {
        sheetChanged(this, String(rule));
      }

      return index;
    }

    addRule(sel, style, index) {
      return this.insertRule(sel + ' { ' + style + ' }', index === undefined ? this._rules.length : index);
    }

    deleteRule(i) {
      if (!(i >= 0 && i < this._rules.length)) {
        throw new DOMException(
          'Failed to execute \'deleteRule\' on \'CSSStyleSheet\': The index provided (' + i + ') is outside the range.',
          'IndexSizeError'
        );
      }

      this._rules.splice(i, 1);
      this._reapply();
    }

    removeRule(i) {
      this.deleteRule(i);
    }

    replaceSync(text) {
      this._rules = String(text).trim()
        ? [{ cssText: String(text), type: 1, selectorText: String(text).split('{')[0].trim(), style: {} }]
        : [];
      this._reapply();
    }

    replace(text) {
      this.replaceSync(text);
      return Promise.resolve(this);
    }

    _reapply() {
      if (this.ownerNode) {
        const id = lh.styleSheetId(this.ownerNode, true);
        const scope = lh.treeScope(this.ownerNode);

        for (const r of this._rules)
          lh.addStyleSheet(r.cssText, undefined, scope, id);
      } else {
        sheetChanged(this);
      }
    }
  }

  function ownNode(n, target, cls) {
    if (target && target !== cls) Object.setPrototypeOf(n, target.prototype);
    return n;
  }

  class CharacterData extends Node {
    get data() {
      const t = lh.nodeType(this);
      if (t !== 3 && t !== 8) throw new TypeError('Illegal invocation');
      return lh.data(this);
    }

    set data(v) { setCharacterData(this, v == null ? '' : String(v)); }
    get textContent() { return lh.data(this); }
    set textContent(v) { setCharacterData(this, v == null ? '' : String(v)); }
    get length() { return lh.data(this).length; }

    substringData(o, c) {
      return lh.data(this).substr(o, c);
    }

    appendData(s) {
      lh.ro(this, 'data').data = lh.data(this) + s;
    }

    insertData(o, s) {
      const d = lh.data(this);
      lh.ro(this, 'data').data = d.slice(0, o) + s + d.slice(o);
    }

    deleteData(o, c) {
      const d = lh.data(this);
      lh.ro(this, 'data').data = d.slice(0, o) + d.slice(o + c);
    }

    replaceData(o, c, s) {
      const d = lh.data(this);
      lh.ro(this, 'data').data = d.slice(0, o) + s + d.slice(o + c);
    }
  }

  mixin(CharacterData.prototype, childNodeMethods);

  defGetter(CharacterData.prototype, 'nextElementSibling', function () {
    if (!lightSensitive(this)) return lh.sibling(this, 1, true);

    let n = this.nextSibling;

    while (n && n.nodeType !== 1)
      n = n.nextSibling;

    return n;
  });

  defGetter(CharacterData.prototype, 'previousElementSibling', function () {
    if (!lightSensitive(this)) return lh.sibling(this, -1, true);

    let n = this.previousSibling;

    while (n && n.nodeType !== 1)
      n = n.previousSibling;

    return n;
  });

  defGetter(Element.prototype, 'nextElementSibling', function () {
    if (!lightSensitive(this)) return lh.sibling(this, 1, true);

    let n = this.nextSibling;

    while (n && n.nodeType !== 1)
      n = n.nextSibling;

    return n;
  });

  defGetter(Element.prototype, 'previousElementSibling', function () {
    if (!lightSensitive(this)) return lh.sibling(this, -1, true);

    let n = this.previousSibling;

    while (n && n.nodeType !== 1)
      n = n.previousSibling;

    return n;
  });

  class Text extends CharacterData {
    constructor(data) {
      return ownNode(lh.createText(data === undefined ? '' : String(data)), new.target, Text);
    }

    // with the texts and CDATA sections beside it
    get wholeText() {
      let first = this;
      for (let n = lightSibling(first, -1); n && lh.nodeType(n) === 3; n = lightSibling(n, -1))
        first = n;

      let text = '';
      for (let n = first; n && lh.nodeType(n) === 3; n = lightSibling(n, 1))
        text += lh.data(n);

      return text;
    }

    get assignedSlot() { return null; }

    splitText(offset) {
      const d = lh.data(this);

      if (offset > d.length) {
        throw new DOMException(
          `Failed to execute 'splitText' on 'Text': The offset ${offset} is larger than the Text node's length.`,
          'IndexSizeError'
        );
      }

      const rest = document.createTextNode(d.slice(offset));
      const p = lh.parent(this);

      if (p) insertInto(p, rest, this.nextSibling);

      if (lh.rangeHooks !== null) lh.rangeHooks.split(this, offset, rest);

      lh.ro(this, 'data').data = d.slice(0, offset);

      return rest;
    }

    getBoundingClientRect() {
      const r = lh.rect(this, true);
      const vp = lh.viewport(true, this);

      return new DOMRect(r[0] - vp[2], r[1] - vp[3], r[2], r[3]);
    }
  }

  class Comment extends CharacterData {
    constructor(data) {
      return ownNode(lh.createComment(data === undefined ? '' : String(data)), new.target, Comment);
    }
  }

  class DocumentFragment extends Node {
    constructor() {
      return ownNode(lh.createElement('#fragment'), new.target, DocumentFragment);
    }

    getElementById(id) {
      id = String(id);
      return id ? lh.queryAll(this, '#' + cssEscape(id), true) : null;
    }
  }

  mixin(DocumentFragment.prototype, parentNodeMethods);

  class ShadowRoot extends EventTarget {
    constructor(host, mode, init) {
      super();

      rootsMade = true;
      if (mode === 'closed') closedRoots++;

      const scope = ++shadowScopeIds;
      lh.shadowHost(host, scope);

      // all at once, the accessors are in 23-shape.js
      lh.freshState(this, {
        host,
        mode,
        delegatesFocus: !!(init && init.delegatesFocus),
        serializable: !!(init && init.serializable),
        clonable: !!(init && init.clonable), // only reported: cloneNode() doesn't copy shadow roots
        slotAssignment: 'named',
        _scopeId: scope,
        _light: lh.childNodes(host),
        _inserting: false,
        _adopted: null,
        _declarative: false,
      });
    }

    get nodeType() { return 11; }
    get nodeName() { return '#document-fragment'; }
    get ownerDocument() { return document; }
    get parentNode() { return null; }
    get parentElement() { return null; }
    get isConnected() { return this.host.isConnected; }

    get childNodes() {
      const light = this._light;
      return makeNodeList(lh.childNodes(this.host).filter(n => !light.includes(n)));
    }

    get children() { return ownList(this, 'children', () => this.childNodes.filter(n => n.nodeType === 1)); }

    get firstChild() {
      const c = this.childNodes;
      return c.length ? c[0] : null;
    }

    get lastChild() {
      const c = this.childNodes;
      return c.length ? c[c.length - 1] : null;
    }

    get firstElementChild() {
      const c = this.children;
      return c.length ? c[0] : null;
    }

    get lastElementChild() {
      const c = this.children;
      return c.length ? c[c.length - 1] : null;
    }

    get childElementCount() { return this.children.length; }

    hasChildNodes() {
      return this.childNodes.length > 0;
    }

    get textContent() { return this.childNodes.map(n => (lh.nodeType(n) === 8 ? '' : n.textContent)).join(''); }

    set textContent(v) {
      v = v == null ? '' : String(v);
      if (v === '') this.replaceChildren();
      else this.replaceChildren(document.createTextNode(v));
    }

    get innerHTML() {
      const out = [];
      for (const c of this.childNodes)
        serialize(c, out);

      return out.join('');
    }

    set innerHTML(html) {
      if (focusSeen) blurRemoved(this, true);

      for (const c of this.childNodes)
        removeFrom(this.host, c);

      const f = document.createDocumentFragment();
      for (const n of lh.parseHTML(this.host, html == null ? '' : String(html)))
        lh.insertBefore(f, n, null);

      markScriptsStarted(f);

      this.appendChild(f);
    }

    _insert(node, ref) {
      if (ref === null && !distributing && this._light.length === 0 && lh.shadowAppend(this.host, node, this._scopeId)) return node;

      const t = lh.nodeType(node);
      const nodes = t === 11 ? lh.childNodes(node) : [node];

      this._inserting = true;
      try {
        insertInto(this.host, node, ref);
      } finally {
        this._inserting = false;
      }

      for (const n of nodes)
        if (lh.nodeType(n) === 1) lh.activateStyles(n);

      this._distribute();

      return node;
    }

    appendChild(node) {
      return this._insert(node, null);
    }

    insertBefore(node, ref) {
      return this._insert(node, ref || null);
    }

    removeChild(node) {
      return removeFrom(this.host, node);
    }

    replaceChild(node, old) {
      checkReplace(this, node, old);

      let next = old.nextSibling;
      if (next === node) next = node.nextSibling;

      removeFrom(this.host, old);
      this._insert(node, next);

      return old;
    }

    append(...nodes) {
      if (nodes.length === 1 && isNode(nodes[0])) {
        this._insert(nodes[0], null);
        return;
      }

      const n = nodesUnder(this, nodes, this, 'append');
      if (n) this._insert(n, null);
    }

    prepend(...nodes) {
      const n = nodesUnder(this, nodes, this, 'prepend');
      if (n) this._insert(n, this.firstChild);
    }

    replaceChildren(...nodes) {
      const n = nodesUnder(this, nodes, this, 'replaceChildren');
      if (n !== null && n === nodes[0]) checkNoCycle(this, n, 'replaceChildren', 'DocumentFragment');

      if (focusSeen) blurRemoved(this, true);

      for (const c of this.childNodes)
        removeFrom(this.host, c);

      if (n) this._insert(n, null);
    }

    _distribute() {
      const light = this._light;
      if (light.length === 0) return;

      // only this tree's own slots: not those inside light children, nor those of a shadow tree nested in this one. A
      // slot of this tree given to a nested host sits under that host's slot, which a physical walk finds first:
      // reddit.com's <shreddit-app> has <devvit-wrapper><slot></slot></devvit-wrapper>, and its light children went
      // into the wrapper's slot, so the whole feed was in the app's shadow tree for document.querySelectorAll
      const slots = lh.queryAll(this.host, 'slot', false, this._scopeId);

      if (!slots.length) return;

      // from the last: a node goes before the next light child already in its slot, so a slot keeps the light tree's
      // order (prepend() into a host put the node after the slot's others)
      const next = new Map();

      for (let i = light.length - 1; i >= 0; i--) {
        const n = light[i];
        const p = lh.parent(n);

        if (!p || (p !== this.host && lh.tagName(p) !== 'slot')) continue;

        const name = n.nodeType === 1 ? (lh.getAttr(n, 'slot') || '') : '';

        // a child without a slot name goes to the unnamed slot only; with none it is not shown
        const slot = slots.find(s => (lh.getAttr(s, 'name') || '') === name) || null;

        if (slot && p !== slot && !(n.nodeType === 1 && physicallyContains(n, slot))) {
          n._slotHost = this.host;
          lh.heard(this.host, HEARD.slotting);
          this._inserting = true;
          distributing = true;

          try {
            insertInto(slot, n, next.get(slot) || null);
          } finally {
            this._inserting = false;
            distributing = false;
          }

          signalSlotChange(slot);
        }

        if (slot && lh.parent(n) === slot) next.set(slot, n);
      }
    }

    _lightAdded(node, before) {
      if (!this._light.includes(node)) {
        const i = before ? this._light.indexOf(before) : -1;
        if (i >= 0) this._light.splice(i, 0, node);
        else this._light.push(node);
      }

      this._distribute();
    }

    querySelector(sel) {
      try {
        return lh.queryAll(this.host, typeof sel === 'string' ? sel : String(sel), true, this._scopeId);
      } catch (e) {
        throw selectorError(e, 'querySelector', this);
      }
    }

    querySelectorAll(sel) {
      try {
        return makeNodeList(lightQueryAll(this, this.host, String(sel)));
      } catch (e) {
        throw selectorError(e, 'querySelectorAll', this);
      }
    }

    getElementById(id) {
      id = String(id);
      return id ? lightQueryOne(this, this.host, '#' + cssEscape(id)) : null;
    }

    contains(n) {
      for (let c = n; c; c = lightParent(c)) {
        if (c === this) return true;
        if (c instanceof ShadowRoot) return false;
      }

      return false;
    }

    getRootNode() {
      return this;
    }

    cloneNode() {
      throw new DOMException('ShadowRoot nodes are not clonable.', 'NotSupportedError');
    }

    get activeElement() { return activeIn(this); }
    get styleSheets() { return staticList([], StyleSheetList.prototype); }
    get adoptedStyleSheets() { return adoptedList(this._adopted || (this._adopted = adoptedState(this._scopeId))); }

    set adoptedStyleSheets(v) {
      replaceAdopted(this._adopted || (this._adopted = adoptedState(this._scopeId)), v, 'ShadowRoot');
    }

    elementFromPoint(x, y) {
      return document.elementFromPoint(x, y);
    }

    elementsFromPoint(x, y) {
      return document.elementsFromPoint(x, y);
    }

    getSelection() {
      return global.getSelection();
    }

    getAnimations() {
      return Animation._list.filter(a =>
        a._relevant() && a._effect._target && a._effect._target.getRootNode() === this);
    }
  }

  // not Array itself: polyfills tag every DOM list prototype
  class DOMStringList extends Array {
    item(i) {
      return this[i] === undefined ? null : this[i];
    }

    contains(s) {
      return Array.prototype.includes.call(this, String(s));
    }

    get [Symbol.toStringTag]() { return 'DOMStringList'; }
  }

  class StyleSheetList extends Array {
    item(i) {
      return this[i] || null;
    }

    get [Symbol.toStringTag]() { return 'StyleSheetList'; }
  }

  lh.domStringList = items => staticList(items, DOMStringList.prototype);

  // As Chrome's, length is a getter on the prototype; without it 27-conform would copy Array.prototype's value down
  for (const C of [DOMStringList, StyleSheetList]) {
    lh.collectionProtos.add(C.prototype);
    Object.setPrototypeOf(C.prototype, Object.prototype);
    Object.defineProperty(C.prototype, Symbol.iterator, {
      value: Array.prototype[Symbol.iterator], writable: true, configurable: true, enumerable: false
    });
    Object.defineProperty(C.prototype, 'length', {
      get: Object.getOwnPropertyDescriptor({
        get length() { return staticLength(this); }
      }, 'length').get,
      enumerable: true,
      configurable: true
    });
  }

  const doctypeSlot = lh.privateSymbol('doctype');

  class DocumentType {
    // of: the document it is in
    constructor(name, pub, sys, of) {
      this[doctypeSlot] = [String(name), pub || '', sys || '', of || null];
    }

    get name() {
      return this[doctypeSlot][0];
    }

    get publicId() {
      return this[doctypeSlot][1];
    }

    get systemId() {
      return this[doctypeSlot][2];
    }

    get nodeType() {
      return 10;
    }

    get nodeName() {
      return this.name;
    }

    get parentNode() {
      return this[doctypeSlot][3];
    }

    get parentElement() {
      return null;
    }

    get ownerDocument() {
      return this[doctypeSlot][3] || document;
    }

    get nextSibling() {
      const d = this[doctypeSlot][3];
      if (!d) return null;

      return d._tree ? lh.edgeChild(d._tree, false) : d.documentElement;
    }

    get previousSibling() {
      return null;
    }

    get childNodes() {
      return [];
    }

    get textContent() {
      return null;
    }

    remove() { }
    before() { }
    after() { }
    replaceWith() { }

    isEqualNode(o) {
      return o instanceof DocumentType && o.name === this.name;
    }

    cloneNode() {
      return new DocumentType(this.name, this.publicId, this.systemId);
    }
  }

  for (const name of Object.getOwnPropertyNames(Node))
    if (name.endsWith('_NODE') || name.startsWith('DOCUMENT_POSITION')) DocumentType.prototype[name] = Node[name];

  // the page's: null without one, and another after document.write() of another
  let pageDoctype = null;
  function doctypeNow() {
    const is = lh.doctype();
    if (!is) return pageDoctype = null;

    const had = pageDoctype && pageDoctype[doctypeSlot];
    if (!had || is.some((s, i) => s !== had[i])) pageDoctype = new DocumentType(is[0], is[1], is[2], document);
    return pageDoctype;
  }

  // an XML document's: puts it in the document, null takes the one it has out
  function setDoctype(d, type) {
    if (d._doctype) d._doctype[doctypeSlot][3] = null;
    if (type) type[doctypeSlot][3] = d;
    d._doctype = type;
  }

  const withDoctype = (d, nodes) => makeNodeList(d.doctype ? [d.doctype, ...nodes] : nodes);

  class Document extends Node {
    constructor() {
      throw new TypeError('Illegal constructor');
    }
  }

  const docProto = Document.prototype;

  const documentList = sel => ownList(document, sel, () => lightQueryAll(document, lh.root(), sel));
  const docMethods = {
    get nodeType() { return 9; },
    get nodeName() { return '#document'; },
    get parentNode() { return null; },
    get parentElement() { return null; },
    get nextSibling() { return null; },
    get previousSibling() { return null; },
    get childNodes() { return withDoctype(this, [this.documentElement]); },
    get firstChild() { return this.doctype || this.documentElement; },
    get lastChild() { return this.documentElement; },
    get documentElement() { return lh.root(); },
    get head() { return lh.sectionChild(lh.root(), false); },
    get body() { return lh.sectionChild(lh.root(), true); },

    set body(v) {
      const old = this.body;
      if (old) old.replaceWith(v);
      else this.documentElement.appendChild(v);
    },

    get title() {
      const t = lh.queryAll(lh.root(), 'title', true);
      return t ? lh.text(t).trim().replace(/\s+/g, ' ') : '';
    },

    set title(v) {
      let t = lh.queryAll(lh.root(), 'title', true);

      if (!t) {
        const h = this.head;
        if (!h) return;

        t = this.createElement('title');
        h.appendChild(t);
      }

      lh.setText(t, String(v));
      lh.setTitle(String(v));
    },

    get readyState() { return readyState; },
    get URL() { return lh.url(); },
    get documentURI() { return lh.url(); },

    get baseURI() {
      const h = lh.baseHref();

      // about:blank and about:srcdoc frames take their creator's base URL
      let base = lh.url();

      if (base === 'about:blank' || base === 'about:srcdoc') {
        const parent = lh.frameParent && lh.frameParent();
        if (parent && parent.document) {
          try {
            base = parent.document.baseURI;
          } catch (e) { }
        }
      }

      if (h !== null) {
        try {
          return new URL(h, base).href;
        } catch (e) { }
      }

      return base;
    },

    get domain() {
      if (lh.detached) return '';

      try {
        return new URL(lh.documentOrigin ? lh.documentOrigin() : lh.url()).hostname;
      } catch (e) {
        return '';
      }
    },

    set domain(v) { },
    get referrer() { return lh.detached || !lh.referrer ? '' : lh.referrer(); },
    get cookie() { return lh.cookies(); },
    set cookie(v) { lh.setCookie(String(v)); },
    get characterSet() { return lh.characterSet(); },
    get charset() { return lh.characterSet(); },
    get inputEncoding() { return lh.characterSet(); },
    get contentType() { return 'text/html'; },
    get compatMode() { return lh.compatMode(); },
    get doctype() { return doctypeNow(); },
    get implementation() { return domImplementation; },
    get defaultView() { return lh.detached ? null : global; },
    get hidden() { return lh.detached || !visible; },
    get visibilityState() { return visible && !lh.detached ? 'visible' : 'hidden'; },
    get activeElement() { return activeIn(document) || this.body; },
    get currentScript() { return currentScript; },
    get scrollingElement() { return this.documentElement; },
    get fullscreenElement() { return fullscreenEl; },
    get fullscreenEnabled() { return lh.fullscreenAllowed(); },
    get pointerLockElement() { return null; },
    get pictureInPictureElement() { return null; },
    get fullscreen() { return !!fullscreenEl; },
    get webkitIsFullScreen() { return !!fullscreenEl; },
    get webkitFullscreenElement() { return fullscreenEl; },
    get webkitCurrentFullScreenElement() { return fullscreenEl; },
    get webkitFullscreenEnabled() { return lh.fullscreenAllowed(); },
    get fonts() { return lh.fontFaceSet ? lh.fontFaceSet() : null; },

    get styleSheets() {
      const sheets = lh.queryAll(lh.root(), 'style,link[rel=stylesheet]', false).map(e => e.sheet);
      return staticList(sheets, StyleSheetList.prototype);
    },

    get adoptedStyleSheets() { return adoptedList(documentAdopted(this)); },
    set adoptedStyleSheets(v) { replaceAdopted(documentAdopted(this), v, 'Document'); },

    get forms() { return documentList('form'); },
    get images() { return documentList('img'); },
    get links() { return documentList('a[href],area[href]'); },
    get anchors() { return documentList('a[name]'); },
    get scripts() { return documentList('script'); },
    get embeds() { return documentList('embed'); },
    get plugins() { return this.embeds; },

    // undetectable (typeof 'undefined') so old IE checks fail
    get all() {
      if (allCollection === null) {
        const list = queryList(() => [lh.root(), ...lh.queryAll(lh.root(), '*', false)], true);
        allCollection = lh.undetectable ? lh.undetectable(list) : list;
      }

      return allCollection;
    },

    get children() { return ownList(document, 'children', () => [lh.root()]); },
    get firstElementChild() { return this.documentElement; },
    get lastElementChild() { return this.documentElement; },
    get childElementCount() { return 1; },
    get isConnected() { return true; },
    get ownerDocument() { return null; },
    get textContent() { return null; },
    set textContent(v) { },

    // without a Last-Modified header: now, local time, as Chrome writes it ("MM/DD/YYYY hh:mm:ss")
    get lastModified() {
      const d = new Date();
      const two = n => (n < 10 ? '0' : '') + n;

      return two(d.getMonth() + 1) + '/' + two(d.getDate()) + '/' + String(d.getFullYear()).padStart(4, '0') +
        ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
    },

    get designMode() { return 'off'; },
    set designMode(v) { },
    get dir() { return dirWord(lh.getAttr(lh.root(), 'dir')); },
    set dir(v) { lh.root().setAttribute('dir', v); },
    get timeline() { return defaultTimeline; },

    getElementById(id) {
      id = String(id);

      if (!id) return null;

      if (!shadowRoots) return lh.byId(id);

      return lightQueryOne(document, lh.root(), '#' + cssEscape(id));
    },

    getElementsByName(name) {
      return makeNodeList(lh.queryAll(lh.root(), '[name="' + String(name).replace(/["\\]/g, '\\$&') + '"]', false));
    },

    getElementsByTagName(tag) { return lh.liveList(lh.root(), LIST_DOCUMENT_TAG, String(tag)); },

    getElementsByTagNameNS(ns, tag) {
      return queryList(() => byTagNS([lh.root(), ...lightQueryAll(document, lh.root(), tagSelector(tag))], ns, tag), true);
    },
    getElementsByClassName(cls) { return lh.liveList(lh.root(), LIST_DOCUMENT_CLASS, String(cls)); },

    querySelector(sel) {
      // '#name': the id index (lh.selectId answers undefined for anything else)
      if (typeof sel === 'string' && !shadowRoots) {
        const el = lh.selectId(sel);
        if (el !== undefined) return el;
      }

      try {
        const root = lh.root();
        if (lh.matches(root, String(sel))) return root;

        return lightQueryOne(document, root, String(sel));
      } catch (e) {
        throw selectorError(e, 'querySelector', this);
      }
    },

    querySelectorAll(sel) {
      try {
        const root = lh.root();

        const r = lightQueryAll(document, root, String(sel));
        if (lh.matches(root, String(sel))) r.unshift(root);

        return makeNodeList(r);
      } catch (e) {
        throw selectorError(e, 'querySelectorAll', this);
      }
    },

    createElement(tag, options) {
      // the name of a defined element was checked when it was defined
      const ctor = options === undefined && typeof tag === 'string' ? customElementRegistry.get(tag) : undefined;
      if (ctor !== undefined) {
        const made = lh.createElement(tag);
        upgradeElement(made, ctor);
        return made;
      }

      const el = makeElement(tag, options);
      if (svgOnlyTags.has(lh.tagName(el))) {
        namesGiven = true;
        lh.treeWatch(WATCH.names, true);
        el._names = { ns: HTML_NS, prefix: null, local: lh.tagName(el) };
      }

      return el;
    },

    createElementNS(ns, tag, options) {
      ns = nsArg(ns);
      tag = String(tag);
      if (ns !== HTML_NS && ns !== SVG_NS || tag.includes(':')) checkAttrName(ns, tag, "createElementNS' on 'Document'");

      const el = makeElement(tag.replace(/^.*:/, ''), options);
      nameElement(el, ns, tag);
      return el;
    },

    createTextNode(text) { return lh.createText(String(text)); },
    createComment(text) { return lh.createComment(String(text)); },
    createCDATASection() {
      throw new DOMException(
        "Failed to execute 'createCDATASection' on 'Document': This operation is not supported for HTML documents.",
        'NotSupportedError'
      );
    },

    createProcessingInstruction(target, data) {
      return lh.createComment(String(data), String(target));
    },

    createDocumentFragment() { return lh.createElement('#fragment'); },

    createAttribute(name) {
      name = String(name);

      if (name === '' || badAttrChar.test(name)) {
        throw new DOMException(
          "Failed to execute 'createAttribute' on 'Document': The localName provided ('" + name + "') contains an invalid character.",
          'InvalidCharacterError'
        );
      }

      return new Attr(xmlDocs.has(this) ? plainAttrKey(null, name) : name.toLowerCase(), '', null);
    },

    createAttributeNS(ns, name) {
      ns = nsArg(ns);
      name = String(name);

      checkAttrName(ns, name, "createAttributeNS' on 'Document'");

      return new Attr(ns === null ? plainAttrKey(null, name) : makeAttrKey(ns, name), '', null);
    },

    createEvent(type) {
      const t = String(type).toLowerCase();

      const cls = t === 'mouseevents' || t === 'mouseevent' ? MouseEvent
        : t === 'keyboardevent' || t === 'keyevents' ? KeyboardEvent
          : t === 'uievents' || t === 'uievent' ? UIEvent
            : t === 'customevent' ? CustomEvent
              : Event;

      return new cls('');
    },

    createRange() { return new global.Range(); },
    createNodeIterator(root, whatToShow, filter) { return new NodeIterator(root, whatToShow, filter); },
    createTreeWalker(root, whatToShow, filter) { return new TreeWalker(root, whatToShow, filter); },
    importNode(node, deep) { return node.cloneNode(deep); },

    adoptNode(node) {
      const t = lh.nodeTypeOf(node);

      if (node === document || node instanceof Document) {
        throw new DOMException(
          "Failed to execute 'adoptNode' on 'Document': The node provided is of type '#document', which may not be adopted.",
          'NotSupportedError'
        );
      }

      if (node instanceof ShadowRoot) {
        throw new DOMException(
          "Failed to execute 'adoptNode' on 'Document': The node provided is a shadow root, which may not be adopted.",
          'HierarchyRequestError'
        );
      }

      const p = t ? node.parentNode : null;
      if (p) removeFrom(p, node);
      detachedRoots.delete(node);

      return node;
    },

    hasFocus() { return !lh.detached && lh.hasFocus(); },

    elementFromPoint(x, y) {
      const vp = lh.viewport();
      return lh.elementFromPoint(x + vp[2], y + vp[3], x, y);
    },

    elementsFromPoint(x, y) {
      const el = this.elementFromPoint(x, y);
      const r = [];
      let n = el;

      while (n) {
        r.push(n);
        n = n.parentElement;
      }

      return r;
    },

    caretPositionFromPoint() { return null; },
    caretRangeFromPoint() { return null; },
    getSelection() { return global.getSelection(); },
    execCommand() { return false; },
    queryCommandSupported() { return false; },
    queryCommandEnabled() { return false; },
    queryCommandState() { return false; },
    queryCommandValue() { return ''; },

    open(...args) {
      if (args.length >= 3) return global.open(args[0], args[1], args[2]);

      if (this !== document && this._root) {
        this._stream = null;
        return this;
      }

      if (this.readyState !== 'complete') return this;

      // no blur events
      lh.movingKept(() => {
        for (const part of [this.head, this.body])
          if (part) part.replaceChildren();
      });
      stream = 1;
      lh.startAgain('');

      return this;
    },

    close() {
      if (this !== document && this._root) streamClose(this);
      else stream = 0;
    },

    write(...args) {
      if (this !== document && this._root) streamWrite(this, args.join(''));
      else docWrite(args.join(''));
    },

    writeln(...args) {
      if (this !== document && this._root) streamWrite(this, args.join('') + '\n');
      else docWrite(args.join('') + '\n');
    },

    exitFullscreen() { return exitFullscreen(); },
    webkitExitFullscreen() { return exitFullscreen(); },
    webkitCancelFullScreen() {
      return exitFullscreen();
    },
    exitPointerLock() { },
    exitPictureInPicture() { return Promise.resolve(); },
    hasStorageAccess() { return Promise.resolve(true); },
    requestStorageAccess() { return Promise.resolve(); },

    getAnimations() {
      Animation._prune();
      return Animation._list.filter(a => a._relevant() && a._effect._target && lh.connected(a._effect._target));
    },

    contains(n) { return n === this || lh.connected(n); },

    compareDocumentPosition(other) {
      if (other === this) return 0;

      return other && other.ownerDocument === this && other.isConnected ? 20 : 1 | 32 | 4;
    },

    getRootNode() { return this; },
    cloneNode() { throw new DOMException('cloneNode of the document is not supported', 'NotSupportedError'); },
    appendChild() { throw new DOMException('Only one element on document allowed.', 'HierarchyRequestError'); },
    insertBefore() { throw new DOMException('Only one element on document allowed.', 'HierarchyRequestError'); },

    removeChild() {
      throw new DOMException(
        "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
        'NotFoundError'
      );
    },

    append(...n) { this.appendChild(n[0]); },
    prepend(...n) { this.appendChild(n[0]); },
  };

  let activeViewTransition = null;

  function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((a, b) => {
      resolve = a;
      reject = b;
    });

    return { promise, resolve, reject };
  }

  class ViewTransition {
    constructor(types) {
      this._update = deferred();
      this._ready = deferred();
      this._finished = deferred();
      this._skipped = false;
      this._ready.promise.catch(() => { });
      this._types = new Set(types || []);
    }

    get updateCallbackDone() { return this._update.promise; }
    get ready() { return this._ready.promise; }
    get finished() { return this._finished.promise; }
    get types() { return this._types; }

    skipTransition() {
      if (this._skipped || this._done) return;

      this._skipped = true;
      lh.viewTransition(2, 0);

      this._ready.reject(new DOMException('Transition was skipped', 'AbortError'));
      this._update.promise.then(() => this._finished.resolve(), e => this._finished.reject(e));

      if (activeViewTransition === this) activeViewTransition = null;
    }
  }

  // read from the style text: the engine has no ::view-transition rules
  function viewTransitionDuration() {
    let ms = 250;

    for (const st of document.querySelectorAll('style')) {
      const text = st.textContent;

      if (text.indexOf('::view-transition') < 0) continue;

      const re = /::view-transition-[a-z-]+(?:\([^)]*\))?[^{]*\{([^}]*)\}/g;
      let m;
      while ((m = re.exec(text))) {
        const d = /animation-duration\s*:\s*([\d.]+)(ms|s)\b/i.exec(m[1]) ||
          /animation\s*:[^;]*?\b([\d.]+)(ms|s)\b/i.exec(m[1]);

        if (d) ms = parseFloat(d[1]) * (d[2].toLowerCase() === 's' ? 1000 : 1);
      }
    }

    return Math.max(0, Math.min(ms, 60000));
  }

  docMethods.startViewTransition = function (arg) {
    const update = typeof arg === 'function' ? arg : arg && typeof arg.update === 'function' ? arg.update : null;
    const types = arg && typeof arg === 'object' && arg.types ? [...arg.types] : [];

    if (activeViewTransition) activeViewTransition.skipTransition();

    const vt = new ViewTransition(types);
    activeViewTransition = vt;

    const visible = !this.hidden;
    if (visible) lh.viewTransition(0, 0);

    queueMicrotask(() => {
      let result;
      try {
        result = update ? update() : undefined;
      } catch (e) {
        result = Promise.reject(e);
      }

      Promise.resolve(result).then(() => {
        vt._update.resolve();
        if (vt._skipped) return;

        if (!visible) {
          vt.skipTransition();
          return;
        }

        let ms = 250;
        try {
          ms = viewTransitionDuration();
        } catch (e) { }

        lh.viewTransition(1, ms);
        vt._ready.resolve();

        setTimeout(() => {
          vt._done = true;
          if (activeViewTransition === vt) activeViewTransition = null;
          vt._finished.resolve();
        }, ms);
      }, e => {
        lh.viewTransition(2, 0);
        vt._skipped = true;
        if (activeViewTransition === vt) activeViewTransition = null;

        vt._update.reject(e);
        vt._ready.reject(e);
        vt._finished.reject(e);
      });
    });

    return vt;
  };

  defProp(docProto, 'activeViewTransition', { get: () => activeViewTransition, configurable: true });
  global.ViewTransition = ViewTransition;

  mixin(docProto, docMethods);
  defineHandlers(
    docProto,
    [...eventHandlerNames, 'readystatechange', 'visibilitychange', 'fullscreenchange', 'pointerlockchange', 'selectionchange'],
    false
  );

  class HTMLDocument extends Document { }
  class XMLDocument extends Document { }

  const document = lh.namedObject
    ? Object.setPrototypeOf(lh.namedObject(), HTMLDocument.prototype)
    : Object.create(HTMLDocument.prototype);

  // document.location is [LegacyUnforgeable] in Chrome: an own attribute of each document, null without a window
  // (26-native.js makes it non-configurable)
  const docLocation = Object.getOwnPropertyDescriptor({
    get location() { return this === document && !lh.detached ? global.location : null; },
    set location(v) {
      if (this === document) global.location.href = v;
    },
  }, 'location');

  lh.ownLocation = (d) => defProp(d, 'location', { get: docLocation.get, set: docLocation.set, enumerable: true, configurable: true });
  lh.ownLocation(document);

  // polyfills call Node accessors on the document, which isn't an engine node
  for (const [name, desc] of Object.entries(Object.getOwnPropertyDescriptors(Node.prototype))) {
    if (!desc.get || name === 'constructor' || name[0] === '_') continue;

    const get = desc.get;

    const own = (self) => {
      for (let p = Object.getPrototypeOf(self); p && p !== Node.prototype; p = Object.getPrototypeOf(p)) {
        const o = Object.getOwnPropertyDescriptor(p, name);
        if (o && o.get) return o.get.call(self);
      }
      return name === 'nodeValue' ? null : undefined;
    };

    const wrapped = function () {
      try {
        return get.call(this);
      } catch (e) {
        if (this !== null && typeof this === 'object' && !lh.isNode(this) && Node.prototype.isPrototypeOf(this)) {
          return own(this);
        }

        throw e;
      }
    };

    Object.defineProperty(wrapped, 'name', { value: 'get ' + name });
    Object.defineProperty(Node.prototype, name, Object.assign(desc, { get: wrapped }));
  }

  // a page's text up to its doctype, '' without one
  function doctypeStart(text) {
    const m = /^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i.exec(text);
    return m ? m[0] : '';
  }

  // the page's own document: 1 after document.open(), 2 after the first write(), 0 after close()
  let stream = 0;

  const headTags = new Set(['base', 'link', 'meta', 'noscript', 'script', 'style', 'template', 'title']);

  // The first of the nodes that ends <head> and starts <body>, as the parser has it; -1: none.
  const headEnd = (nodes) => nodes.findIndex(n => {
    const type = lh.nodeType(n);
    return type === 1 ? !headTags.has(lh.tagName(n)) : type === 3 && /[^\t\n\f\r ]/.test(lh.getData(n));
  });

  // the parser has finished by the time scripts run
  function docWrite(html) {
    if (!html) return;

    // write() into a loaded document opens it
    const empty = () => !currentScript && document.readyState === 'complete' && document.body && !document.body.firstChild;
    if (stream === 1 || (stream === 0 && empty())) {
      stream = 2;
      lh.startAgain(doctypeStart(html));
    }

    const target = currentScript && lh.connected(currentScript) ? currentScript.parentNode : document.body;
    if (!target) return;

    const nodes = lh.parseHTML(target, html);
    const ref = currentScript && target === currentScript.parentNode ? currentScript.nextSibling : null;

    const { head, body } = document;
    const start = body && body.firstChild;
    const end = body && target === head ? headEnd(nodes) : -1;
    if (end >= 0) {
      // the rest of <head> comes after what is written
      for (let n = ref; n;) {
        const next = n.nextSibling;
        lh.insertBefore(body, n, start);
        n = next;
      }
    }

    const bodyRef = end >= 0 ? ref || start : null;

    // each node is styled as an insert: restyling the target restyled all of <body> per write
    for (const [i, n] of nodes.entries()) {
      if (end >= 0 && i >= end) lh.insertBefore(body, n, bodyRef);
      else lh.insertBefore(target, n, end >= 0 ? null : ref);

      if (lh.nodeType(n) === 1) {
        for (const s of collectScripts(n))
          runScript(s, lh.getAttr(s, 'async') !== null, true);
      }
    }
  }

  // write() into a document of createHTMLDocument() or DOMParser parses as a stream, as in Chrome: an element left
  // open by one write gets the content of the next ones, even after a script moved it into the page. Google writes its
  // AI overview in such pieces and moves what each one gave into the results; written into the page's <body> instead, it
  // stayed at the bottom of the page as an endless "thinking" placeholder. Scripts in it don't run (the document has no
  // scripting); a piece ending inside a tag or a raw text element waits for the rest.
  const streamVoid = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
    'param', 'keygen', 'frame', 'basefont', 'bgsound'
  ]);
  const streamRaw = new Set([
    'script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext'
  ]);

  // start tags that end an open <p>, as the parser does
  const streamClosesP = new Set([
    'address', 'article', 'aside', 'blockquote', 'details', 'dialog', 'div', 'dl', 'fieldset', 'figcaption', 'figure',
    'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol', 'p',
    'pre', 'section', 'table', 'ul'
  ]);

  function streamState(doc) {
    if (!doc._stream) {
      let body = doc.body;
      if (!body) {
        body = lh.createElement('body');
        lh.insertBefore(doc._root, body, null);
      }

      doc._stream = { open: [body], pending: '' };
    }

    return doc._stream;
  }

  function streamInsert(parent, html) {
    if (!html) return [];

    const nodes = lh.parseHTML(parent, html);

    for (const n of nodes) {
      markScriptsStarted(n);
      lh.insertBefore(parent, n, null);
    }

    return nodes;
  }

  function streamWrite(doc, text) {
    const st = streamState(doc);

    const html = st.pending + text;
    st.pending = '';

    // names of the elements this piece opened and left open so far
    const local = [];

    const foreign = () => local.some(n => n === 'svg' || n === 'math') || st.open.some(e => {
      const t = lh.tagName(e);
      return t === 'svg' || t === 'math';
    });

    let seg = 0;
    let i = 0;
    let cut = html.length;

    const lower = html.toLowerCase();

    scan: while (i < html.length) {
      const lt = html.indexOf('<', i);
      if (lt < 0) break;

      const next = html[lt + 1];

      if (next === undefined) {
        cut = lt;
        break;
      }

      if (html.startsWith('<!--', lt)) {
        const end = html.indexOf('-->', lt + 4);
        if (end < 0) {
          cut = lt;
          break;
        }

        i = end + 3;
        continue;
      }

      if (next === '!' || next === '?') {
        const end = html.indexOf('>', lt);
        if (end < 0) {
          cut = lt;
          break;
        }

        i = end + 1;
        continue;
      }

      const closing = next === '/';
      const nameStart = lt + (closing ? 2 : 1);
      const m = /^[a-zA-Z][^\s\/>]*/.exec(html.slice(nameStart, nameStart + 64));

      if (!m) {
        i = lt + 1;
        continue;
      }

      // the end of the tag, past quoted attribute values
      let j = nameStart + m[0].length;
      let quote = '';
      for (; j < html.length; j++) {
        const c = html[j];
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '>') break;
      }

      if (j >= html.length) {
        cut = lt;
        break;
      }

      const name = m[0].toLowerCase();
      i = j + 1;

      if (closing) {
        const at = local.lastIndexOf(name);
        if (at >= 0) {
          local.length = at;
          continue;
        }

        // ends an element an earlier piece left open: what came before goes into the open element
        let k = st.open.length - 1;
        while (k > 0 && lh.tagName(st.open[k]) !== name)
          k--;

        if (k > 0) {
          streamInsert(st.open[st.open.length - 1], html.slice(seg, lt));
          local.length = 0;
          st.open.length = k;
          seg = i;
        }

        continue;
      }

      // the start tag ends the open <p>, <li>, <td>... as the parser does, also one an earlier piece left open
      const ends = (top) =>
        (top === 'p' && streamClosesP.has(name)) ||
        (name === 'li' && top === 'li') ||
        (name === 'option' && top === 'option') ||
        ((name === 'td' || name === 'th') && (top === 'td' || top === 'th')) ||
        (name === 'tr' && (top === 'td' || top === 'th' || top === 'tr')) ||
        ((name === 'dt' || name === 'dd') && (top === 'dt' || top === 'dd'));

      while (local.length && ends(local[local.length - 1]))
        local.pop();

      if (!local.length && st.open.length > 1 && ends(lh.tagName(st.open[st.open.length - 1]))) {
        streamInsert(st.open[st.open.length - 1], html.slice(seg, lt));
        while (st.open.length > 1 && ends(lh.tagName(st.open[st.open.length - 1])))
          st.open.pop();
        seg = lt;
      }

      const selfClosing = html[j - 1] === '/' && foreign();
      if (streamVoid.has(name) || selfClosing) continue;

      if (streamRaw.has(name) && !foreign()) {
        const end = lower.indexOf('</' + name, i);
        if (end < 0) {
          cut = lt;
          break scan;
        }

        const close = html.indexOf('>', end);
        if (close < 0) {
          cut = lt;
          break scan;
        }

        i = close + 1;
        continue;
      }

      local.push(name);
    }

    st.pending = html.slice(cut);
    const parent = st.open[st.open.length - 1];
    const nodes = streamInsert(parent, html.slice(seg, cut));

    // the elements still open are the last element at each level of what was just parsed
    let level = nodes.filter(n => lh.nodeType(n) === 1);
    let el = level[level.length - 1];

    const path = [];
    for (const name of local) {
      // the parser's own elements on the way (a <tbody>) are open too
      while (el && lh.tagName(el) !== name) {
        path.push(el);
        el = el.lastElementChild;
      }

      if (!el) break;

      st.open.push(...path, el);
      path.length = 0;
      el = el.lastElementChild;
    }
  }

  function streamClose(doc) {
    const st = doc._stream;
    if (!st) return;

    if (st.pending) streamInsert(st.open[st.open.length - 1], st.pending);

    doc._stream = null;
  }

  const domImplementation = {
    createHTMLDocument(title) {
      const root = lh.createElement('html');
      const head = lh.createElement('head');
      const body = lh.createElement('body');

      lh.insertBefore(root, head, null);
      lh.insertBefore(root, body, null);

      if (title !== undefined) {
        const t = lh.createElement('title');
        lh.setText(t, String(title));
        lh.insertBefore(head, t, null);
      }

      return makeDetachedDocument(root, ['html', '', '']);
    },

    createDocument(ns, name, doctype) {
      ns = nsArg(ns);

      const type = ns === HTML_NS ? 'application/xhtml+xml' : ns === SVG_NS ? 'image/svg+xml' : 'application/xml';
      const d = makeXmlDocument(type);
      if (doctype) setDoctype(d, doctype);
      if (name) d.appendChild(d.createElementNS(ns, name));

      return d;
    },

    createDocumentType(name, pub, sys) { return new DocumentType(name, pub, sys); },
    hasFeature() { return true; },
  };

  // a document of createHTMLDocument(), createDocument() or DOMParser answers for its own root, not the page's
  const detachedDocs = new WeakSet();

  // What is kept for such a document. tree: the fragment with an XML document's nodes, null for an HTML one, which has
  // its root element in root. text: what DOMParser's text starts with, up to its doctype. stream: streamState().
  const docState = lh.privateSymbol('docState');

  function firstElement(tree) {
    let n = lh.edgeChild(tree, false);
    while (n && lh.nodeType(n) !== 1)
      n = lh.sibling(n, 1);
    return n;
  }

  // Read by the rest of this file; undefined for the page's document. An accessor for each here instead of properties
  // of each document: a script may make a document for every change of a list.
  for (const [name, key] of [
    ['_tree', 'tree'],
    ['_type', 'type'],
    ['_doctype', 'doctype'],
    ['_doctypeText', 'text'],
    ['_stream', 'stream'],
  ]) {
    defProp(docProto, name, {
      get() {
        const s = this[docState];
        return s === undefined ? undefined : s[key];
      },
      set(v) { this[docState][key] = v; },
      configurable: true,
    });
  }

  defProp(docProto, '_root', {
    get() {
      const s = this[docState];
      if (s === undefined) return undefined;
      return s.tree === null ? s.root : firstElement(s.tree);
    },
    configurable: true,
  });

  // what the selector finds in such a document, its root element included
  function madeAll(d, sel) {
    if (d._tree) return lh.queryAll(d._tree, sel, false);

    const found = lh.queryAll(d._root, sel, false);
    return lh.matches(d._root, sel) ? [d._root, ...found] : found;
  }

  // document.forms and the like: only HTML elements, which an XML document may have among others
  const madeList = (d, sel) => ownList(d, sel, () => {
    const found = madeAll(d, sel);
    return d._tree ? found.filter(e => e.namespaceURI === HTML_NS) : found;
  });

  const detachedMethods = {
    get defaultView() { return null; },
    get compatMode() { return this._doctypeText === undefined ? 'CSS1Compat' : lh.compatMode(this._doctypeText); },
    get documentElement() { return this._root; },
    get head() { return lh.sectionChild(this._root, false); },
    get body() { return lh.sectionChild(this._root, true); },

    set body(v) {
      const old = this.body;
      const root = this._root;

      if (!root) {
        throw new DOMException(
          "Failed to set the 'body' property on 'Document': No document element exists.",
          'HierarchyRequestError'
        );
      }

      if (old) old.replaceWith(v);
      else root.appendChild(v);
    },

    get title() {
      const t = lh.queryAll(this._root, 'title', true);
      return t ? lh.text(t).trim() : '';
    },

    set title(v) {
      // a <title> of an XML document is the page's title only in XHTML
      if (this._tree !== null && !this.head) return;

      let t = lh.queryAll(this._root, 'title', true);

      if (!t) {
        if (!this.head) return;
        t = this.head.appendChild(lh.createElement('title'));
      }

      t.textContent = v;
    },

    get doctype() { return this._doctype; },
    get childNodes() { return withDoctype(this, [this._root]); },
    get firstChild() { return this._doctype || this._root; },
    get lastChild() { return this._root; },
    get children() { return ownList(this, 'children', () => [this._root]); },
    get firstElementChild() { return this._root; },
    get lastElementChild() { return this._root; },

    getElementById(id) {
      id = String(id);

      return id ? lh.queryAll(this._root, '#' + cssEscape(id), true) : null;
    },

    // the root element is one of the document's elements too
    getElementsByTagName(tag) {
      tag = String(tag);

      return queryList(() => {
        const found = byTag(lh.queryAll(this._root, tagSelector(tag), false), tag);
        return tag === '*' || lh.tagName(this._root) === tag.toLowerCase() ? [this._root, ...found] : found;
      }, true);
    },

    getElementsByClassName(cls) { return elementListMethods.getElementsByClassName.call(this._root, cls); },

    querySelector(sel) {
      try {
        if (lh.matches(this._root, String(sel))) return this._root;

        return lh.queryAll(this._root, String(sel), true);
      } catch (e) {
        throw selectorError(e, 'querySelector', this);
      }
    },

    querySelectorAll(sel) {
      try {
        const r = lh.queryAll(this._root, String(sel), false);

        if (lh.matches(this._root, String(sel))) r.unshift(this._root);

        return makeNodeList(r);
      } catch (e) {
        throw selectorError(e, 'querySelectorAll', this);
      }
    },

    getElementsByTagNameNS(ns, tag) { return queryList(() => byTagNS(madeAll(this, tagSelector(tag)), ns, tag), true); },

    getElementsByName(name) {
      return makeNodeList(madeAll(this, '[name="' + String(name).replace(/["\\]/g, '\\$&') + '"]'));
    },

    get forms() { return madeList(this, 'form'); },
    get images() { return madeList(this, 'img'); },
    get links() { return madeList(this, 'a[href],area[href]'); },
    get anchors() { return madeList(this, 'a[name]'); },
    get scripts() { return madeList(this, 'script'); },
    get embeds() { return madeList(this, 'embed'); },
    get all() { return ownList(this, 'all', () => madeAll(this, '*'), lh.undetectable); },

    get styleSheets() {
      const sheets = madeAll(this, 'style,link[rel=stylesheet]').map(e => e.sheet).filter(Boolean);
      return staticList(sheets, StyleSheetList.prototype);
    },

    // nothing in it has the focus, runs or is drawn
    get activeElement() { return this.body; },
    get currentScript() { return null; },
    get scrollingElement() { return this.compatMode === 'BackCompat' ? this.body : this._root; },
    elementFromPoint() { return null; },
    elementsFromPoint() { return []; },

    get dir() { return dirWord(this._root && lh.getAttr(this._root, 'dir')); },
    set dir(v) { if (this._root) this._root.setAttribute('dir', v); },

    contains(n) { return n === this || this._root.contains(n); },
    get isConnected() { return true; },
  };

  // names: its doctype's, null without one
  function makeDetachedDocument(root, names) {
    const d = Object.create(HTMLDocument.prototype);
    const doctype = names && new DocumentType(names[0], names[1], names[2], d);

    d[docState] = { root, tree: null, type: '', doctype, text: undefined, stream: null };
    lh.ownLocation(d);
    detachedDocs.add(d);
    detachedRoots.set(root, d);
    lh.heard(root, HEARD.foreign);

    return d;
  }

  // An XML document keeps its nodes in a fragment: a comment, a doctype or an instruction may stand beside the root
  const xmlMethods = {
    get contentType() { return this._type; },
    get compatMode() { return 'CSS1Compat'; },
    get doctype() { return this._doctype; },
    get childNodes() { return withDoctype(this, lh.childNodes(this._tree)); },
    get firstChild() { return this._doctype || lh.edgeChild(this._tree, false); },
    get lastChild() { return lh.edgeChild(this._tree, true) || this._doctype; },
    get children() { return ownList(this, 'children', () => this._root ? [this._root] : []); },
    get childElementCount() { return this._root ? 1 : 0; },
    get firstElementChild() { return this._root; },
    get lastElementChild() { return this._root; },
    get head() { return xhtmlPart(this, 'head'); },
    get body() { return xhtmlPart(this, 'body'); },

    get title() {
      const t = this._root && lh.queryAll(this._tree, 'title', false).find(e => e.namespaceURI === HTML_NS);
      return t ? lh.text(t).trim().replace(/\s+/g, ' ') : '';
    },

    getElementById(id) {
      id = String(id);
      return id ? lh.queryAll(this._tree, '#' + cssEscape(id), true) : null;
    },

    getElementsByTagName(tag) {
      tag = String(tag);
      return queryList(() => byTag(lh.queryAll(this._tree, tagSelector(tag), false), tag), true);
    },

    getElementsByTagNameNS(ns, tag) {
      return queryList(() => byTagNS(lh.queryAll(this._tree, tagSelector(tag), false), ns, tag), true);
    },

    getElementsByClassName(cls) { return elementListMethods.getElementsByClassName.call(this._tree, cls); },

    querySelector(sel) {
      try {
        return lh.queryAll(this._tree, String(sel), true);
      } catch (e) {
        throw selectorError(e, 'querySelector', this);
      }
    },

    querySelectorAll(sel) {
      try {
        return makeNodeList(lh.queryAll(this._tree, String(sel), false));
      } catch (e) {
        throw selectorError(e, 'querySelectorAll', this);
      }
    },

    contains(n) { return n === this || (!!n && n.nodeType !== 9 && this._tree.contains(n)); },

    createElement(tag, options) {
      const ns = this._type === 'application/xhtml+xml' ? HTML_NS : null;
      return xmlMethods.createElementNS.call(this, ns, String(tag), options);
    },

    createElementNS(ns, tag, options) {
      const el = docMethods.createElementNS.call(document, ns, tag, options);
      detachedRoots.set(el, this); // its document until it is put into another one
      lh.heard(el, HEARD.foreign);
      return el;
    },

    createCDATASection(text) { return setKind(lh.createText(String(text)), CDATA); },

    appendChild(node) { return xmlMethods.insertBefore.call(this, node, null); },

    insertBefore(node, ref) {
      const refuse = why => {
        throw new DOMException("Failed to execute 'insertBefore' on 'Node': " + why, 'HierarchyRequestError');
      };

      if (node instanceof DocumentType) {
        if (this._doctype) refuse('Only one doctype on document allowed.');
        setDoctype(this, node);
        return node;
      }

      if (!isNode(node)) {
        throw lh.bindingError(TypeError, "Failed to execute 'insertBefore' on 'Node': ", "parameter 1 is not of type 'Node'.");
      }

      let root = this._root;
      for (const n of lh.nodeType(node) === 11 ? lh.childNodes(node) : [node]) {
        const t = lh.nodeType(n);
        if (t === 3) refuse("Nodes of type '" + n.nodeName + "' may not be inserted inside nodes of type '#document'.");
        if (t !== 1 || n === root) continue;
        if (root) refuse('Only one element on document allowed.');
        root = n;
      }

      // the doctype is not in the tree: before it is before everything there
      const beforeDoctype = !!ref && ref === this._doctype;
      return insertInto(this._tree, node, beforeDoctype ? lh.edgeChild(this._tree, false) : ref || null);
    },

    removeChild(node) {
      if (node === null || node !== this._doctype) return removeFrom(this._tree, node);

      setDoctype(this, null);
      return node;
    },

    append(...nodes) {
      for (const n of toNodes(nodes))
        xmlMethods.insertBefore.call(this, n, null);
    },

    prepend(...nodes) {
      const first = lh.edgeChild(this._tree, false);
      for (const n of toNodes(nodes))
        xmlMethods.insertBefore.call(this, n, first);
    },

    cloneNode(deep) {
      const d = makeXmlDocument(this._type);
      if (!deep) return d;

      if (this._doctype) setDoctype(d, this._doctype.cloneNode());
      for (const n of lh.childNodes(this._tree))
        lh.insertBefore(d._tree, n.cloneNode(true), null);

      return d;
    }
  };

  function xhtmlPart(d, name) {
    const root = d._root;
    if (!root || root.namespaceURI !== HTML_NS || root.localName !== 'html') return null;
    return lh.childNodes(root).find(n => lh.nodeType(n) === 1 && n.namespaceURI === HTML_NS && n.localName === name) || null;
  }

  function xmlReplaceChild(d, node, old) {
    checkReplace(d, node, old);
    const next = old.nextSibling;
    xmlMethods.removeChild.call(d, old);

    try {
      xmlMethods.insertBefore.call(d, node, next);
    } catch (e) {
      xmlMethods.insertBefore.call(d, old, next);
      throw e;
    }

    return old;
  }

  // replaceChildren() of an XML document; false for another one (20-reflect.js)
  lh.xmlReplaceChildren = (d, nodes) => {
    if (!xmlMade || !xmlDocs.has(d)) return false;

    setDoctype(d, null);
    lh.removeChildren(d._tree);
    xmlMethods.append.apply(d, nodes);
    return true;
  };

  // Document.prototype's members answer for such a document. Scripts keep them, too: vimeo.com's consent manager runs the
  // documentElement getter on a createHTMLDocument() document and sets its innerHTML, which would replace the page.
  const detachedParts = Object.getOwnPropertyDescriptors(detachedMethods);
  const xmlParts = Object.getOwnPropertyDescriptors(xmlMethods);

  for (const k of Object.keys(Object.assign({}, detachedParts, xmlParts))) {
    const base = Object.getOwnPropertyDescriptor(docProto, k);

    for (const part of ['value', 'get', 'set']) {
      const orig = base[part];
      if (typeof orig !== 'function') continue;

      const ofHtml = detachedParts[k] && detachedParts[k][part] || orig;
      const ofXml = xmlParts[k] && xmlParts[k][part] || ofHtml;
      if (ofXml === orig) continue;

      const f = {
        [orig.name](...a) {
          if (this === document || !detachedDocs.has(this)) return orig.apply(this, a);
          return (xmlMade && xmlDocs.has(this) ? ofXml : ofHtml).apply(this, a);
        }
      }[orig.name];

      Object.defineProperty(f, 'length', { value: orig.length });
      base[part] = f;
    }

    Object.defineProperty(docProto, k, base);
  }

  function makeXmlDocument(type) {
    const d = Object.create(XMLDocument.prototype);
    const tree = lh.createElement('#fragment');

    d[docState] = { root: null, tree, type, doctype: null, text: undefined, stream: null };
    lh.ownLocation(d);

    xmlMade = true;
    lh.treeWatch(WATCH.names, true);
    xmlDocs.add(d);
    detachedDocs.add(d);
    detachedRoots.set(tree, d);
    lh.heard(tree, HEARD.foreign);

    return d;
  }

  const xmlName = '[A-Za-z_:\\u00c0-\\u{effff}][-.\\w:\\u00b7-\\u{effff}]*';
  const xmlQuoted = '("[^"]*"|\'[^\']*\')';
  const xmlDeclaration = /^<\?xml\s+version\s*=\s*("1\.\d"|'1\.\d')[^?]*\?>/;
  const xmlTag = new RegExp('<(' + xmlName + ')', 'uy');
  const xmlTagEnd = /\s*(\/?)>/y;
  const xmlEndTag = new RegExp('</(' + xmlName + ')\\s*>', 'uy');
  const xmlAttribute = new RegExp('\\s+(' + xmlName + ')\\s*=\\s*' + xmlQuoted, 'uy');
  const xmlInstruction = new RegExp('<\\?(' + xmlName + ')(?:\\s+([^]*?))?\\?>', 'uy');
  const xmlDoctype = new RegExp(
    '<!DOCTYPE\\s+(' + xmlName + ')(?:\\s+(?:SYSTEM\\s+' + xmlQuoted + '|PUBLIC\\s+' + xmlQuoted + '\\s+' + xmlQuoted + '))?' +
      '\\s*(?:\\[((?:<!--[^]*?-->|"[^"]*"|\'[^\']*\'|[^\\]"\'])*)\\]\\s*)?>',
    'uy'
  );
  const xmlEntity = new RegExp('<!ENTITY\\s+(' + xmlName + ')\\s+' + xmlQuoted + '\\s*>', 'gu');
  const xmlReference = new RegExp('&(?:#(\\d+)|#x([0-9a-fA-F]+)|(' + xmlName + '));|&', 'gu');

  const unquoted = s => (s ? s.slice(1, -1) : '');

  // The start tag's attributes, [name, value] each, as nodes of the engine want them; scope: prefix -> namespace.
  function setXmlAttrs(el, ns, attrs, scope) {
    for (const [name, value] of attrs) {
      const colon = name.indexOf(':');
      const prefix = colon < 0 ? (name === 'xmlns' ? 'xmlns' : null) : name.slice(0, colon);
      const low = name.toLowerCase();

      const key = prefix !== null ? makeAttrKey(scope[prefix], name)
        : low === name || (ns === SVG_NS && svgAttrNames.get(low) === name) ? low
        : ' 4' + name;
      lh.setAttr(el, key, value);
    }
  }

  // Puts what the text says under parent. scope: the namespaces in force there. Returns null, or the error: { at, why }.
  function buildXml(text, parent, scope, doc) {
    const top = parent;
    const open = []; // { el, name, scope } each
    const entities = Object.assign(Object.create(null), { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" });
    const own = Object.create(null); // the entities the document declares
    let left = 1e7; // characters entities may give: a few lines can stand for gigabytes
    let rootSeen = doc === null;
    let at = 0;
    let why = '';

    const add = node => lh.insertBefore(parent, node, null);

    const match = re => {
      re.lastIndex = at;
      const m = re.exec(text);
      if (m) at = re.lastIndex;
      return m;
    };

    // the text with its references replaced; null when one of them is wrong
    const decode = (s, depth = 0) => {
      if (!s.includes('&')) return s;

      let wrong = false;
      const out = s.replace(xmlReference, (m, dec, hex, name) => {
        if (dec !== undefined || hex !== undefined) {
          const c = dec !== undefined ? parseInt(dec, 10) : parseInt(hex, 16);
          const good = c === 9 || c === 10 || c === 13 || (c >= 32 && c < 0xd800) || (c > 0xdfff && c < 0xfffe) || (c > 0xffff && c <= 0x10ffff);
          if (good) return String.fromCodePoint(c);
          why = "xmlParseCharRef: invalid xmlChar value " + c;
        } else if (name === undefined) why = 'xmlParseEntityRef: no name';
        else if (name in entities) return entities[name];
        else if (name in own && depth < 20 && (left -= own[name].length) > 0) {
          const inner = decode(own[name], depth + 1);
          if (inner !== null) return inner;
        } else why = "Entity '" + name + "' not defined";

        wrong = true;
        return '';
      });

      return wrong ? null : out;
    };

    const fail = reason => ({ at, why: why || reason });

    const startTag = () => {
      const from = at;
      const m = match(xmlTag);
      if (!m) return 'StartTag: invalid element name';
      if (!open.length && doc !== null && rootSeen) {
        at = from;
        return 'Extra content at the end of the document';
      }

      const name = m[1];
      const seen = new Set();
      const plain = [];
      const declared = [];
      let inner = open.length ? open[open.length - 1].scope : scope;

      for (let a; (a = match(xmlAttribute));) {
        if (a[2].includes('<')) return "Unescaped '<' not allowed in attributes values";
        if (seen.has(a[1])) return 'Attribute ' + a[1] + ' redefined';
        seen.add(a[1]);

        const value = decode(unquoted(a[2]).replace(/[\t\n]/g, ' '));
        if (value === null) return '';

        const declares = a[1] === 'xmlns' || a[1].startsWith('xmlns:');
        if (declares) {
          if (inner === scope || !declared.length) inner = Object.create(inner);
          inner[a[1].slice(6)] = value;
        }
        (declares ? declared : plain).push([a[1], value]);
      }

      const end = match(xmlTagEnd);
      if (!end) return "Couldn't find end of Start Tag " + name;

      for (const n of [name, ...plain.map(a => a[0])]) {
        const colon = n.indexOf(':');
        if (colon >= 0 && !inner[n.slice(0, colon)]) return 'Namespace prefix ' + n.slice(0, colon) + ' on ' + n.slice(colon + 1) + ' is not defined';
      }

      const colon = name.indexOf(':');
      const ns = inner[colon < 0 ? '' : name.slice(0, colon)] || null;
      const el = lh.createElement(name.slice(colon + 1).toLowerCase());
      nameElement(el, ns, name);
      setXmlAttrs(el, ns, [...declared, ...plain], inner);

      add(el);
      rootSeen = true;

      if (!end[1]) {
        open.push({ el, name, scope: inner });
        parent = el;
      }

      return null;
    };

    if (doc !== null) match(/\ufeff?/y);
    if (doc !== null) match(new RegExp(xmlDeclaration.source.slice(1), 'y'));

    while (at < text.length) {
      if (text[at] !== '<') {
        const lt = text.indexOf('<', at);
        const raw = text.slice(at, lt < 0 ? text.length : lt);

        if (!open.length && doc !== null) {
          if (/[^ \t\n]/.test(raw)) return fail(rootSeen ? 'Extra content at the end of the document' : "Start tag expected, '<' not found");
        } else {
          const data = raw.includes(']]>') ? null : decode(raw);
          if (data === null) return fail("Sequence ']]>' not allowed in content");

          add(lh.createText(data));
        }

        at += raw.length;
        continue;
      }

      if (text.startsWith('<!--', at)) {
        const end = text.indexOf('--', at + 4);
        if (end < 0 || text[end + 2] !== '>') return fail('Double hyphen within comment');

        add(lh.createComment(text.slice(at + 4, end)));
        at = end + 3;
      } else if (text.startsWith('<![CDATA[', at)) {
        const end = text.indexOf(']]>', at);
        if (end < 0 || (!open.length && doc !== null)) return fail('CData section not finished');

        add(setKind(lh.createText(text.slice(at + 9, end)), CDATA));
        at = end + 3;
      } else if (text.startsWith('<?', at)) {
        const m = match(xmlInstruction);
        if (!m) return fail('ParsePI: PI never end ...');
        if (m[1].toLowerCase() === 'xml') return fail('XML declaration allowed only at the start of the document');

        add(lh.createComment(m[2] || '', m[1]));
      } else if (text.startsWith('<!', at)) {
        const m = doc !== null && !rootSeen && !doc._doctype ? match(xmlDoctype) : null;
        if (!m) return fail('StartTag: invalid element name');

        setDoctype(doc, new DocumentType(m[1], unquoted(m[3]), unquoted(m[2] || m[4])));
        for (const e of (m[5] || '').matchAll(xmlEntity))
          if (!(e[1] in own)) own[e[1]] = unquoted(e[2]);
      } else if (text[at + 1] === '/') {
        const last = open[open.length - 1];
        const m = match(xmlEndTag);
        if (!last || !m || m[1] !== last.name) {
          return fail('Opening and ending tag mismatch: ' + (last ? last.name : '') + ' and ' + (m ? m[1] : ''));
        }

        open.pop();
        parent = open.length ? open[open.length - 1].el : top;
      } else {
        const wrong = startTag();
        if (wrong !== null) return fail(wrong);
      }
    }

    if (open.length) return fail('Premature end of data in tag ' + open[open.length - 1].name);
    return rootSeen ? null : fail(text === '' ? 'Document is empty' : "Start tag expected, '<' not found");
  }

  const xmlScope = own => Object.assign(Object.create(null), { '': '', xml: XML_NS, xmlns: XMLNS_NS }, own);

  // what stands in the document in the place of the rest, as in Chrome: scripts look for <parsererror>
  function xmlErrorElement(text, { at, why }) {
    const before = text.slice(0, at).split('\n');
    const el = lh.createElement('parsererror');
    nameElement(el, HTML_NS, 'parsererror');
    lh.setAttr(el, ' 3xmlns', HTML_NS);
    lh.setAttr(el, 'style', 'display: block; white-space: pre; border: 2px solid #c77; padding: 0 1em 0 1em; margin: 1em; ' +
      'background-color: #fdd; color: black');

    const part = (tag, data) => {
      const e = lh.createElement(tag);
      lh.insertBefore(e, lh.createText(data), null);
      lh.insertBefore(el, e, null);
      return e;
    };

    part('h3', 'This page contains the following errors:');
    lh.setAttr(
      part('div', 'error on line ' + before.length + ' at column ' + (before[before.length - 1].length + 1) + ': ' + why + '\n'),
      'style',
      'font-family:monospace;font-size:12px'
    );
    part('h3', 'Below is a rendering of the page up to the first error.');

    return el;
  }

  function parseXml(text, doc) {
    text = text.replace(/\r\n?/g, '\n');
    const error = buildXml(text, doc._tree, xmlScope(), doc);
    if (error === null) return;

    let root = doc._root;
    if (!root) {
      const html = lh.createElement('html');
      root = lh.createElement('body');
      lh.insertBefore(html, root, null);
      lh.insertBefore(doc._tree, html, null);
    }

    lh.insertBefore(root, xmlErrorElement(text, error), lh.edgeChild(root, false));
  }

  // the nodes of innerHTML's text for an element of an XML document
  function xmlFragment(el, text) {
    const scope = xmlScope();
    const names = new Set();
    for (let e = el; e; e = e.parentElement)
      for (const a of lh.attrs(e).filter((_, i) => i % 2 === 0))
        if (a.startsWith(' 3xmlns:')) names.add(a.slice(8));
    for (const n of names)
      scope[n] = lookupNamespace(el, n) || '';
    scope[''] = defaultNamespace(el);

    const tree = lh.createElement('#fragment');
    if (buildXml(text.replace(/\r\n?/g, '\n'), tree, scope, null) !== null) {
      throw new DOMException(
        "Failed to set the 'innerHTML' property on 'Element': The provided markup is invalid XML, and therefore cannot be inserted into an XML document.",
        'SyntaxError'
      );
    }

    return lh.childNodes(tree);
  }

  // The parser takes fragments, so a whole document is cut at its html, head and body tags. They are looked for in a copy
  // without comments and raw text, where the same words mean nothing.
  const documentTag = name => new RegExp('<' + name + '(?=[\\s/>])((?:"[^"]*"|\'[^\']*\'|[^>"\'])*)>', 'i');
  const htmlTag = documentTag('html');
  const headTag = documentTag('head');
  const bodyTag = documentTag('body');
  const headOnlyTags = new Set(['title', 'meta', 'link', 'script', 'style', 'base', 'template', 'noscript']);

  // a comment, a doctype or a tag of the document itself: without them all of the text is the body's
  const documentMarkup = /<(?:!|\/?(?:html|head|body)(?=[\s/>]))/i;

  // white space before the body is nobody's
  const leadingSpace = /^[\t\n\f\r ]+/;

  // no tag says where the head ends: it takes what belongs there
  function fillHead(head, body) {
    for (let n = lh.edgeChild(body, false); n !== null;) {
      const next = lh.sibling(n, 1);
      const t = lh.nodeType(n);

      if (t === 1 ? !headOnlyTags.has(lh.tagName(n)) : t === 3 && lh.data(n).trim() !== '') break;

      if (t === 1) lh.insertBefore(head, n, null);
      n = next;
    }
  }

  function splitDocument(text, root, head, body) {
    const blank = m => ' '.repeat(m.length);
    const bare = text.replace(/<!--[\s\S]*?-->|<(script|style|title|textarea|template)\b[\s\S]*?<\/\1\s*>|<!doctype[^>]*>/gi, blank);

    const attrs = (el, m) => {
      if (!m || !m[1].trim()) return;

      const list = lh.attrs(lh.parseHTML(null, '<div' + text.substr(m.index + m[0].length - 1 - m[1].length, m[1].length) + '></div>')[0]);
      for (let i = 0; i < list.length; i += 2)
        lh.setAttr(el, list[i], list[i + 1]);
    };

    const add = (el, from, to) => {
      let html = text.slice(from, to);

      // the end tags of the document itself
      const own = bare.slice(from, to);
      const cuts = [...own.matchAll(/<\/(?:html|head|body)\s*>/gi)];
      for (const c of cuts.reverse())
        html = html.slice(0, c.index) + html.slice(c.index + c[0].length);

      for (const n of lh.parseHTML(el, html))
        lh.insertBefore(el, n, null);
    };

    const h = htmlTag.exec(bare);
    const d = headTag.exec(bare);
    const b = bodyTag.exec(bare);
    const end = /<\/head\s*>/i.exec(bare);

    attrs(root, h);
    attrs(head, d);
    attrs(body, b);

    const doctype = /^\s*<!doctype[^>]*>/i.exec(text);

    let at = h ? h.index + h[0].length : doctype ? doctype[0].length : 0;
    if (d) at = d.index + d[0].length;

    const headEnd = d && end && end.index >= at ? end.index : b ? b.index : at;
    if (headEnd > at) {
      add(head, at, headEnd);
      at = headEnd;
    }

    if (b) at = b.index + b[0].length;
    else if (!d) at += text.length - at - text.slice(at).replace(leadingSpace, '').length;
    add(body, at, text.length);

    if (!b && !(d && end)) fillHead(head, body);
  }

  class DOMParser {
    parseFromString(text, type) {
      if (!/^(text\/html|text\/xml|application\/xml|application\/xhtml\+xml|image\/svg\+xml)$/.test(type)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'parseFromString' on 'DOMParser': ",
          "The provided value '" + type + "' is not a valid enum value of type SupportedType."
        );
      }

      text = String(text);

      if (type && /xml/.test(type)) {
        const d = makeXmlDocument(type);
        parseXml(text, d);
        return d;
      }

      const root = lh.createElement('html');
      const head = lh.createElement('head');
      const body = lh.createElement('body');

      lh.insertBefore(root, head, null);
      lh.insertBefore(root, body, null);

      let start = '';
      // the usual way to parse a fragment: nothing but a body, so nothing to cut
      const inner = text.startsWith('<body>') && text.endsWith('</body>') && text.length >= 13 ? text.slice(6, -7) : null;

      if (inner !== null && !documentMarkup.test(inner)) lh.setInnerHTML(body, inner);
      else if (documentMarkup.test(text)) {
        splitDocument(text, root, head, body);
        start = doctypeStart(text);
      } else {
        lh.setInnerHTML(body, text.replace(leadingSpace, ''));
        fillHead(head, body);
      }

      const names = /<!doctype html>$/i.test(start) ? ['html', '', ''] : start ? lh.doctype(start) : null;
      const d = makeDetachedDocument(root, names);
      d._doctypeText = start;

      return d;
    }
  }

  function doctypeText(d) {
    let s = '<!DOCTYPE ' + d.name;

    if (d.publicId) s += ' PUBLIC "' + d.publicId + '"';
    else if (d.systemId) s += ' SYSTEM';
    if (d.systemId) s += ' "' + d.systemId + '"';

    return s + '>';
  }

  const xmlEscapeText = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const xmlEscapeAttr = s => String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\t/g, '&#9;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;');

  // The attributes' part of a start tag. scope: the declarations in force, [prefix, namespace] each, the innermost last;
  // the ones made here are added to it.
  function serializeXmlAttrs(attrs, ns, declare, scope, out) {
    const bound = prefix => {
      for (let i = scope.length - 1; i >= 0; i--)
        if (scope[i][0] === prefix) return scope[i][1];
    };

    for (let i = 0; i < attrs.length; i += 2)
      if (attrs[i].startsWith(' 3xmlns:')) scope.push([attrs[i].slice(8), attrs[i + 1]]);

    for (let i = 0; i < attrs.length; i += 2) {
      const key = attrs[i];
      const value = attrs[i + 1];
      const p = attrParts(null, key);
      let name = isAttrKey(key) ? p.name : ns === SVG_NS && svgAttrNames.get(key) || key;

      // another default namespace than the element's own is not written
      if (key === ' 3xmlns' && declare !== null && value !== declare) continue;

      if (p.ns === XML_NS) name = 'xml:' + p.local;
      else if (p.ns !== null && p.ns !== XMLNS_NS) {
        let prefix = p.prefix !== null && bound(p.prefix) === p.ns ? p.prefix : null;
        for (let k = scope.length - 1; k >= 0 && prefix === null; k--)
          if (scope[k][1] === p.ns && bound(scope[k][0]) === p.ns) prefix = scope[k][0];

        if (prefix === null) {
          prefix = p.prefix;
          if (prefix === null || bound(prefix) !== undefined) prefix = 'ns' + ++scope.made.count;
          scope.push([prefix, p.ns]);
          out.push(' xmlns:' + prefix + '="' + xmlEscapeAttr(p.ns) + '"');
        }

        name = prefix + ':' + p.local;
      }

      out.push(' ' + name + '="' + xmlEscapeAttr(value) + '"');
    }
  }

  // the default namespace in force in an element, '' for none
  function defaultNamespace(el) {
    for (let e = el; e; e = e.parentElement) {
      if (e.prefix === null) return e.namespaceURI || '';

      const own = lh.attrNS(e, null, ' 3xmlns');
      if (own !== null) return own;
    }

    return '';
  }

  // The XML form of a node, as Chrome's XMLSerializer gives it. outer: the default namespace in force around it, null at
  // the top; scope: the prefixes in force, [prefix, namespace] each, the innermost last.
  function serializeXml(node, out, outer, scope) {
    const t = node.nodeType;
    if (t === 10) {
      out.push(doctypeText(node));
      return;
    }

    if (t === 3) {
      out.push(xmlEscapeText(node.data));
      return;
    }

    if (t === 4) {
      out.push('<![CDATA[' + node.data + ']]>');
      return;
    }

    if (t === 8) {
      out.push('<!--' + node.data + '-->');
      return;
    }

    if (t === 7) {
      out.push('<?' + node.target + (node.data ? ' ' + node.data : '') + '?>');
      return;
    }

    if (t === 9 || t === 11) {
      for (const c of childrenNow(node))
        serializeXml(c, out, outer, scope);
      return;
    }

    if (t !== 1) return;

    const attrs = lh.attrs(node);
    const local = node.localName;
    const prefix = node.prefix;
    const tag = prefix === null ? local : prefix + ':' + local;
    const ns = node.namespaceURI || '';

    out.push('<' + tag);

    // what the element's own attributes declare
    let inner = null;
    const bound = new Map(scope);
    for (let i = 0; i < attrs.length; i += 2) {
      if (attrs[i] === ' 3xmlns' || attrs[i] === 'xmlns') inner = attrs[i + 1];
      else if (attrs[i].startsWith(' 3xmlns:')) bound.set(attrs[i].slice(8), attrs[i + 1]);
    }

    scope = Object.assign(scope.slice(), { made: scope.made });

    if (prefix !== null) {
      if (prefix !== 'xml' && bound.get(prefix) !== ns) {
        out.push(' xmlns:' + prefix + '="' + xmlEscapeAttr(ns) + '"');
        scope.push([prefix, ns]);
      }
      if (inner === null) inner = outer || '';
    } else if (inner !== ns) {
      if (ns !== (outer || '')) out.push(' xmlns="' + xmlEscapeAttr(ns) + '"');
      inner = ns;
    }

    if (attrs.length) serializeXmlAttrs(attrs, node.namespaceURI, prefix === null ? ns : null, scope, out);

    const raw = ns === HTML_NS && (local === 'script' || local === 'style');
    const kids = raw ? [] : node.childNodes;
    const text = raw ? lh.data(node) : '';

    if (!kids.length && !text) {
      out.push(ns === HTML_NS ? (voidTags.has(local) ? ' />' : '></' + tag + '>') : '/>');
      return;
    }

    out.push('>');
    if (text) out.push(xmlEscapeText(text));

    for (const c of kids)
      serializeXml(c, out, inner, scope);

    out.push('</' + tag + '>');
  }

  function xmlText(node, outer) {
    const out = [];
    serializeXml(node, out, outer, Object.assign([], { made: { count: 0 } }));
    return out.join('');
  }

  class XMLSerializer {
    serializeToString(node) {
      if (!node || typeof node.nodeType !== 'number') {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'serializeToString' on 'XMLSerializer': ",
          "parameter 1 is not of type 'Node'."
        );
      }

      return xmlText(node, null);
    }
  }

  class Range {
    constructor() {
      this.startContainer = document;
      this.startOffset = 0;
      this.endContainer = document;
      this.endOffset = 0;
      this.collapsed = true;
      this.commonAncestorContainer = document;
    }

    setStart(n, o) {
      this.startContainer = n;
      this.startOffset = o;
      this.collapsed = false;
    }

    setEnd(n, o) {
      this.endContainer = n;
      this.endOffset = o;
    }

    setStartBefore(n) {
      this.setStart(n.parentNode, 0);
    }

    setStartAfter(n) {
      this.setStart(n.parentNode, 0);
    }

    setEndBefore(n) {
      this.setEnd(n.parentNode, 0);
    }

    setEndAfter(n) {
      this.setEnd(n.parentNode, 0);
    }

    selectNode(n) {
      this.startContainer = this.endContainer = n.parentNode || n;
      this.commonAncestorContainer = this.startContainer;
      this._node = n;
      this.collapsed = false;
    }

    selectNodeContents(n) {
      this.startContainer = this.endContainer = n;
      this.commonAncestorContainer = n;
      this._node = n;
    }

    collapse() {
      this.collapsed = true;
    }

    cloneRange() {
      return Object.assign(new Range(), this);
    }

    detach() { }
    deleteContents() { }

    extractContents() {
      return document.createDocumentFragment();
    }

    cloneContents() {
      return document.createDocumentFragment();
    }

    insertNode(n) {
      this.startContainer.insertBefore(n, this.startContainer.firstChild);
    }

    surroundContents() { }

    createContextualFragment(html) {
      const f = document.createDocumentFragment();
      const ctx = this.startContainer.nodeType === 1 ? this.startContainer : document.body;

      for (const n of lh.parseHTML(ctx, String(html)))
        f.appendChild(n);

      return f;
    }

    getBoundingClientRect() {
      const n = this._node || this.startContainer;
      return n && n.getBoundingClientRect ? n.getBoundingClientRect() : new DOMRect();
    }

    getClientRects() {
      return [this.getBoundingClientRect()];
    }

    toString() {
      const n = this._node || this.startContainer;
      return n && n.textContent || '';
    }

    compareBoundaryPoints() {
      return 0;
    }

    isPointInRange() {
      return false;
    }

    comparePoint() {
      return 0;
    }

    intersectsNode() {
      return false;
    }
  }

  // a callback interface: a function without a prototype that can't be called or constructed, holding the constants
  const NodeFilter = { NodeFilter() { throw new TypeError('Illegal constructor'); } }.NodeFilter;
  for (const [k, v] of Object.entries({
    FILTER_ACCEPT: 1,
    FILTER_REJECT: 2,
    FILTER_SKIP: 3,
    SHOW_ALL: 0xFFFFFFFF,
    SHOW_ELEMENT: 1,
    SHOW_ATTRIBUTE: 2,
    SHOW_TEXT: 4,
    SHOW_CDATA_SECTION: 8,
    SHOW_ENTITY_REFERENCE: 16,
    SHOW_ENTITY: 32,
    SHOW_PROCESSING_INSTRUCTION: 64,
    SHOW_COMMENT: 128,
    SHOW_DOCUMENT: 256,
    SHOW_DOCUMENT_TYPE: 512,
    SHOW_DOCUMENT_FRAGMENT: 1024,
    SHOW_NOTATION: 2048
  })) {
    Object.defineProperty(NodeFilter, k, { value: v, writable: false, enumerable: true, configurable: false });
  }

  function walkerAccept(w, node) {
    const t = node.nodeType;
    const show = (w.whatToShow >>> 0) & (1 << (t - 1));

    if (!show) return 3;
    if (!w.filter) return 1;

    if (w._active) throw new DOMException('Filter function can\'t be recursive', 'InvalidStateError');

    w._active = true;

    try {
      return Number(typeof w.filter === 'function' ? w.filter(node) : w.filter.acceptNode(node)) & 0xffff;
    } finally {
      w._active = false;
    }
  }

  function lastInside(n) {
    for (let c = n.lastChild; c; c = n.lastChild)
      n = c;

    return n;
  }

  // the next node of the tree under root; past: not the ones inside n
  function followingNode(n, root, past) {
    if (!past) {
      const c = n.firstChild;
      if (c) return c;
    }

    for (; n && n !== root; n = n.parentNode) {
      const s = n.nextSibling;
      if (s) return s;
    }

    return null;
  }

  // Iterators stay in place when nodes go: the removals tell them, but only while there are any (lh.rangeHooks).
  const nodeIterators = new Set();
  let plainHooks = null;

  function iteratorsLose(node, inside) {
    for (const ref of nodeIterators) {
      const it = ref.deref();
      if (it === undefined) {
        nodeIterators.delete(ref);
        continue;
      }

      const at = it.referenceNode;
      const root = it.root;
      if ((inside && at === node) || !node.contains(at) || (inside ? node !== root && node.contains(root) : node.contains(root))) {
        continue;
      }

      let to = null;

      if (it.pointerBeforeReferenceNode) {
        to = followingNode(node, root, true);
        if (to === null) lh.ro(it, 'pointerBeforeReferenceNode').pointerBeforeReferenceNode = false;
      }

      if (to === null) {
        to = inside
          ? node
          : node.previousSibling ? lastInside(node.previousSibling) : node.parentNode;
      }

      lh.ro(it, 'referenceNode').referenceNode = to;
    }

    if (!nodeIterators.size) {
      lh.rangeHooks = plainHooks;
      plainHooks = null;
      lh.treeWatch(WATCH.iterators, false);
    }
  }

  function followIterator(it) {
    nodeIterators.add(new NodeRef(it));

    if (plainHooks !== null) return;

    lh.treeWatch(WATCH.iterators, true);
    const hooks = plainHooks = lh.rangeHooks;

    lh.rangeHooks = Object.assign({}, hooks, {
      removing(node) {
        hooks.removing(node);
        iteratorsLose(node, false);
      },
      replaced(parent) {
        hooks.replaced(parent);
        iteratorsLose(parent, true);
      },
    });
  }

  class NodeIterator {
    constructor(root, whatToShow, filter) {
      lh.ro(this, 'root').root = root;
      lh.ro(this, 'whatToShow').whatToShow = whatToShow === undefined ? 0xFFFFFFFF : whatToShow;
      lh.ro(this, 'filter').filter = filter || null;
      lh.ro(this, 'referenceNode').referenceNode = root;
      lh.ro(this, 'pointerBeforeReferenceNode').pointerBeforeReferenceNode = true;

      followIterator(this);
    }

    nextNode() {
      return this._step(true);
    }

    previousNode() {
      return this._step(false);
    }

    _step(forward) {
      let n = this.referenceNode;
      let before = this.pointerBeforeReferenceNode;

      do {
        if (before === forward) before = !forward;
        else if (forward) n = followingNode(n, this.root, false);
        else {
          n = n === this.root
            ? null
            : n.previousSibling ? lastInside(n.previousSibling) : n.parentNode;
        }

        if (!n) return null;
      } while (walkerAccept(this, n) !== 1);

      lh.ro(this, 'referenceNode').referenceNode = n;
      lh.ro(this, 'pointerBeforeReferenceNode').pointerBeforeReferenceNode = before;

      return n;
    }

    detach() { }
  }

  class TreeWalker {
    constructor(root, whatToShow, filter) {
      lh.ro(this, 'root').root = root;
      lh.ro(this, 'whatToShow').whatToShow = whatToShow === undefined ? 0xFFFFFFFF : whatToShow;
      lh.ro(this, 'filter').filter = filter || null;

      this.currentNode = root;
    }

    firstChild() {
      return this._child('firstChild', 'nextSibling');
    }

    lastChild() {
      return this._child('lastChild', 'previousSibling');
    }

    // the children of a skipped node stand in its place
    _child(child, sibling) {
      let n = this.currentNode[child];

      while (n) {
        const r = walkerAccept(this, n);

        if (r === 1) {
          this.currentNode = n;
          return n;
        }

        const c = r === 3 ? n[child] : null;

        if (c) {
          n = c;
          continue;
        }

        for (; ;) {
          const s = n[sibling];
          if (s) {
            n = s;
            break;
          }

          n = n.parentNode;

          if (!n || n === this.root || n === this.currentNode) return null;
        }
      }

      return null;
    }

    _sibling(sibling, child) {
      let n = this.currentNode;
      if (n === this.root) return null;

      for (; ;) {
        let s = n[sibling];

        while (s) {
          n = s;
          const r = walkerAccept(this, n);

          if (r === 1) {
            this.currentNode = n;
            return n;
          }

          s = r === 2 ? null : n[child];
          if (!s) s = n[sibling];
        }

        n = n.parentNode;

        if (!n || n === this.root || walkerAccept(this, n) === 1) return null;
      }
    }

    parentNode() {
      let n = this.currentNode;
      while (n && n !== this.root) {
        n = n.parentNode;

        if (n && walkerAccept(this, n) === 1) {
          this.currentNode = n;
          return n;
        }
      }

      return null;
    }

    nextSibling() {
      return this._sibling('nextSibling', 'firstChild');
    }

    previousSibling() {
      return this._sibling('previousSibling', 'lastChild');
    }

    nextNode() {
      let n = this.currentNode;
      let result = 1;

      for (; ;) {
        let next = null;

        if (result !== 2) next = n.firstChild;

        while (!next) {
          if (n === this.root) return null;

          next = n.nextSibling;
          if (!next) {
            n = n.parentNode;
            if (!n) return null;
          }
        }

        n = next;
        result = walkerAccept(this, n);

        if (result === 1) {
          this.currentNode = n;
          return n;
        }
      }
    }

    previousNode() {
      let n = this.currentNode;

      while (n !== this.root) {
        let prev = n.previousSibling;

        if (prev) {
          n = prev;
          let r = walkerAccept(this, n);

          while (r !== 2 && n.lastChild) {
            n = n.lastChild;
            r = walkerAccept(this, n);
          }

          if (r === 1) {
            this.currentNode = n;
            return n;
          }

          continue;
        }

        n = n.parentNode;
        if (!n) return null;

        if (walkerAccept(this, n) === 1) {
          this.currentNode = n;
          return n;
        }
      }

      return null;
    }
  }

  class MutationObserver {
    constructor(cb) {
      lh.callbackArg('MutationObserver', arguments);

      this._cb = cb;
      this._targets = [];
      this._records = [];
      this._scheduled = false;
      this._seq = ++mutationObserverSeq;
      this._watching = false;
      this._sweepAt = 32;
    }

    observe(target, options) {
      if (!target || typeof target.nodeType !== 'number') {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'observe' on 'MutationObserver': ",
          "parameter 1 is not of type 'Node'."
        );
      }

      const o = options || {};
      const attributes = o.attributes !== undefined
        ? !!o.attributes
        : (o.attributeOldValue !== undefined || o.attributeFilter !== undefined);
      const characterData = o.characterData !== undefined ? !!o.characterData : o.characterDataOldValue !== undefined;

      const fail = m => {
        throw lh.bindingError(TypeError, "Failed to execute 'observe' on 'MutationObserver': ", "The options object " + m);
      };

      if (!o.childList && !attributes && !characterData) {
        fail("must set at least one of 'attributes', 'characterData', or 'childList' to true.");
      }
      if (o.attributeOldValue && !attributes) {
        fail("may only set 'attributeOldValue' to true when 'attributes' is true or not present.");
      }
      if (o.attributeFilter && !attributes) {
        fail("may only set 'attributeFilter' when 'attributes' is true or not present.");
      }
      if (o.characterDataOldValue && !characterData) {
        fail("may only set 'characterDataOldValue' to true when 'characterData' is true or not present.");
      }

      const opts = {
        childList: !!o.childList,
        attributes,
        characterData,
        subtree: !!o.subtree,
        attributeOldValue: !!o.attributeOldValue,
        characterDataOldValue: !!o.characterDataOldValue,
        attributeFilter: o.attributeFilter ? Array.from(o.attributeFilter, a => String(a).toLowerCase()) : null
      };

      const known = target[mutationRegs];
      const old = known && known.find(e => e.o === this);
      let r = old && old.r;

      if (r) r.options = opts;
      else {
        r = { target: new NodeRef(target), options: opts, subtree: false };

        if (this._targets.length >= this._sweepAt) {
          // the registrations of nodes that are gone
          for (const x of this._targets)
            if (x.target.deref() === undefined) setSubtree(this, x, undefined, false);
          this._targets = this._targets.filter(x => x.target.deref() !== undefined);
          this._sweepAt = Math.max(32, this._targets.length * 2);
        }

        this._targets.push(r);
        addReg(target, mutationRegs, { o: this, r });
      }

      setSubtree(this, r, target, opts.subtree);

      if (!this._watching) {
        this._watching = true;
        mutationObservers++;
        lh.treeWatch(WATCH.observers, true);
      }
    }

    disconnect() {
      if (this._watching) {
        this._watching = false;
        mutationObservers--;
        lh.treeWatch(WATCH.observers, mutationObservers !== 0);
      }

      for (const r of this._targets)
        unregisterMutation(this, r);

      this._targets = [];
      this._records = [];
    }

    takeRecords() {
      const r = this._records;

      this._records = [];

      return r;
    }

    _push(record) {
      this._records.push(record);

      if (!this._scheduled) {
        this._scheduled = true;

        queueMicrotask(() => {
          this._scheduled = false;

          const r = this._records;
          this._records = [];

          if (r.length) {
            try {
              this._cb(r, this);
            } catch (e) {
              reportError(e);
            }
          }
        });
      }
    }
  }

  const intersectionObservers = new Set();

  // lh.ioGeometry's answer
  const ioBuffer = new Float64Array(10);

  const resizeObservers = new Set();
  let observersQueued = false;

  function queueObserverChecks() {
    if (observersQueued || (!intersectionObservers.size && !resizeObservers.size)) return;
    observersQueued = true;

    // callbacks run after the frame is drawn, so reveal transitions show
    requestAnimationFrame(() => {
      observersQueued = false;
      scheduleObserverCheck();
    });
  }

  // resize observers must not get two checks in one frame
  let checkScheduled = false;

  function scheduleObserverCheck() {
    if (checkScheduled) return;
    checkScheduled = true;

    setTimeout(() => {
      checkScheduled = false;
      checkObservers();
    }, 0);
  }

  function observersGone() {
    if (!intersectionObservers.size && !resizeObservers.size) lh.observing(false);
  }

  function checkObservers() {
    let depth = 0;
    let skipped = false;

    for (; ;) {
      let active = false;
      skipped = false;

      for (const o of [...resizeObservers]) {
        o._gather(depth);
        if (o._active.length) active = true;
        if (o._skipped) skipped = true;
      }

      if (!active) break;

      let shallowest = Infinity;
      for (const o of [...resizeObservers])
        if (o._active && o._active.length) shallowest = Math.min(shallowest, o._broadcast());

      depth = shallowest;
    }

    if (skipped) {
      const ev = trust(new ErrorEvent('error', {
        message: 'ResizeObserver loop completed with undelivered notifications.',
        cancelable: true
      }));

      dispatchEvent(global, ev);

      if (!ev.defaultPrevented) lh.log(lh.LOG.warn, 'ResizeObserver loop completed with undelivered notifications.');

      queueObserverChecks();
    }

    for (const o of [...intersectionObservers])
      o._check();

    // the targets are held weakly: an observer whose elements were collected has nothing to watch
    for (const observers of [resizeObservers, intersectionObservers])
      for (const o of observers)
        if (!o._targets.list.length) observers.delete(o);

    observersGone();
  }

  function treeDepth(node) {
    let d = 0;
    for (let n = node; n; n = n.parentNode || n.host || null)
      d++;

    return d;
  }

  // held weakly
  class ObservedTargets {
    constructor() {
      this.list = [];
      this.index = new WeakMap();
    }

    get size() { return this.list.length; }

    has(t) {
      return this.index.has(t);
    }

    add(t) {
      const e = { ref: new WeakRef(t), state: null };

      this.index.set(t, e);
      this.list.push(e);
    }

    delete(t) {
      const e = this.index.get(t);
      if (!e) return;

      this.index.delete(t);
      this.list.splice(this.list.indexOf(e), 1);
    }

    clear() {
      this.list = [];
      this.index = new WeakMap();
    }
  }

  function rootMarginPx(text, vp) {
    const v = String(text || '0px').trim().split(/\s+/).map(p => ({ n: parseFloat(p) || 0, pct: p.endsWith('%') }));

    if (v.length === 1) v.push(v[0], v[0], v[0]);
    else if (v.length === 2) v.push(v[0], v[1]);
    else if (v.length === 3) v.push(v[1]);

    const px = (x, horizontal) => x.pct ? x.n * (horizontal ? vp[0] : vp[1]) / 100 : x.n;

    return [px(v[0], false), px(v[1], true), px(v[2], false), px(v[3], true)];
  }

  // polyfills replace the observer unless intersectionRatio is a prototype getter
  class IntersectionObserverEntry {
    #i;

    constructor(init) {
      this.#i = init || {};
    }

    get time() { return this.#i.time || 0; }
    get rootBounds() { return this.#i.rootBounds || null; }
    get boundingClientRect() { return this.#i.boundingClientRect; }
    get intersectionRect() { return this.#i.intersectionRect; }
    get isIntersecting() { return !!this.#i.isIntersecting; }
    // (trackVisibility observers only: the target is drawn unoccluded; ours takes an intersecting one in a shown page)
    get isVisible() { return !!this.#i.isVisible; }
    get intersectionRatio() { return this.#i.intersectionRatio || 0; }
    get target() { return this.#i.target; }

    toJSON() {
      const i = this.#i;
      return {
        time: this.time,
        rootBounds: i.rootBounds,
        boundingClientRect: i.boundingClientRect,
        intersectionRect: i.intersectionRect,
        isIntersecting: this.isIntersecting,
        isVisible: this.isVisible,
        intersectionRatio: this.intersectionRatio,
        target: i.target
      };
    }
  }

  class ResizeObserverSize {
    #s;

    constructor(inline, block) {
      this.#s = [inline, block];
    }

    get inlineSize() { return this.#s[0]; }
    get blockSize() { return this.#s[1]; }
  }

  // b: lh.boxSizes; vertical: the inline size is the height
  class ResizeObserverEntry {
    #e;

    constructor(target, b, vertical) {
      const dpr = lh.viewport(false)[4] || 1;
      const size = (w, h) => vertical ? new ResizeObserverSize(h, w) : new ResizeObserverSize(w, h);

      this.#e = {
        target,
        contentRect: new DOMRect(b[2], b[3], b[0], b[1]),
        border: Object.freeze([size(b[4], b[5])]),
        content: Object.freeze([size(b[0], b[1])]),
        device: Object.freeze([size(Math.round(b[0] * dpr), Math.round(b[1] * dpr))]),
      };
    }

    get target() { return this.#e.target; }
    get contentRect() { return this.#e.contentRect; }
    get borderBoxSize() { return this.#e.border; }
    get contentBoxSize() { return this.#e.content; }
    get devicePixelContentBoxSize() { return this.#e.device; }
  }

  for (const c of [IntersectionObserverEntry, ResizeObserverSize, ResizeObserverEntry]) {
    for (const k of Object.getOwnPropertyNames(c.prototype))
      if (k !== 'constructor') Object.defineProperty(c.prototype, k, { enumerable: true });
  }

  class IntersectionObserver {
    constructor(cb, options) {
      lh.callbackArg('IntersectionObserver', arguments);

      this._cb = cb;

      // the init dictionary's members once each, in WebIDL order, as Chrome reads them
      const o = options === undefined || options === null ? {} : options;
      const delay = o.delay;
      const root = o.root;
      const rootMargin = o.rootMargin;
      const scrollMargin = o.scrollMargin;
      const th = o.threshold;
      const track = o.trackVisibility;

      this._delay = delay === undefined ? 0 : Math.max(0, +delay || 0);
      this._track = !!track;
      this._scrollMargin = scrollMargin === undefined ? '0px 0px 0px 0px' : String(scrollMargin);

      if (this._track && this._delay < 100) {
        throw new DOMException(
          "Failed to construct 'IntersectionObserver': To enable the 'trackVisibility' option, you must also use a 'delay' option with a value of at least 100. Visibility is more expensive to compute than the basic intersection; enabling this option may negatively affect your page's performance. Please make sure you *really* need visibility tracking before enabling the 'trackVisibility' option.",
          'NotSupportedError'
        );
      }

      lh.ro(this, 'root').root = root || null;
      lh.ro(this, 'rootMargin').rootMargin = rootMargin || '0px';
      lh.ro(this, 'thresholds').thresholds = (th === undefined ? [0] : [th].flat()).slice().sort((a, b) => a - b);

      // state: { isIntersecting, index }
      this._targets = new ObservedTargets();
    }

    observe(target) {
      if (!target || typeof target.nodeType !== 'number') {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'observe' on 'IntersectionObserver': ",
          "parameter 1 is not of type 'Element'."
        );
      }

      if (this._targets.has(target)) return;

      this._targets.add(target);
      intersectionObservers.add(this);

      lh.observing();
      queueObserverChecks();
    }

    get delay() { return this._delay; }
    get trackVisibility() { return this._track; }
    get scrollMargin() { return this._scrollMargin; }

    unobserve(target) {
      this._targets.delete(target);

      if (!this._targets.size) {
        intersectionObservers.delete(this);
        observersGone();
      }
    }

    disconnect() {
      this._targets.clear();
      intersectionObservers.delete(this);
      observersGone();
    }

    takeRecords() {
      return [];
    }

    _check() {
      const vp = lh.viewport();
      const explicit = this.root && this.root.nodeType === 1 ? this.root : null;

      const clipBox = el => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const bl = parseFloat(cs.borderLeftWidth) || 0;
        const bt = parseFloat(cs.borderTopWidth) || 0;
        const br = parseFloat(cs.borderRightWidth) || 0;
        const bb = parseFloat(cs.borderBottomWidth) || 0;

        const left = r.left + bl;
        const top = r.top + bt;

        return {
          left,
          top,
          right: Math.min(r.right - br, left + el.clientWidth),
          bottom: Math.min(r.bottom - bb, top + el.clientHeight)
        };
      };

      const clips = el => {
        const cs = getComputedStyle(el);
        return [cs.overflowX !== 'visible', cs.overflowY !== 'visible'];
      };

      const clipRect = (el, cl) => {
        const r = el.getBoundingClientRect();
        const c = cl[0] || cl[1] ? clipBox(el) : null;

        return {
          left: cl[0] ? c.left : r.left,
          right: cl[0] ? c.right : r.right,
          top: cl[1] ? c.top : r.top,
          bottom: cl[1] ? c.bottom : r.bottom
        };
      };

      let base;
      if (explicit) {
        if (!lh.connected(explicit)) base = { left: 0, top: 0, right: 0, bottom: 0 };
        else base = clipRect(explicit, clips(explicit));
      } else {
        base = { left: 0, top: 0, right: vp[0], bottom: vp[1] };
      }

      const m = rootMarginPx(this.rootMargin, [base.right - base.left, base.bottom - base.top]);

      const root = {
        left: base.left - m[3],
        top: base.top - m[0],
        right: base.right + m[1],
        bottom: base.bottom + m[2]
      };
      const rootBounds = new DOMRect(root.left, root.top, root.right - root.left, root.bottom - root.top);

      const entries = [];
      const list = this._targets.list;

      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const t = e.ref.deref();
        const last = e.state;

        if (t === undefined) {
          list.splice(i--, 1);
          continue;
        }

        // an element inside an <svg> has no box of its own: its rectangle comes from the drawing, as below
        const native = !shadowRoots && !(t instanceof SVGElement && t.ownerSVGElement);

        // the same as below in one native call, which also tells whether the target is in the document: the parent
        // chain is parentElement's without shadow roots
        if (native) lh.ioGeometry(t, explicit, ioBuffer.buffer);

        const attached = native ? ioBuffer[9] === 1 : lh.connected(t);
        const connected = attached && (!explicit || (explicit !== t && explicit.contains(t)));

        // the bounding rect as numbers; a DOMRect only for an entry
        let rect = null;
        let rx = 0;
        let ry = 0;
        let rw = 0;
        let rh = 0;

        let il;
        let it;
        let ir;
        let ib;
        let intersecting;

        if (attached && native) {
          const g = ioBuffer;
          const sx = vp[2];
          const sy = vp[3];

          rx = g[1] - sx;
          ry = g[2] - sy;
          rw = g[3];
          rh = g[4];

          intersecting = connected && g[0] === 1;

          il = g[5] - sx;
          it = g[6] - sy;
          ir = g[7] - sx;
          ib = g[8] - sy;
        } else {
          rect = attached ? t.getBoundingClientRect() : new DOMRect(0, 0, 0, 0);

          rx = rect.x;
          ry = rect.y;
          rw = rect.width;
          rh = rect.height;

          il = rect.left;
          it = rect.top;
          ir = rect.right;
          ib = rect.bottom;

          intersecting = connected && t.getClientRects().length > 0;

          if (intersecting) {
            for (let a = t.parentElement; a && a !== explicit; a = a.parentElement) {
              if (a === document.documentElement || a === document.body) continue;

              const cl = clips(a);
              if (!cl[0] && !cl[1]) continue;

              const c = clipBox(a);

              if (cl[0]) {
                il = Math.max(il, c.left);
                ir = Math.min(ir, c.right);
              }

              if (cl[1]) {
                it = Math.max(it, c.top);
                ib = Math.min(ib, c.bottom);
              }
            }
          }
        }

        if (intersecting) {
          il = Math.max(il, root.left);
          it = Math.max(it, root.top);
          ir = Math.min(ir, root.right);
          ib = Math.min(ib, root.bottom);
          // edge-inclusive
          intersecting = ir >= il && ib >= it;
        }

        const iw = intersecting ? ir - il : 0;
        const ih = intersecting ? ib - it : 0;

        const area = rw * rh;
        const ratio = !intersecting ? 0 : area > 0 ? Math.min(1, iw * ih / area) : 1;

        let index = 0;
        if (intersecting) {
          for (const th of this.thresholds)
            if (ratio >= th) index++;
        }

        if (last === null || last.isIntersecting !== intersecting || last.index !== index) {
          entries.push(new IntersectionObserverEntry({
            target: t,
            isIntersecting: intersecting,
            intersectionRatio: ratio,
            boundingClientRect: rect || new DOMRect(rx, ry, rw, rh),
            intersectionRect: intersecting ? new DOMRect(il, it, iw, ih) : new DOMRect(0, 0, 0, 0),
            rootBounds,
            time: lh.now(),
            isVisible: this._track && intersecting && !(global.document && global.document.hidden)
          }));
        }

        if (last === null) lh.ro(e, 'state').state = { isIntersecting: intersecting, index };
        else {
          last.isIntersecting = intersecting;
          last.index = index;
        }
      }

      if (!list.length) intersectionObservers.delete(this);

      if (entries.length) {
        try {
          this._cb(entries, this);
        } catch (e) {
          reportError(e);
        }
      }
    }
  }

  class ResizeObserver {
    constructor(cb) {
      lh.callbackArg('ResizeObserver', arguments);

      this._cb = cb;

      // state: size { w, h }
      this._targets = new ObservedTargets();
    }

    observe(target, options) {
      if (!target || typeof target.nodeType !== 'number') {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'observe' on 'ResizeObserver': ",
          "parameter 1 is not of type 'Element'."
        );
      }

      const box = options && options.box === 'border-box'
        ? 'border-box'
        : options && options.box === 'device-pixel-content-box' ? 'device-pixel-content-box' : 'content-box';

      const known = this._targets.index.get(target);
      if (known && known.box === box) return;

      if (known) this._targets.delete(target);
      this._targets.add(target);
      this._targets.index.get(target).box = box;

      resizeObservers.add(this);
      lh.observing();
      queueObserverChecks();
    }

    unobserve(target) {
      this._targets.delete(target);

      if (!this._targets.size) {
        resizeObservers.delete(this);
        observersGone();
      }
    }

    disconnect() {
      this._targets.clear();
      resizeObservers.delete(this);
      observersGone();
    }

    _gather(depth) {
      this._active = [];
      this._skipped = false;

      const list = this._targets.list;

      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        const t = e.ref.deref();
        const last = e.state;

        if (t === undefined) {
          list.splice(i--, 1);
          continue;
        }

        const connected = lh.connected(t);
        if (!connected && last && last.w === 0 && last.h === 0) continue;

        let b;

        if (!connected) b = [0, 0, 0, 0, 0, 0, 0];
        else if (svgWithoutBox(t)) b = svgBoxSizes(t);
        else b = lh.boxSizes(t);

        const pw = e.box === 'border-box' ? b[4] : b[0];
        const ph = e.box === 'border-box' ? b[5] : b[1];

        const w = b[6] ? ph : pw;
        const h = b[6] ? pw : ph;

        if (last && last.w === w && last.h === h) continue;

        const d = treeDepth(t);
        if (d > depth) this._active.push({ e, t, b, w, h, d });
        else this._skipped = true;
      }

      if (!list.length) resizeObservers.delete(this);
    }

    _broadcast() {
      let shallowest = Infinity;
      const entries = [];

      for (const a of this._active) {
        if (a.e.state) {
          a.e.state.w = a.w;
          a.e.state.h = a.h;
        } else lh.ro(a.e, 'state').state = { w: a.w, h: a.h };

        entries.push(new ResizeObserverEntry(a.t, a.b, !!a.b[6]));
        shallowest = Math.min(shallowest, a.d);
      }

      this._active = [];

      if (entries.length) {
        try {
          this._cb(entries, this);
        } catch (e) {
          reportError(e);
        }
      }

      return shallowest;
    }
  }

  class ReportingObserver {
    constructor() { }
    observe() { }
    disconnect() { }

    takeRecords() {
      return [];
    }
  }

  const customElementRegistry = new Map();

  // constructor -> name
  const customElementNames = new Map();

  const customElementWaiters = new Map();

  // name -> set of observedAttributes
  const customElementObserved = new Map();

  // customized built-in's name -> the local name it extends
  const customElementExtends = new Map();

  // The document's hyphenated elements by name, from one walk, while the DOM is unchanged: YouTube defines 1,000 elements
  // in a row, and a walk of the document per define cost 19 ms. Dropped after the task, so it holds no removed elements.
  let customByName = null;
  let customByNameGen = -1;

  function customOfName(name) {
    const g = lh.domGeneration();
    if (customByName === null || g !== customByNameGen) {
      if (customByName === null) {
        queueMicrotask(() => { customByName = null; });
      }

      customByName = new Map();
      customByNameGen = g;

      for (const el of lh.customCandidates(lh.root())) {
        if (el === lh.root()) continue;

        const tag = lh.tagName(el);
        const list = customByName.get(tag);
        if (list) list.push(el);
        else customByName.set(tag, [el]);
      }
    }

    return customByName.get(name) || [];
  }

  function inTemplate(el) {
    for (let p = lh.parent(el); p; p = lh.parent(p))
      if (lh.nodeType(p) === 1 && lh.tagName(p) === 'template') return true;

    return false;
  }

  function upgradeElement(el, ctor) {
    if (el._upgraded) return;
    el._upgraded = true;

    // an element upgraded as it goes into a host's slot (the insertBefore hook) builds its own shadow tree, which is no
    // slot move: with the flag left on, its shadow children were marked as slotted light children
    const wasDistributing = distributing;
    distributing = false;

    try {
      upgradeNow(el, ctor);
    } finally {
      distributing = wasDistributing;
    }
  }

  function upgradeNow(el, ctor) {
    Object.setPrototypeOf(el, ctor.prototype);

    try {
      constructingElement = el;
      new ctor();
    } catch (e) {
      // a failed element keeps its class, but none of its callbacks run
      for (const k of [
        'connectedCallback', 'disconnectedCallback', 'adoptedCallback', 'attributeChangedCallback', 'connectedMoveCallback'
      ]) {
        defProp(el, k, { value: undefined, writable: true, configurable: true });
      }

      reportError(e);
      return;
    } finally {
      constructingElement = null;
    }

    lh.setPseudoClass(el, 'defined', true);

    if (typeof el.attributeChangedCallback === 'function') {
      const observed = customElementObserved.get(lh.getAttr(el, 'is') || lh.tagName(el));

      if (observed) {
        for (const a of observed) {
          const v = lh.getAttr(el, a);
          if (v !== null) {
            try {
              el.attributeChangedCallback(a, null, v, null);
            } catch (e) {
              reportError(e);
            }
          }
        }
      }
    }

    if (lh.connected(el) && typeof el.connectedCallback === 'function') {
      try {
        el.connectedCallback();
      } catch (e) {
        reportError(e);
      }
    }

    if (lh.faceNotify) lh.faceNotify(el);
  }

  let constructingElement = null;

  // `new HTMLElement()` inside a custom element constructor returns the element being upgraded
  function constructHTMLElement(newTarget) {
    if (constructingElement) {
      const el = constructingElement;
      constructingElement = null;
      if (Object.getPrototypeOf(el) !== newTarget.prototype) Object.setPrototypeOf(el, newTarget.prototype);
      return el;
    }

    const own = customElementNames.get(newTarget);
    const name = own !== undefined
      ? [own]
      : [...customElementRegistry.entries()].find(e => newTarget.prototype instanceof e[1]);
    if (!name) throw new TypeError('Illegal constructor');

    // a customized built-in is the element it extends, with its is value
    const base = customElementExtends.get(name[0]);
    const el = lh.createElement(base || name[0]);
    if (base) lh.setAttr(el, 'is', name[0]);

    Object.setPrototypeOf(el, newTarget.prototype);
    el._upgraded = true;
    lh.setPseudoClass(el, 'defined', true);

    return el;
  }

  const HTMLElementCtor = new Proxy(HTMLElement, {
    construct(target, args, newTarget) { return constructHTMLElement(newTarget); }
  });
  Object.setPrototypeOf(HTMLElementCtor, Function.prototype);

  // String(HTMLElement) reads as a native function, not a proxy
  lh.markNative(HTMLElementCtor);

  const reservedElementNames = new Set([
    'annotation-xml', 'color-profile', 'font-face', 'font-face-src', 'font-face-uri', 'font-face-format', 'font-face-name',
    'missing-glyph'
  ]);
  const validElementName = n => /^[a-z][^\0\t\n\f\r\u0020/>A-Z]*$/.test(n) && n.includes('-') && !reservedElementNames.has(n);

  const formAssociatedNames = new Set();
  const registryToken = {};

  class CustomElementRegistry {
    constructor(token) {
      if (token !== registryToken) {
        throw lh.bindingError(TypeError, "Failed to construct 'CustomElementRegistry': ", "Illegal constructor");
      }
    }

    define(name, ctor, options) {
      name = String(name);

      if (typeof ctor !== 'function') {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'define' on 'CustomElementRegistry': ",
          "The provided callback is not a function."
        );
      }

      if (!validElementName(name)) {
        throw new DOMException(
          `Failed to execute 'define' on 'CustomElementRegistry': "${name}" is not a valid custom element name`,
          'SyntaxError'
        );
      }

      if (customElementRegistry.has(name)) {
        throw new DOMException(
          "Failed to execute 'define' on 'CustomElementRegistry': the name \"" + name +
            "\" has already been used with this registry",
          'NotSupportedError'
        );
      }

      if (customElementNames.has(ctor)) {
        throw new DOMException(
          "Failed to execute 'define' on 'CustomElementRegistry': this constructor has already been used with this registry",
          'NotSupportedError'
        );
      }

      customElementRegistry.set(name, ctor);
      lh.treeWatch(WATCH.custom, true);
      customElementNames.set(ctor, name);
      if (options && options.extends) customElementExtends.set(name, String(options.extends).toLowerCase());

      try {
        if (ctor.formAssociated) formAssociatedNames.add(name);
      } catch (e) {
        reportError(e);
      }

      let observed = [];
      try {
        observed = ctor.observedAttributes || [];
      } catch (e) {
        reportError(e);
      }

      // as they are: setAttribute() lowers its name, so one with capitals is never told, as in Chrome
      const observedNames = Array.from(observed, String);
      customElementObserved.set(name, new Set(observedNames));
      if (observedNames.length !== 0) lh.customObserved(name, observedNames);

      const w = customElementWaiters.get(name);
      if (w) {
        customElementWaiters.delete(name);
        for (const r of w)
          r(ctor);
      }

      if (!lh.root()) return;

      const found = options && options.extends
        ? lh.queryAll(lh.root(), options.extends + '[is="' + name + '"]', false)
        : customOfName(name);

      for (const el of found)
        if (!inTemplate(el)) upgradeElement(el, ctor);
    }

    get(name) {
      return customElementRegistry.get(String(name));
    }

    getName(ctor) {
      for (const [n, c] of customElementRegistry)
        if (c === ctor) return n;

      return null;
    }

    whenDefined(name) {
      name = String(name);

      if (!validElementName(name)) {
        return Promise.reject(new DOMException(
          `Failed to execute 'whenDefined' on 'CustomElementRegistry': "${name}" is not a valid custom element name`,
          'SyntaxError'
        ));
      }

      const c = customElementRegistry.get(name);
      if (c) return Promise.resolve(c);

      return new Promise(r => {
        const w = customElementWaiters.get(name) || [];
        w.push(r);
        customElementWaiters.set(name, w);
      });
    }

    upgrade(root) {
      const own = root.localName && customElementRegistry.get(lh.getAttr(root, 'is') || root.localName);
      if (own) upgradeElement(root, own);

      for (const [name, ctor] of customElementRegistry)
        for (const el of (root.querySelectorAll ? root.querySelectorAll(name) : []))
          upgradeElement(el, ctor);
    }
  }

  const customElements = new CustomElementRegistry(registryToken);

  function connectedCustom(nodes) {
    if (!customElementRegistry.size) return null;
    let list = null;

    for (const n of nodes) {
      if (lh.nodeType(n) !== 1 || !lh.connected(n)) continue;

      for (const el of lh.customCandidates(n))
        if (el._upgraded) (list || (list = [])).push(el);
    }

    return list;
  }

  function fireDisconnected(list) {
    if (list) {
      for (const el of list) {
        if (typeof el.disconnectedCallback === 'function') {
          try {
            el.disconnectedCallback();
          } catch (e) {
            reportError(e);
          }
        }

        if (lh.faceNotify) lh.faceNotify(el);
      }
    }
  }

  function upgradeNewElements(node) {
    if (customElementRegistry.size && lh.nodeType(node) === 1) upgradeInserted(lh.customCandidates(node));
  }

  // list: the possible custom elements of what was just put in the document
  function upgradeInserted(list) {
    // the ones upgraded before this insert get connectedCallback; one a constructor above upgraded already had it
    const before = list.map(el => !!el._upgraded);

    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      const name = lh.getAttr(el, 'is') || lh.tagName(el);
      const ctor = customElementRegistry.get(name);

      if (!ctor) continue;

      if (!before[i]) upgradeElement(el, ctor);
      else {
        if (typeof el.connectedCallback === 'function') {
          try {
            el.connectedCallback();
          } catch (e) {
            reportError(e);
          }
        }

        if (lh.faceNotify) lh.faceNotify(el);
      }
    }
  }

  // the elements whose sheet ends in a load event: stylesheet links with an href, <link rel=preload as=style> (loadCSS
  // pages switch rel to stylesheet in its onload), and <style> elements (Chrome fires load on each once its sheet is
  // parsed, inline ones included; pages and bot checks listen for it)
  function stylesheetLinks(root) {
    if (!root || lh.nodeType(root) !== 1) return [];

    const tag = lh.tagName(root);
    const all = tag === 'link' || tag === 'style'
      ? [root]
      : lh.hasElementChild(root) ? lh.queryAll(root, 'link, style', false) : [];

    return all.filter(l => lh.tagName(l) === 'style'
      ? /^(text\/css)?$/i.test((lh.getAttr(l, 'type') || '').trim()) && namespaceOf(l, 'style') !== SVG_NS
      : lh.getAttr(l, 'href') && (
        /(^|\s)stylesheet(\s|$)/i.test(lh.getAttr(l, 'rel') || '') ||
        /(^|\s)preload(\s|$)/i.test(lh.getAttr(l, 'rel') || '') && /^style$/i.test(lh.getAttr(l, 'as') || '')
      ));
  }

  function fireStylesheetLoad(link) {
    if (link._loadFired) return;

    link._loadFired = true;
    dispatchOwn(link, trust(new Event('load')));
  }

  // t: the node's type, checked
  function hookedInsertImpl(p, node, ref, t) {
    // an element without a parent: the engine's own insert, unless there is more to do than the custom elements in it
    if (t === 1 && ref === null && !distributing && customElementRegistry.size !== 0) {
      const list = lh.insertCustom(p, node);
      if (list !== false) {
        if (list !== null) upgradeInserted(list);
        return node;
      }
    }

    const isFragment = t === 11;
    const added = isFragment ? lh.childNodes(node) : [node];

    // a light child going into its slot is no DOM move (Chrome assigns it): no disconnected/connected callbacks, and its
    // own insert upgrades it
    const slotMove = distributing;
    const root = t === 1 && shadowRoots !== 0 && lh.parent(node) !== null ? freeSlotted(node) : null;
    const moved = isFragment || slotMove ? null : connectedCustom(added);

    let r;
    let connected;
    try {
      r = coreInsert(p, node, ref, t);
      connected = insertConnected;
    } finally {
      if (root !== null) root._distribute();
    }
    fireDisconnected(moved);

    // use added: a fragment is empty after the insert
    if (customElementRegistry.size && connected && !slotMove) {
      for (const n of added)
        upgradeNewElements(n);
    }

    // a sheet the host is still loading fires from the 'sheetload' hook
    if (readyState !== 'loading' && connected && (insertFlags & 4) !== 0) {
      for (const n of added) {
        for (const l of stylesheetLinks(n)) {
          setTimeout(() => {
            if (!lh.sheetPending(l)) fireStylesheetLoad(l);
          }, 0);
        }
      }
    }

    if (shadowRoots !== 0 && p._shadow && !p._shadow._inserting) {
      for (const n of added)
        p._shadow._lightAdded(n, ref);
    }

    return r;
  }

  Node.prototype.insertBefore = {
    insertBefore(node, ref) {
      const t = node !== null && typeof node === 'object' ? lh.nodeTypeOf(node) : 0;
      if (t === 0) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'insertBefore' on 'Node': ",
          "parameter 1 is not of type 'Node'."
        );
      }

      return hookedInsertImpl(this, node, ref, t);
    }
  }.insertBefore;

  hookedInsert = hookedInsertImpl;

  const origRemove = Node.prototype.removeChild;

  Node.prototype.removeChild = {
    removeChild(node) {
      const root = shadowRoots !== 0 && isNode(node) ? freeSlotted(node) : null;
      const list = customElementRegistry.size && lh.nodeType(node) === 1 && lh.connected(node)
        ? lh.customCandidates(node).filter(e => e._upgraded)
        : [];

      let r;
      try {
        r = origRemove.call(this, node);
      } finally {
        if (root !== null) root._distribute();
      }
      fireDisconnected(list);

      return r;
    }
  }.removeChild;

  ownInsertBefore = Node.prototype.insertBefore;
  ownRemoveChild = Node.prototype.removeChild;

  let currentScript = null;
  let readyState = 'loading';

  // The document's load event waits, as Chrome's does, for scripts a script inserted and for frames still loading:
  // a page that goes on loading after DOMContentLoaded sees readyState 'interactive' meanwhile (Google's sign-in starts
  // BotGuard then, and it reads the state). A cap keeps a frame that never reports from holding load forever.
  let loadDelays = 0;
  let loadHeld = false;
  let loadCap = 0;

  const loadedFrames = new WeakSet();

  function delayLoad() {
    if (readyState === 'complete') return false;

    loadDelays++;
    return true;
  }

  function undelayLoad() {
    loadDelays = Math.max(0, loadDelays - 1);
    releaseLoad();
  }

  function framesLoading() {
    if (!global.document || !lh.loadsFrames()) return false;

    for (const f of lightQueryAll(document, lh.root(), 'iframe[src]')) {
      const src = (lh.getAttr(f, 'src') || '').trim();
      if (!src || /^(about:|javascript:)/i.test(src) || (lh.getAttr(f, 'loading') || '').toLowerCase() === 'lazy') continue;

      if (lh.perfFrameSeen) lh.perfFrameSeen(f);
      if (!loadedFrames.has(f)) return true;
    }

    return false;
  }

  function releaseLoad() {
    if (!loadHeld || loadDelays > 0 || framesLoading()) return;

    // checked again when the task runs, as Chrome's CheckCompleted is: a loader that adds its next script from a timer or
    // a promise job after the last one ran still holds the load event (Google's sign-in does, and BotGuard reads
    // readyState meanwhile)
    lh.setTask(() => {
      if (!loadHeld || readyState === 'complete' || loadDelays > 0 || framesLoading()) return;

      loadHeld = false;

      if (loadCap) {
        lh.clearTimer(loadCap);
        loadCap = 0;
      }

      fireDocumentLoad();
    }, 0, false);
  }

  function fireDocumentLoad() {
    if (readyState === 'complete') return;

    readyState = 'complete';
    if (lh.navPhase) lh.navPhase('complete');

    dispatchOwn(document, trust(new Event('readystatechange')));
    if (lh.navPhase) lh.navPhase('loadStart');

    dispatchOwn(global, trust(new Event('load')));
    if (lh.navPhase) lh.navPhase('loadEnd');

    dispatchOwn(global, trust(new PageTransitionEvent('pageshow')));

    lh.loadFired();
  }

  lh.frameLoadedForDocument = (el) => {
    if (!loadedFrames.has(el) && lh.perfFrameLoaded) lh.perfFrameLoaded(el);
    loadedFrames.add(el);
    releaseLoad();
  };

  let visible = true;

  const scriptTypes = new Set([
    '', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript', 'module', 'text/jscript',
    'application/x-javascript', 'text/x-javascript', 'text/javascript1.5', 'importmap'
  ]);

  // nested: run by another script (document.write), with no promise jobs in between.
  function runScript(el, dynamic, nested) {
    if (el._scriptRun) return;

    const type = (lh.getAttr(el, 'type') || '').trim().toLowerCase();

    if (type === 'importmap') {
      el._scriptRun = true;
      try {
        lh.importMap(JSON.stringify(JSON.parse(lh.data(el)).imports || {}));
      } catch (e) {
        lh.log(lh.LOG.error, 'Invalid import map: ' + e.message);
      }

      return;
    }

    if (!scriptTypes.has(type)) return;
    if (lh.getAttr(el, 'nomodule') !== null && (lh.getAttr(el, 'type') || '').trim().toLowerCase() !== 'module') return;

    const src = lh.getAttr(el, 'src');
    if (src === null && !lh.data(el).trim()) return;

    el._scriptRun = true;

    const nonce = lh.getAttr(el, 'nonce') || '';

    if (
      src === null
        ? !lh.csp('script', '', nonce, lh.data(el), !dynamic)
        : !lh.csp('script', resolveUrl(src), nonce, '', !dynamic)
    ) {
      if (src !== null) dispatchEvent(el, trust(new Event('error')));
      return;
    }

    // toplevel: microtasks run before currentScript is restored
    // pos: [line, column] of the code in the page, for a parser-inserted inline script
    const execute = (code, filename, toplevel, pos) => {
      const prev = currentScript;
      currentScript = type === 'module' ? null : el;

      try {
        if (pos) lh.evalScript(code, filename, false, pos[0], pos[1]);
        else lh.evalScript(code, filename, type === 'module');
        if (toplevel && type !== 'module') lh.microtaskCheckpoint();
      } finally {
        currentScript = prev;
      }

      if (src !== null) dispatchOwn(el, trust(new Event('load')));
    };

    const failed = (url, error) => {
      lh.log(lh.LOG.error, 'Failed to load script ' + url + ': ' + error);
      dispatchOwn(el, trust(new Event('error')));
    };

    if (src === null) {
      let code = lh.data(el);

      const cdata = /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/.exec(code);
      if (cdata) code = cdata[1];

      // As in Chrome (pages read error.stack): a classic inline script from the page's parser is named by the page's
      // URL and keeps its page position; one a script inserted or document.write wrote has no name (<anonymous>). A
      // module keeps a name of its own in the module map.
      if (type === 'module') execute(code, lh.url() + '#inline', !dynamic && !nested);
      else if (dynamic || nested) execute(code, '', !dynamic && !nested);
      else execute(code, lh.url(), true, cdata ? null : lh.scriptPosition(el));

      return;
    }

    const url = resolveUrl(src);

    if (!dynamic) {
      const held = /^blob:/i.test(url) && lh.blobForUrl ? lh.blobForUrl(url) : null;
      const resp = held ? { status: 200, body: held[0], url } : lh.fetch(url, 'GET', undefined, [], { mode: 'script' });

      const refused = resp.error ? '' : scriptMimeRefused(resp.headers || []);

      if (resp.error || resp.status < 200 || resp.status >= 300) failed(url, resp.error || 'HTTP ' + resp.status);
      else if (refused) failed(url, refused);
      // the bytes go to the engine as they are, not through a JS string
      else execute(typeof resp.body === 'string' ? lh.utf8Decode(resp.body) : resp.body, resp.url || url, !nested);

      return;
    }

    const entry = { el, ready: false, run: null };
    // read once: the page may set async while the script loads
    const ordered = el._explicitAsync === false;
    if (ordered) orderedScripts.push(entry);

    const delaying = delayLoad();

    loadScript(url, (error, code, finalUrl) => {
      const run = error ? () => failed(url, error) : () => execute(code, finalUrl, true);

      entry.run = delaying ? () => {
        try {
          run();
        } finally {
          undelayLoad();
        }
      } : run;

      entry.ready = true;

      if (!ordered) {
        entry.run();
        return;
      }

      while (orderedScripts.length && orderedScripts[0].ready)
        orderedScripts.shift().run();
    });
  }

  const orderedScripts = [];

  function loadScript(url, done) {
    // a blob: URL names bytes this page already holds (bing.com runs its cached scripts this way)
    if (/^blob:/i.test(url)) {
      setTimeout(() => {
        const b = lh.blobForUrl ? lh.blobForUrl(url) : null;
        done(b ? '' : 'the blob was not found', b ? lh.utf8Decode(b[0]) : '', url);
      }, 0);

      return;
    }

    const id = lh.fetchStart(url, 'GET', undefined, [], { credentials: 'include', mode: 'script' });

    if (!id) {
      setTimeout(() => {
        const r = lh.fetch(url, 'GET', undefined, [], { mode: 'script' });
        done(r.error || (r.status < 200 || r.status >= 300 ? 'HTTP ' + r.status : ''), lh.utf8Decode(r.body), r.url || url);
      }, 0);

      return;
    }

    const chunks = [];
    let status = 0;
    let finalUrl = url;
    let refused = '';

    netHandlers.set(id, {
      head(s, text, u, headers) {
        status = s;
        finalUrl = u || url;
        refused = scriptMimeRefused(headers || []);
      },
      data(buf) { chunks.push(buf); },
      end(error) {
        netHandlers.delete(id);

        let code = '';
        if (!error && status >= 200 && status < 300) {
          let len = 0;
          for (const c of chunks)
            len += c.byteLength;

          const all = new Uint8Array(len);

          let o = 0;

          for (const c of chunks) {
            all.set(new Uint8Array(c), o);
            o += c.byteLength;
          }

          code = lh.utf8Decode(all);
        }

        done(error || (status < 200 || status >= 300 ? 'HTTP ' + status : '') || refused, code, finalUrl);
      },
    });
  }

  const jsMimes = new Set([
    'text/javascript', 'application/javascript', 'application/x-javascript', 'text/ecmascript', 'application/ecmascript',
    'text/jscript', 'text/x-javascript', 'application/x-ecmascript', 'text/livescript', 'text/javascript1.0',
    'text/javascript1.1', 'text/javascript1.2', 'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5'
  ]);

  function scriptMimeRefused(headers) {
    let type = '';
    let nosniff = false;

    for (let i = 0; i + 1 < headers.length; i += 2) {
      const n = String(headers[i]).toLowerCase();

      if (n === 'content-type') type = String(headers[i + 1]).split(';')[0].trim().toLowerCase();
      else if (n === 'x-content-type-options') nosniff = /^\s*nosniff\b/i.test(String(headers[i + 1]));
    }

    if (/^(image|audio|video)\//.test(type) || type === 'text/csv' || (nosniff && !jsMimes.has(type))) {
      return "Refused to execute script because its MIME type ('" + type + "') is not executable" +
        (nosniff ? ", and strict MIME type checking is enabled." : '.');
    }

    return '';
  }

  const composedTypes = new Set([
    'click', 'dblclick', 'auxclick', 'contextmenu',
    'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout',
    'pointerdown', 'pointerup', 'pointermove', 'pointerover', 'pointerout', 'pointercancel',
    'wheel', 'keydown', 'keyup', 'keypress', 'input', 'beforeinput',
    'focus', 'blur', 'focusin', 'focusout',
    'touchstart', 'touchend', 'touchmove', 'touchcancel',
    'compositionstart', 'compositionupdate', 'compositionend'
  ]);
  const activationTypes = new Set(['click', 'mousedown', 'mouseup', 'keydown', 'touchend']);

  let lastActivation = -Infinity;
  lh.userActivation = () => lh.now() - lastActivation < 5000;
  lh.stickyActivation = () => lastActivation > -Infinity;

  // a pop-up takes the activation (Chrome's window.open consumes it): a second open() in the same click is blocked
  lh.consumeActivation = () => {
    if (lh.userActivation()) lastActivation = lh.now() - 5000;
  };

  // a page may replace window.IntersectionObserver
  lh.IntersectionObserver = IntersectionObserver;

  const mouseState = { pressed: 0, count: 0, button: -1, time: -Infinity, x: 0, y: 0 };

  // KeyboardEvent.code (the key's place on a US keyboard) and location from the Windows key code, for the engine's
  // own key events: a real keyboard has them, and bot checks read them
  const keyCodes = (() => {
    const m = {
      8: 'Backspace', 9: 'Tab', 13: 'Enter', 16: 'ShiftLeft', 17: 'ControlLeft', 18: 'AltLeft', 19: 'Pause', 20: 'CapsLock',
      27: 'Escape', 32: 'Space', 33: 'PageUp', 34: 'PageDown', 35: 'End', 36: 'Home', 37: 'ArrowLeft', 38: 'ArrowUp',
      39: 'ArrowRight', 40: 'ArrowDown', 44: 'PrintScreen', 45: 'Insert', 46: 'Delete', 91: 'MetaLeft', 92: 'MetaRight',
      93: 'ContextMenu', 106: 'NumpadMultiply', 107: 'NumpadAdd', 109: 'NumpadSubtract', 110: 'NumpadDecimal',
      111: 'NumpadDivide', 144: 'NumLock', 145: 'ScrollLock', 186: 'Semicolon', 187: 'Equal', 188: 'Comma', 189: 'Minus',
      190: 'Period', 191: 'Slash', 192: 'Backquote', 219: 'BracketLeft', 220: 'Backslash', 221: 'BracketRight', 222: 'Quote',
      226: 'IntlBackslash'
    };

    for (let c = 65; c <= 90; c++)
      m[c] = 'Key' + String.fromCharCode(c);
    for (let c = 48; c <= 57; c++)
      m[c] = 'Digit' + (c - 48);
    for (let c = 96; c <= 105; c++)
      m[c] = 'Numpad' + (c - 96);
    for (let c = 112; c <= 135; c++)
      m[c] = 'F' + (c - 111);

    return m;
  })();

  function keyInit(init) {
    if (!init || 'code' in init || !init.keyCode) return init;

    init = Object.assign({}, init);

    lh.ro(init, 'code').code = keyCodes[init.keyCode] || '';

    lh.ro(init, 'location').location = /^(Shift|Control|Alt|Meta)Left$/.test(init.code)
      ? 1
      : /^Numpad/.test(init.code) ? 3 : 0;

    return init;
  }

  // Chrome's mouse events have whole CSS pixels, its pointer events fractions; the engine's own arrive as float32
  const cleanCoord = v => Math.round(v * 1000) / 1000;

  function mouseInit(type, init) {
    init = Object.assign({}, init);

    for (const k of ['clientX', 'clientY', 'pageX', 'pageY'])
      if (typeof init[k] === 'number') init[k] = cleanCoord(init[k]);

    const button = init.button || 0;
    const bit = [1, 4, 2][button] || 0;

    // what the system says is held; else what the presses and releases say
    if ('buttons' in init) mouseState.pressed = init.buttons;

    if (type === 'mousedown') {
      const now = lh.now();
      const near = Math.abs((init.clientX || 0) - mouseState.x) <= 4 && Math.abs((init.clientY || 0) - mouseState.y) <= 4;

      mouseState.count = near && button === mouseState.button && now - mouseState.time < 500 ? mouseState.count + 1 : 1;
      mouseState.button = button;

      mouseState.time = now;
      lh.ro(mouseState, 'x').x = init.clientX || 0;
      lh.ro(mouseState, 'y').y = init.clientY || 0;
      mouseState.pressed |= bit;
    } else if (type === 'mouseup') {
      mouseState.pressed &= ~bit;
    }

    lh.ro(init, 'buttons').buttons = mouseState.pressed;

    // where on the screen, and how far it moved since the last event: a real mouse's, which bot checks read
    if (!('screenX' in init)) {
      const w = lh.windowRect && lh.windowRect();

      lh.ro(init, 'screenX').screenX = Math.round((w ? w[4] : 0) + (init.clientX || 0));
      lh.ro(init, 'screenY').screenY = Math.round((w ? w[5] : 0) + (init.clientY || 0));
    }

    if (type === 'mousemove' && !('movementX' in init)) {
      if (mouseState.sx !== undefined) {
        lh.ro(init, 'movementX').movementX = init.screenX - mouseState.sx;
        lh.ro(init, 'movementY').movementY = init.screenY - mouseState.sy;
      }

      mouseState.sx = init.screenX;
      mouseState.sy = init.screenY;
    }

    if (!('detail' in init)) {
      let detail = 0;
      if (type === 'dblclick') detail = 2;
      else if (type === 'click') detail = Math.max(1, mouseState.count);
      else if (type === 'mousedown' || type === 'mouseup') detail = button === mouseState.button ? mouseState.count : 0;

      lh.ro(init, 'detail').detail = detail;
    }

    return init;
  }

  if (lh.rangeHooks === undefined) lh.rangeHooks = null;

  const mouseStateTypes = new Set([
    'mousedown', 'mouseup', 'mousemove', 'click', 'auxclick', 'dblclick', 'contextmenu', 'wheel'
  ]);

  // what a button other than the left one was pressed on
  let auxPressed = null;

  // the click of such a button, on what the press and the release have in common; true if a listener canceled it
  function auxClick(target, init) {
    const over = hoverChain(target);
    const on = hoverChain(auxPressed).find(el => over.includes(el));
    auxPressed = null;

    return !!on && dispatchInput(on, 'auxclick', init);
  }

  let pointerCapture = null;
  let mouseSuppressed = false;
  let captureFired = null;

  // got/lost capture events fire before the next pointer event
  function setCapture(el, now) {
    pointerCapture = el;
    if (now) flushCapture();
  }

  function flushCapture() {
    if (captureFired === pointerCapture) return;

    const old = captureFired;
    captureFired = pointerCapture;

    const init = { bubbles: true, composed: true, pointerId: 1, pointerType: 'mouse', isPrimary: true };

    if (old && lh.connected(old)) dispatchEvent(old, trust(new PointerEvent('lostpointercapture', init)));
    if (captureFired) dispatchEvent(captureFired, trust(new PointerEvent('gotpointercapture', init)));
  }

  // a text field's caret or selection moved: one selectionchange at the field (it bubbles), as a task, as in Chrome
  const pendingSelection = new Set();

  function queueSelectionChange(el) {
    if (pendingSelection.has(el)) return;

    pendingSelection.add(el);

    if (pendingSelection.size > 1) return;

    lh.queueTask(() => {
      const els = [...pendingSelection];
      pendingSelection.clear();

      for (const e of els)
        if (lh.connected(e)) dispatchEvent(e, trust(new Event('selectionchange', { bubbles: true })));
    });
  }

  // A text field whose selection changes (a script sets its value or its range) gets selectionchange, as in Chrome: also
  // out of focus, once per task; select() always queues one, setRangeText only when the selection ends up moved
  {
    const getSel = lh.fieldSelection;
    const setSel = lh.setFieldSelection;
    const setVal = lh.setFieldValue;
    const same = (a, b) => a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);

    let quiet = 0;

    const watched = (f) => function (el, ...rest) {
      if (quiet) return f(el, ...rest);

      const before = getSel(el);
      const r = f(el, ...rest);

      if (!same(before, getSel(el))) queueSelectionChange(el);

      return r;
    };

    lh.setFieldSelection = watched(setSel);
    // the engine says whether the selection moved
    lh.setFieldValue = (el, text) => {
      const r = setVal(el, text);
      if ((r & 2) !== 0 && !quiet) queueSelectionChange(el);

      return r !== 0;
    };

    // a string into an <input> that takes any text, without asking for its type here; false: another element
    const setText = lh.setTextValue;
    lh.setTextValue = (el, text) => {
      const r = setText(el, text);
      if (r === 0) return false;

      if (el._userEdited) el._userEdited = false;
      if ((r & 2) !== 0 && !quiet) queueSelectionChange(el);
      return true;
    };

    lh.selectField = (el) => {
      quiet++;

      try {
        setSel(el, 0, el.value.length);
      } finally {
        quiet--;
      }

      if (getSel(el)) queueSelectionChange(el);
    };

    lh.quietSelection = (el, fn) => {
      const before = getSel(el);

      quiet++;

      try {
        fn();
      } finally {
        quiet--;
      }

      if (!same(before, getSel(el))) queueSelectionChange(el);
    };
  }

  const isTextField = el => {
    if (!el || lh.nodeType(el) !== 1) return false;

    const tag = lh.tagName(el);

    if (tag === 'textarea') return true;
    if (tag !== 'input') return false;

    const t = String(lh.getAttr(el, 'type') || 'text').toLowerCase();

    return ['text', 'search', 'url', 'tel', 'email', 'password', 'number', ''].includes(t) || ![
      'checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden', 'range', 'color',
      'date', 'datetime-local', 'month', 'week', 'time'
    ].includes(t);
  };

  // the mouse as a pointer: Chrome's boundary and move events carry it; button -1 is "no button changed"
  const mousePointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: 0 };

  const clickTypes = new Set(['click', 'auxclick', 'contextmenu', 'dblclick']);

  // click and the like come right after mouseup from the engine: they keep that input's time
  const lastUp = [-Infinity, 0];

  const inputTypes = new Set([
    'mousemove', 'mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu', 'dblclick', 'keydown', 'keyup', 'wheel'
  ]);

  global.__yhDispatch = function (target, type, init, fresh) {
    const outer = freshDispatch;

    freshDispatch = fresh === true && listenerDepth === 0;

    try {
      if (inputTime < 0 && inputTypes.has(type)) {
        // the input happened a moment before the engine got to it; a click is the mouseup's
        const now = lh.now();
        inputTime = clickTypes.has(type) && now - lastUp[0] < 50
          ? lastUp[1]
          : domTime(Math.max(0, now - 0.3 - lh.random() * 0.7));

        if (type === 'mouseup') {
          lastUp[0] = now;
          lastUp[1] = inputTime;
        }

        try {
          return dispatchInput(target, type, init);
        } finally {
          inputTime = -1;
        }
      }

      return dispatchInput(target, type, init);
    } finally {
      freshDispatch = outer;
    }
  };

  // the fields where Enter is a line break nothing inserts
  const oneLineTypes = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

  function dispatchInput(target, type, init) {
    if (type === 'input' && isFormControl(target)) target._userEdited = true;

    if (type === 'selectionchange' && target && lh.nodeType(target) === 1) {
      queueSelectionChange(target);
      return false;
    }

    if (type === 'beforeinput') {
      // the engine asks before it edits a field; true cancels. Typed and pasted text also get Chrome's textInput.
      const bi = trust(new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType: init.inputType,
        data: init.data === undefined ? null : init.data
      }));

      dispatchEvent(target, bi);

      if (bi.defaultPrevented) return true;

      if ((init.inputType === 'insertText' || init.inputType === 'insertFromPaste') && typeof init.data === 'string') {
        const ti = trust(lh.makeTextEvent('textInput', {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: global,
          data: init.data
        }));

        dispatchEvent(target, ti);
        if (ti.defaultPrevented) return true;
      }

      return false;
    }

    if ((type === 'click' || type === 'auxclick' || type === 'contextmenu') && !(init && init.pointerType)) {
      init = Object.assign({ pointerId: 1, pointerType: 'mouse' }, init);
    }

    // A form the user submits is checked first: its invalid controls get the invalid event, the first of them the
    // focus, and nothing is sent.
    if (
      type === 'submit' &&
      target instanceof HTMLFormElement &&
      !target.noValidate &&
      !(init && init.submitter && init.submitter.hasAttribute('formnovalidate'))
    ) {
      for (const el of [...target.elements])
        if (isFormControl(el)) lh.setPseudoClass(el, 'user-interacted', true);

      const bad = [...target.elements].filter(el => isFormControl(el) && !checkControlValidity(el, true));

      if (bad.length) {
        if (typeof bad[0].focus === 'function') bad[0].focus();
        return true;
      }
    }

    // the engine opened or closed a <details> under the pointer
    if (type === 'toggle' && target && lh.nodeType(target) === 1 && lh.tagName(target) === 'details') {
      detailsToggled(target, lh.getAttr(target, 'open') === null);
      return false;
    }

    if (target === undefined || target === null) {
      target = type.startsWith('key') ? (lh.activeElement() || document.body || document) : document;
    }

    // the page moved under a still mouse: only the boundary events of what is under it now, no mousemove (Chrome)
    if (type === 'mousehover') {
      moveHover(pointerCapture || target, init);
      return false;
    }

    if (activationTypes.has(type)) {
      lastActivation = lh.now();
      if (lh.audioActivation) lh.audioActivation();
    }

    if (mouseStateTypes.has(type)) init = mouseInit(type, init);
    if (type === 'mousedown') auxPressed = init.button ? target : null;
    if (type === 'keydown' || type === 'keyup' || type === 'keypress') init = keyInit(init);

    if (
      lh.dragMouse &&
      (type === 'mousedown' || type === 'mousemove' || type === 'mouseup') &&
      lh.dragMouse(type, target, init)
    ) {
      return true;
    }

    if (pointerCapture && !lh.connected(pointerCapture)) setCapture(null);
    if (type === 'mousemove' || type === 'mouseup' || type === 'mousedown') flushCapture();
    if (pointerCapture && (type === 'mousemove' || type === 'mouseup')) target = pointerCapture;

    const cls = eventClasses[type] || Event;

    // the user's click ends the mixed state before the page sees it
    const wasMixed = type === 'click' && !!target && !!target._indeterminate;
    if (wasMixed) target.indeterminate = false;

    let whole = null;
    if (mouseStateTypes.has(type) && init) {
      whole = {};
      for (const k of ['clientX', 'clientY', 'pageX', 'pageY'])
        if (typeof init[k] === 'number') whole[k] = Math.floor(init[k]);
    }

    // the user's input is the window's: view is the window, as in Chrome (Event ignores it)
    const ev = trust(new cls(type, Object.assign({
      bubbles: bubbling.has(type) || type === 'scroll' && target !== document,
      cancelable: cancelable.has(type),
      composed: composedTypes.has(type),
      view: global
    }, init || {}, whole || {})));

    if (type === 'mousemove' || type === 'mousedown' || type === 'mouseup') {
      if (type === 'mousemove') {
        // pointerrawupdate goes first, in a secure context, when anything listens for it
        if ((listenerCounts.pointerrawupdate || 0) > 0 && global.isSecureContext) {
          dispatchEvent(target, trust(new PointerEvent('pointerrawupdate', Object.assign({
            bubbles: true,
            cancelable: false,
            composed: true,
            view: global
          }, init, mousePointer, { button: -1, pressure: init.buttons ? 0.5 : 0 }))));
        }

        moveHover(target, init);

        dispatchEvent(target, trust(new PointerEvent('pointermove', Object.assign({
          bubbles: true,
          cancelable: true,
          composed: true,
          view: global
        }, init, mousePointer, { button: -1, pressure: init.buttons ? 0.5 : 0 }))));

        if (mouseSuppressed) return false;
      } else {
        // only the first button down and the last one up are the pointer's, one between is a move of it
        const between = type === 'mousedown' ? (init.buttons & (init.buttons - 1)) !== 0 : init.buttons !== 0;
        const name = between ? 'pointermove' : type === 'mousedown' ? 'pointerdown' : 'pointerup';

        const pe = trust(new PointerEvent(name, Object.assign({
          bubbles: true,
          cancelable: true,
          composed: true,
          view: global,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true
        }, init, { detail: 0, pressure: init.buttons ? 0.5 : 0 })));

        if (openPopovers.size && !between) popoverPointer(type === 'mousedown', target);
        dispatchEvent(target, pe);

        if (name === 'pointerdown' && pe.defaultPrevented) mouseSuppressed = true;

        if (type === 'mouseup') {
          const suppressed = mouseSuppressed;

          if (!init.buttons) {
            mouseSuppressed = false;
            if (pointerCapture || captureFired) setCapture(null, true);
          }

          if (suppressed) return init.button ? auxClick(target, init) : false;
        } else if (mouseSuppressed) return false;
      }
    }

    // a character key and Enter (13) are followed by keypress, as in Chrome; its default action is the key's (Enter in a
    // form field submits it), so a page that cancels keypress stops that
    if (type === 'keydown' && init && init.key && (init.key.length === 1 || init.key === 'Enter') && !init.ctrlKey && !init.altKey) {
      dispatchEvent(target, ev);

      if (ev.defaultPrevented) return true;

      // keypress is the key's next input (Chrome's Char event): it and what Enter does go to what has the focus now, which
      // keydown's listeners may have moved (Google's sign-in focuses its Next button on Enter)
      let kt = lh.activeElement() || document.body || target;
      if (kt !== target && !lh.connected(kt)) kt = target;

      // keypress has the character's code in keyCode and which too
      const ch = init.key === 'Enter' ? 13 : init.key.codePointAt(0);
      const kp = trust(new KeyboardEvent('keypress', Object.assign({
        bubbles: true,
        cancelable: true,
        composed: true,
        view: global
      }, init, { charCode: ch, keyCode: ch, which: ch })));

      dispatchEvent(kt, kp);
      if (kp.defaultPrevented) return true;

      // Enter in an editing host makes its new line here (lh.editKey), as Chrome does after keypress
      if (init.key === 'Enter' && lh.editKey && lh.editKey(kt, init)) return true;

      // Enter in a one-line field: beforeinput for the line break it won't insert, then change when the value changed
      // since the focus, before the implicit submission (Chrome's order)
      if (init.key === 'Enter' && kt && lh.nodeType(kt) === 1 && lh.tagName(kt) === 'input' && oneLineTypes.has(String(kt.type))) {
        const bi = trust(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType: 'insertLineBreak',
          data: null
        }));

        dispatchEvent(kt, bi);
        if (bi.defaultPrevented) return true;

        if (lh.controlCommit && lh.controlCommit(kt)) dispatchEvent(kt, trust(new Event('change', { bubbles: true })));
      }

      return false;
    }

    if (type === 'input' && !(init && init.inputType)) lh.ro(ev, 'inputType').inputType = 'insertText';

    dispatchEvent(target, ev);
    if (type === 'mouseup' && init.button) return auxClick(target, init);
    if (wasMixed && ev.defaultPrevented) target.indeterminate = true;

    if (type === 'submit' && !ev.defaultPrevented && lh.fileSubmit && lh.fileSubmit(target, init && init.submitter)) return true;
    if (type === 'keydown' && !ev.defaultPrevented && lh.editKey && lh.editKey(target, init)) return true;

    if (type === 'keydown' && init && init.key === 'Escape' && !ev.defaultPrevented) {
      // an open CloseWatcher of the page takes the key
      if (lh.closeWatcherEscape && lh.closeWatcherEscape()) { }
      else if (hintStack.length) hidePopoverEl(hintStack[hintStack.length - 1], null, false, false, true);
      else if (popoverStack.length) hidePopoverEl(popoverStack[popoverStack.length - 1], null, false, false, true);
      else if (modalDialogs.length) modalDialogs[modalDialogs.length - 1].requestClose();
    }

    if (type === 'click' && !ev.defaultPrevented) {
      invokerAction(target);
      if (resetAction(target)) return true;
      if (lh.fileClick) lh.fileClick(target);
      if (lh.mediaClick) lh.mediaClick(target, init);
    }

    if (type === 'dblclick' && !ev.defaultPrevented && lh.mediaDblClick) lh.mediaDblClick(target);

    if (type === 'click' && modalDialogs.length && init) {
      const top = modalDialogs[modalDialogs.length - 1];
      if (String(lh.getAttr(top, 'closedby') || '').toLowerCase() === 'any') {
        const r = top.getBoundingClientRect();
        const x = init.clientX;
        const y = init.clientY;

        if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) top.requestClose();
      }
    }

    return ev.defaultPrevented;
  }

  ;
  let hoverTarget = null;

  function hoverChain(el) {
    const chain = [];
    for (let e = el; e && lh.nodeType(e) === 1; e = lh.parent(e))
      chain.push(e);

    if (el) chain.push(document);

    return chain;
  }

  const listensFor = (node, type) => {
    const map = node[listenersKey];
    const list = map && map[type];

    return list !== undefined && list.length > 0;
  };

  function hoverEvent(cls, type, bubbles, relatedTarget, init) {
    return trust(new cls(type, Object.assign({ bubbles, cancelable: bubbles, relatedTarget, composed: bubbles }, init)));
  }

  // target null: out of the window. Leaves go innermost first, enters outermost first.
  function moveHover(target, init) {
    const from = hoverTarget;
    if (target === from) return;

    const fromChain = hoverChain(from);
    const toChain = hoverChain(target);
    const common = fromChain.find((el) => toChain.includes(el));
    const left = common ? fromChain.slice(0, fromChain.indexOf(common)) : fromChain;
    const entered = (common ? toChain.slice(0, toChain.indexOf(common)) : toChain).reverse();

    hoverTarget = target;

    const pinit = Object.assign({}, init, mousePointer, { button: -1 });

    // Blink's boundary events: an enter or leave goes to a node entered or left that listens for it, or to each of them
    // when one has a capturing listener for it (a page capturing on document sees one per element entered from outside
    // the page); listeners above them, on the common ancestors or the window, don't count
    const capturing = (nodes, type) => nodes.some((n) => {
      const m = n[listenersKey];
      const l = m && m[type];
      return l !== undefined && l.some((e) => e.capture);
    });

    const boundary = (cls, type, bubbles, node, related, i) => dispatchEvent(node, hoverEvent(cls, type, bubbles, related, i));

    const boundaries = (cls, type, nodes, related, i) => {
      const all = capturing(nodes, type);
      for (const el of nodes)
        if (all || listensFor(el, type)) boundary(cls, type, false, el, related, i);
    };

    if (from) boundary(PointerEvent, 'pointerout', true, from, target, pinit);
    boundaries(PointerEvent, 'pointerleave', left, target, pinit);
    if (target) boundary(PointerEvent, 'pointerover', true, target, from, pinit);
    boundaries(PointerEvent, 'pointerenter', entered, from, pinit);

    if (from) boundary(MouseEvent, 'mouseout', true, from, target, init);
    boundaries(MouseEvent, 'mouseleave', left, target, init);
    if (target) boundary(MouseEvent, 'mouseover', true, target, from, init);
    boundaries(MouseEvent, 'mouseenter', entered, from, init);
  }

  global.__yhHook = function (name, ...args) {
    switch (name) {
      case 'input': return lh.testInput(...args);
      case 'rejection': {
        // true when a listener took it as its own: then the console says nothing
        const ev = trust(new PromiseRejectionEvent('unhandledrejection', { cancelable: true, promise: args[0], reason: args[1] }));

        try {
          dispatchEvent(global, ev);
        } catch (e) { }

        return ev.defaultPrevented;
      }
      case 'listening': {
        const legacy = legacyTypes[args[0]];
        return (listenerCounts[args[0]] || 0) > 0 || (legacy !== undefined && (listenerCounts[legacy] || 0) > 0);
      }
      case 'devtools':
        return lh.devtoolsAgent && lh.devtoolsActive() ? lh.devtoolsAgent(args[0], args[1]) : '';
      case 'devtools-message':
        if (lh.dtHostMessage && lh.dtHostMessage(args[0])) break;
        if (global.DevToolsHost && typeof global.DevToolsHost.onmessage === 'function') global.DevToolsHost.onmessage(args[0]);

        break;
      case 'parsed':
        attachDeclarativeShadowRoots(lh.root());
        if (lh.mediaScan) lh.mediaScan();
        break;
      case 'media':
        if (lh.mediaEvent) lh.mediaEvent(args[0], args[1], args[2], args[3]);
        break;
      case 'mediaconnected':
        if (lh.mediaConnected) lh.mediaConnected(args[0]);
        break;
      case 'audio':
        if (lh.audioEvent) lh.audioEvent(args[0], args[1], args[2], args[3]);
        break;
      case 'fullscreenexit':
        lh.fullscreenExited();
        break;
      case 'paint':
        if (lh.perfPaint) lh.perfPaint();
        break;
      case 'history':
        if (lh.historyTraverse) lh.historyTraverse(args[0]);
        break;
      case 'pip':
        if (lh.pipEvent) lh.pipEvent(args[0]);
        break;
      case 'framefullscreen':
        if (args[1]) {
          if (lh.connected(args[0])) enterFullscreen(args[0]);
        } else if (fullscreenEl === args[0]) leaveFullscreen(true);
        break;
      case 'savepage':
        return lh.savePage ? lh.savePage(args[0], args[1]) : '';
      case 'blob':
        return lh.blobForUrl ? lh.blobForUrl(args[0]) : null;
      case 'script':
        runScript(args[0], false);
        break;
      // the page's focus came to this frame or left it, the view focused (engine move_frame_focus)
      case 'framewindow':
        viewFocused = !!args[0];
        windowFocus(viewFocused);
        break;
      case 'focusleaving':
        focusLeft(args[0], args[1]);
        break;
      case 'focus':
        if (args[1]) focusSeen = true;
        if (args[1] && viewFocused) windowFocus(true);

        focusGot(args[1], args[0]);

        if (isTextField(args[1])) queueSelectionChange(args[1]);
        break;
      case 'mouseleave':
        moveHover(null, null);
        break;
      case 'detach':
        lh.detached = true;
        for (const f of lh.detachHooks)
          f();
        break;
      case 'viewfocus': {
        viewFocused = !!args[0];

        // a page loaded in a focused tab: its window has the focus from the start, with no focus event (Chrome's
        // FocusController stays focused across the navigation)
        if (args[1]) {
          windowFocused = viewFocused;
          break;
        }

        const active = activeIn(document);

        if (viewFocused && !windowFocused) {
          windowFocus(true);
          if (active) focusGot(active, null);
        } else if (!viewFocused && windowFocused) {
          if (active) focusLeft(active, null);
          windowFocus(false);
        }

        break;
      }
      case 'frameloaded':
        lh.frameLoadedForDocument(args[0]);
        break;
      case 'frameloadevent':
        // a frame's document fired its load later than its parse ended (frame_loaded() for those that did not)
        dispatchOwn(args[0], trust(new Event('load')));
        lh.frameLoadedForDocument(args[0]);
        break;
      case 'interactive':
        // the parser has finished; deferred and module scripts run next
        if (readyState !== 'loading') break;

        readyState = 'interactive';
        if (lh.navPhase) lh.navPhase('interactive');
        dispatchEvent(document, trust(new Event('readystatechange')));
        break;
      case 'domcontentloaded':
        if (readyState === 'loading') {
          readyState = 'interactive';
          if (lh.navPhase) lh.navPhase('interactive');
          dispatchEvent(document, trust(new Event('readystatechange')));
        }

        if (lh.navPhase) lh.navPhase('dclStart');
        dispatchEvent(document, trust(new Event('DOMContentLoaded', { bubbles: true })));
        if (lh.navPhase) lh.navPhase('dclEnd');

        // one still loading in the background fires from the 'sheetload' hook; the parser's preloads start loading now
        for (const l of stylesheetLinks(lh.root())) {
          if (lh.sheetPending(l)) continue;

          if (
            lh.tagName(l) === 'link' &&
            !/(^|\s)stylesheet(\s|$)/i.test(lh.getAttr(l, 'rel') || '') &&
            lh.restartPreload(l)
          ) {
            continue;
          }

          fireStylesheetLoad(l);
        }

        lh.treeWatch(WATCH.loaded, true);
        scheduleObserverCheck();
        break;
      case 'load':
        if (readyState === 'complete') break;

        if (loadDelays > 0 || framesLoading()) {
          if (!loadHeld) {
            loadHeld = true;
            loadCap = lh.setTask(() => {
              loadCap = 0;
              loadHeld = false;
              fireDocumentLoad();
            }, 10000, false);
          }
          break;
        }

        fireDocumentLoad();
        break;
      case 'layout':
        queueObserverChecks();
        break;
      case 'frame':
        scheduleObserverCheck();
        break;
      case 'scroll':
        queueScrollEvents(document);
        break;
      case 'elscroll':
        queueScrollEvents(args[0]);
        break;
      case 'styleloads':
        // <style> elements the engine put in the document by itself
        for (const l of lh.takeStyleLoads(!!listenerCounts.load || heardAtTop('load')))
          fireStylesheetLoad(l);
        break;
      case 'sheetload': {
        // (link, ok): fires once per loaded href
        const link = args[0];

        if (args[1]) {
          link._loadFired = false;
          fireStylesheetLoad(link);
        } else {
          link._loadFired = true;
          dispatchOwn(link, trust(new Event('error')));
        }

        break;
      }
      case 'resize':
        dispatchEvent(global, trust(new UIEvent('resize')));

        if (lh.viewportResized) lh.viewportResized();
        queueObserverChecks();
        for (const m of [...mediaQueryLists])
          m._check();
        break;
      case 'mediafeatures':
        for (const m of [...mediaQueryLists])
          m._check();
        break;
      case 'titlebararea':
        lh.titlebarArea(...args);
        break;
      case 'framemessage': {
        // (data, sender origin, its iframe if it's below this window, else how many levels above it is)
        const source = typeof args[2] === 'number' ? lh.ancestorWindow(args[2]) : args[2] ? iframeWindow(args[2]) : null;
        const ports = (args[3] || []).map(p => typeof p === 'number' ? lh.remotePort(p) : p);

        let data;
        try {
          data = lh.bridgedData(args[0], ports);
        } catch (e) {
          dispatchEvent(global, trust(new MessageEvent('messageerror', { origin: args[1], source })));
          break;
        }

        dispatchEvent(global, trust(new MessageEvent('message', { data, origin: args[1], source, ports })));
        break;
      }
      case 'portmessage': {
        const p = lh.remotePorts.get(args[0]);

        if (!p || !p._fromRemote) break;
        const ports = (args[2] || []).map(lh.remotePort);

        let data;
        try {
          data = lh.bridgedData(args[1], ports);
        } catch (e) {
          dispatchEvent(p, trust(new MessageEvent('messageerror')));
          break;
        }

        p._fromRemote(data, ports);
        break;
      }
      case 'visibility':
        visible = !!args[0];

        if (lh.perfVisibility) lh.perfVisibility(visible);
        if (!visible && lh.releaseWakeLocks) lh.releaseWakeLocks();

        dispatchEvent(document, trust(new Event('visibilitychange')));
        break;
      case 'canvaslost':
        if (lh.canvasesLost) lh.canvasesLost();
        break;
      case 'net': {
        const handler = netHandlers.get(args[0]);
        if (handler && handler[args[1]]) handler[args[1]](...args.slice(2));
        break;
      }
      case 'workerinit':
        if (workerInit) {
          const init = workerInit;
          workerInit = null;
          init(args[0], args[1]);

          workerMessage = global.__yhWorkerMessage || null;
          workerError = global.__yhWorkerError || null;

          delete global.__yhWorkerMessage;
          delete global.__yhWorkerError;
        }
        break;
      case 'capture':
        if (lh.captureEvent) lh.captureEvent(...args);
        break;
      case 'speech':
        if (lh.speechEvent) lh.speechEvent(args[0], args[1], args[2], args[3]);
        break;
      case 'broadcast':
        if (lh.broadcastEvent) lh.broadcastEvent(args[0], args[1]);
        break;
      case 'lock':
        lh.lockEvent(args[0], args[1], args[2]);
        break;
      case 'window':
        if (lh.windowEvent) lh.windowEvent(args[0], args[1], args[2], args[3]);
        break;
      case 'recorder':
        if (lh.recorderEvent) lh.recorderEvent(...args);
        break;
      case 'vcodec':
        if (lh.vcodecEvent) lh.vcodecEvent(...args);
        break;
      case 'rtc':
        if (lh.rtcEvent) lh.rtcEvent(args[0], args[1], args[2], args[3], args[4], args[5], args[6]);
        break;
      case 'print':
        lh.dispatch(global, trust(new Event(args[0] ? 'beforeprint' : 'afterprint')));
        break;
      case 'colorchosen':
        if (lh.colorChosen) lh.colorChosen(args[0], args[1]);
        break;
      case 'fileschosen':
        if (lh.filesChosen) lh.filesChosen(args[0], args[1]);
        break;
      // returns the drop effect: 0 none, 1 copy, 2 move, 3 link
      case 'osdrag':
        return lh.osDrag ? lh.osDrag(...args) : 0;
      case 'workletprocess':
        return lh.workletProcess ? lh.workletProcess(...args) : null;
      case 'textinput':
        return lh.editText ? !!lh.editText(args[0]) : false;
      case 'selectionchange':
        if (lh.selectionChanged) lh.selectionChanged();
        break;
      case 'capturestop':
        if (lh.captureStopAll) lh.captureStopAll();
        break;
      case 'permissionevent':
        if (lh.permissionEvent) lh.permissionEvent(...args);
        break;
      case 'webauthn':
        if (lh.webauthnEvent) lh.webauthnEvent(args[0], args[1]);
        break;
      case 'embed':
        if (lh.embedReceive) lh.embedReceive(args[0], args[1]);
        break;
      case 'embedrespond':
        if (lh.embedRespond) lh.embedRespond(args[0], args[1], args[2]);
        break;
      case 'embedselect':
        if (lh.embedSelect) lh.embedSelect(args[0]);
        break;
      case 'workermessage':
        if (workerMessage) workerMessage(args[0]);
        break;
      case 'image': {
        // (url, ok) or ([urls], [oks]); all elements are found before a load handler can change the DOM
        const urls = Array.isArray(args[0]) ? args[0] : [args[0]];
        const oks = Array.isArray(args[0]) ? args[1] : [args[1]];
        const events = [];

        for (let i = 0; i < urls.length; i++) {
          const url = urls[i];
          const ok = oks[i];

          for (const img of [...imagesFor(url), ...detachedImages]) {
            if (imageUrl(img) !== url || img._complete === true) continue;

            img._complete = true;
            img._failed = !ok;

            if (ok) {
              const sz = imageNaturalOf(img, url);
              if (sz[0] > 0) img._natural = sz;
            }

            detachedImages.delete(img);
            events.push(img, ok);
          }
        }

        for (let i = 0; i < events.length; i += 2)
          dispatchOwn(events[i], trust(new Event(events[i + 1] ? 'load' : 'error')));

        break;
      }
    }
  };

  // the URL the engine loads: srcset and <picture> chosen by the device pixel ratio (a 2x candidate at 1.25), else src;
  // null without either
  function imageUrl(img) {
    const cur = lh.imageCurrent(img);
    if (cur) return resolveUrl(cur[0]);

    const src = lh.getAttr(img, 'src');
    return src === null ? null : resolveUrl(src);
  }

  // the image's size divided by the density of its srcset candidate
  function imageNaturalOf(img, url) {
    const sz = lh.imageSize(url);
    const cur = lh.imageCurrent(img);
    const density = cur && cur[1] > 0 ? cur[1] : 1;
    return density === 1 ? sz : [Math.round(sz[0] / density), Math.round(sz[1] / density)];
  }

  function imageNatural(img) {
    if (img._natural) return img._natural;

    const url = imageUrl(img);
    if (url === null || img._failed || (lh.getAttr(img, 'src') === '' && !lh.imageCurrent(img))) return [0, 0];

    const sz = imageNaturalOf(img, url);
    return sz[0] > 0 ? sz : [0, 0];
  }

  // The images by the URL each loads, rebuilt once an image is added, removed or changes its source: a map adds and
  // removes tiles all along, so each tile's load event rebuilt it. Sources come in one call and resolve once per base
  // (resolveUrl read document.baseURI and made a URL for each of ~440 images per event).
  let imgIndex = null;
  let imgIndexGen = -1;
  let imgUrlBase = null;
  let imgUrls = new Map();

  function imagesFor(url) {
    const gen = lh.imgGeneration();
    if (!imgIndex || gen !== imgIndexGen) {
      imgIndex = new Map();
      const base = document.baseURI;

      if (base !== imgUrlBase || imgUrls.size > 4096) {
        imgUrls = new Map();
        imgUrlBase = base;
      }

      const sources = lh.imageSources();
      for (let i = 0; i < sources.length; i += 2) {
        const img = sources[i];
        const src = sources[i + 1];

        if (src === null) continue;

        // data: URLs aren't kept: they may be big, and resolve without parsing
        let u = src.startsWith('data:') ? resolveUrl(src) : imgUrls.get(src);

        if (u === undefined) {
          try {
            u = new URL(src, base).href;
          } catch (e) {
            u = src;
          }
          imgUrls.set(src, u);
        }

        let list = imgIndex.get(u);
        if (!list) imgIndex.set(u, list = []);
        list.push(img);
      }

      imgIndexGen = gen;
    }

    return imgIndex.get(url) || [];
  }

  const mediaQueryLists = new Set();
  const netHandlers = new Map();

  // for the other DOM files: the engine removes the __yh* globals after setup
  Object.assign(lh, {
    mediaQueryLists,
    netHandlers,
    ComputedStyle,
    handlerSlot,
    hasListeners,
    trust,
    resolveUrl,
    defineHandlers,
    handlerTypes,
    makeNodeList,
    serializeHTML: serialize,
    serializeShadow,
    customElementRegistry,
    lightParent,
    formAssociatedNames,
    dispatchEvent
  });

  lh.cssom = {
    canonicalCalcSize,
    mapOf,
    parseDecls,
    serializeDecls,
    setLonghands,
    shorthandLonghands,
    kebab,
    camel,
    isIndexKey,
    sheetChanged,
    Animation,
    CSSStyleDeclaration
  };

  Object.assign(global, {
    ToggleEvent, CommandEvent, Touch, Event, CustomEvent, UIEvent, MouseEvent, PointerEvent, WheelEvent, FocusEvent,
    KeyboardEvent, InputEvent, TextEvent, ProgressEvent, ErrorEvent, PromiseRejectionEvent, TransitionEvent, AnimationEvent,
    PageTransitionEvent, SubmitEvent, HashChangeEvent, PopStateEvent, MessageEvent, StorageEvent, TouchEvent,
    EventTarget, Node, Element, HTMLElement: HTMLElementCtor, CharacterData, Text, Comment, DocumentFragment, ShadowRoot,
    DocumentType, Document, HTMLDocument, XMLDocument, Attr, NamedNodeMap, DOMTokenList, CSSStyleDeclaration, CSSStyleSheet,
    DOMRect, DOMRectReadOnly, DOMParser, XMLSerializer,
    Range, NodeFilter, NodeIterator, TreeWalker, MutationObserver, IntersectionObserver, IntersectionObserverEntry,
    ResizeObserver, ResizeObserverEntry, ResizeObserverSize, ReportingObserver, DOMStringMap,
    HTMLAnchorElement, HTMLAreaElement, HTMLImageElement, HTMLScriptElement, HTMLStyleElement, HTMLLinkElement, HTMLMetaElement,
    HTMLBaseElement, HTMLTitleElement, HTMLBodyElement, HTMLHtmlElement, HTMLHeadElement, HTMLDivElement, HTMLSpanElement,
    HTMLParagraphElement, HTMLHeadingElement,
    HTMLBRElement, HTMLHRElement, HTMLPreElement, HTMLQuoteElement, HTMLUListElement, HTMLOListElement, HTMLLIElement,
    HTMLDListElement, HTMLTableElement, HTMLTableSectionElement, HTMLTableRowElement, HTMLTableCellElement,
    HTMLTableCaptionElement, HTMLTableColElement,
    HTMLLabelElement, HTMLFormElement, HTMLInputElement, HTMLTextAreaElement, HTMLButtonElement, HTMLSelectElement,
    HTMLOptionElement, HTMLOptGroupElement, HTMLFieldSetElement, HTMLLegendElement, HTMLOutputElement, HTMLProgressElement,
    HTMLMeterElement, HTMLDataListElement,
    HTMLIFrameElement, HTMLEmbedElement, HTMLObjectElement, HTMLMediaElement, HTMLVideoElement, HTMLAudioElement,
    HTMLSourceElement, HTMLTrackElement, HTMLPictureElement, HTMLCanvasElement, HTMLTemplateElement, HTMLSlotElement,
    HTMLDialogElement, HTMLDetailsElement, HTMLTimeElement, HTMLDataElement,
    HTMLModElement, HTMLMapElement, HTMLMenuElement, HTMLFontElement, HTMLFrameSetElement, HTMLMarqueeElement, HTMLUnknownElement,
    SVGElement, SVGSVGElement, SVGGraphicsElement, SVGGeometryElement, SVGCircleElement, SVGEllipseElement, SVGLineElement,
    SVGPathElement, SVGPolygonElement, SVGPolylineElement, SVGRectElement, SVGGElement, SVGDefsElement, SVGUseElement,
    SVGImageElement, SVGForeignObjectElement, SVGSwitchElement, SVGTextContentElement, SVGTextElement, SVGTSpanElement,
    SVGSymbolElement, SVGLinearGradientElement, SVGRadialGradientElement, SVGStopElement, SVGClipPathElement, SVGMaskElement,
    SVGPatternElement, SVGMarkerElement, SVGFilterElement, SVGAElement, SVGAnimatedString,
    customElements, CustomElementRegistry, document, Animation, AnimationEffect, KeyframeEffect, AnimationTimeline,
    DocumentTimeline, ScrollTimeline, ViewTimeline, AnimationPlaybackEvent, MutationRecord,
  });

  global.HTMLCollection = HTMLCollection;
  global.NodeList = NodeList;
  global.RadioNodeList = RadioNodeList;
  global.HTMLOptionsCollection = HTMLOptionsCollection;
  global.HTMLFormControlsCollection = HTMLFormControlsCollection;
  global.DOMStringList = DOMStringList;
  global.StyleSheetList = StyleSheetList;
  global.CSSRuleList = Array;

  global.Image = function (w, h) {
    const img = document.createElement('img');

    if (w !== undefined) img.setAttribute('width', w);
    if (h !== undefined) img.setAttribute('height', h);

    return img;
  };

  global.Image.prototype = HTMLImageElement.prototype;

  global.Audio = function (src) {
    const a = document.createElement('audio');
    if (src) a.setAttribute('src', src);

    return a;
  };

  global.Audio.prototype = HTMLAudioElement.prototype;

  global.Option = function (text, value, defaultSelected, selected) {
    const o = document.createElement('option');

    if (text !== undefined) o.textContent = text;
    if (value !== undefined) o.setAttribute('value', value);
    if (defaultSelected) o.setAttribute('selected', '');
    if (!selected !== !defaultSelected) o.selected = !!selected;

    return o;
  };

  global.Option.prototype = HTMLOptionElement.prototype;

  const knownInputTypes = new Set([
    'text', 'search', 'url', 'tel', 'email', 'password',
    'date', 'month', 'week', 'time', 'datetime-local',
    'number', 'range', 'color', 'checkbox', 'radio', 'file',
    'submit', 'image', 'reset', 'button', 'hidden'
  ]);

  const validationMessages = {
    valueMissing: 'Please fill out this field.',
    typeMismatch: 'Please enter a valid value.',
    patternMismatch: 'Please match the requested format.',
    tooLong: 'Please shorten this text.',
    tooShort: 'Please lengthen this text.',
    rangeUnderflow: 'Value must be greater than or equal to the minimum.',
    rangeOverflow: 'Value must be less than or equal to the maximum.',
    stepMismatch: 'Please enter a valid value.',
    badInput: 'Please enter a valid value.',
    customError: '',
  };

  function isFormControl(el) {
    return el && el.nodeType === 1 && ['input', 'select', 'textarea', 'button'].includes(el.localName);
  }

  function controlTypeOf(el) {
    return el.localName === 'input' ? el.type : el.localName;
  }

  function willValidateControl(el) {
    const t = controlTypeOf(el);

    if (el.localName === 'button' && t !== 'submit') return false;
    if (el.localName === 'input' && ['hidden', 'reset', 'button', 'image'].includes(t)) return false;

    if (
      el.hasAttribute('readonly') &&
      (el.localName === 'textarea' ||
        (el.localName === 'input' && !['checkbox', 'radio', 'file', 'range', 'color'].includes(t)))
    ) {
      return false;
    }

    if (el.disabled) return false;

    for (let p = el.parentElement; p; p = p.parentElement) {
      if (p.localName === 'datalist') return false;

      if (p.localName === 'fieldset' && p.hasAttribute('disabled')) {
        const legend = p.querySelector(':scope > legend');
        if (!legend || !legend.contains(el)) return false;
      }
    }

    return true;
  }

  function validityFlags(el) {
    const f = {
      valueMissing: false,
      typeMismatch: false,
      patternMismatch: false,
      tooLong: false,
      tooShort: false,
      rangeUnderflow: false,
      rangeOverflow: false,
      stepMismatch: false,
      badInput: false,
      customError: !!el._customError
    };

    if (!willValidateControl(el)) return f;

    const t = controlTypeOf(el);
    const required = el.hasAttribute('required');

    if (el.localName === 'select') {
      if (required) {
        const sel = el.selectedIndex;
        f.valueMissing = sel < 0 || (sel === 0 && el.options[0] && el.options[0].getAttribute('value') === '' && !el.multiple);
      }

      return f;
    }

    if (t === 'checkbox') {
      f.valueMissing = required && !el.checked;
      return f;
    }

    if (t === 'radio') {
      if (required) {
        if (!el.name) f.valueMissing = !el.checked;
        else {
          const scope = el.form || document;
          const group = [...scope.querySelectorAll('input[type=radio]')].filter(r => r.name === el.name);

          f.valueMissing = !group.some(r => r.checked);
        }
      }

      return f;
    }

    if (t === 'file') {
      f.valueMissing = required && !(el.files && el.files.length);
      return f;
    }

    const v = String(el.value);

    if (required && v === '') f.valueMissing = true;
    if (v === '') return f;

    if (t === 'email') {
      f.typeMismatch = !/^[a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(v);
    } else if (t === 'url') {
      try {
        const u = new URL(v);
        f.typeMismatch = !u.protocol;
      } catch (e) {
        f.typeMismatch = true;
      }
    } else if (t === 'number' || t === 'range') {
      if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(v)) {
        f.badInput = t === 'number';
      }

      const n = +v;

      if (!f.badInput) {
        const min = el.getAttribute('min');
        const max = el.getAttribute('max');

        if (min !== null && min.trim() !== '' && !isNaN(+min)) f.rangeUnderflow = n < +min;
        if (max !== null && max.trim() !== '' && !isNaN(+max)) f.rangeOverflow = n > +max;

        const rule = fieldStep(el, t);
        if (rule) f.stepMismatch = !Number.isInteger(stepsFrom(rule, n));
      }
    }

    if (el.hasAttribute('pattern') && ['text', 'search', 'url', 'tel', 'email', 'password'].includes(t)) {
      try {
        f.patternMismatch = !new RegExp('^(?:' + el.getAttribute('pattern') + ')$', 'v').test(v);
      } catch (e) {
        f.patternMismatch = false;
      }
    }

    // only what the user typed is too long or too short, not a value the page gave
    if (!el._userEdited) return f;

    const max = el.getAttribute('maxlength');
    const min = el.getAttribute('minlength');

    if (max !== null && +max >= 0 && v.length > +max) f.tooLong = true;
    if (min !== null && +min > 0 && v.length > 0 && v.length < +min) f.tooShort = true;

    return f;
  }

  class ValidityState {
    constructor() {
      throw new TypeError('Illegal constructor');
    }
  }

  for (const k of [
    'valueMissing', 'typeMismatch', 'patternMismatch', 'tooLong', 'tooShort', 'rangeUnderflow', 'rangeOverflow',
    'stepMismatch', 'badInput', 'customError', 'valid'
  ]) {
    defProp(ValidityState.prototype, k, {
      get() { return !!(this._flags && this._flags[k]); },
      enumerable: true,
      configurable: true
    });
  }

  defProp(global, 'ValidityState', { value: ValidityState, writable: true, configurable: true });

  function validityStateOf(el) {
    const f = validityFlags(el);

    const flags = { valid: !Object.keys(f).some(k => f[k]) };
    for (const k of Object.keys(f))
      flags[k] = f[k];

    const state = Object.create(ValidityState.prototype);
    defProp(state, '_flags', { value: flags });

    return Object.freeze(state);
  }

  function validationMessageOf(el) {
    if (el._customError) return el._customError;

    const f = validityFlags(el);

    for (const k of [
      'valueMissing', 'typeMismatch', 'patternMismatch', 'tooLong', 'tooShort', 'rangeUnderflow', 'rangeOverflow',
      'stepMismatch', 'badInput'
    ]) {
      if (f[k]) return validationMessages[k];
    }

    return '';
  }

  function checkControlValidity(el, report) {
    if (!willValidateControl(el)) return true;

    if (validityStateOf(el).valid) return true;
    if (report) dispatchEvent(el, trust(new Event('invalid', { cancelable: true })));

    return false;
  }

  for (const C of [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLButtonElement]) {
    defProp(C.prototype, 'validity', { configurable: true, get() { return validityStateOf(this); } });
    defProp(C.prototype, 'validationMessage', {
      configurable: true,
      get() {
        return willValidateControl(this) ? validationMessageOf(this) : '';
      }
    });
    defProp(C.prototype, 'willValidate', { configurable: true, get() { return willValidateControl(this); } });

    C.prototype.checkValidity = function () { return checkControlValidity(this, true); };
    C.prototype.reportValidity = function () { return checkControlValidity(this, true); };

    C.prototype.setCustomValidity = function (message) {
      this._customError = String(message);
      lh.setPseudoClass(this, 'custom-invalid', this._customError !== '');
    };
  }

  defProp(HTMLInputElement.prototype, 'type', {
    configurable: true,
    get() {
      const t = (lh.getAttr(this, 'type') || '').toLowerCase();
      return knownInputTypes.has(t) ? t : 'text';
    },
    set(v) { attrSet(this, 'type', v); }
  });

  HTMLFormElement.prototype.checkValidity = function () {
    let ok = true;

    for (const el of [...this.elements])
      if (isFormControl(el) && !checkControlValidity(el, true)) ok = false;

    return ok;
  };

  HTMLFormElement.prototype.reportValidity = function () {
    let ok = true;

    for (const el of [...this.elements])
      if (isFormControl(el) && !checkControlValidity(el, true)) ok = false;

    return ok;
  };

  HTMLFormElement.prototype.requestSubmit = function (submitter) {
    // a form asked to be sent shows which of its controls are wrong, as one the user tried to send does
    if (!this.noValidate) {
      for (const el of [...this.elements])
        if (isFormControl(el)) lh.setPseudoClass(el, 'user-interacted', true);
    }

    if (!this.noValidate && !this.checkValidity()) return;

    if (
      dispatchEvent(this, trust(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: submitter || null }))) &&
      !(lh.fileSubmit && lh.fileSubmit(this, submitter || null))
    ) {
      lh.submitForm(this, submitter || null);
    }
  };

  const protos = {
    '*': HTMLUnknownElement.prototype, '*-': HTMLElement.prototype, '#text': Text.prototype, '#comment': Comment.prototype,
    '#fragment': DocumentFragment.prototype,
    a: HTMLAnchorElement.prototype, area: HTMLAreaElement.prototype, img: HTMLImageElement.prototype,
    script: HTMLScriptElement.prototype, style: HTMLStyleElement.prototype, link: HTMLLinkElement.prototype,
    meta: HTMLMetaElement.prototype, base: HTMLBaseElement.prototype, title: HTMLTitleElement.prototype,
    body: HTMLBodyElement.prototype, html: HTMLHtmlElement.prototype, head: HTMLHeadElement.prototype,
    div: HTMLDivElement.prototype, span: HTMLSpanElement.prototype, p: HTMLParagraphElement.prototype,
    br: HTMLBRElement.prototype, hr: HTMLHRElement.prototype, pre: HTMLPreElement.prototype,
    blockquote: HTMLQuoteElement.prototype, q: HTMLQuoteElement.prototype,
    ul: HTMLUListElement.prototype, ol: HTMLOListElement.prototype, li: HTMLLIElement.prototype, dl: HTMLDListElement.prototype,
    table: HTMLTableElement.prototype, thead: HTMLTableSectionElement.prototype, tbody: HTMLTableSectionElement.prototype,
    tfoot: HTMLTableSectionElement.prototype, tr: HTMLTableRowElement.prototype, td: HTMLTableCellElement.prototype,
    th: HTMLTableCellElement.prototype, caption: HTMLTableCaptionElement.prototype, col: HTMLTableColElement.prototype,
    colgroup: HTMLTableColElement.prototype,
    label: HTMLLabelElement.prototype, form: HTMLFormElement.prototype, input: HTMLInputElement.prototype,
    textarea: HTMLTextAreaElement.prototype, button: HTMLButtonElement.prototype, select: HTMLSelectElement.prototype,
    option: HTMLOptionElement.prototype, optgroup: HTMLOptGroupElement.prototype, fieldset: HTMLFieldSetElement.prototype,
    legend: HTMLLegendElement.prototype, output: HTMLOutputElement.prototype, progress: HTMLProgressElement.prototype,
    meter: HTMLMeterElement.prototype, datalist: HTMLDataListElement.prototype,
    iframe: HTMLIFrameElement.prototype, embed: HTMLEmbedElement.prototype, object: HTMLObjectElement.prototype,
    video: HTMLVideoElement.prototype, audio: HTMLAudioElement.prototype, source: HTMLSourceElement.prototype,
    track: HTMLTrackElement.prototype, picture: HTMLPictureElement.prototype, canvas: HTMLCanvasElement.prototype,
    template: HTMLTemplateElement.prototype, slot: HTMLSlotElement.prototype, dialog: HTMLDialogElement.prototype,
    details: HTMLDetailsElement.prototype, time: HTMLTimeElement.prototype, data: HTMLDataElement.prototype,
    ins: HTMLModElement.prototype, del: HTMLModElement.prototype, map: HTMLMapElement.prototype, menu: HTMLMenuElement.prototype,
    font: HTMLFontElement.prototype, frameset: HTMLFrameSetElement.prototype, marquee: HTMLMarqueeElement.prototype,
    svg: SVGSVGElement.prototype,
  };

  for (const t of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
    protos[t] = HTMLHeadingElement.prototype;

  // <a> and <style> in SVG keep the HTML prototype
  for (const t in svgProtos)
    if (!protos[t]) protos[t] = svgProtos[t].prototype;

  for (const t of [
    'section', 'article', 'nav', 'aside', 'header', 'footer', 'main', 'address', 'figure', 'figcaption', 'summary',
    'b', 'i', 'u', 's', 'em', 'strong', 'small', 'code', 'kbd', 'samp', 'var', 'cite', 'abbr', 'dfn', 'mark',
    'sub', 'sup', 'bdi', 'bdo', 'ruby', 'rt', 'rp', 'wbr', 'noscript', 'dt', 'dd',
    'center', 'strike', 'tt', 'big', 'nobr', 'acronym', 'hgroup', 'search'
  ]) {
    protos[t] = HTMLElement.prototype;
  }

  lh.svgParts = { bbox: svgBBox, transform: svgTransform, num: svgNum, textWidth: svgTextWidth, protos };
  lh.docInit(() => lh.setProtos(protos));
})(globalThis);
