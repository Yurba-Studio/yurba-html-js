// Comes after every interface file, whose fields it hides and whose functions it makes print as native, and before
// the generated 27-29, which use lh.sourceOf. 08-devtools.js keeps the original toString.
'use strict';
(function (global) {
  const lh = global.__yh;
  const getOwn = Object.getOwnPropertyDescriptor;

  // Chrome's objects keep their state internal: Object.keys(new MouseEvent('x')) is ['isTrusted'].
  // Every this._name assignment in an interface's own code gets a hiding accessor (23-shape.js);
  // events and the on* handlers of event targets get their public fields as prototype attributes.
  const sourceOf = Function.prototype.call.bind(Function.prototype.toString);
  // the real source after toString prints ours as native (27-conform.js)
  lh.sourceOf = sourceOf;

  const internalWrite = /\bthis\.(_[A-Za-z0-9_$]*)\s*(?:=(?!=)|[-+|&]=|\|\|=|&&=|\?\?=)/g;
  const publicWrite = /\bthis\.([A-Za-z][A-Za-z0-9_$]*)\s*=(?!=)|\blh\.ro\(this, '([A-Za-z][A-Za-z0-9_$]*)'\)\.\2\s*=(?!=)/g;

  // tested with `in`, so an accessor on the prototype would answer for every instance
  const keepOwn = new Set(['_canvasId']);

  function sourcesOf(C) {
    const out = [];

    const add = (fn) => {
      if (typeof fn === 'function') {
        try {
          out.push(sourceOf(fn));
        } catch (e) { }
      }
    };

    add(C);

    for (const k of Reflect.ownKeys(C.prototype)) {
      if (k === 'constructor') continue;
      const d = getOwn(C.prototype, k);

      if (d) {
        add(d.value);
        add(d.get);
        add(d.set);
      }
    }

    return out.filter(s => !s.endsWith('{ [native code] }'));
  }

  const swept = new Set();

  function hideState(C) {
    if (typeof C !== 'function' || !C.prototype || typeof C.prototype !== 'object' || swept.has(C)) return;

    swept.add(C);

    // a replaced global (InputEvent in 13-editing.js) still runs its base's constructor
    hideState(Object.getPrototypeOf(C));

    const sources = sourcesOf(C);
    if (!sources.length) return;

    for (const src of sources) {
      for (const m of src.matchAll(internalWrite))
        if (!keepOwn.has(m[1])) lh.hideField(C.prototype, m[1]);
    }

    const isEvent = global.Event && (C === global.Event || global.Event.prototype.isPrototypeOf(C.prototype));
    const isTarget = global.EventTarget && global.EventTarget.prototype.isPrototypeOf(C.prototype);
    const isAudioNode = global.AudioNode && global.AudioNode.prototype.isPrototypeOf(C.prototype);

    if (!isEvent && !isTarget) return;

    const names = [];
    // this.x = v, or lh.ro(this, 'x').x = v for a read-only attribute (01-core.js lh.ro)
    for (const m of sourceOf(C).matchAll(publicWrite)) {
      const n = m[1] || m[2];
      if (isEvent || isAudioNode || /^on[a-z]+$/.test(n)) names.push(n);
    }

    for (const n of (isEvent && lh.stateFields[C.name]) || []) {
      if (n[0] === '_') lh.hideField(C.prototype, n);
      else names.push(n);
    }

    lh.idlAttributes(C, names);
  }

  // set from outside the interface's own code
  const assignedElsewhere = {
    Range: ['_ref'],
    MessagePort: ['_fromRemote', '_bridge', '_toLink', '_started', '_queue'],
    CanvasRenderingContext2D: ['_canvas', '_id', '_attrs'],
    WebGLRenderingContext: [
      '_id', '_w', '_h', '_bitmap', '_canvas', '_v', '_attrs', '_lost', '_program', '_exts', '_unit', '_unpack', '_objs',
      '_intAttribs',
    ],
    WebGL2RenderingContext: [
      '_id', '_w', '_h', '_bitmap', '_canvas', '_v', '_attrs', '_lost', '_program', '_exts', '_unit', '_unpack', '_objs',
      '_intAttribs',
    ],
  };

  // objects made before this file ran: internal fields lose enumerability, public ones move behind the new accessors
  function rehome(obj) {
    if (!obj || typeof obj !== 'object') return;
    for (const k of Object.keys(obj)) {
      if (k[0] === '_') {
        Object.defineProperty(obj, k, { enumerable: false });
        continue;
      }

      let p = Object.getPrototypeOf(obj);
      let d;
      while (p && !(d = getOwn(p, k)))
        p = Object.getPrototypeOf(p);

      if (d && d.set && d.configurable) {
        const v = obj[k];
        delete obj[k];
        obj[k] = v;
      }
    }
  }

  function rehomeSingletons() {
    const nav = global.navigator;
    for (const o of [
      nav && nav.serviceWorker,
      nav && nav.mediaDevices,
      global.speechSynthesis,
      global.getSelection && global.getSelection(),
    ]) {
      try {
        rehome(o);
      } catch (e) { }
    }
  }

  if (lh.hideField) {
    for (const k of Object.getOwnPropertyNames(global)) {
      if (!/^[A-Z]/.test(k)) continue;

      const d = getOwn(global, k);
      if (d && typeof d.value === 'function') hideState(d.value);
    }

    // classes only lh can reach
    for (const k of Object.keys(lh))
      if (/^[A-Z]/.test(k) && typeof lh[k] === 'function') hideState(lh[k]);

    for (const [name, keys] of Object.entries(assignedElsewhere)) {
      const C = global[name];
      if (typeof C === 'function' && C.prototype) {
        for (const key of keys)
          lh.hideField(C.prototype, key);
      }
    }

    // these getters need a document, which the snapshot lacks
    lh.docInit(rehomeSingletons);

    // Event fields are accessors over its state (the constructor fills it directly)
    lh.eventShaped = !!(global.Event && getOwn(global.Event.prototype, 'type') && getOwn(global.Event.prototype, '_stop'));
  }

  if (!lh.functionToString) return;

  function rename(fn, name) {
    if (fn.name === name) return;

    try {
      Object.defineProperty(fn, 'name', { value: name, configurable: true });
    } catch (e) { }
  }

  // hidden fields keep the names they have: no page sees them
  function nameMembers(o) {
    for (const k of Reflect.ownKeys(o)) {
      if (k === 'constructor' || k[0] === '_') continue;

      const d = getOwn(o, k);
      if (!d) continue;

      const name = typeof k === 'symbol' ? '[' + (k.description || '') + ']' : k;
      if (typeof d.get === 'function' && !d.get.name.startsWith('get ')) rename(d.get, 'get ' + name);
      if (typeof d.set === 'function' && !d.set.name.startsWith('set ')) rename(d.set, 'set ' + name);
      if (
        typeof d.value === 'function' &&
        typeof k === 'string' &&
        !/^[A-Z]/.test(k) &&
        (d.value.name === '' || d.value.name === 'value')
      ) {
        rename(d.value, name);
      }
    }
  }

  const seen = new Set();

  function visit(o) {
    if (!o || (typeof o !== 'object' && typeof o !== 'function') || seen.has(o)) return;
    seen.add(o);

    nameMembers(o);
  }

  function visitAll() {
    visit(global);
    for (const k of Object.getOwnPropertyNames(global)) {
      if (!/^[A-Z]/.test(k)) continue;

      const d = getOwn(global, k);
      const C = d && d.value;
      if (typeof C !== 'function') continue;

      visit(C);
      visit(C.prototype);
    }

    seen.clear();
  }

  // without lh.sourceOf nothing below wraps them
  if (!lh.sourceOf) visitAll();

  // .length is the IDL's count of required arguments; our functions often declare optional ones
  const lengths = {
    window: {
      setTimeout: 1, setInterval: 1, clearTimeout: 0, clearInterval: 0, getComputedStyle: 1, postMessage: 1, fetch: 1, structuredClone: 1,
      requestIdleCallback: 1, scrollTo: 0, scrollBy: 0, scroll: 0, alert: 0, confirm: 0, prompt: 0, open: 0,
      Event: 1, CustomEvent: 1, UIEvent: 1, MouseEvent: 1, KeyboardEvent: 1, PointerEvent: 1, FocusEvent: 1, InputEvent: 1, WheelEvent: 1,
      CompositionEvent: 1, ErrorEvent: 1, MessageEvent: 1, StorageEvent: 1, IntersectionObserver: 1, URL: 1, URLSearchParams: 0, Blob: 0,
      File: 2, FormData: 0, Headers: 0, Request: 1, Response: 0, TextDecoder: 0, WebSocket: 1, Worker: 1, SharedWorker: 1, EventSource: 1,
      Image: 0, Option: 0, Audio: 0, DOMMatrix: 0, DOMMatrixReadOnly: 0, Path2D: 0, ImageData: 2, FontFace: 2, Notification: 1, Animation:
      0, KeyframeEffect: 1, CloseWatcher: 0, AudioContext: 0
    },
    EventTarget: { addEventListener: 2, removeEventListener: 2 },
    Node: { cloneNode: 0, getRootNode: 0 },
    Element: { toggleAttribute: 1, scrollIntoView: 0, scrollTo: 0, scrollBy: 0, scroll: 0, animate: 1, requestFullscreen: 0 },
    HTMLElement: { focus: 0, showPopover: 0, togglePopover: 0 },
    Document: {
      createElement: 1, createElementNS: 2, createTreeWalker: 1, createNodeIterator: 1, importNode: 1, evaluate: 2, execCommand: 1,
      caretPositionFromPoint: 2, startViewTransition: 0
    },
    DOMTokenList: { toggle: 1, forEach: 1 },
    CSSStyleDeclaration: { setProperty: 2 },
    CSSStyleSheet: { insertRule: 1, addRule: 0 },
    MutationObserver: { observe: 1 },
    ResizeObserver: { observe: 1 },
    XMLHttpRequest: { open: 2, send: 0 },
    URLSearchParams: { has: 1, delete: 1, forEach: 1 },
    FormData: { append: 2, set: 2 },
    CanvasRenderingContext2D: {
      drawImage: 3, fillText: 3, strokeText: 3, getImageData: 4, putImageData: 3, arc: 5, ellipse: 7, setTransform: 0,
      fill: 0, stroke: 0, clip: 0, roundRect: 4
    },
    HTMLCanvasElement: { getContext: 1, toDataURL: 0, toBlob: 1 },
    HTMLMediaElement: { addTextTrack: 1 },
    HTMLInputElement: { setRangeText: 1, stepUp: 0, stepDown: 0 },
    HTMLTextAreaElement: { setRangeText: 1 },
    HTMLSelectElement: { add: 1 },
    HTMLFormElement: { requestSubmit: 0 },
    HTMLDialogElement: { close: 0 },
    Range: { collapse: 0 },
    Selection: { collapse: 1, extend: 1, containsNode: 1, modify: 0, setPosition: 1 },
    History: { pushState: 2, replaceState: 2, go: 0 },
    Navigator: { sendBeacon: 1, vibrate: 1 },
    SubtleCrypto: { deriveBits: 2 },
    IDBFactory: { open: 1 },
    IDBDatabase: { transaction: 1, createObjectStore: 1 },
    IDBObjectStore: { put: 1, add: 1, getAll: 0, getAllKeys: 0, createIndex: 2, openCursor: 0, openKeyCursor: 0, count: 0 },
    IDBIndex: { getAll: 0, getAllKeys: 0, openCursor: 0, openKeyCursor: 0, count: 0 },
    IDBCursor: { continue: 0 },
    CustomElementRegistry: { define: 2 },
    BaseAudioContext: { decodeAudioData: 1 },
    AudioNode: { disconnect: 0 },
    TextEncoder: { encode: 0 },
    TextDecoder: { decode: 0 },
    Blob: { slice: 0 },
    Worker: { postMessage: 1 },
    WebSocket: { close: 0 },
    MediaDevices: { getUserMedia: 0 },
    FontFaceSet: { load: 1, check: 1 },
    XPathEvaluator: { evaluate: 2 },
    WebGLRenderingContext: { bufferData: 3 },
    WebGL2RenderingContext: { bufferData: 3 },
  };

  const statics = { URL: { canParse: 1, parse: 1 }, Response: { json: 1 }, IDBKeyRange: { bound: 2, lowerBound: 1, upperBound: 1 } };

  function fix(holder, name, n) {
    const d = holder && getOwn(holder, name);
    const fn = d && d.value;
    if (typeof fn !== 'function') return;

    try {
      if (fn.length !== n) Object.defineProperty(fn, 'length', { value: n, configurable: true });
    } catch (e) { }

    if (fn.name === '' || (fn.name !== name && /^[A-Z]/.test(name))) rename(fn, name);
  }

  function fixLengths() {
    for (const [iface, members] of Object.entries(lengths)) {
      const C = iface === 'window' ? null : getOwn(global, iface);
      const holder = iface === 'window' ? global : C && typeof C.value === 'function' ? C.value.prototype : null;
      for (const [name, n] of Object.entries(members))
        fix(holder, name, n);
    }

    for (const [iface, members] of Object.entries(statics)) {
      const C = getOwn(global, iface);
      if (C && typeof C.value === 'function') {
        for (const [name, n] of Object.entries(members))
          fix(C.value, name, n);
      }
    }
  }

  fixLengths();
  // history, navigator and some window functions are set up per document
  if (lh.docInit) lh.docInit(fixLengths);

  // Chrome's DOM functions are built-in methods: no prototype property, `new` and `class extends` throw, and its
  // attribute getters and setters work only on an instance (read off a prototype, C.prototype.x, they throw Illegal
  // invocation). Ours are often plain function expressions, which bot checks (CreepJS, Google's) catch, so each such
  // member of an interface (and of window) is swapped for a method that calls it. A prototype is told by its own
  // constructor property, which instances don't have.
  const hasOwn = Object.prototype.hasOwnProperty;
  const notInstance = o => o === null || (typeof o !== 'object' && typeof o !== 'function') || hasOwn.call(o, 'constructor');

  const isOurs = f => {
    try {
      return !sourceOf(f).endsWith('{ [native code] }');
    } catch (e) {
      return false;
    }
  };

  // a function a page could construct: it has a prototype property, and it isn't a class of ours
  const constructible = f => hasOwn.call(f, 'prototype') && f.prototype && Object.getOwnPropertyNames(f.prototype).length <= 1;

  function asMethod(fn, key) {
    return lh.method(fn.name && fn.name !== 'value' ? fn.name : key, fn.length, fn);
  }

  const accessorName = (f, kind, key) => f.name.startsWith(kind) ? f.name : kind + key;

  // The guard is one comparison with the prototype that holds the accessor (what C.prototype.x reads); a getter that
  // throws on another non-instance gets Chrome's error instead of its own. Event dispatch and tree walks read these
  // in hot loops, so nothing more runs on the way to an instance's value.
  function asGetter(get, key, holder) {
    const w = holder ? getOwn({
      get [key]() {
        if (this === holder) throw new TypeError('Illegal invocation');
        try {
          return get.call(this);
        } catch (e) {
          if (notInstance(this)) throw new TypeError('Illegal invocation');
          throw e;
        }
      }
    }, key).get : getOwn({ get [key]() { return get.call(this); } }, key).get;

    rename(w, accessorName(get, 'get ', key));
    return w;
  }

  function asSetter(set, key, holder) {
    const w = holder ? getOwn({
      set [key](v) {
        if (this === holder) throw new TypeError('Illegal invocation');
        set.call(this, v);
      }
    }, key).set
      : getOwn({ set [key](v) { set.call(this, v); } }, key).set;

    rename(w, accessorName(set, 'set ', key));
    return w;
  }

  const shaped = new Set();

  // proto: guard getters and setters against a prototype receiver
  function shapeMembers(o, proto) {
    if (!o || shaped.has(o)) return;

    shaped.add(o);

    for (const k of Object.getOwnPropertyNames(o)) {
      if (k === 'constructor' || k[0] === '_' || /^[A-Z]/.test(k)) continue;

      const d = getOwn(o, k);
      if (!d || !d.configurable) continue;

      if (typeof d.value === 'function') {
        if (isOurs(d.value) && constructible(d.value)) {
          Object.defineProperty(o, k, {
            value: asMethod(d.value, k),
            writable: d.writable,
            enumerable: d.enumerable,
            configurable: true,
          });
        }
        continue;
      }

      const get = d.get;
      const set = d.set;

      // a guarded one (23-shape.js) needs no second guard, only the method shape
      const plan = f => {
        if (typeof f !== 'function' || !isOurs(f)) return null;
        const guard = proto && !sourceOf(f).includes('Illegal invocation');
        return guard || constructible(f) ? { guard } : null;
      };

      const pg = plan(get);
      const ps = plan(set);
      const g = pg ? asGetter(get, k, pg.guard ? o : null) : get;
      const s = ps ? asSetter(set, k, ps.guard ? o : null) : set;

      if (g !== get || s !== set) Object.defineProperty(o, k, { get: g, set: s, enumerable: d.enumerable, configurable: true });
    }
  }

  shapeMembers(global, false);
  for (const k of Object.getOwnPropertyNames(global)) {
    if (!/^[A-Z]/.test(k)) continue;

    const d = getOwn(global, k);
    const C = d && d.value;
    if (typeof C !== 'function' || C === global.Object || C === global.Function) continue;

    shapeMembers(C, false);

    // Node's getters walk the tree in hot loops: they keep their shape, without the prototype check
    if (C.prototype && C !== global.Window) shapeMembers(C.prototype, C !== global.Node);
  }

  shaped.clear();

  // the rest: shapeMembers names what it wraps
  visitAll();

  // Chrome's WebIDL members are enumerable: for (k in document.body) lists every method and attribute; ours, class
  // members, are not
  function enumerableMembers(o) {
    for (const k of Object.getOwnPropertyNames(o)) {
      if (
        k === 'constructor' ||
        k === 'prototype' ||
        k === 'length' ||
        k === 'name' ||
        k === 'caller' ||
        k === 'arguments' ||
        k[0] === '_'
      ) {
        continue;
      }

      const d = getOwn(o, k);
      if (!d || d.enumerable || !d.configurable) continue;

      // the Array methods a list has for our own code; 27-conform lists the ones Chrome has
      if (d.value !== undefined && d.value === Array.prototype[k]) continue;

      if (typeof d.value === 'function' || d.get || d.set || typeof d.value === 'number') {
        d.enumerable = true;
        Object.defineProperty(o, k, d);
      }
    }
  }

  for (const k of Object.getOwnPropertyNames(global)) {
    if (!/^[A-Z]/.test(k)) continue;

    const d = getOwn(global, k);
    const C = d && d.value;

    // HTMLElement and a few others are marked proxies, which print as built-ins: their prototype's constructor tells
    if (typeof C !== 'function' || !C.prototype || C === global.Object) continue;
    if (!isOurs(C) && !(typeof C.prototype.constructor === 'function' && isOurs(C.prototype.constructor))) continue;

    enumerableMembers(C.prototype);
    enumerableMembers(C);

    // an alias such as webkitURL is not enumerable, as Chrome's interface objects aren't
  }

  for (const k of Object.getOwnPropertyNames(global)) {
    if (!/^webkit[A-Z]/.test(k)) continue;

    const d = getOwn(global, k);

    if (d && typeof d.value === 'function' && d.value.name !== k && d.enumerable && d.configurable) {
      d.enumerable = false;
      Object.defineProperty(global, k, d);
    }
  }

  // nor are interface objects and namespaces: Chrome's Object.keys(window) has no capitalized name
  for (const k of Object.getOwnPropertyNames(global)) {
    if (!/^[A-Z]/.test(k)) continue;

    const d = getOwn(global, k);
    if (
      d &&
      d.enumerable &&
      d.configurable &&
      'value' in d &&
      (typeof d.value === 'function' || (d.value && typeof d.value === 'object'))
    ) {
      d.enumerable = false;
      Object.defineProperty(global, k, d);
    }
  }

  // window's attributes are accessors in Chrome: read-only ones with a getter, [Replaceable] ones with a setter that
  // puts a plain value in their place; ours were often plain values
  const windowGetters = [
    'caches', 'closed', 'crossOriginIsolated', 'crypto', 'customElements', 'history', 'isSecureContext', 'localStorage', 'navigator',
    'sessionStorage', 'trustedTypes', 'indexedDB', 'speechSynthesis', 'cookieStore', 'frameElement',
  ];
  const windowReplaceable = [
    'clientInformation', 'external', 'frames', 'locationbar', 'menubar', 'opener', 'performance', 'personalbar', 'scheduler',
    'screen', 'scrollbars', 'self', 'status', 'statusbar', 'toolbar', 'devicePixelRatio', 'innerHeight', 'innerWidth', 'origin',
    'outerHeight', 'outerWidth', 'pageXOffset', 'pageYOffset', 'screenLeft', 'screenTop', 'screenX', 'screenY', 'scrollX', 'scrollY',
    'visualViewport', 'event', 'length', 'parent', 'name',
  ];

  // a removed frame's window (lh.detached), as Chrome's reads
  const detachedValues = {
    closed: true, frameElement: null, localStorage: null, sessionStorage: null, cookieStore: null, parent: null,
    devicePixelRatio: 0, innerHeight: 0, innerWidth: 0, outerHeight: 0, outerWidth: 0, screenLeft: 0, screenTop: 0, screenX: 0, screenY: 0
  };

  // and the ones that throw there
  const detachedThrows = {
    caches: [
      "Failed to read the 'caches' property from 'Window': Cache storage isn't available on detached context. No browser interface broker.",
      'SecurityError',
    ],
  };

  const detachAware = new WeakSet();
  const applyOwn = Reflect.apply;

  function windowAccessors() {
    const make = (k, replaceable) => {
      const d = getOwn(global, k);
      if (!d || !d.configurable) return;

      let get = d.get;
      let set = d.set;

      if (!get) {
        const holder = { v: d.value };
        get = getOwn({ get [k]() { return holder.v; } }, k).get;
        if (d.writable && !replaceable) set = getOwn({ set [k](v) { holder.v = v; } }, k).set;
      }

      if (hasOwn.call(detachedValues, k) && !detachAware.has(get)) {
        const inner = get;
        const v = detachedValues[k];
        get = getOwn({ get [k]() { return lh.detached ? v : applyOwn(inner, this, []); } }, k).get;
        detachAware.add(get);
      }

      if (hasOwn.call(detachedThrows, k) && !detachAware.has(get)) {
        const inner = get;
        const [message, name] = detachedThrows[k];
        get = getOwn({
          get [k]() {
            if (lh.detached) throw new DOMException(message, name);
            return applyOwn(inner, this, []);
          }
        }, k).get;
        detachAware.add(get);
      }

      if (replaceable && !set) set = getOwn({
        set [k](v) {
          Object.defineProperty(global, k, { value: v, writable: true, enumerable: true, configurable: true });
        }
      }, k).set;

      if (!replaceable && windowGetters.includes(k)) set = undefined;

      Object.defineProperty(global, k, { get, set, enumerable: true, configurable: true });
    };

    for (const k of windowGetters)
      make(k, false);
    for (const k of windowReplaceable)
      make(k, true);
  }

  windowAccessors();
  lh.docInit(windowAccessors);

  // Chrome's interface prototypes carry their name as Symbol.toStringTag: Object.prototype.toString.call(div) is
  // "[object HTMLDivElement]", and String(document) "[object HTMLDocument]"
  for (const k of Object.getOwnPropertyNames(global)) {
    if (!/^[A-Z]/.test(k)) continue;

    const d = getOwn(global, k);
    const C = d && d.value;
    if (typeof C !== 'function' || !C.prototype || C.name !== k || !isOurs(C)) continue;

    if (!hasOwn.call(C.prototype, Symbol.toStringTag)) {
      Object.defineProperty(C.prototype, Symbol.toStringTag, { value: k, configurable: true });
    }
  }

  // these get their members per document (23-shape.js moveToPrototype, 02-window.js)
  lh.docInit(() => {
    for (const n of ['Navigator', 'History', 'Screen', 'Performance', 'Location']) {
      const C = global[n];
      if (typeof C !== 'function' || !C.prototype) continue;

      shaped.delete(C.prototype);
      shapeMembers(C.prototype, true);
    }
  });

  // V8 here is built without ICU, so Intl and the locale methods are ours (04-intl.js), and so is console. Chrome's are
  // built-ins: their lengths, no prototype property on a method, Intl's keys in V8's order, console with a prototype of
  // its own, its tag and console.memory. Pages compare these with what the user agent claims.
  {
    const fixBuiltin = (o, k, n) => {
      const d = o && getOwn(o, k);
      if (!d || typeof d.value !== 'function') return;

      let f = d.value;
      // a class (Intl.Segmenter) keeps its prototype; a plain method of ours loses it (V8's own get only the length)
      if (isOurs(f) && hasOwn.call(f, 'prototype') && !/^[A-Z]/.test(k)) f = asMethod(f, k);

      Object.defineProperty(f, 'length', { value: n, configurable: true });

      if (f !== d.value) {
        Object.defineProperty(o, k, {
          value: f,
          writable: d.writable,
          enumerable: d.enumerable,
          configurable: d.configurable,
        });
      }
    };

    const P = (C) => C && C.prototype;
    const list = [
      [P(Array), 'toLocaleString', 0], [P(Number), 'toLocaleString', 0], [P(global.BigInt), 'toLocaleString', 0],
      [P(Date), 'toLocaleString', 0], [P(Date), 'toLocaleDateString', 0], [P(Date), 'toLocaleTimeString', 0],
      [P(String), 'localeCompare', 1], [P(String), 'normalize', 0],
      [P(String), 'toLocaleLowerCase', 0], [P(String), 'toLocaleUpperCase', 0],
      [global.WebAssembly, 'instantiateStreaming', 1], [global.WebAssembly, 'compileStreaming', 1],
      [global.Intl, 'getCanonicalLocales', 1], [global.Intl, 'supportedValuesOf', 1], [global.Intl, 'Segmenter', 0],
      [global.console, 'assert', 0], [global.console, 'context', 1], [global.console, 'count', 0], [global.console, 'countReset', 0],
      [global.console, 'time', 0], [global.console, 'timeEnd', 0], [global.console, 'timeLog', 0],
    ];

    const Intl = global.Intl;
    if (Intl) {
      for (const k of Object.getOwnPropertyNames(Intl))
        if ((/^[A-Z]/.test(k) || k === 'v8BreakIterator') && typeof Intl[k] === 'function') list.push([Intl[k], 'supportedLocalesOf', 1]);
    }

    for (const [o, k, n] of list) {
      try {
        fixBuiltin(o, k, n);
      } catch (e) { }
    }

    // V8's order of Intl's keys
    if (Intl) {
      const order = [
        'getCanonicalLocales', 'supportedValuesOf', 'DateTimeFormat', 'NumberFormat', 'Collator', 'v8BreakIterator', 'PluralRules',
        'RelativeTimeFormat', 'ListFormat', 'Locale', 'DisplayNames', 'Segmenter', 'DurationFormat',
      ];

      const keys = Reflect.ownKeys(Intl);
      const saved = keys.map(k => [k, getOwn(Intl, k)]);

      if (saved.every(([, d]) => d.configurable)) {
        const rank = k => {
          const i = order.indexOf(k);
          return i < 0 ? (typeof k === 'symbol' ? 1000 : 500) : i;
        };

        for (const k of keys)
          delete Intl[k];
        for (const [k, d] of saved.sort((a, b) => rank(a[0]) - rank(b[0])))
          Object.defineProperty(Intl, k, d);
      }
    }

    // Without ICU V8 names the time zone in Date's strings in English (Windows' name); Chrome takes ICU's long name in
    // the browser's language, which Intl (ours) gives
    if (Intl && Intl.DateTimeFormat) {
      let dtf = null;
      // the date's number without ToNumber: that would call a page-visible Date.prototype[Symbol.toPrimitive]
      const timeOf = Date.prototype.valueOf;

      const zoneName = d => {
        try {
          if (!dtf) dtf = new Intl.DateTimeFormat(undefined, { timeZoneName: 'long' });

          // the zone's name of today, as ICU's TimeZone::getDisplayName without a date gives Chrome (Kyiv in 1985 is
          // Eastern European Summer Time, not the Moscow time it kept then); its DST part is the date's
          const o = dtf.resolvedOptions();
          const now = lh.tzName ? lh.tzName(o.timeZone, timeOf.call(d), true, o.locale, true) : '';
          if (now) return now;

          const p = dtf.formatToParts(timeOf.call(d)).find(x => x.type === 'timeZoneName');
          return p ? p.value : '';
        } catch (e) {
          return '';
        }
      };

      for (const k of ['toString', 'toTimeString']) {
        const orig = Date.prototype[k];
        const named = {
          [k]() {
            const s = orig.call(this);
            const n = s.endsWith(')') ? zoneName(this) : '';

            return n ? s.replace(/ \([^()]*\)$/, ' (' + n + ')') : s;
          }
        }[k];

        Object.defineProperty(named, 'length', { value: 0, configurable: true });
        Object.defineProperty(Date.prototype, k, { value: named, writable: true, enumerable: false, configurable: true });
      }
    }

    const con = global.console;
    if (con && Object.getPrototypeOf(con) === Object.prototype) {
      Object.setPrototypeOf(con, Object.create(Object.prototype));
      Object.defineProperty(con, Symbol.toStringTag, { value: 'console', writable: false, enumerable: false, configurable: true });

      if (!hasOwn.call(con, 'memory')) {
        // performance.memory's MemoryInfo; the accessors have no names, as Chrome's
        const acc = [function () { return global.performance ? global.performance.memory : undefined; }, function () { }]
          .map(f => {
            const w = (0, { m(...a) { return f.apply(this, a); } }.m);
            rename(w, '');
            return w;
          });

        Object.defineProperty(con, 'memory', { get: acc[0], set: acc[1], enumerable: true, configurable: true });
      }
    }
  }

  // [LegacyUnforgeable]: location's members (operations also read-only) and document.location can't be redefined or
  // deleted, as in Chrome
  if (global.document && global.location && !global.__yhWorker) {
    for (const k of Reflect.ownKeys(global.location)) {
      const d = getOwn(global.location, k);
      if (d.configurable) {
        Object.defineProperty(global.location, k, 'value' in d ? { writable: false, configurable: false } : { configurable: false });
      }
    }

    const d = getOwn(global.document, 'location');
    if (d && d.configurable) Object.defineProperty(global.document, 'location', { configurable: false });
  }

  const toString = lh.functionToString;
  lh.keepBuiltinToString(Function.prototype.toString);
  lh.setFunctionName(toString, 'toString');
  Object.defineProperty(Function.prototype, 'toString', { value: toString, writable: true, enumerable: false, configurable: true });
})(globalThis);
