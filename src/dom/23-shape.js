// Moves members of navigator, history, screen and performance to their prototypes, after all files added theirs.
'use strict';
(function (global) {
  const lh = global.__yh;

  function named(fn, name) {
    try {
      if (fn.name !== name) Object.defineProperty(fn, 'name', { value: name, configurable: true });
    } catch (e) { }

    return fn;
  }

  const isPrototypeOf = Function.prototype.call.bind(Object.prototype.isPrototypeOf);

  // The values an object's members had live in a store on the object itself (a private symbol all windows share), and
  // the getters on the prototype read the receiver's: one window's Navigator getter answers for another window's
  // navigator, as Chrome's do (Google's search check calls an iframe's navigator.webdriver getter on the page's own
  // navigator); anything else is an Illegal invocation.
  const PROTO_STORE = lh.privateSymbol('lh.protoStore', true);

  function storeOf(self, iface) {
    const s = self !== null && (typeof self === 'object' || typeof self === 'function') ? self[PROTO_STORE] : undefined;
    if (!s || s.iface !== iface) throw new TypeError('Illegal invocation');
    return s.values;
  }

  // the values moveToPrototype took from obj (02-window changes them when a frame is removed)
  lh.protoStore = (o) => {
    const s = o && o[PROTO_STORE];
    return s ? s.values : null;
  };

  function moveToPrototype(obj, proto, readonly) {
    if (!obj || !proto || obj === proto) return;

    if (Object.getPrototypeOf(obj) !== proto) {
      try {
        Object.setPrototypeOf(obj, proto);
      } catch (e) {
        return;
      }
    }

    const store = Object.create(null);
    const iface = String(proto.constructor && proto.constructor.name);
    Object.defineProperty(obj, PROTO_STORE, { value: { iface, values: store } });

    for (const k of Reflect.ownKeys(obj)) {
      if (k === Symbol.toStringTag) continue;

      const d = Object.getOwnPropertyDescriptor(obj, k);
      if (!d || !d.configurable) continue;

      if (Object.prototype.hasOwnProperty.call(proto, k)) {
        delete obj[k];
        continue;
      }

      if (d.get || d.set) {
        Object.defineProperty(proto, k, { get: d.get, set: d.set, enumerable: true, configurable: true });
      } else if (typeof d.value === 'function') {
        Object.defineProperty(proto, k, { value: d.value, writable: true, enumerable: true, configurable: true });
      } else {
        store[k] = d.value;
        const name = typeof k === 'symbol' ? '[' + k.description + ']' : k;
        Object.defineProperty(proto, k, {
          get: named(function () { return storeOf(this, iface)[k]; }, 'get ' + name),
          set: readonly ? undefined : named(function (v) { storeOf(this, iface)[k] = v; }, 'set ' + name),
          enumerable: true, configurable: true,
        });
      }

      delete obj[k];
    }
  }

  // Hidden fields live in one non-enumerable state object per instance, created on first write: internal state stays
  // out of Object.keys, for-in, JSON.stringify and spread, at one defineProperty per instance instead of per field.
  // The symbol is shared by all windows, so a frame's objects keep working in another window's code.
  const STATE = lh.privateSymbol('lh.state', true);
  // STATE is a private symbol, an own key: a prototype's state is never found here
  const proxyStates = lh.proxyStates || (lh.proxyStates = new WeakMap());

  function stateOf(o) {
    let s = o[STATE];
    if (s === undefined) {
      s = proxyStates.get(o);
      if (s !== undefined) return s;
      s = {};
      // a proxy can't hold a private key (01-core.js lh.shareState)
      try {
        Object.defineProperty(o, STATE, { value: s, writable: true, configurable: true });
      } catch (e) {
        proxyStates.set(o, s);
      }
    }

    return s;
  }

  lh.stateOf = stateOf;

  // a constructor that sets all its fields at once builds the state as one literal and attaches it here (new Event() went
  // through an accessor per field, and growing an empty state object field by field cost as much again)
  lh.freshState = function (o, s) {
    // a private symbol's property is never seen, whatever its attributes: a plain store (defineProperty was a fifth of
    // new Event() + dispatchEvent())
    o[STATE] = s;
  };

  // an object without its own state: a proxy's is in proxyStates; otherwise the state of the nearest prototype that has
  // one, as an inherited key did (a value set on a prototype is its instances' default)
  function inheritedState(o) {
    const own = proxyStates.get(o);
    if (own !== undefined) return own;

    for (let p = Object.getPrototypeOf(o); p !== null; p = Object.getPrototypeOf(p)) {
      const s = p[STATE];
      if (s !== undefined) return s;
    }

    return undefined;
  }

  function hideField(proto, key) {
    if (key in proto) return;

    Object.defineProperty(proto, key, {
      get() {
        const s = this[STATE] || inheritedState(this);
        return s === undefined ? undefined : s[key];
      },
      set(v) { stateOf(this)[key] = v; },
      configurable: true,
    });
  }

  // Constructors elsewhere assign these as own fields; the setters keep them off the instance. The state key is the
  // name itself (hidden fields start with _), so lh.freshState() callers can fill it directly.
  function idlAttributes(C, names) {
    if (!C || !C.prototype) return;

    const proto = C.prototype;

    for (const n of names) {
      if (n in proto) continue;

      const slot = n;

      // methods, as Chrome's accessors are (no prototype, no new); on a prototype they throw as Chrome's do, checked
      // only when there is no state, so instances pay nothing
      const acc = {
        get [n]() {
          const s = this[STATE] || inheritedState(this);
          if (s === undefined) {
            if (this === proto) throw new TypeError('Illegal invocation');
            return undefined;
          }
          return s[slot];
        },
        set [n](v) {
          if (this === proto) throw new TypeError('Illegal invocation');
          stateOf(this)[slot] = v;
        },
      };

      const d = Object.getOwnPropertyDescriptor(acc, n);
      if (lh.idlGetters) lh.idlGetters.add(d.get);
      Object.defineProperty(proto, n, { get: d.get, set: d.set, enumerable: true, configurable: true });
    }
  }

  lh.hideField = hideField;

  for (const k of ['_ids', '_scopes', '_like'])
    if (global.CSSStyleSheet) hideField(global.CSSStyleSheet.prototype, k);

  // the state ShadowRoot's constructor attaches
  if (global.ShadowRoot) {
    for (const k of ['_scopeId', '_light', '_inserting', '_adopted', '_declarative'])
      hideField(global.ShadowRoot.prototype, k);
  }
  lh.idlAttributes = idlAttributes;

  idlAttributes(global.XMLHttpRequest, ['readyState', 'status', 'statusText', 'responseURL', 'timeout', 'withCredentials', 'upload']);
  idlAttributes(global.FileReader, ['readyState', 'result', 'error']);
  idlAttributes(global.Request, [
    'url', 'method', 'headers', 'mode', 'credentials', 'cache', 'redirect', 'referrer', 'referrerPolicy', 'integrity', 'keepalive',
    'signal', 'destination', 'duplex',
  ]);
  idlAttributes(global.Response, ['status', 'statusText', 'headers', 'type', 'url', 'redirected']);
  idlAttributes(global.Attr, ['name', 'localName', 'ownerElement', 'namespaceURI', 'prefix', 'specified']);
  idlAttributes(global.Event, [
    'type', 'bubbles', 'cancelable', 'composed', 'defaultPrevented', 'target', 'currentTarget', 'eventPhase', 'timeStamp',
  ]);
  idlAttributes(global.MessageEvent, ['data', 'origin', 'lastEventId', 'source', 'ports']);
  idlAttributes(global.MessageChannel, ['port1', 'port2']);
  idlAttributes(global.AbortController, ['signal']);
  idlAttributes(global.AbortSignal, ['aborted', 'reason']);
  idlAttributes(global.ServiceWorkerContainer, ['controller']);
  if (global.Request) hideField(global.Request.prototype, 'priority');
  idlAttributes(global.Blob, ['type']);
  idlAttributes(global.File, ['name', 'lastModified', 'webkitRelativePath']);
  idlAttributes(global.WebSocket, ['url', 'readyState', 'bufferedAmount', 'extensions', 'protocol']);
  idlAttributes(global.EventSource, ['url', 'withCredentials', 'readyState']);
  idlAttributes(global.IntersectionObserver, ['root', 'rootMargin', 'thresholds']);
  idlAttributes(global.TreeWalker, ['root', 'whatToShow', 'filter', 'currentNode']);
  idlAttributes(global.NodeIterator, ['root', 'whatToShow', 'filter', 'referenceNode', 'pointerBeforeReferenceNode']);
  idlAttributes(global.MediaQueryList, ['media']);
  idlAttributes(global.ShadowRoot, ['mode', 'host', 'delegatesFocus', 'serializable', 'clonable', 'slotAssignment']);
  idlAttributes(global.CSSStyleSheet, ['ownerNode', 'parentStyleSheet', 'disabled']);
  idlAttributes(global.DataTransfer, ['dropEffect', 'effectAllowed']);
  idlAttributes(global.Animation, ['id']);

  lh.docInit(() => {
    if (global.Navigator && global.navigator) moveToPrototype(global.navigator, global.Navigator.prototype, true);

    if (global.History && global.history) {
      moveToPrototype(global.history, global.History.prototype);
      // for 02-window historyOf: a History member from another window finds this window's state here
      if (lh.historyImpl) {
        Object.defineProperty(global.History.prototype, lh.privateSymbol('lh.history', true), {
          value: lh.historyImpl,
          configurable: true,
        });
      }
    }

    if (global.Screen && global.screen) moveToPrototype(global.screen, global.Screen.prototype, true);

    if (global.performance) {
      if (!global.Performance) {
        const Performance = class Performance extends global.EventTarget {
          constructor() {
            throw new TypeError('Illegal constructor');
          }
        };

        Object.defineProperty(global, 'Performance', { value: Performance, writable: true, configurable: true });
      }

      moveToPrototype(global.performance, global.Performance.prototype);
    }
  });
})(globalThis);
