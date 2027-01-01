'use strict';
(function (global) {
  const lh = global.__yh;

  // notify_call in js_codes.h
  const NOTIFY_CALL = { show: 0, close: 1 };

  // storage_call in js_codes.h
  const STORAGE_CALL = { get: 0, set: 1, remove: 2, clear: 3, keys: 4 };

  const { setTimeout, clearTimeout, setInterval, clearInterval } = lh.ownTimers;
  const ownApply = Reflect.apply;
  const reportError = lh.reportError;
  const stackFrames = lh.stackFrames;
  const defProp = Object.defineProperty;
  const defGetter = (obj, name, get, set) => defProp(obj, name, { get, set, configurable: true, enumerable: true });

  if (typeof global.DOMException !== 'function') {
    const names = {
      IndexSizeError: 1,
      HierarchyRequestError: 3,
      WrongDocumentError: 4,
      InvalidCharacterError: 5,
      NoModificationAllowedError: 7,
      NotFoundError: 8,
      NotSupportedError: 9,
      InUseAttributeError: 10,
      InvalidStateError: 11,
      SyntaxError: 12,
      InvalidModificationError: 13,
      NamespaceError: 14,
      InvalidAccessError: 15,
      TypeMismatchError: 17,
      SecurityError: 18,
      NetworkError: 19,
      AbortError: 20,
      URLMismatchError: 21,
      QuotaExceededError: 22,
      TimeoutError: 23,
      InvalidNodeTypeError: 24,
      DataCloneError: 25
    };

    // name, message and code are prototype getters in Chrome; an instance has no own fields but the stack of a thrown one
    const exState = lh.privateSymbol('domException');

    const field = (o, i) => {
      const s = o[exState];
      if (s === undefined) throw new TypeError('Illegal invocation');
      return s[i];
    };

    global.DOMException = class DOMException extends Error {
      constructor(message, name) {
        // V8 keeps the message the error was made with for the header of error.stack; the own field goes
        super(message === undefined ? undefined : String(message));
        delete this.message;

        const n = name === undefined ? 'Error' : String(name);
        this[exState] = [message === undefined ? '' : String(message), n, names[n] || 0];

        // one a page makes itself has no stack in Chrome; the ones the browser throws do
        if (lh.calledByPage && lh.calledByPage()) delete this.stack;
      }

      get code() { return field(this, 2); }
      get name() { return field(this, 1); }
      get message() { return field(this, 0); }
    };
  }

  {
    // the numbers old code compares e.code with
    const codes = ['INDEX_SIZE_ERR', 'DOMSTRING_SIZE_ERR', 'HIERARCHY_REQUEST_ERR', 'WRONG_DOCUMENT_ERR', 'INVALID_CHARACTER_ERR',
      'NO_DATA_ALLOWED_ERR',
      'NO_MODIFICATION_ALLOWED_ERR', 'NOT_FOUND_ERR', 'NOT_SUPPORTED_ERR', 'INUSE_ATTRIBUTE_ERR', 'INVALID_STATE_ERR', 'SYNTAX_ERR',
      'INVALID_MODIFICATION_ERR', 'NAMESPACE_ERR', 'INVALID_ACCESS_ERR', 'VALIDATION_ERR', 'TYPE_MISMATCH_ERR', 'SECURITY_ERR', 'NETWORK_ERR',
      'ABORT_ERR', 'URL_MISMATCH_ERR', 'QUOTA_EXCEEDED_ERR', 'TIMEOUT_ERR', 'INVALID_NODE_TYPE_ERR', 'DATA_CLONE_ERR'];

    codes.forEach((n, i) => {
      for (const o of [global.DOMException, global.DOMException.prototype]) {
        if (!(n in o)) defProp(o, n, { value: i + 1, enumerable: true });
      }
    });
  }

  if (typeof global.queueMicrotask !== 'function') global.queueMicrotask = fn => { Promise.resolve().then(fn).catch(e => reportError(e)); };

  function timerFn(fn, args) {
    // called as Chrome calls it, not through the page's Function.prototype.apply
    if (typeof fn === 'function') return () => {
      try {
        ownApply(fn, global, args);
      } catch (e) {
        reportError(e);
      }
    };

    const code = String(fn);
    // a script of its own with no name, as Chrome runs it: its frames are <anonymous>, not an eval inside dom.js
    return () => {
      if (!lh.csp('eval', true)) return;
      lh.evalScript(code, '', false);
    };
  }

  global.setTimeout = function (fn, delay, ...args) {
    if (lh.detached) return 0;
    return lh.setTimer(timerFn(fn, args), +delay || 0, false);
  };

  global.setInterval = function (fn, delay, ...args) {
    if (lh.detached) return 0;
    return lh.setTimer(timerFn(fn, args), Math.max(+delay || 0, 4), true);
  };

  // a page's timers count from 1; ours (lh.setTask) are negative and out of its reach
  global.clearTimeout = function (id) {
    id = +id;
    if (id > 0) lh.clearTimer(id);
  };

  global.clearInterval = global.clearTimeout;

  // a task of ours on a timer: its number isn't the page's, and a page's wrapper of setTimeout doesn't see it
  lh.setTaskOnce = (fn, delay) => lh.setTask(() => {
    try {
      fn();
    } catch (e) {
      reportError(e);
    }
  }, +delay || 0, false);

  // no setImmediate: IE's and Node's, which Chrome lacks (sites tell browsers by it)
  global.requestAnimationFrame = function (fn) {
    if (typeof fn !== 'function') {
      throw lh.bindingError(
        TypeError,
        "Failed to execute 'requestAnimationFrame' on 'Window': ",
        "parameter 1 is not of type 'Function'."
      );
    }

    if (lh.detached) return 0;

    return lh.raf(ts => {
      try {
        fn(lh.domTime(ts));
      } catch (e) {
        reportError(e);
      }
    });
  };

  // the page's frames are numbered from 1; ours (lh.ownTimers) are negative and out of its reach
  global.cancelAnimationFrame = function (id) {
    id = +id || 0;
    if (id > 0) lh.cancelRaf(id);
  };

  // Chrome's prefixed pair are functions of their own names, and don't go through a page's replacement of the plain pair
  {
    const raf = global.requestAnimationFrame;
    const caf = global.cancelAnimationFrame;

    global.webkitRequestAnimationFrame = { webkitRequestAnimationFrame(fn) { return raf(fn); } }.webkitRequestAnimationFrame;
    global.webkitCancelAnimationFrame = { webkitCancelAnimationFrame(id) { return caf(id); } }.webkitCancelAnimationFrame;
  }

  // leftovers Chrome still has, which bot checks count among the window's names: the old offscreenBuffering flag
  // ([Replaceable]: assigning puts a plain value in its place), IE's styleMedia, the page's isolation flags (origin-keyed
  // by default, never a credentialless iframe here) and requestResize, only for documents with a responsive-embedded-sizing meta
  {
    const getOwn = Object.getOwnPropertyDescriptor;

    Object.defineProperty(global, 'offscreenBuffering', {
      get: getOwn({
        get offscreenBuffering() {
          return true;
        }
      }, 'offscreenBuffering').get,
      set: getOwn({
        set offscreenBuffering(v) {
          Object.defineProperty(global, 'offscreenBuffering', { value: v, writable: true, enumerable: true, configurable: true });
        }
      }, 'offscreenBuffering').set,
      enumerable: false,
      configurable: true
    });

    const styleMediaProto = {};
    const illegal = () => new TypeError('Illegal invocation');

    Object.defineProperty(styleMediaProto, 'type', {
      get: getOwn({
        get type() {
          if (this !== styleMedia) throw illegal();
          return 'screen';
        }
      }, 'type').get,
      enumerable: true,
      configurable: true
    });

    Object.defineProperty(styleMediaProto, 'matchMedium', {
      value: {
        matchMedium() {
          if (this !== styleMedia) throw illegal();
          return global.matchMedia(String(arguments[0])).matches;
        }
      }.matchMedium,
      writable: true,
      enumerable: true,
      configurable: true
    });

    Object.defineProperty(styleMediaProto, Symbol.toStringTag, { value: 'StyleMedia', configurable: true });
    const styleMedia = Object.create(styleMediaProto);

    for (const [k, v] of [['styleMedia', styleMedia], ['originAgentCluster', true], ['credentialless', false]]) {
      Object.defineProperty(global, k, { get: getOwn({ get [k]() { return v; } }, k).get, enumerable: true, configurable: true });
    }

    global.requestResize = {
      requestResize() {
        throw new DOMException(
          "Failed to execute 'requestResize' on 'Window': Requesting resize is allowed only from HTML documents with `responsive-embedded-sizing` meta tags.",
          'NotAllowedError'
        );
      }
    }.requestResize;
  }

  // numbered on their own, as Chrome's (a page's first requestIdleCallback is 1 whatever its timers).
  // Chrome runs them in idle periods: while frames are being made, after the next frame's rendering, once the tasks
  // queued by then are done (up to the next frame); with none coming, after the queued tasks (a long period, up to 50
  // ms). A timeout runs one that found no idle period by then; a frame that never comes (a hidden frame) doesn't hold it.
  let idleIds = 0;
  const idleTasks = new Map();
  const idleKey = lh.privateSymbol('idleDeadline');

  class IdleDeadline {
    constructor(key, didTimeout, end) {
      if (key !== idleKey) throw new TypeError("Failed to construct 'IdleDeadline': Illegal constructor");
      this[idleKey] = { didTimeout, end };
    }

    get didTimeout() {
      const s = this[idleKey];
      if (!s) throw new TypeError('Illegal invocation');
      return s.didTimeout;
    }

    timeRemaining() {
      const s = this[idleKey];
      if (!s) throw new TypeError('Illegal invocation');
      return Math.max(0, Math.floor((s.end - lh.now()) * 10) / 10);
    }
  }

  global.IdleDeadline = IdleDeadline;

  const dropIdle = (e) => {
    if (e.raf) lh.cancelRaf(e.raf);
    for (const t of [e.task, e.timer, e.fallback])
      if (t) lh.clearTimer(t);
  };

  global.requestIdleCallback = function (fn, options) {
    if (typeof fn !== 'function') {
      throw lh.bindingError(
        TypeError,
        "Failed to execute 'requestIdleCallback' on 'Window': ",
        "The callback provided as parameter 1 is not a function."
      );
    }

    const id = ++idleIds;
    const e = { raf: 0, task: 0, timer: 0, fallback: 0 };
    const timeout = options && options.timeout > 0 ? +options.timeout : 0;
    const due = lh.now() + timeout;

    const run = (didTimeout, budget) => {
      if (idleTasks.get(id) !== e) return;

      // an idle period that starts after the timeout is the timeout's turn
      if (timeout && lh.now() >= due) {
        didTimeout = true;
        budget = 0;
      }

      idleTasks.delete(id);
      dropIdle(e);
      const end = lh.now() + budget;

      try {
        fn(new IdleDeadline(idleKey, didTimeout, end));
      } catch (err) {
        reportError(err);
      }
    };

    const idle = (budget) => {
      e.task = lh.setTask(() => {
        e.task = 0;
        run(false, budget);
      }, 0, false);
    };

    if (lh.framesPending()) {
      e.raf = lh.raf(() => {
        e.raf = 0;
        if (e.fallback) {
          lh.clearTimer(e.fallback);
          e.fallback = 0;
        }

        idle(10);
      }, true);

      e.fallback = lh.setTask(() => {
        e.fallback = 0;
        if (e.raf) {
          lh.cancelRaf(e.raf);
          e.raf = 0;
        }

        idle(50);
      }, 100, false);
    } else idle(50);

    if (timeout) e.timer = lh.setTask(() => {
      e.timer = 0;
      run(true, 0);
    }, timeout, false);

    idleTasks.set(id, e);
    return id;
  };

  global.cancelIdleCallback = function (id) {
    const e = idleTasks.get(+id);
    if (e) {
      idleTasks.delete(+id);
      dropIdle(e);
    }
  };

  // with devtools closed, logging must not run page code (getters, proxies): pages detect it
  const _ownDesc = Reflect.getOwnPropertyDescriptor;
  const _protoOf = Reflect.getPrototypeOf;
  const _ownKeys = Reflect.ownKeys;
  const _isArray = Array.isArray;

  function quietData(o, key) {
    for (let p = o, n = 0; p && n < 64; n++) {
      if (lh.isProxy(p)) return undefined;
      const d = _ownDesc(p, key);
      if (d) return 'value' in d ? d.value : undefined;
      p = _protoOf(p);
    }
    return undefined;
  }

  // Chrome's console with DevTools closed still makes each message's text, and that much runs page code: String() of a
  // function, a RegExp or a Date (their toString), an error's message, an array's items. Objects, nodes, proxies and an
  // error's stack are left alone (a page that sees those read takes DevTools for open).
  const _String = String;
  const _dateTime = Date.prototype.getTime;
  const _reSource = _ownDesc(RegExp.prototype, 'source').get;

  const hasBrand = (f, v) => {
    try {
      f.call(v);
      return true;
    } catch (e) {
      return false;
    }
  };

  const textOf = (v, fallback) => {
    try {
      return _String(v);
    } catch (e) {
      return fallback;
    }
  };

  function quietDescribe(v, depth) {
    depth = depth || 0;
    if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return textOf(v, '');

    if (lh.isProxy(v)) return 'Proxy';

    if (typeof v === 'function') {
      const name = quietData(v, 'name');
      return textOf(v, 'function ' + (typeof name === 'string' ? name : '') + '()');
    }

    if (lh.isError(v)) {
      const name = quietData(v, 'name');

      let message;

      try {
        message = v.message;
      } catch (e) { }

      return (typeof name === 'string' && name ? name : 'Error') + (typeof message === 'string' && message ? ': ' + message : '');
    }

    if (hasBrand(_dateTime, v) || hasBrand(_reSource, v)) return textOf(v, '');

    if (_isArray(v)) {
      const lenDesc = _ownDesc(v, 'length');
      const len = lenDesc ? lenDesc.value : 0;
      if (depth > 2) return 'Array(' + len + ')';

      // no Array.prototype methods: they may be the page's
      let text = '';

      for (let i = 0; i < len && i < 50; i++) {
        let x;
        try {
          x = v[i];
        } catch (e) {
          x = undefined;
        }
        text += (i ? ', ' : '') + quietDescribe(x, depth + 1);
      }

      return '[' + text + (len > 50 ? ', ...' : '') + ']';
    }

    const item = d => !d ? 'empty' : 'value' in d ? quietDescribe(d.value, depth + 1) : '[Getter]';
    const ctor = quietData(v, 'constructor');
    const ctorName = typeof ctor === 'function' && !lh.isProxy(ctor) ? quietData(ctor, 'name') : '';
    const cls = typeof ctorName === 'string' && ctorName ? ctorName : 'Object';

    const all = _ownKeys(v);
    let text = '';
    let count = 0;

    for (let i = 0; i < all.length; i++) {
      const k = all[i];
      if (typeof k !== 'string') continue;

      const d = _ownDesc(v, k);
      if (!d || !d.enumerable) continue;

      if (++count > 30) {
        text += ', ...';
        break;
      }

      if (depth <= 2) text += (count > 1 ? ', ' : '') + k + ': ' + item(d);
    }

    if (!count) return cls === 'Object' ? '{}' : cls;
    if (depth > 2) return '[object]';
    return (cls === 'Object' ? '' : cls + ' ') + '{' + text + '}';
  }

  function fmt(args, quiet) {
    const parts = [];
    let i = 0;

    if (typeof args[0] === 'string' && /%[sdifoOc]/.test(args[0])) {
      i = 1;
      parts.push(args[0].replace(/%([sdifoOc%])/g, (m, c) => {
        if (c === '%') return '%';
        if (i >= args.length) return m;

        const v = args[i++];
        if (c === 'c') return '';

        const object = v !== null && (typeof v === 'object' || typeof v === 'function');

        if (c === 'd' || c === 'i') return quiet && object ? 'NaN' : String(parseInt(v));
        if (c === 'f') return quiet && object ? 'NaN' : String(parseFloat(v));

        if (quiet) return c === 's' && object && !lh.isProxy(v) ? textOf(v, quietDescribe(v)) : quietDescribe(v);
        return c === 's' ? String(v) : stringify(v);
      }));
    }

    for (; i < args.length; i++)
      parts.push(
        typeof args[i] === 'string'
          ? args[i]
          : quiet ? quietDescribe(args[i]) : stringify(args[i])
      );

    return parts.join(' ');
  }

  function stringify(v, depth) {
    depth = depth || 0;

    if (v === null || v === undefined) return String(v);
    if (typeof v === 'function') return 'function ' + (v.name || '') + '()';

    if (v instanceof Error) {
      const s = stackFrames(v.stack);
      return s ? v.name + ': ' + v.message + '\n' + s : String(v);
    }
    if (v instanceof global.Node) {
      return v.nodeType === 1
        ? '<' + v.localName + (v.id ? ' id="' + v.id + '"' : '') + (v.className ? ' class="' + v.className + '"' : '') + '>'
        : v.nodeName;
    }

    if (typeof v !== 'object') return String(v);
    if (depth > 2) return Array.isArray(v) ? 'Array(' + v.length + ')' : '[object]';

    try {
      if (Array.isArray(v)) return '[' + v.slice(0, 50).map(x => stringify(x, depth + 1)).join(', ') + (v.length > 50 ? ', ...' : '') + ']';

      const keys = Object.keys(v).slice(0, 30);
      return '{' + keys.map(k => k + ': ' + stringify(v[k], depth + 1)).join(', ') + (Object.keys(v).length > 30 ? ', ...' : '') + '}';
    } catch (e) {
      return String(v);
    }
  }

  const timers = new Map();
  const counters = new Map();
  let groupIndent = '';

  function out(level, type, args, text) {
    const dt = lh.dtConsole;
    const line = text === undefined ? fmt(args, !dt) : text(!dt);

    if (dt) dt(level, type, args, groupIndent + line);
    else lh.log(level, groupIndent + line);
  }

  global.console = {
    log: (...a) => out(0, 'log', a),
    info: (...a) => out(1, 'info', a),
    warn: (...a) => out(2, 'warning', a),
    error: (...a) => out(3, 'error', a),
    debug: (...a) => out(4, 'debug', a),
    trace: (...a) => out(4, 'trace', a, q => 'Trace: ' + fmt(a, q) + '\n' + stackFrames(new Error().stack)),
    dir: (...a) => out(0, 'dir', a),
    dirxml: (...a) => out(0, 'dirxml', a),
    table: (...a) => out(0, 'table', a),
    assert: (c, ...a) => {
      if (!c) out(3, 'assert', a, q => 'Assertion failed: ' + fmt(a, q));
    },
    group: (...a) => {
      out(0, 'startGroup', a);
      groupIndent += '  ';
    },
    groupCollapsed: (...a) => {
      out(0, 'startGroupCollapsed', a);
      groupIndent += '  ';
    },
    groupEnd: () => {
      groupIndent = groupIndent.slice(2);
      if (lh.dtConsole) lh.dtConsole(0, 'endGroup', [], '');
    },
    time: l => timers.set(l || 'default', lh.now()),
    timeEnd: l => {
      const t = timers.get(l || 'default');
      if (t !== undefined) {
        out(0, 'timeEnd', [], () => (l || 'default') + ': ' + (lh.now() - t).toFixed(2) + ' ms');
        timers.delete(l || 'default');
      }
    },
    timeLog: l => {
      const t = timers.get(l || 'default');
      if (t !== undefined) out(0, 'log', [], () => (l || 'default') + ': ' + (lh.now() - t).toFixed(2) + ' ms');
    },
    count: l => {
      const n = (counters.get(l || 'default') || 0) + 1;
      counters.set(l || 'default', n);
      out(0, 'count', [], () => (l || 'default') + ': ' + n);
    },
    countReset: l => counters.delete(l || 'default'),
    clear() {
      if (lh.dtConsole) lh.dtConsole(0, 'clear', [], '');
    },
    profile() { },
    profileEnd() { },
    timeStamp() { },
    context() {
      return global.console;
    },
    createTask() {
      return { run: f => f() };
    },
  };

  function parseUrl(u) {
    try {
      return new URL(u);
    } catch (e) {
      return null;
    }
  }

  let currentUrl = '';

  // the tab's entries before and after this document's (history.length counts them; a new entry drops those after)
  let tabBefore = 0;
  let tabAfter = 0;

  lh.docInit(() => {
    currentUrl = lh.url();
    historyEntries[0].url = currentUrl;

    const c = lh.historyCounts ? lh.historyCounts() : [0, 0];
    tabBefore = c[0];
    tabAfter = c[1];
  });

  const baseUrl = () => global.document ? global.document.baseURI : currentUrl;

  // the engine needs it for document.URL, base URLs and cookies
  function setCurrentUrl(u) {
    currentUrl = u;
    lh.setUrl(u);
  }

  // Chrome's Location members are all own ([LegacyUnforgeable]; 26-native.js makes them non-configurable), in this
  // order, with Object.prototype.valueOf first; origin and ancestorOrigins have no setter
  const location = {};
  const getOwn = Object.getOwnPropertyDescriptor;
  defProp(location, 'valueOf', { value: Object.prototype.valueOf, writable: true, enumerable: false, configurable: true });

  {
    const urlPart = (f) => getOwn({
      get [f]() {
        const u = parseUrl(currentUrl);
        return u ? u[f] : '';
      }
    }, f).get;

    const setPart = (f) => getOwn({
      set [f](v) {
        const u = parseUrl(currentUrl);
        if (!u) return;
        u[f] = v;
        if (f === 'hash') toFragment(u.href, false);
        else navigateTo(u.href);
      }
    }, f).set;

    const members = {
      // the origins of the frames above, nearest first
      get ancestorOrigins() { return lh.domStringList((lh.ancestorOrigins && lh.ancestorOrigins()) || []); },
      get href() { return currentUrl; },
      set href(v) { navigateTo(String(v)); },
    };

    for (const k of Object.keys(members))
      defProp(location, k, Object.assign(getOwn(members, k), { enumerable: true, configurable: true }));

    defGetter(location, 'origin', urlPart('origin'), undefined);

    for (const f of ['protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'])
      defGetter(location, f, urlPart(f), setPart(f));

    const methods = {
      assign(url) { navigateTo(String(url)); },
      reload() { lh.navigate(currentUrl, true); },
      replace(url) { navigateTo(String(url), true); },
      toString() { return currentUrl; },
    };

    for (const k of Object.keys(methods))
      defProp(location, k, { value: methods[k], writable: true, enumerable: true, configurable: true });
  }

  // a task, so a handler setting the hash again doesn't recurse
  function hashChanged(old) {
    if (old === currentUrl) return;

    const now = currentUrl;
    setTimeout(() => lh.dispatch(global, new global.HashChangeEvent('hashchange', { oldURL: old, newURL: now })), 0);
  }

  // Another fragment of the same page is an entry of its own in the history: Back returns to the fragment before it.
  function toFragment(url, replace) {
    const old = currentUrl;
    if (url === old) return;

    setCurrentUrl(url);

    if (replace) historyEntries[historyIndex] = { state: null, url: currentUrl };
    else {
      historyEntries.splice(historyIndex + 1);
      historyEntries.push({ state: null, url: currentUrl });
      historyIndex++;
      tabAfter = 0;
    }

    lh.historyEntry(replace);
    hashChanged(old);
  }

  // a run of %XX that is not UTF-8 decodes to U+FFFD, where decodeURIComponent throws
  function percentDecode(s) {
    if (s.indexOf('%') < 0) return s;

    try {
      return decodeURIComponent(s);
    } catch (e) { }

    return s.replace(/(?:%[0-9a-f]{2})+/gi, run => utf8Decode(Uint8Array.from(run.slice(1).split('%'), h => parseInt(h, 16)), false, true));
  }

  lh.isScriptUrl = url => {
    const u = parseUrl(new URL(url, baseUrl()).href);
    return !!u && u.protocol === 'javascript:';
  };

  // initiator: the URL of the page that asked, when it is not this one
  function navigateTo(url, replace, initiator) {
    const target = parseUrl(new URL(url, baseUrl()).href);
    if (!target) return;

    const cur = parseUrl(currentUrl);
    if (cur && target.href.split('#')[0] === cur.href.split('#')[0] && target.hash && target.href !== currentUrl) {
      toFragment(target.href, replace === true);
      return;
    }

    if (target.protocol === 'javascript:') {
      if (!lh.csp('url', url)) return;

      lh.evalScript(percentDecode(target.href.slice(11)), '', false);
      return;
    }

    lh.navigate(target.href, false, replace === true, initiator);
  }

  // may change the path, never the origin; file: keeps its path, other schemes only change the fragment
  function sameOriginUrl(url, method) {
    const u = new URL(String(url), baseUrl());
    const page = new URL(currentUrl);
    if (
      u.protocol !== page.protocol ||
      u.host !== page.host ||
      (u.protocol === 'file:'
        ? u.pathname !== page.pathname
        : !/^https?:$/.test(u.protocol) && u.href.split('#')[0] !== page.href.split('#')[0])
    ) {
      throw new DOMException(
        "Failed to execute '" + method + "' on 'History': A history state object with URL '" + u.href +
          "' cannot be created in a document with origin '" + documentOrigin() + "' and URL '" + currentUrl + "'.",
        'SecurityError'
      );
    }

    return u.href;
  }

  // window.origin, document.domain and the origin of messages: about:blank and about:srcdoc frames have their creator's
  // (location.origin stays "null"), a sandboxed frame has none
  const documentOrigin = () => lh.pageOrigin();
  lh.documentOrigin = documentOrigin;

  const historyEntries = [{ state: null, url: currentUrl }];
  let historyIndex = 0;

  const historyImpl = {
    length: () => Math.min(50, tabBefore + historyEntries.length + tabAfter),
    state: () => historyEntries[historyIndex].state,
    push(state, url) {
      if (url !== undefined && url !== null) setCurrentUrl(sameOriginUrl(url, 'pushState'));

      historyEntries.splice(historyIndex + 1);
      historyEntries.push({ state, url: currentUrl });
      historyIndex++;
      tabAfter = 0;

      lh.historyEntry(false);
    },
    replace(state, url) {
      if (url !== undefined && url !== null) setCurrentUrl(sameOriginUrl(url, 'replaceState'));

      historyEntries[historyIndex] = { state, url: currentUrl };
      lh.historyEntry(true);
    },
    // The entries here are those this document made. A step past them is a step to another document, which is the
    // tab's to load; fromTab: the tab's own Back or Forward, which has moved its list already.
    go(n, fromTab) {
      n = Math.trunc(Number(n)) || 0;
      if (!n) {
        global.location.reload();
        return;
      }

      const i = historyIndex + n;
      if (i < 0 || i >= historyEntries.length) {
        if (!fromTab) lh.historyStep(n, false);
        return;
      }

      const old = currentUrl;
      historyIndex = i;
      setCurrentUrl(historyEntries[i].url);
      if (!fromTab) lh.historyStep(n, true);

      const now = currentUrl;
      setTimeout(() => {
        lh.dispatch(global, new global.PopStateEvent('popstate', { state: historyEntries[i].state }));
        if (old !== now && old.split('#')[0] === now.split('#')[0]) {
          lh.dispatch(global, new global.HashChangeEvent('hashchange', { oldURL: old, newURL: now }));
        }
      }, 0);
    },
  };

  lh.historyTraverse = n => historyImpl.go(n, true);

  // The members act on the history they're called on, even when taken from another window (YouTube calls an
  // about:blank iframe's pristine replaceState on its own history). 23-shape puts each window's historyImpl on
  // its History.prototype under this key.
  const historyBrand = lh.privateSymbol('lh.history', true);
  lh.historyImpl = historyImpl;

  // what: Chrome's message prefix, "read the 'length' property from" or "execute 'pushState' on"
  function historyOf(h, what) {
    if (lh.detached) {
      throw new DOMException(
        'Failed to ' + what + " 'History': May not use a History object associated with a Document that is not fully active",
        'SecurityError'
      );
    }

    if (h === history || h === null || h === undefined) return historyImpl;

    const impl = typeof h === 'object' ? lh.protoBrand(h, historyBrand) : undefined;
    if (impl !== undefined) return impl;

    // another kind of object (History.prototype itself, {}): Chrome's bindings refuse it
    if (!lh.isBrand(h, Object.getPrototypeOf(history), 'History')) throw new TypeError('Illegal invocation');
    return historyImpl;
  }

  const history = {
    get length() { return historyOf(this, "read the 'length' property from").length(); },
    get state() { return historyOf(this, "read the 'state' property from").state(); },
    get scrollRestoration() { return historyOf(this, "read the 'scrollRestoration' property from").scrollRestoration || 'auto'; },
    set scrollRestoration(v) {
      const h = historyOf(this, "set the 'scrollRestoration' property on");
      // an enum: other values are ignored
      v = String(v);
      if (v === 'auto' || v === 'manual') h.scrollRestoration = v;
    },
    pushState(state, title, url) {
      const h = historyOf(this, "execute 'pushState' on");
      h.push(historyState(state, 'pushState'), url);
    },
    replaceState(state, title, url) {
      const h = historyOf(this, "execute 'replaceState' on");
      h.replace(historyState(state, 'replaceState'), url);
    },
    go(n) { historyOf(this, "execute 'go' on").go(n); },
    back() { historyOf(this, "execute 'back' on").go(-1); },
    forward() { historyOf(this, "execute 'forward' on").go(1); },
  };

  const wakeLocks = new Set();
  const wakeLockToken = {};

  class WakeLockSentinel extends global.EventTarget {
    constructor(token) {
      if (token !== wakeLockToken) throw new TypeError('Illegal constructor');
      super();
      this._released = false;
      this.onrelease = null;
    }

    get released() { return this._released; }
    get type() { return 'screen'; }

    release() {
      if (!this._released) {
        this._released = true;
        wakeLocks.delete(this);
        if (wakeLocks.size === 0) lh.wakeLock(false);

        lh.dispatch(this, new global.Event('release'));
      }

      return Promise.resolve();
    }
  }

  global.WakeLockSentinel = WakeLockSentinel;

  // navigator.mediaSession.metadata takes one: open.spotify.com sets it while a track is shown (the stub threw)
  const mediaMeta = new WeakMap();

  const mediaMetaOf = (self) => {
    const m = mediaMeta.get(self);
    if (!m) throw new TypeError('Illegal invocation');
    return m;
  };

  const mediaArtwork = (list) => Array.from(list || [], (a) => ({
    src: new URL(String(a.src), baseUrl()).href,
    sizes: a.sizes === undefined ? '' : String(a.sizes),
    type: a.type === undefined ? '' : String(a.type)
  }));

  class MediaMetadata {
    constructor(init) {
      const o = init == null ? {} : init;
      const text = (v) => (v === undefined ? '' : String(v));
      mediaMeta.set(this, { title: text(o.title), artist: text(o.artist), album: text(o.album), artwork: mediaArtwork(o.artwork) });
    }

    get title() { return mediaMetaOf(this).title; }
    set title(v) { mediaMetaOf(this).title = String(v); }
    get artist() { return mediaMetaOf(this).artist; }
    set artist(v) { mediaMetaOf(this).artist = String(v); }
    get album() { return mediaMetaOf(this).album; }
    set album(v) { mediaMetaOf(this).album = String(v); }

    // a new frozen list of frozen entries on each read, as in Chrome
    get artwork() {
      return Object.freeze(mediaMetaOf(this).artwork.map((a) => Object.freeze({ sizes: a.sizes, src: a.src, type: a.type })));
    }

    set artwork(v) { mediaMetaOf(this).artwork = mediaArtwork(v); }

    get chapterInfo() {
      mediaMetaOf(this);

      return Object.freeze([]);
    }
  }

  Object.defineProperty(MediaMetadata.prototype, Symbol.toStringTag, { value: 'MediaMetadata', configurable: true });
  global.MediaMetadata = MediaMetadata;

  function releaseWakeLocks() {
    for (const s of Array.from(wakeLocks))
      s.release();
  }

  lh.releaseWakeLocks = releaseWakeLocks;

  let ua = '';
  let uaLanguages = Object.freeze(['en-US']);

  // must match the sec-ch-ua header made in YurbaHTML-Net/src/net_identity.cpp
  const uaProductBrand = 'Google Chrome';

  function uaMajor() {
    const m = /Chrome\/(\d+)/.exec(ua);
    return m ? +m[1] : 158;
  }

  // the real Chrome build of that major: the installed Chrome's (lh.chromeFullVersion, as chrome_full_version in
  // YurbaHTML-Net/src/net_identity.cpp sends it)
  function uaFullVersion() {
    const major = uaMajor();
    const v = String(lh.chromeFullVersion());
    return v.startsWith(major + '.') ? v : major + '.0.0.0';
  }

  function uaBrands(full) {
    const major = uaMajor();
    const version = full ? uaFullVersion() : String(major);

    const chars = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
    const greaseVersion = ['8', '99', '24'][major % 3];
    const grease = {
      brand: 'Not' + chars[major % 11] + 'A' + chars[(major + 1) % 11] + 'Brand',
      version: full ? greaseVersion + '.0.0.0' : greaseVersion
    };

    const order = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]][major % 6];

    const out = [];
    out[order[0]] = grease;
    out[order[1]] = { brand: 'Chromium', version };
    out[order[2]] = { brand: uaProductBrand, version };

    return out;
  }

  const storageQuota = 299706064896;
  // UADataValues' members, sorted
  const uaDataOrder = [
    'architecture', 'bitness', 'brands', 'formFactors', 'fullVersionList', 'mobile', 'model', 'platform', 'platformVersion',
    'uaFullVersion', 'wow64'
  ];

  // lock_store's locks of this origin, for navigator.locks and IndexedDB (10-idb.js). What an answer can be:
  const LOCK_GRANTED = 1;
  const LOCK_STOLEN = 3;
  const lockAnswers = new Map();

  // fn(outcome, generation, ticket) runs at once if the answer is known, else in a task of its own, and again if the lock
  // is stolen. The ticket is for lh.releaseLock. Arguments: lockAcquire in js_engine_window.cpp
  lh.acquireLock = function (db, items, flags, client, fn) {
    const [ticket, outcome, generation] = lh.lockAcquire(db, items, flags, client);
    lockAnswers.set(ticket, fn);
    if (outcome) lh.lockEvent(ticket, outcome, generation);
    return ticket;
  };

  lh.releaseLock = function (ticket) {
    if (lockAnswers.delete(ticket)) lh.lockRelease(ticket);
  };

  lh.lockEvent = function (ticket, outcome, generation) {
    const fn = lockAnswers.get(ticket);
    if (!fn) return;

    if (outcome !== LOCK_GRANTED) lockAnswers.delete(ticket);
    fn(outcome, generation, ticket);
  };

  class Lock {
    constructor(name, mode) {
      lh.ro(this, 'name').name = name;
      lh.ro(this, 'mode').mode = mode;
    }
  }

  let lockClient = '';

  function requestLock(name, options, callback, resolve, reject) {
    const fail = (text, kind) => new DOMException("Failed to execute 'request' on 'LockManager': " + text, kind || 'NotSupportedError');

    if (typeof callback !== 'function') {
      throw lh.bindingError(
        TypeError,
        "Failed to execute 'request' on 'LockManager': ",
        'The callback provided is not a function.'
      );
    }

    const ifAvailable = !!options.ifAvailable;
    const signal = options.signal;
    const steal = !!options.steal;
    const mode = options.mode === undefined ? 'exclusive' : String(options.mode);
    if (mode !== 'exclusive' && mode !== 'shared') {
      throw lh.bindingError(
        TypeError,
        "Failed to execute 'request' on 'LockManager': ",
        "The provided value '" + mode + "' is not a valid enum value of type LockMode."
      );
    }

    if (name[0] === '-') throw fail("Names cannot start with '-'.");
    if (steal && ifAvailable) throw fail("The 'steal' and 'ifAvailable' options cannot be used together.");
    if (steal && mode !== 'exclusive') throw fail("The 'steal' option may only be used with 'exclusive' locks.");
    if (signal && (steal || ifAvailable)) {
      throw fail("The 'signal' and '" + (steal ? 'steal' : 'ifAvailable') + "' options cannot be used together.");
    }
    if (signal && signal.aborted) throw signal.reason;
    if (documentOrigin() === 'null') throw fail('Access to the Locks API is denied in this context.', 'SecurityError');

    if (!lockClient) lockClient = lh.randomUUID();

    const answered = (outcome, generation, ticket) => {
      if (signal) lh.unlisten(signal, 'abort', onAbort);

      if (outcome === LOCK_STOLEN) {
        reject(new DOMException("Lock broken by another request with the 'steal' option.", 'AbortError'));
        return;
      }

      const lock = outcome === LOCK_GRANTED ? new Lock(name, mode) : null;

      Promise.resolve().then(() => callback(lock)).then(v => {
        lh.releaseLock(ticket);
        resolve(v);
      }, e => {
        lh.releaseLock(ticket);
        reject(e);
      });
    };

    const onAbort = () => {
      lh.releaseLock(ticket);
      reject(signal.reason);
    };

    if (signal) lh.listen(signal, 'abort', onAbort);
    const ticket = lh.acquireLock(
      null,
      [(mode === 'shared' ? 's' : 'x') + name],
      (ifAvailable ? 1 : 0) | (steal ? 2 : 0),
      lockClient,
      answered
    );
  }

  const navigator = {
    userAgent: '',
    appName: 'Netscape',
    appCodeName: 'Mozilla',
    appVersion: '',
    product: 'Gecko',
    productSub: '20030107',
    vendor: 'Google Inc.',
    vendorSub: '',
    platform: 'Win32',
    language: 'en-US',
    languages: uaLanguages,
    onLine: true,
    cookieEnabled: true,
    doNotTrack: null,
    hardwareConcurrency: 4,
    maxTouchPoints: 0,
    get deviceMemory() {
      return lh.memoryInfo()[3];
    },
    pdfViewerEnabled: false,
    webdriver: false,
    javaEnabled() {
      return false;
    },
    sendBeacon() {
      return true;
    },
    vibrate() {
      return false;
    },
    registerProtocolHandler() { },
    canShare() {
      return false;
    },
    share() {
      return Promise.reject(new DOMException('Share is not supported', 'NotSupportedError'));
    },
    plugins: null,
    mimeTypes: null,
    connection: { effectiveType: '4g', rtt: 50, downlink: 10, saveData: false, addEventListener() { }, removeEventListener() { } },
    clipboard: {
      writeText() {
        return Promise.resolve();
      },
      readText() {
        return Promise.resolve('');
      },
      write() {
        return Promise.resolve();
      },
      read() {
        return Promise.resolve([]);
      }
    },
    mediaDevices: {
      getUserMedia() {
        return Promise.reject(new DOMException(
          'navigator.mediaDevices.getUserMedia(): the camera and the microphone are not supported by this browser',
          'NotAllowedError'
        ));
      },
      enumerateDevices() {
        return Promise.resolve([]);
      },
      addEventListener() { },
      removeEventListener() { }
    },
    // incognito detectors take a small quota for a private window
    webkitTemporaryStorage: {
      queryUsageAndQuota(ok) {
        if (typeof ok === 'function') setTimeout(() => ok(0, storageQuota), 0);
      },
      requestQuota(n, ok) {
        if (typeof ok === 'function') setTimeout(() => ok(Math.min(Number(n) || 0, storageQuota)), 0);
      }
    },
    webkitPersistentStorage: {
      queryUsageAndQuota(ok) {
        if (typeof ok === 'function') setTimeout(() => ok(0, 0), 0);
      },
      requestQuota(n, ok) {
        if (typeof ok === 'function') setTimeout(() => ok(0), 0);
      }
    },
    storage: {
      estimate() {
        return Promise.resolve({ quota: storageQuota, usage: 0, usageDetails: {} });
      },
      persist() {
        return Promise.resolve(false);
      },
      persisted() {
        return Promise.resolve(false);
      }
    },
    userAgentData: {
      brands: uaBrands(),
      mobile: false,
      platform: 'Windows',
      getHighEntropyValues(hints) {
        // platformVersion 13.0.0 and up is Windows 11
        const all = {
          architecture: 'x86',
          bitness: '64',
          model: '',
          platformVersion: lh.platformVersion(),
          uaFullVersion: uaFullVersion(),
          wow64: false,
          formFactors: ['Desktop'],
          fullVersionList: uaBrands(true)
        };

        const got = { brands: uaBrands(), mobile: false, platform: 'Windows' };
        for (const h of Array.isArray(hints) ? hints : [])
          if (h in all) got[h] = all[h];

        // an IDL dictionary (UADataValues) becomes an object with its members in code-unit order: architecture, brands,
        // mobile, model, ... (sign-in's BotGuard reads the order)
        const out = {};
        for (let i = 0; i < uaDataOrder.length; i++)
          if (uaDataOrder[i] in got) out[uaDataOrder[i]] = got[uaDataOrder[i]];

        return Promise.resolve(out);
      },
      toJSON() { return { brands: this.brands, mobile: this.mobile, platform: this.platform }; },
    },
    locks: {
      request(name, options, callback) {
        const few = arguments.length;

        return new Promise((resolve, reject) => {
          if (few < 2) {
            throw lh.bindingError(
              TypeError,
              "Failed to execute 'request' on 'LockManager': ",
              '2 arguments required, but only ' + few + ' present.'
            );
          }

          requestLock(String(name), few === 2 ? {} : options || {}, few === 2 ? options : callback, resolve, reject);
        });
      },
      query() {
        if (documentOrigin() === 'null') {
          return Promise.reject(new DOMException(
            "Failed to execute 'query' on 'LockManager': Access to the Locks API is denied in this context.",
            'SecurityError'
          ));
        }

        const held = [];
        const pending = [];
        const all = lh.lockQuery();

        for (let i = 0; i < all.length; i += 4)
          (all[i] ? held : pending).push({ name: all[i + 1], mode: all[i + 2] ? 'exclusive' : 'shared', clientId: all[i + 3] });

        return Promise.resolve({ held, pending });
      },
    },
    wakeLock: {
      request(type = 'screen') {
        if (String(type) !== 'screen') {
          return Promise.reject(new TypeError(
            "navigator.wakeLock.request(): the type '" + type + "' is not a valid WakeLockType (only 'screen')"
          ));
        }
        if (global.document && global.document.hidden) {
          return Promise.reject(new DOMException(
            'navigator.wakeLock.request(): the page is not visible',
            'NotAllowedError'
          ));
        }

        const sentinel = new WakeLockSentinel(wakeLockToken);
        wakeLocks.add(sentinel);
        if (wakeLocks.size === 1) lh.wakeLock(true);

        return Promise.resolve(sentinel);
      },
    },
    getBattery() {
      return Promise.resolve({
        charging: true,
        level: 1,
        chargingTime: 0,
        dischargingTime: Infinity,
        addEventListener() { },
        removeEventListener() { }
      });
    },
    requestMediaKeySystemAccess(keySystem, configs) { return lh.requestMediaKeySystemAccess(keySystem, configs); },
    getInstalledRelatedApps() { return Promise.resolve([]); },
    mediaSession: { setActionHandler() { }, metadata: null, playbackState: 'none' },
  };

  // navigator.plugins and navigator.mimeTypes: empty, or what every browser with a PDF viewer lists (the HTML
  // standard's fixed five plugins and two types), when the host shows PDFs itself.
  const PLUGIN_KEY = lh.privateSymbol('plugin');

  function pluginList(Class, items) {
    const list = Object.create(Class.prototype);

    items.forEach((item, i) => {
      Object.defineProperty(list, i, { value: item, enumerable: true, configurable: true });
      Object.defineProperty(list, item._key, { value: item, enumerable: false, configurable: true });
    });

    Object.defineProperty(list, '_items', { value: items });
    return list;
  }

  function pluginIndex(list, i) {
    i = i >>> 0;
    return i < list._items.length ? list._items[i] : null;
  }

  function pluginNamed(list, name) {
    name = String(name);
    return list._items.find(x => x._key === name) || null;
  }

  class MimeType {
    constructor(key, type, plugin) {
      if (key !== PLUGIN_KEY) throw new TypeError('Illegal constructor');
      Object.defineProperty(this, '_key', { value: type });
      Object.defineProperty(this, '_plugin', { value: plugin, writable: true });
    }

    get type() { return this._key; }
    get description() { return 'Portable Document Format'; }
    get suffixes() { return 'pdf'; }
    get enabledPlugin() { return this._plugin; }
  }

  // the item list of a plugin, plugin list or MIME type list; another object is an Illegal invocation
  const pluginItems = (o) => {
    const a = o !== null && typeof o === 'object' ? o._items : undefined;
    if (!Array.isArray(a)) throw new TypeError('Illegal invocation');
    return a;
  };

  class Plugin {
    constructor(key, name) {
      if (key !== PLUGIN_KEY) throw new TypeError('Illegal constructor');
      Object.defineProperty(this, '_key', { value: name });
      Object.defineProperty(this, '_items', { value: [], writable: true });
    }

    get name() { return this._key; }
    get description() { return 'Portable Document Format'; }
    get filename() { return 'internal-pdf-viewer'; }
    get length() { return pluginItems(this).length; }

    item(i) {
      return pluginIndex(this, i);
    }

    namedItem(name) {
      return pluginNamed(this, name);
    }

    [Symbol.iterator]() {
      return this._items[Symbol.iterator]();
    }
  }

  class PluginArray {
    constructor() {
      throw new TypeError('Illegal constructor');
    }

    get length() { return pluginItems(this).length; }

    item(i) {
      return pluginIndex(this, i);
    }

    namedItem(name) {
      return pluginNamed(this, name);
    }

    refresh() { }

    [Symbol.iterator]() {
      return this._items[Symbol.iterator]();
    }
  }

  class MimeTypeArray {
    constructor() {
      throw new TypeError('Illegal constructor');
    }

    get length() { return pluginItems(this).length; }

    item(i) {
      return pluginIndex(this, i);
    }

    namedItem(name) {
      return pluginNamed(this, name);
    }

    [Symbol.iterator]() {
      return this._items[Symbol.iterator]();
    }
  }

  for (const C of [MimeType, Plugin, PluginArray, MimeTypeArray])
    Object.defineProperty(C.prototype, Symbol.toStringTag, { value: C.name, configurable: true });

  Object.assign(global, { MimeType, Plugin, PluginArray, MimeTypeArray });

  function pdfPlugins(on) {
    const plugins = [];
    const types = [];

    if (on) {
      for (const name of ['PDF Viewer', 'Chrome PDF Viewer', 'Chromium PDF Viewer', 'Microsoft Edge PDF Viewer', 'WebKit built-in PDF'])
        plugins.push(new Plugin(PLUGIN_KEY, name));

      for (const type of ['application/pdf', 'text/pdf'])
        types.push(new MimeType(PLUGIN_KEY, type, plugins[0]));

      for (const p of plugins) {
        p._items = types;

        types.forEach((t, i) => {
          Object.defineProperty(p, i, { value: t, enumerable: true, configurable: true });
          Object.defineProperty(p, t._key, { value: t, configurable: true });
        });
      }
    }

    navigator.plugins = pluginList(PluginArray, plugins);
    navigator.mimeTypes = pluginList(MimeTypeArray, types);
    navigator.pdfViewerEnabled = !!on;
  }

  pdfPlugins(false);

  lh.docInit(() => {
    pdfPlugins(lh.pdfViewer());

    ua = lh.userAgent();
    uaLanguages = Object.freeze(String(lh.acceptLanguage() || 'en-US').split(',').map(s => s.split(';')[0].trim()).filter(Boolean));

    navigator.userAgent = ua;
    navigator.appVersion = ua.replace(/^Mozilla\//, '');
    lh.ro(navigator.userAgentData, 'brands').brands = uaBrands();
    navigator.language = uaLanguages[0] || 'en-US';
    navigator.languages = uaLanguages;
    navigator.hardwareConcurrency = lh.hardwareConcurrency();
  });

  // Chrome's UI locales with a region; its others are bare languages
  const uiLocales = new Set(['en-US', 'en-GB', 'es-419', 'pt-BR', 'pt-PT', 'zh-CN', 'zh-TW', 'fr-CA']);

  // a removed frame's navigator and screen, as Chrome's read: no user agent, the browser's UI language (approximated from
  // the first accepted one), no cookies, no connection, no client hints, no screen orientation
  lh.detachHooks.push(() => {
    const own = (o) => (lh.protoStore && lh.protoStore(o)) || o;
    const first = String(uaLanguages[0] || 'en-US');
    const lang = uiLocales.has(first) ? first : first.split('-')[0];

    Object.assign(own(navigator), {
      userAgent: '',
      appVersion: '',
      language: lang,
      languages: Object.freeze([lang]),
      cookieEnabled: false,
      connection: null,
      pdfViewerEnabled: false,
      userAgentData: undefined
    });

    own(screen).orientation = null;
  });

  // CSS px
  const screenRect = () => {
    if (lh.detached) return [0, 0, 0, 0, 0, 0];

    const s = lh.screen && lh.screen();
    if (s) return s.map(Math.round);

    const v = lh.viewport(false);
    return [v[0], v[1], v[0], v[1], 0, 0];
  };

  const screen = {
    get width() { return screenRect()[0]; },
    get height() { return screenRect()[1]; },
    get availWidth() { return screenRect()[2]; },
    get availHeight() { return screenRect()[3]; },
    get availLeft() { return screenRect()[4]; },
    get availTop() { return screenRect()[5]; },
    colorDepth: 24,
    pixelDepth: 24,
  };

  // screen.orientation: a ScreenOrientation (an EventTarget, Chrome's members in its order); landscape when the screen
  // is wider. lock() is for phones and tablets: a desktop refuses it as Chrome does.
  const orientationKey = {};
  const orientations = new WeakSet();

  const ownOrientation = (o) => {
    if (!orientations.has(o)) throw new TypeError('Illegal invocation');
  };

  class ScreenOrientation extends global.EventTarget {
    constructor(key) {
      if (key !== orientationKey) throw new TypeError('Illegal constructor');
      super();
      orientations.add(this);
    }

    get angle() {
      ownOrientation(this);
      return 0;
    }

    get type() {
      ownOrientation(this);

      const r = screenRect();
      return r[0] >= r[1] ? 'landscape-primary' : 'portrait-primary';
    }

    lock(orientation) {
      ownOrientation(this);
      return Promise.reject(new DOMException('screen.orientation.lock() is not available on this device.', 'NotSupportedError'));
    }

    unlock() {
      ownOrientation(this);
    }
  }

  lh.defineHandlers(ScreenOrientation.prototype, ['change'], false);
  Object.defineProperty(ScreenOrientation.prototype, Symbol.toStringTag, { value: 'ScreenOrientation', configurable: true });
  global.ScreenOrientation = ScreenOrientation;
  screen.orientation = new ScreenOrientation(orientationKey);

  class Storage {
    constructor() {
      throw new TypeError('Illegal constructor');
    }

    getItem(k) {
      return lh.storage(STORAGE_CALL.get, this === sessionStore, String(k));
    }

    setItem(k, v) {
      if (!lh.storage(STORAGE_CALL.set, this === sessionStore, String(k), String(v))) {
        throw new DOMException(
          "Failed to execute 'setItem' on 'Storage': Setting the value of '" + k + "' exceeded the quota.",
          'QuotaExceededError'
        );
      }
    }

    removeItem(k) {
      lh.storage(STORAGE_CALL.remove, this === sessionStore, String(k));
    }

    clear() {
      lh.storage(STORAGE_CALL.clear, this === sessionStore);
    }

    key(i) {
      const keys = lh.storage(STORAGE_CALL.keys, this === sessionStore);
      i = Number(i) >>> 0;
      return i < keys.length ? keys[i] : null;
    }

    get length() {
      if (!lh.isBrand(this, Storage.prototype, 'Storage')) throw new TypeError('Illegal invocation');
      return lh.storage(STORAGE_CALL.keys, this === sessionStore).length;
    }

    get [Symbol.toStringTag]() { return 'Storage'; }
  }

  let sessionStore = null;

  function makeStorage(session) {
    const target = Object.create(Storage.prototype);

    const proxy = new Proxy(target, {
      get(t, k, r) {
        if (typeof k === 'string' && !(k in Storage.prototype)) {
          const v = lh.storage(STORAGE_CALL.get, session, k);
          if (v !== null) return v;
        }

        return Reflect.get(t, k, proxy);
      },
      set(t, k, v) {
        if (typeof k === 'string' && !(k in Storage.prototype)) {
          proxy.setItem(k, v);
          return true;
        }

        return Reflect.set(t, k, v);
      },
      deleteProperty(t, k) {
        if (typeof k === 'string') lh.storage(STORAGE_CALL.remove, session, k);
        return true;
      },
      has(t, k) { return (typeof k === 'string' && lh.storage(STORAGE_CALL.get, session, k) !== null) || k in t; },
      ownKeys() { return lh.storage(STORAGE_CALL.keys, session); },
      getOwnPropertyDescriptor(t, k) {
        if (typeof k !== 'string') return undefined;

        const v = lh.storage(STORAGE_CALL.get, session, k);
        return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true };
      },
    });

    lh.shareState(proxy, target);
    if (session) sessionStore = proxy;

    return proxy;
  }

  lh.docInit(() => {
    if (lh.sandbox() & 1 && !(lh.sandbox() & 2)) {
      for (const k of ['localStorage', 'sessionStorage']) {
        defProp(global, k, {
          get() {
            throw new DOMException(
              "Failed to read the '" + k + "' property from 'Window': The document is sandboxed and lacks the 'allow-same-origin' flag.",
              'SecurityError'
            );
          },
          configurable: true,
          enumerable: true
        });
      }
    } else {
      global.localStorage = makeStorage(false);
      global.sessionStorage = makeStorage(true);
    }
  });

  global.Storage = Storage;

  // WebIDL pair iterators, as Chrome's: an object of the interface's own iterator prototype ("Headers Iterator", next()
  // over a snapshot) on %IteratorPrototype%, and @@iterator is the entries function itself
  const iteratorProto = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
  const iterState = lh.privateSymbol('iterator');

  function pairIterator(name) {
    const proto = Object.create(iteratorProto);

    Object.defineProperty(proto, 'next', {
      value: {
        next() {
          const it = this !== null && typeof this === 'object' ? this[iterState] : undefined;
          if (it === undefined) throw new TypeError('Illegal invocation');

          return it.next();
        }
      }.next,
      writable: true,
      enumerable: true,
      configurable: true
    });

    Object.defineProperty(proto, Symbol.toStringTag, { value: name + ' Iterator', configurable: true });

    return (items) => {
      const o = Object.create(proto);
      Object.defineProperty(o, iterState, { value: items[Symbol.iterator]() });
      return o;
    };
  }

  function iterableEntries(C) {
    Object.defineProperty(C.prototype, Symbol.iterator, { value: C.prototype.entries, writable: true, configurable: true });
  }

  const usIter = pairIterator('URLSearchParams');
  const fdIter = pairIterator('FormData');
  const headersIter = pairIterator('Headers');

  // the state is serialized, as Chrome's: history.state is a copy, and what can't be cloned throws
  function historyState(state, what) {
    try {
      return global.structuredClone(state);
    } catch (e) {
      if (e && e.name === 'DataCloneError') {
        throw new DOMException(
          "Failed to execute '" + what + "' on 'History': " + String(e.message).replace(/^Failed to execute 'structuredClone' on 'Window': /, ''),
          'DataCloneError'
        );
      }
      throw e;
    }
  }

  class URLSearchParams {
    constructor(init) {
      this._list = [];

      if (init instanceof URLSearchParams) this._list = init._list.map(p => p.slice());
      else if (typeof init === 'string') this._parse(init);
      else if (init && typeof init === 'object' && typeof init[Symbol.iterator] === 'function') {
        for (const pair of init) {
          const p = pair && typeof pair === 'object' && typeof pair[Symbol.iterator] === 'function' ? Array.from(pair) : null;
          if (!p || p.length !== 2) {
            throw lh.bindingError(
              TypeError,
              "Failed to construct 'URLSearchParams': ",
              "Each query pair must be an iterable [name, value] tuple"
            );
          }

          this._list.push([String(p[0]), String(p[1])]);
        }
      } else if (init && typeof init === 'object') {
        for (const k of Object.keys(init))
          this._list.push([k, String(init[k])]);
      }

      this._url = null;
    }

    _parse(s) {
      this._list = [];
      if (s.startsWith('?')) s = s.slice(1);

      for (const part of s.split('&')) {
        if (!part) continue;

        const i = part.indexOf('=');
        const dec = x => percentDecode(x.replace(/\+/g, ' '));

        this._list.push(i < 0 ? [dec(part), ''] : [dec(part.slice(0, i)), dec(part.slice(i + 1))]);
      }
    }

    _update() {
      if (this._url) {
        const s = this.toString();
        const parts = lh.urlSet(this._url._parts[0], 8, s);
        if (parts) this._url._parts = parts;
      }
    }

    append(k, v) {
      this._list.push([String(k), String(v)]);
      this._update();
    }

    // arguments convert once, before the list is searched (an empty list too)
    delete(k, v) {
      k = String(k);
      if (v !== undefined) v = String(v);

      this._list = this._list.filter(p => !(p[0] === k && (v === undefined || p[1] === v)));
      this._update();
    }

    get(k) {
      k = String(k);
      const p = this._list.find(p => p[0] === k);
      return p ? p[1] : null;
    }

    getAll(k) {
      k = String(k);
      return this._list.filter(p => p[0] === k).map(p => p[1]);
    }

    has(k, v) {
      k = String(k);
      if (v !== undefined) v = String(v);
      return this._list.some(p => p[0] === k && (v === undefined || p[1] === v));
    }

    set(k, v) {
      const i = this._list.findIndex(p => p[0] === String(k));

      if (i < 0) this._list.push([String(k), String(v)]);
      else {
        this._list[i][1] = String(v);
        this._list = this._list.filter((p, j) => j <= i || p[0] !== String(k));
      }

      this._update();
    }

    sort() {
      this._list.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
      this._update();
    }

    forEach(fn, thisArg) {
      for (const [k, v] of this._list)
        fn.call(thisArg, v, k, this);
    }

    keys() {
      return usIter(this._list.map(p => p[0]));
    }

    values() {
      return usIter(this._list.map(p => p[1]));
    }

    entries() {
      return usIter(this._list.map(p => p.slice()));
    }

    get size() { return this._list.length; }

    toString() {
      const enc = s => encodeURIComponent(s)
        .replace(/%20/g, '+')
        .replace(/[!'()~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

      return this._list.map(p => enc(p[0]) + '=' + enc(p[1])).join('&');
    }
  }

  // parts from lh.urlParse/urlSet (ada): href, protocol, username, password, host, hostname, port, pathname, search, hash, origin
  const urlPart = { href: 0, protocol: 1, username: 2, password: 3, host: 4, hostname: 5, port: 6, pathname: 7, search: 8, hash: 9 };

  class URL {
    constructor(url, base) {
      if (arguments.length < 1) throw lh.bindingError(TypeError, "Failed to construct 'URL': ", "1 argument required, but only 0 present.");

      const parts = lh.urlParse(String(url), base === undefined ? undefined : String(base));
      if (!parts) throw lh.bindingError(TypeError, "Failed to construct 'URL': ", "Invalid URL");

      this._parts = parts;
    }

    _setPart(name, v) {
      const parts = lh.urlSet(this._parts[0], urlPart[name], String(v));
      if (parts) this._parts = parts;

      if (name !== 'hash' && this._params) this._params._parse(this._parts[8]);
    }

    get href() { return this._parts[0]; }

    set href(v) {
      const parts = lh.urlParse(String(v));
      if (!parts) throw lh.bindingError(TypeError, "Failed to set the 'href' property on 'URL': ", "Invalid URL");

      this._parts = parts;
      if (this._params) this._params._parse(parts[8]);
    }

    get protocol() { return this._parts[1]; }
    set protocol(v) { this._setPart('protocol', v); }
    get username() { return this._parts[2]; }
    set username(v) { this._setPart('username', v); }
    get password() { return this._parts[3]; }
    set password(v) { this._setPart('password', v); }
    get host() { return this._parts[4]; }
    set host(v) { this._setPart('host', v); }
    get hostname() { return this._parts[5]; }
    set hostname(v) { this._setPart('hostname', v); }
    get port() { return this._parts[6]; }
    set port(v) { this._setPart('port', v); }
    get pathname() { return this._parts[7]; }
    set pathname(v) { this._setPart('pathname', v); }
    get search() { return this._parts[8]; }
    set search(v) { this._setPart('search', v); }
    get hash() { return this._parts[9]; }
    set hash(v) { this._setPart('hash', v); }

    // Chrome gives file: URLs, and blob: URLs made on file: pages, the origin "file://"
    get origin() {
      const p = this._parts;
      return p[1] === 'file:' || (p[1] === 'blob:' && p[7].startsWith('file:')) ? 'file://' : p[10];
    }

    get searchParams() {
      if (!this._params) {
        this._params = new URLSearchParams(this._parts[8]);
        this._params._url = this;
      }

      return this._params;
    }

    toString() {
      return this.href;
    }

    toJSON() {
      return this.href;
    }

    static canParse(u, b) {
      return !!lh.urlParse(String(u), b === undefined ? undefined : String(b));
    }

    static parse(u, b) {
      try {
        return new URL(u, b);
      } catch (e) {
        return null;
      }
    }

    static createObjectURL(blob) {
      // the native side takes a blob URL's origin from what follows "blob:", so file pages keep file://
      const origin = documentOrigin();
      const uuid = lh.randomUUID();
      const id = 'blob:' + origin + '/' + uuid;

      blobUrls.set(id, blob);
      return id;
    }

    static revokeObjectURL(u) {
      blobUrls.delete(u);
    }
  }

  const blobUrls = new Map();

  lh.blobForUrl = url => {
    const b = blobUrls.get(String(url).split('#')[0]);
    return b ? [b._bytes, b.type] : null;
  };

  global.URL = URL;
  global.URLSearchParams = URLSearchParams;
  global.webkitURL = URL;

  // the class itself, whatever a page puts in window.URL
  lh.URLClass = URL;

  iterableEntries(URLSearchParams);

  const utf8Encode = s => new Uint8Array(lh.utf8Encode(String(s)));
  const utf8Decode = (bytes, fatal, keepBOM) => lh.utf8Decode(bytes, !!fatal, !!keepBOM);

  function bytesOf(v) {
    if (v instanceof Uint8Array) return v;
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    if (isBlob(v)) return v._bytes;
    if (lh.isBuffer(v)) return new Uint8Array(v);
    return utf8Encode(String(v));
  }

  function concatBytes(chunks) {
    if (chunks.length === 1) return chunks[0];

    let len = 0;
    for (const c of chunks)
      len += c.byteLength;

    const out = new Uint8Array(len);
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.byteLength;
    }

    return out;
  }

  const singleByte = {
    // 0x80-0xFF
    'windows-1251': 'ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—�™љ›њќћџ ЎўЈ¤Ґ¦§Ё©Є«¬­®Ї°±Ііґµ¶·ё№є»јЅѕїАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюя',
    'koi8-r': '─│┌┐└┘├┤┬┴┼▀▄█▌▐░▒▓⌠■∙√≈≤≥ ⌡°²·÷═║╒ё╓╔╕╖╗╘╙╚╛╜╝╞╟╠╡Ё╢╣╤╥╦╧╨╩╪╫╬©юабцдефгхийклмнопярстужвьызшэщчъЮАБЦДЕФГХИЙКЛМНОПЯРСТУЖВЬЫЗШЭЩЧЪ',
    'windows-1252': '€�‚ƒ„…†‡ˆ‰Š‹Œ�Ž��‘’“”•–—˜™š›œ�žŸ',
  };

  // the Ukrainian and Belarusian letters are all that differs
  singleByte['koi8-u'] = Array.from(singleByte['koi8-r'], (c, i) => ({
    0x24: 'є',
    0x26: 'і',
    0x27: 'ї',
    0x2d: 'ґ',
    0x2e: 'ў',
    0x34: 'Є',
    0x36: 'І',
    0x37: 'Ї',
    0x3d: 'Ґ',
    0x3e: 'Ў'
  })[i] || c).join('');

  const encodingAliases = {
    'utf8': 'utf-8', 'unicode-1-1-utf-8': 'utf-8', 'cp1251': 'windows-1251', 'x-cp1251': 'windows-1251',
    'koi8': 'koi8-r', 'koi': 'koi8-r', 'koi8-ru': 'koi8-u',
    'latin1': 'windows-1252', 'iso-8859-1': 'windows-1252', 'ascii': 'windows-1252', 'us-ascii': 'windows-1252',
    'cp1252': 'windows-1252', 'iso8859-1': 'windows-1252', 'l1': 'windows-1252',
    'utf-16': 'utf-16le', 'ucs-2': 'utf-16le', 'unicode': 'utf-16le',
  };

  function normalizeEncoding(label) {
    const l = String(label === undefined ? 'utf-8' : label).trim().toLowerCase();
    const n = encodingAliases[l] || l;
    if (n === 'utf-8' || n === 'utf-16le' || n === 'utf-16be' || singleByte[n]) return n;

    // every other encoding of the standard is decoded by the engine, as it is for pages
    const known = lh.encodingName ? lh.encodingName(l) : '';
    if (known === 'utf-8' || known === 'utf-16le' || known === 'utf-16be' || singleByte[known]) return known;

    return known || null;
  }

  function decodeBytes(b, encoding, fatal, keepBOM) {
    if (encoding === 'utf-8') return utf8Decode(b, fatal, keepBOM);

    if (encoding === 'utf-16le' || encoding === 'utf-16be') {
      const le = encoding === 'utf-16le';
      let s = '';
      let i = 0;

      if (!keepBOM && b.length >= 2 && (
        (le && b[0] === 0xff && b[1] === 0xfe) ||
        (!le && b[0] === 0xfe && b[1] === 0xff)
      )) i = 2;

      for (; i + 1 < b.length; i += 2)
        s += String.fromCharCode(le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1]);

      if (i < b.length) s += '\uFFFD';
      // an odd byte or half of a surrogate pair
      if (fatal && (i < b.length || !s.isWellFormed())) {
        throw lh.bindingError(TypeError, "Failed to execute 'decode' on 'TextDecoder': ", 'The encoded data was not valid.');
      }

      return s.toWellFormed();
    }

    const table = singleByte[encoding];
    if (table === undefined) {
      const text = lh.decodeText(b, encoding);
      if (text === null) return '';

      if (fatal && text.includes('\uFFFD')) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'decode' on 'TextDecoder': ",
          "The encoded data was not valid."
        );
      }

      return text;
    }

    let s = '';

    for (let i = 0; i < b.length; i++) {
      const c = b[i];
      if (c < 0x80) s += String.fromCharCode(c);
      else if (encoding === 'windows-1252') s += c < 0xa0 ? table[c - 0x80] : String.fromCharCode(c);
      else s += table[c - 0x80];
    }

    return s;
  }

  function utf8Tail(b) {
    for (let back = 1; back <= Math.min(3, b.length); back++) {
      const c = b[b.length - back];
      if ((c & 0xc0) === 0x80) continue;

      const need = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
      return need > back ? back : 0;
    }

    return 0;
  }

  class TextEncoder {
    get encoding() { return 'utf-8'; }

    encode(s) {
      return utf8Encode(s === undefined ? '' : s);
    }

    encodeInto(s, dest) {
      s = String(s);

      let read = 0;
      let written = 0;

      for (const ch of s) {
        const cp = ch.codePointAt(0);
        const n = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
        if (written + n > dest.length) break;

        dest.set(utf8Encode(ch), written);
        written += n;
        read += ch.length;
      }

      return { read, written };
    }
  }

  // how many bytes the character that starts with this byte has, in the encodings with more than one
  const multiByteLead = {
    'shift_jis': c => (c >= 0xa1 && c <= 0xdf ? 1 : 2),
    'euc-jp': c => (c === 0x8f ? 3 : 2),
    'gbk': () => 2,
    'big5': () => 2,
    'euc-kr': () => 2,
    'gb18030': (c, next) => (next >= 0x30 && next <= 0x39 ? 4 : 2),
  };

  class TextDecoder {
    constructor(label, options) {
      const e = normalizeEncoding(label);
      if (!e) {
        throw lh.bindingError(
          RangeError,
          "Failed to construct 'TextDecoder': ",
          "The encoding label provided ('" + label + "') is invalid."
        );
      }

      this._encoding = e;
      this._fatal = !!(options && options.fatal);
      this._ignoreBOM = !!(options && options.ignoreBOM);
      this._pending = null;
      this._started = false;
    }

    get encoding() { return this._encoding; }
    get fatal() { return this._fatal; }
    get ignoreBOM() { return this._ignoreBOM; }

    decode(input, options) {
      const stream = !!(options && options.stream);
      let b = input === undefined || input === null ? new Uint8Array(0) : bytesOf(input);

      if (this._pending) {
        b = concatBytes([this._pending, b]);
        this._pending = null;
      }

      if (stream && this._encoding === 'utf-8') {
        const tail = utf8Tail(b);

        if (tail) {
          this._pending = b.slice(b.length - tail);
          b = b.subarray(0, b.length - tail);
        }
      } else if (stream && this._encoding.startsWith('utf-16') && b.length % 2) {
        this._pending = b.slice(b.length - 1);
        b = b.subarray(0, b.length - 1);
      } else if (stream && multiByteLead[this._encoding]) {
        // a character cut by the end of the chunk waits for the next one
        const lead = multiByteLead[this._encoding];
        let i = 0;

        while (i < b.length) {
          const n = b[i] < 0x80 ? 1 : lead(b[i], b[i + 1]);
          if (i + n > b.length) break;
          i += n;
        }

        if (i < b.length) {
          this._pending = b.slice(i);
          b = b.subarray(0, i);
        }
      }

      const s = decodeBytes(b, this._encoding, this._fatal, this._ignoreBOM || this._started);

      // a byte order mark cut by the end of the first chunk is still to come
      this._started = stream && (this._started || b.length > 0);

      return s;
    }
  }

  global.TextEncoder = TextEncoder;
  global.TextDecoder = TextDecoder;

  // backpressure is approximate

  // An underlying source, sink or transformer: its members read once, in Chrome's order, when the stream is made; the
  // methods still run with the page's object as this
  const streamCallbacks = (o, list) => {
    const r = {};
    if (o === undefined || o === null) return r;

    for (const k of list.split(',')) {
      const v = o[k];
      r[k] = typeof v === 'function' ? function () { return v.apply(o, arguments); } : v;
    }

    return r;
  };

  class ReadableStream {
    constructor(source, strategy) {
      source = streamCallbacks(source, 'type,pull,cancel,start');
      strategy = strategy || {};

      this._source = source;
      this._state = 'readable';
      this._queue = [];
      this._reader = null;
      this._error = undefined;
      this._started = false;
      this._pulling = false;
      this._pullAgain = false;
      this._closeRequested = false;
      this._disturbed = false;

      this._hwm = strategy.highWaterMark !== undefined ? +strategy.highWaterMark : (source.type === 'bytes' ? 0 : 1);

      const s = this;
      this._controller = {
        get desiredSize() { return s._state === 'errored' ? null : s._state === 'closed' ? 0 : s._hwm - s._queue.length; },
        enqueue(chunk) {
          if (s._closeRequested || s._state !== 'readable') throw new TypeError('Cannot enqueue a chunk into a closed stream');

          s._enqueue(chunk);
        },
        close() {
          if (s._closeRequested || s._state !== 'readable') throw new TypeError('Cannot close a closed stream');

          s._closeRequested = true;
          if (!s._queue.length) s._finishClose();
        },
        error(e) { s._fail(e); },
        byobRequest: null,
      };

      let started;
      try {
        started = source.start ? source.start(this._controller) : undefined;
      } catch (e) {
        this._fail(e);
        return;
      }

      Promise.resolve(started).then(() => {
        this._started = true;
        this._pullIfNeeded();
      }, e => this._fail(e));
    }

    get locked() { return !!this._reader; }

    _enqueue(chunk) {
      const r = this._reader;
      if (r && r._requests.length) r._requests.shift().resolve({ value: chunk, done: false });
      else this._queue.push(chunk);

      this._pullIfNeeded();
    }

    _pullIfNeeded() {
      if (!this._started || this._closeRequested || this._state !== 'readable' || !this._source.pull) return;

      const wanted = (this._reader && this._reader._requests.length > 0) || this._hwm - this._queue.length > 0;
      if (!wanted) return;

      if (this._pulling) {
        this._pullAgain = true;
        return;
      }

      this._pulling = true;
      let p;
      try {
        p = this._source.pull(this._controller);
      } catch (e) {
        this._fail(e);
        return;
      }

      Promise.resolve(p).then(() => {
        this._pulling = false;
        if (this._pullAgain) {
          this._pullAgain = false;
          this._pullIfNeeded();
        }
      }, e => this._fail(e));
    }

    _finishClose() {
      this._state = 'closed';
      const r = this._reader;

      if (r) {
        for (const q of r._requests.splice(0))
          q.resolve({ value: undefined, done: true });

        r._resolveClosed();
      }
    }

    _fail(e) {
      if (this._state !== 'readable') return;

      this._state = 'errored';
      this._error = e;
      this._queue = [];

      const r = this._reader;
      if (r) {
        for (const q of r._requests.splice(0))
          q.reject(e);

        r._rejectClosed(e);
      }
    }

    _read() {
      this._disturbed = true;

      if (this._queue.length) {
        const value = this._queue.shift();
        if (this._closeRequested && !this._queue.length) this._finishClose();
        else this._pullIfNeeded();

        return Promise.resolve({ value, done: false });
      }

      if (this._state === 'closed') return Promise.resolve({ value: undefined, done: true });
      if (this._state === 'errored') return Promise.reject(this._error);

      return new Promise((resolve, reject) => {
        this._reader._requests.push({ resolve, reject });
        this._pullIfNeeded();
      });
    }

    _cancel(reason) {
      this._disturbed = true;

      if (this._state === 'closed') return Promise.resolve();
      if (this._state === 'errored') return Promise.reject(this._error);

      this._queue = [];
      this._finishClose();

      try {
        return Promise.resolve(this._source.cancel ? this._source.cancel(reason) : undefined).then(() => undefined);
      } catch (e) {
        return Promise.reject(e);
      }
    }

    cancel(reason) {
      if (this._reader) return Promise.reject(new TypeError('Cannot cancel a locked stream'));
      return this._cancel(reason);
    }

    getReader(options) {
      if (this._reader) {
        throw new TypeError('ReadableStreamDefaultReader constructor can only accept readable streams that are not yet locked to a reader');
      }

      return options && options.mode === 'byob' ? new ReadableStreamBYOBReader(this) : new ReadableStreamDefaultReader(this);
    }

    tee() {
      const reader = this.getReader();

      let c1;
      let c2;
      let canceled1 = false;
      let canceled2 = false;
      let reason1;
      let reason2;
      let resolveCancel;
      const cancelBoth = new Promise(r => { resolveCancel = r; });

      let ended = false;

      const pull = () => reader.read().then(({ value, done }) => {
        if (done) {
          if (ended) return;
          ended = true;
          if (!canceled1) c1.close();
          if (!canceled2) c2.close();
          resolveCancel();
          return;
        }

        if (!canceled1) c1.enqueue(value);
        if (!canceled2) c2.enqueue(value);
      }, e => {
        c1.error(e);
        c2.error(e);
        resolveCancel();
      });

      const cancel = which => reason => {
        if (which === 1) {
          canceled1 = true;
          reason1 = reason;
        } else {
          canceled2 = true;
          reason2 = reason;
        }

        if (canceled1 && canceled2) resolveCancel(reader.cancel([reason1, reason2]));
        return cancelBoth;
      };

      return [
        new ReadableStream({
          start: c => {
            c1 = c;
          },
          pull,
          cancel: cancel(1)
        }),
        new ReadableStream({
          start: c => {
            c2 = c;
          },
          pull,
          cancel: cancel(2)
        })
      ];
    }

    pipeTo(dest, options) {
      options = options || {};

      if (this._reader) return Promise.reject(new TypeError('The stream is locked'));
      if (dest._writer) return Promise.reject(new TypeError('The destination is locked'));

      const reader = this.getReader();
      const writer = dest.getWriter();

      return new Promise((resolve, reject) => {
        let finished = false;
        let onAbort = null;

        const finish = (error, isError) => {
          if (finished) return;
          finished = true;
          if (onAbort) lh.unlisten(options.signal, 'abort', onAbort);

          reader.releaseLock();
          writer.releaseLock();

          if (isError) reject(error);
          else resolve();
        };

        if (options.signal) {
          onAbort = () => {
            const reason = options.signal.reason;
            if (!options.preventAbort) dest.abort(reason);
            if (!options.preventCancel) this._cancel(reason);
            finish(reason, true);
          };

          if (options.signal.aborted) {
            onAbort();
            return;
          }

          lh.listen(options.signal, 'abort', onAbort);
        }

        const step = () => {
          if (finished) return;

          reader.read().then(({ value, done }) => {
            if (finished) return;

            if (done) {
              if (options.preventClose) finish();
              else writer.close().then(() => finish(), e => finish(e, true));
              return;
            }

            writer.write(value).then(step, e => {
              if (!options.preventCancel) this._cancel(e);
              finish(e, true);
            });
          }, e => {
            if (!options.preventAbort) writer.abort(e);
            finish(e, true);
          });
        };

        step();
      });
    }

    pipeThrough(transform, options) {
      const p = this.pipeTo(transform.writable, options);
      p.catch(() => { });
      return transform.readable;
    }

    values(options) {
      const reader = this.getReader();
      const preventCancel = !!(options && options.preventCancel);

      return {
        next() {
          return reader.read().then(r => {
            if (r.done) reader.releaseLock();
            return r;
          });
        },
        return(value) {
          if (!preventCancel) reader.cancel(value);
          reader.releaseLock();
          return Promise.resolve({ value, done: true });
        },
        [Symbol.asyncIterator]() { return this; },
      };
    }

    [Symbol.asyncIterator](options) {
      return this.values(options);
    }

    static from(iterable) {
      if (iterable instanceof ReadableStream) return iterable;

      const it = iterable[Symbol.asyncIterator] ? iterable[Symbol.asyncIterator]() : iterable[Symbol.iterator]();

      return new ReadableStream({
        pull: c => Promise.resolve(it.next()).then(r => {
          if (r.done) c.close();
          else c.enqueue(r.value);
        }),
        cancel: r => {
          if (it.return) return it.return(r);
        },
      }, { highWaterMark: 0 });
    }
  }

  class ReadableStreamDefaultReader {
    constructor(stream) {
      if (stream._reader) throw new TypeError('The stream is locked');

      this._stream = stream;
      this._requests = [];
      stream._reader = this;

      this._closed = new Promise((res, rej) => {
        this._resolveClosed = res;
        this._rejectClosed = rej;
      });
      this._closed.catch(() => { });

      if (stream._state === 'closed') this._resolveClosed();
      else if (stream._state === 'errored') this._rejectClosed(stream._error);
    }

    get closed() { return this._closed; }

    read() {
      if (!this._stream) return Promise.reject(new TypeError('The reader is released'));
      return this._stream._read();
    }

    cancel(reason) {
      if (!this._stream) return Promise.reject(new TypeError('The reader is released'));
      return this._stream._cancel(reason);
    }

    releaseLock() {
      if (!this._stream) return;

      for (const q of this._requests.splice(0))
        q.reject(new TypeError('The reader was released'));

      if (this._stream._state === 'readable') this._rejectClosed(new TypeError('The reader was released'));

      this._stream._reader = null;
      this._stream = null;
    }
  }

  // 27-conform takes the base class away, as in Chrome, so super.read() would find nothing
  const readChunk = ReadableStreamDefaultReader.prototype.read;

  class ReadableStreamBYOBReader extends ReadableStreamDefaultReader {
    constructor(stream) {
      super(stream);
      this._rest = null;
    }

    read(view) {
      if (!ArrayBuffer.isView(view) || !view.byteLength) {
        return Promise.reject(new TypeError('The view must be a non-empty ArrayBufferView'));
      }

      const fill = chunk => {
        const src = bytesOf(chunk);
        const dst = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
        const Ctor = view.constructor;
        const bpe = Ctor.BYTES_PER_ELEMENT || 1;
        // whole elements only: the bytes of a part of one wait for the next chunk
        const n = Math.floor(Math.min(src.length, dst.length) / bpe) * bpe;

        dst.set(src.subarray(0, n));
        this._rest = n < src.length ? src.subarray(n) : null;

        return { value: new Ctor(view.buffer, view.byteOffset, n / bpe), done: false };
      };

      const size = view.constructor.BYTES_PER_ELEMENT || 1;
      if (this._rest && this._rest.length >= size) return Promise.resolve(fill(this._rest));

      return readChunk.call(this).then(r => {
        const rest = this._rest;

        if (r.done) {
          this._rest = null;
          if (rest) throw new TypeError('Insufficient bytes to fill elements in the given buffer');
          return { value: new view.constructor(view.buffer, view.byteOffset, 0), done: true };
        }

        let chunk = bytesOf(r.value);
        if (rest) {
          const joined = new Uint8Array(rest.length + chunk.length);
          joined.set(rest);
          joined.set(chunk, rest.length);
          chunk = joined;
        }

        if (chunk.length >= size) return fill(chunk);

        this._rest = chunk;
        return this.read(view);
      });
    }
  }

  class WritableStream {
    constructor(sink, strategy) {
      sink = streamCallbacks(sink, 'type,write,close,abort,start');
      strategy = strategy || {};

      this._sink = sink;
      this._state = 'writable';
      this._queue = [];
      this._writer = null;
      this._error = undefined;
      this._inFlight = false;
      this._closeRequested = false;
      this._started = false;
      this._hwm = strategy.highWaterMark !== undefined ? +strategy.highWaterMark : 1;

      this._abortController = new AbortController();

      this._closedPromise = new Promise((res, rej) => {
        this._resolveClosed = res;
        this._rejectClosed = rej;
      });
      this._closedPromise.catch(() => { });

      this._controller = { error: e => this._fail(e), signal: this._abortController.signal };

      let started;
      try {
        started = sink.start ? sink.start(this._controller) : undefined;
      } catch (e) {
        this._fail(e);
        return;
      }

      Promise.resolve(started).then(() => {
        this._started = true;
        this._advance();
      }, e => this._fail(e));
    }

    get locked() { return !!this._writer; }

    getWriter() {
      if (this._writer) throw new TypeError('The stream is locked');
      return new WritableStreamDefaultWriter(this);
    }

    abort(reason) {
      if (this._state === 'closed' || this._state === 'errored') return Promise.resolve();

      this._abortController.abort(reason);
      this._fail(reason);

      try {
        return Promise.resolve(this._sink.abort ? this._sink.abort(reason) : undefined).then(() => undefined);
      } catch (e) {
        return Promise.reject(e);
      }
    }

    close() {
      if (this._writer) return Promise.reject(new TypeError('The stream is locked'));
      return this._close();
    }

    _close() {
      if (this._state !== 'writable' || this._closeRequested) return Promise.reject(new TypeError('The stream is closing or closed'));

      this._closeRequested = true;
      this._advance();
      return this._closedPromise;
    }

    _write(chunk) {
      if (this._state === 'errored') return Promise.reject(this._error);
      if (this._state !== 'writable' || this._closeRequested) return Promise.reject(new TypeError('The stream is closing or closed'));

      return new Promise((resolve, reject) => {
        this._queue.push({ chunk, resolve, reject });
        this._advance();
      });
    }

    _advance() {
      if (!this._started || this._inFlight || this._state !== 'writable') return;

      if (this._queue.length) {
        const item = this._queue.shift();
        this._inFlight = true;

        let p;
        try {
          p = this._sink.write ? this._sink.write(item.chunk, this._controller) : undefined;
        } catch (e) {
          p = Promise.reject(e);
        }

        Promise.resolve(p).then(() => {
          this._inFlight = false;
          item.resolve();
          this._advance();
        }, e => {
          this._inFlight = false;
          item.reject(e);
          this._fail(e);
        });
      } else if (this._closeRequested) {
        this._inFlight = true;

        let p;
        try {
          p = this._sink.close ? this._sink.close() : undefined;
        } catch (e) {
          p = Promise.reject(e);
        }

        Promise.resolve(p).then(() => {
          this._inFlight = false;
          this._state = 'closed';
          this._resolveClosed();
        }, e => {
          this._inFlight = false;
          this._fail(e);
        });
      }
    }

    _fail(e) {
      if (this._state === 'closed' || this._state === 'errored') return;

      this._state = 'errored';
      this._error = e;

      for (const item of this._queue.splice(0))
        item.reject(e);

      this._rejectClosed(e);
    }
  }

  class WritableStreamDefaultWriter {
    constructor(stream) {
      if (stream._writer) throw new TypeError('The stream is locked');
      this._stream = stream;
      stream._writer = this;
    }

    get closed() { return this._stream ? this._stream._closedPromise : Promise.reject(new TypeError('The writer is released')); }
    get ready() { return this._stream && this._stream._state === 'errored' ? Promise.reject(this._stream._error) : Promise.resolve(); }

    get desiredSize() {
      const s = this._stream;
      return !s || s._state === 'errored' ? null : s._state === 'closed' ? 0 : s._hwm - s._queue.length;
    }

    write(chunk) {
      return this._stream ? this._stream._write(chunk) : Promise.reject(new TypeError('The writer is released'));
    }

    close() {
      return this._stream ? this._stream._close() : Promise.reject(new TypeError('The writer is released'));
    }

    abort(reason) {
      return this._stream ? this._stream.abort(reason) : Promise.reject(new TypeError('The writer is released'));
    }

    releaseLock() {
      if (this._stream) {
        this._stream._writer = null;
        this._stream = null;
      }
    }
  }

  class TransformStream {
    constructor(transformer, writableStrategy, readableStrategy) {
      transformer = streamCallbacks(transformer, 'writableType,readableType,transform,flush,start');

      let rc;

      this.readable = new ReadableStream({
        start: c => {
          rc = c;
        },
        cancel: r => {
          if (transformer.cancel) return transformer.cancel(r);
        }
      }, readableStrategy || { highWaterMark: 0 });

      const controller = {
        enqueue: chunk => rc.enqueue(chunk),
        error: e => {
          rc.error(e);
          this.writable._fail(e);
        },
        terminate: () => {
          try {
            rc.close();
          } catch (e) { }
        },
        get desiredSize() { return rc.desiredSize; },
      };

      // what the transformer throws ends both sides
      const failed = e => {
        rc.error(e);
        throw e;
      };

      const guarded = fn => {
        let p;
        try {
          p = fn();
        } catch (e) {
          failed(e);
        }

        return p !== undefined && p !== null && typeof p.then === 'function' ? Promise.resolve(p).catch(failed) : undefined;
      };

      const started = transformer.start ? transformer.start(controller) : undefined;

      this.writable = new WritableStream({
        start: () => guarded(() => started),
        write: chunk => transformer.transform ? guarded(() => transformer.transform(chunk, controller)) : controller.enqueue(chunk),
        close: () => Promise.resolve(transformer.flush ? guarded(() => transformer.flush(controller)) : undefined).then(() => {
          try {
            rc.close();
          } catch (e) { }
        }),
        abort: r => {
          try {
            rc.error(r);
          } catch (e) { }
        },
      }, writableStrategy);
    }
  }

  class TextDecoderStream extends TransformStream {
    constructor(label, options) {
      const d = new TextDecoder(label, options);

      super({
        transform: (chunk, c) => {
          const s = d.decode(chunk, { stream: true });
          if (s) c.enqueue(s);
        },
        flush: c => {
          const s = d.decode();
          if (s) c.enqueue(s);
        }
      });

      this.encoding = d.encoding;
      this.fatal = d.fatal;
      this.ignoreBOM = d.ignoreBOM;
    }
  }

  class TextEncoderStream extends TransformStream {
    constructor() {
      // the first half of a surrogate pair waits for the second
      let half = '';

      super({
        transform(chunk, c) {
          let s = half + String(chunk);
          half = '';

          const last = s.charCodeAt(s.length - 1);
          if (last >= 0xd800 && last <= 0xdbff) {
            half = s[s.length - 1];
            s = s.slice(0, -1);
          }

          if (s) c.enqueue(utf8Encode(s));
        },
        flush(c) {
          if (half) c.enqueue(utf8Encode(half));
        },
      });

      this.encoding = 'utf-8';
    }
  }

  class CountQueuingStrategy {
    constructor(o) {
      this.highWaterMark = o.highWaterMark;
    }

    size() {
      return 1;
    }
  }

  class ByteLengthQueuingStrategy {
    constructor(o) {
      this.highWaterMark = o.highWaterMark;
    }

    size(chunk) {
      return chunk.byteLength;
    }
  }

  Object.assign(global, {
    ReadableStream,
    ReadableStreamDefaultReader,
    ReadableStreamBYOBReader,
    WritableStream,
    WritableStreamDefaultWriter,
    TransformStream,
    TextDecoderStream,
    TextEncoderStream,
    CountQueuingStrategy,
    ByteLengthQueuingStrategy
  });

  // File passes its name through Blob's constructor, so the arguments convert in Chrome's order: parts, name, options
  const fileArgs = lh.privateSymbol('fileArgs');

  class Blob {
    constructor(parts, options) {
      const file = arguments[2] === fileArgs;
      const what = file ? 'File' : 'Blob';
      if (parts !== undefined && (parts === null || typeof parts !== 'object' || typeof parts[Symbol.iterator] !== 'function')) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct '" + what + "': ",
          "The provided value cannot be converted to a sequence."
        );
      }

      const items = [];
      for (const p of parts || [])
        items.push(isBlob(p) || ArrayBuffer.isView(p) || lh.isBuffer(p) ? p : String(p));

      if (file) this[fileArgs] = String(arguments[3]);

      options = lh.dict(
        options,
        file ? 'endings,type,lastModified' : 'endings,type',
        "Failed to construct '" + what + "': ",
        file ? 'FilePropertyBag' : 'BlobPropertyBag'
      );

      let native = false;
      if (options && options.endings !== undefined) {
        const e = String(options.endings);
        if (e !== 'transparent' && e !== 'native') {
          throw lh.bindingError(
            TypeError,
            "Failed to construct '" + what + "': ",
            "Failed to read the 'endings' property from '" + (file ? 'FilePropertyBag' : 'BlobPropertyBag') +
              "': The provided value '" + e + "' is not a valid enum value of type EndingType."
          );
        }

        native = e === 'native';
      }

      // Windows line endings, as Chrome's on Windows
      const chunks = items.map(p => isBlob(p)
        ? p._bytes
        : typeof p === 'string'
          ? utf8Encode(native ? p.replace(/\r\n|\r|\n/g, '\r\n') : p)
          : bytesOf(p).slice());
      this._bytes = chunks.length ? concatBytes(chunks) : new Uint8Array(0);
      if (chunks.length === 1 && this._bytes === chunks[0] && isBlob(items[0])) this._bytes = this._bytes.slice();

      lh.ro(this, 'type').type = options && options.type ? String(options.type).toLowerCase() : '';

      if (file) this[fileArgs] = [this[fileArgs], options];
    }

    get size() { return this._bytes.length; }

    slice(start, end, type) {
      const n = this._bytes.length;
      const norm = (v, d) => v === undefined ? d : v < 0 ? Math.max(n + v, 0) : Math.min(v, n);

      const b = new Blob([], { type: type || '' });
      b._bytes = this._bytes.slice(norm(start, 0), norm(end, n));
      return b;
    }

    text() {
      return Promise.resolve(utf8Decode(this._bytes));
    }

    arrayBuffer() {
      return Promise.resolve(this._bytes.slice().buffer);
    }

    bytes() {
      return Promise.resolve(this._bytes.slice());
    }

    stream() {
      const bytes = this._bytes;
      let pos = 0;

      return new ReadableStream({
        pull: c => {
          if (pos >= bytes.length) {
            c.close();
            return;
          }

          c.enqueue(bytes.slice(pos, pos + 65536));
          pos += 65536;
        }
      }, { highWaterMark: 0 });
    }
  }

  class File extends Blob {
    constructor(parts, name, options) {
      if (arguments.length < 2) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'File': ",
          "2 arguments required, but only " + arguments.length + " present."
        );
      }

      super(parts, options, fileArgs, name);
      [name, options] = this[fileArgs];
      delete this[fileArgs];

      lh.ro(this, 'name').name = name;
      lh.ro(this, 'lastModified').lastModified = options && options.lastModified !== undefined ? +options.lastModified : Date.now();
      lh.ro(this, 'webkitRelativePath').webkitRelativePath = '';
    }

    get lastModifiedDate() { return new Date(this.lastModified); }
  }

  global.Blob = Blob;
  global.File = File;

  function binaryString(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 32768)
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    return s;
  }

  global.FileReader = class FileReader extends global.EventTarget {
    constructor() {
      super();
      lh.ro(this, 'readyState').readyState = 0;
      lh.ro(this, 'result').result = null;
      lh.ro(this, 'error').error = null;
      this._aborted = false;
    }

    _read(blob, convert) {
      if (this.readyState === 1) throw new DOMException('The object is already busy reading Blobs.', 'InvalidStateError');
      if (!isBlob(blob)) throw new TypeError("parameter 1 is not of type 'Blob'.");

      lh.ro(this, 'readyState').readyState = 1;
      lh.ro(this, 'result').result = null;
      lh.ro(this, 'error').error = null;
      this._aborted = false;

      const read = this._readId = (this._readId || 0) + 1;

      setTimeout(() => {
        if (this._aborted || read !== this._readId) return;

        const total = blob.size;
        lh.dispatch(this, new global.ProgressEvent('loadstart', { lengthComputable: true, loaded: 0, total }));

        try {
          lh.ro(this, 'result').result = convert(blob._bytes);
        } catch (e) {
          lh.ro(this, 'error').error = e;
          lh.ro(this, 'readyState').readyState = 2;
          lh.dispatch(this, new global.ProgressEvent('error'));
          lh.dispatch(this, new global.ProgressEvent('loadend'));
          return;
        }

        lh.ro(this, 'readyState').readyState = 2;
        lh.dispatch(this, new global.ProgressEvent('progress', { lengthComputable: true, loaded: total, total }));
        lh.dispatch(this, new global.ProgressEvent('load', { lengthComputable: true, loaded: total, total }));
        lh.dispatch(this, new global.ProgressEvent('loadend', { lengthComputable: true, loaded: total, total }));
      }, 0);
    }

    readAsText(b, encoding) {
      this._read(b, bytes => new TextDecoder(normalizeEncoding(encoding) ? encoding : 'utf-8').decode(bytes));
    }

    readAsArrayBuffer(b) {
      this._read(b, bytes => bytes.slice().buffer);
    }

    readAsBinaryString(b) {
      this._read(b, binaryString);
    }

    readAsDataURL(b) {
      this._read(b, bytes => 'data:' + (b.type || 'application/octet-stream') + ';base64,' + lh.btoa(binaryString(bytes)));
    }

    abort() {
      if (this.readyState !== 1) return;

      this._aborted = true;
      lh.ro(this, 'readyState').readyState = 2;
      lh.ro(this, 'result').result = null;

      lh.dispatch(this, new global.ProgressEvent('abort'));
      lh.dispatch(this, new global.ProgressEvent('loadend'));
    }
  };

  Object.assign(global.FileReader, { EMPTY: 0, LOADING: 1, DONE: 2 });
  for (const n of ['load', 'loadend', 'loadstart', 'error', 'abort', 'progress']) {
    defGetter(global.FileReader.prototype, 'on' + n, function () {
      return this['_on' + n] || null;
    }, function (v) {
      this['_on' + n] = typeof v === 'function' ? v : null;
    });
  }

  if (typeof global.atob !== 'function') {
    // native (js_engine n_btoa/n_atob): BotGuard times its own steps, and a JS loop here was 15 times Chrome's
    global.btoa = function (s) {
      const r = lh.btoa(String(s));
      if (r === null) {
        throw new DOMException(
          "Failed to execute 'btoa' on 'Window': The string to be encoded contains characters outside of the Latin1 range.",
          'InvalidCharacterError'
        );
      }

      return r;
    };

    global.atob = function (s) {
      const r = lh.atob(String(s));
      if (r === null) {
        throw new DOMException(
          "Failed to execute 'atob' on 'Window': The string to be decoded is not correctly encoded.",
          'InvalidCharacterError'
        );
      }

      return r;
    };
  }

  class FormData {
    constructor(form, submitter) {
      this._list = [];
      if (!form) return;

      if (lh.formDataBusy && lh.formDataBusy(form)) {
        throw new DOMException("Failed to construct 'FormData': The form is already building its entry list.", 'InvalidStateError');
      }

      for (const el of form.elements || []) {
        if (lh.faceEntries && lh.faceEntries(el, this._list)) continue;

        const tag = el.localName;
        // the attribute: a page may shadow el.name
        const name = lh.getAttr(el, 'name');
        if (!name || tag !== 'input' && tag !== 'select' && tag !== 'textarea' && el !== submitter || el.matches(':disabled')) continue;

        if (tag === 'select') {
          for (const o of el.selectedOptions)
            if (!o.matches(':disabled')) this._list.push([name, o.value]);
          continue;
        }

        if (
          el !== submitter && (
            (el.type === 'checkbox' || el.type === 'radio') && !el.checked ||
            el.type === 'submit' ||
            el.type === 'button' ||
            el.type === 'reset'
          )
        ) continue;

        if (tag === 'input' && el.type === 'file') {
          const files = el.files;
          if (files && files.length) {
            for (const f of files)
              this._list.push([name, f]);
          } else this._list.push([name, new global.File([], '', { type: 'application/octet-stream' })]);

          continue;
        }

        this._list.push([name, el.value]);
      }

      // an image button is in no form's elements
      if (submitter && submitter.type === 'image' && submitter.name && !submitter.matches(':disabled')) {
        this._list.push([submitter.name, submitter.value || '']);
      }

      if (lh.fireFormData) lh.fireFormData(form, this);
    }

    append(k, v, f) {
      this._list.push([
        String(k),
        isBlob(v)
          ? (f !== undefined || !isFile(v) ? new File([v], f !== undefined ? String(f) : 'blob', { type: v.type }) : v)
          : String(v)
      ]);
    }

    set(k, v, f) {
      const i = this._list.findIndex(p => p[0] === String(k));

      this.delete(k);
      this.append(k, v, f);
      if (i >= 0) this._list.splice(i, 0, this._list.pop());
    }

    delete(k) {
      this._list = this._list.filter(p => p[0] !== String(k));
    }

    get(k) {
      const p = this._list.find(p => p[0] === String(k));
      return p ? p[1] : null;
    }

    getAll(k) {
      return this._list.filter(p => p[0] === String(k)).map(p => p[1]);
    }

    has(k) {
      return this._list.some(p => p[0] === String(k));
    }

    forEach(fn, t) {
      for (const [k, v] of this._list)
        fn.call(t, v, k, this);
    }

    keys() {
      return fdIter(this._list.map(p => p[0]));
    }

    values() {
      return fdIter(this._list.map(p => p[1]));
    }

    entries() {
      return fdIter(this._list.map(p => p.slice()));
    }
  }

  global.FormData = FormData;
  iterableEntries(FormData);

  class Headers {
    constructor(init) {
      this._list = [];
      if (init instanceof Headers) this._list = init._list.map(p => p.slice());
      else if (init && typeof init[Symbol.iterator] === 'function') {
        for (const pair of init) {
          const p = [...pair];
          if (p.length !== 2) throw lh.bindingError(TypeError, "Failed to construct 'Headers': ", "Invalid value");

          this._add(p[0], p[1], "construct 'Headers'");
        }
      } else if (init && typeof init === 'object') {
        for (const k of Object.keys(init))
          this._add(k, init[k], "construct 'Headers'");
      }
    }

    // op: what Chrome's message names ("execute 'append' on 'Headers'")
    _name(k, op) {
      k = String(k);
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(k)) {
        throw lh.bindingError(
          TypeError,
          'Failed to ' + (op || "execute 'append' on 'Headers'") + ': ',
          'Invalid name'
        );
      }

      return k.toLowerCase();
    }

    _add(k, v, op) {
      this._list.push([this._name(k, op), this._value(v, op)]);
    }

    // NUL, CR or LF inside would allow header injection
    _value(v, op) {
      v = String(v).replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
      if (/[\0\r\n]/.test(v)) {
        throw lh.bindingError(
          TypeError,
          'Failed to ' + (op || "execute 'append' on 'Headers'") + ': ',
          'Invalid value'
        );
      }

      return v;
    }

    append(k, v) {
      this._list.push([this._name(k), this._value(v)]);
    }

    set(k, v) {
      const n = this._name(k, "execute 'set' on 'Headers'");
      const val = this._value(v, "execute 'set' on 'Headers'");

      const i = this._list.findIndex(p => p[0] === n);
      this._list = this._list.filter((p, j) => p[0] !== n || j === i);

      if (i >= 0) this._list[this._list.findIndex(p => p[0] === n)][1] = val;
      else this._list.push([n, val]);
    }

    delete(k) {
      const n = this._name(k, "execute 'delete' on 'Headers'");
      this._list = this._list.filter(p => p[0] !== n);
    }

    get(k) {
      const n = this._name(k, "execute 'get' on 'Headers'");
      const l = this._list.filter(p => p[0] === n).map(p => p[1]);
      return l.length ? l.join(', ') : null;
    }

    has(k) {
      const n = this._name(k, "execute 'has' on 'Headers'");
      return this._list.some(p => p[0] === n);
    }

    getSetCookie() {
      return this._list.filter(p => p[0] === 'set-cookie').map(p => p[1]);
    }

    forEach(fn, t) {
      for (const [k, v] of this._sorted())
        fn.call(t, v, k, this);
    }

    _sorted() {
      const m = new Map();
      for (const [k, v] of this._list) {
        if (k === 'set-cookie') continue;
        m.set(k, m.has(k) ? m.get(k) + ', ' + v : v);
      }

      const out = [...m.entries()];
      for (const v of this.getSetCookie())
        out.push(['set-cookie', v]);

      return out.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    }

    keys() {
      return headersIter(this._sorted().map(p => p[0]));
    }

    values() {
      return headersIter(this._sorted().map(p => p[1]));
    }

    entries() {
      return headersIter(this._sorted());
    }
  }

  // sources hold a dependent signal weakly unless it has abort listeners
  let followRegistry = null;

  function followSignal(dep, src) {
    if (dep.aborted) return;
    if (src.aborted) {
      dep._abort(src.reason);
      return;
    }

    const link = { ref: new WeakRef(dep), keep: dep._listened() ? dep : null };

    const fn = () => {
      const d = link.keep || link.ref.deref();
      if (d) d._abort(src.reason);
    };

    lh.listen(src, 'abort', fn);
    (dep._links || (dep._links = [])).push({ src, fn, link });

    if (!followRegistry) followRegistry = new FinalizationRegistry(({ src: s, fn: f }) => lh.unlisten(s, 'abort', f));
    followRegistry.register(dep, { src, fn }, fn);
  }

  lh.followSignal = followSignal;

  class AbortSignal extends global.EventTarget {
    constructor() {
      super();
      lh.ro(this, 'aborted').aborted = false;
      lh.ro(this, 'reason').reason = undefined;
      this._onabort = null;
      this._links = null;
    }

    get onabort() { return this._onabort; }

    set onabort(v) {
      this._onabort = typeof v === 'function' ? v : null;
      this._retain();
    }

    addEventListener(type, listener, options) {
      super.addEventListener(type, listener, options);
      if (type === 'abort') this._retain();
    }

    removeEventListener(type, listener, options) {
      super.removeEventListener(type, listener, options);
      if (type === 'abort') this._retain();
    }

    throwIfAborted() {
      if (this.aborted) throw this.reason;
    }

    _listened() {
      return this._onabort !== null || lh.hasListeners(this, 'abort');
    }

    _retain() {
      if (!this._links) return;

      const keep = this._listened() ? this : null;
      for (const l of this._links)
        l.link.keep = keep;
    }

    _unfollow() {
      const links = this._links;
      if (!links) return;

      this._links = null;
      for (const { src, fn } of links) {
        lh.unlisten(src, 'abort', fn);
        followRegistry.unregister(fn);
      }
    }

    _abort(reason) {
      if (this.aborted) return;

      lh.ro(this, 'aborted').aborted = true;
      lh.ro(this, 'reason').reason = reason === undefined ? new DOMException('signal is aborted without reason', 'AbortError') : reason;

      this._unfollow();
      lh.dispatch(this, new global.Event('abort'));
    }

    static abort(reason) {
      const s = new AbortSignal();
      s._abort(reason);
      return s;
    }

    static timeout(ms) {
      const s = new AbortSignal();
      setTimeout(() => s._abort(new DOMException('signal timed out', 'TimeoutError')), ms);
      return s;
    }

    static any(signals) {
      const s = new AbortSignal();
      for (const x of signals) {
        followSignal(s, x);
        if (s.aborted) break;
      }
      return s;
    }
  }

  class AbortController {
    constructor() {
      lh.ro(this, 'signal').signal = new AbortSignal();
    }

    abort(reason) {
      this.signal._abort(reason);
    }
  }

  lh.extractBody = (body) => extractBody(body);

  function extractBody(body) {
    if (body === undefined || body === null) return null;
    if (typeof body === 'string') return { bytes: utf8Encode(body), type: 'text/plain;charset=UTF-8' };
    if (body instanceof URLSearchParams) {
      return { bytes: utf8Encode(body.toString()), type: 'application/x-www-form-urlencoded;charset=UTF-8' };
    }

    if (body instanceof FormData) {
      // Chrome's: ----WebKitFormBoundary and 16 letters or digits
      let boundary = '----WebKitFormBoundary';
      for (let i = 0; i < 16; i++)
        boundary += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(lh.random() * 62)];

      const parts = [];
      const esc = s => s.replace(/\r\n|\r|\n/g, '\r\n').replace(/"/g, '%22').replace(/\r\n/g, '%0D%0A');

      for (const [k, v] of body._list) {
        if (isBlob(v)) {
          parts.push(utf8Encode(
            '--' + boundary + '\r\nContent-Disposition: form-data; name="' + esc(k) +
              '"; filename="' + esc(v.name || 'blob') +
              '"\r\nContent-Type: ' + (v.type || 'application/octet-stream') + '\r\n\r\n'
          ));
          parts.push(v._bytes);
          parts.push(utf8Encode('\r\n'));
        } else {
          parts.push(utf8Encode(
            '--' + boundary + '\r\nContent-Disposition: form-data; name="' + esc(k) + '"\r\n\r\n' +
              String(v).replace(/\r\n|\r|\n/g, '\r\n') + '\r\n'
          ));
        }
      }

      parts.push(utf8Encode('--' + boundary + '--\r\n'));
      return { bytes: concatBytes(parts), type: 'multipart/form-data; boundary=' + boundary };
    }

    if (isBlob(body)) return { bytes: body._bytes, type: body.type || null };
    if (ArrayBuffer.isView(body) || lh.isBuffer(body)) return { bytes: bytesOf(body).slice(), type: null };
    if (body instanceof ReadableStream) return { stream: body, type: null };
    if (global.Document && body instanceof global.Document) {
      return {
        bytes: utf8Encode(body.documentElement ? body.documentElement.outerHTML : ''),
        type: 'text/html;charset=UTF-8'
      };
    }

    return { bytes: utf8Encode(String(body)), type: 'text/plain;charset=UTF-8' };
  }

  function readAllBytes(stream) {
    const reader = stream.getReader();
    const chunks = [];

    const step = () => reader.read().then(({ value, done }) => {
      if (done) return concatBytes(chunks.length ? chunks : [new Uint8Array(0)]);
      chunks.push(typeof value === 'string' ? utf8Encode(value) : bytesOf(value));
      return step();
    });

    return step();
  }

  function parseMultipart(bytes, contentType) {
    const fd = new FormData();
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
    if (!m) throw new TypeError('Missing boundary');

    const text = binaryString(bytes);
    const delim = '--' + (m[1] || m[2]).trim();

    for (const part of text.split(delim).slice(1)) {
      if (part.startsWith('--')) break;

      const sep = part.indexOf('\r\n\r\n');
      if (sep < 0) continue;

      const head = utf8Decode(bytesOf(Uint8Array.from(part.slice(0, sep), c => c.charCodeAt(0))));
      let body = part.slice(sep + 4);
      if (body.endsWith('\r\n')) body = body.slice(0, -2);

      const name = /name="([^"]*)"/i.exec(head);
      const file = /filename="([^"]*)"/i.exec(head);
      const type = /content-type:\s*([^\r\n]+)/i.exec(head);
      if (!name) continue;

      const raw = Uint8Array.from(body, c => c.charCodeAt(0));
      if (file) fd.append(name[1], new File([raw], file[1], { type: type ? type[1] : '' }));
      else fd.append(name[1], utf8Decode(raw));
    }

    return fd;
  }

  function bodyMixin(cls) {
    Object.assign(cls.prototype, {
      _consume() {
        if (this.bodyUsed) return Promise.reject(new TypeError('Body has already been consumed.'));

        this._bodyUsed = true;
        if (this._stream) return readAllBytes(this._stream);
        return Promise.resolve(this._bytes || new Uint8Array(0));
      },
      text() { return this._consume().then(b => utf8Decode(b)); },
      json() { return this.text().then(t => JSON.parse(t)); },
      arrayBuffer() {
        return this._consume().then(b => b.byteOffset === 0 && b.byteLength === b.buffer.byteLength && !this._bytes
          ? b.buffer
          : b.slice().buffer);
      },
      bytes() { return this._consume().then(b => b === this._bytes ? b.slice() : b); },
      blob() { return this._consume().then(b => new Blob([b], { type: (this.headers.get('content-type') || '').toLowerCase() })); },
      formData() {
        const type = this.headers.get('content-type') || '';

        return this._consume().then(b => {
          if (/multipart\/form-data/i.test(type)) return parseMultipart(b, type);
          if (/application\/x-www-form-urlencoded/i.test(type) || !type) {
            const f = new FormData();
            for (const [k, v] of new URLSearchParams(utf8Decode(b)))
              f.append(k, v);

            return f;
          }

          throw new TypeError('Could not parse content as FormData.');
        });
      },
    });

    defGetter(cls.prototype, 'body', function () {
      if (this._stream) return this._stream;
      if (!this._bytes) return null;

      const bytes = this._bytes;

      this._stream = new ReadableStream({
        start: c => {
          if (bytes.length) c.enqueue(bytes.slice());
          c.close();
        }
      });

      this._bytes = null;
      return this._stream;
    });

    defGetter(cls.prototype, 'bodyUsed', function () { return !!this._bodyUsed || !!(this._stream && this._stream._disturbed); });
  }

  function cloneBody(from, to) {
    if (from.bodyUsed) throw new TypeError('Body has already been consumed.');

    if (from._stream) {
      const [a, b] = from._stream.tee();
      from._stream = a;
      to._stream = b;
    } else to._bytes = from._bytes;
  }

  const forbiddenMethods = new Set(['CONNECT', 'TRACE', 'TRACK']);
  const normalMethods = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH']);

  class Request {
    constructor(input, init) {
      if (!(input instanceof Request)) input = String(input);
      init = lh.dict(init, lh.D.request, "Failed to construct 'Request': ", 'RequestInit') || {};

      if (input instanceof Request) {
        lh.ro(this, 'url').url = input.url;
        lh.ro(this, 'method').method = input.method;
        lh.ro(this, 'headers').headers = new Headers(input.headers);
        lh.ro(this, 'mode').mode = input.mode;
        lh.ro(this, 'credentials').credentials = input.credentials;
        lh.ro(this, 'cache').cache = input.cache;
        lh.ro(this, 'redirect').redirect = input.redirect;
        lh.ro(this, 'referrer').referrer = input.referrer;
        lh.ro(this, 'referrerPolicy').referrerPolicy = input.referrerPolicy;
        lh.ro(this, 'integrity').integrity = input.integrity;
        lh.ro(this, 'keepalive').keepalive = input.keepalive;

        if (init.body === undefined) cloneBody(input, this);
        lh.ro(this, 'signal').signal = input.signal;
      } else {
        const u = new URL(String(input), baseUrl());
        if (u.username || u.password) throw new TypeError('Request cannot be constructed from a URL that includes credentials: ' + u.href);

        lh.ro(this, 'url').url = u.href;
        lh.ro(this, 'method').method = 'GET';
        lh.ro(this, 'headers').headers = new Headers();
        lh.ro(this, 'mode').mode = 'cors';
        lh.ro(this, 'credentials').credentials = 'same-origin';
        lh.ro(this, 'cache').cache = 'default';
        lh.ro(this, 'redirect').redirect = 'follow';
        lh.ro(this, 'referrer').referrer = 'about:client';
        lh.ro(this, 'referrerPolicy').referrerPolicy = '';
        lh.ro(this, 'integrity').integrity = '';
        lh.ro(this, 'keepalive').keepalive = false;
        lh.ro(this, 'signal').signal = null;
      }

      if (init.method !== undefined) {
        const m = String(init.method);
        if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(m)) {
          throw lh.bindingError(
            TypeError,
            "Failed to construct 'Request': ",
            "'" + m + "' is not a valid HTTP method."
          );
        }

        if (forbiddenMethods.has(m.toUpperCase())) throw new TypeError("'" + m + "' HTTP method is unsupported.");

        lh.ro(this, 'method').method = normalMethods.has(m.toUpperCase()) ? m.toUpperCase() : m;
      }

      if (init.headers !== undefined) lh.ro(this, 'headers').headers = new Headers(init.headers);

      for (const k of ['mode', 'credentials', 'cache', 'redirect', 'referrerPolicy', 'integrity'])
        if (init[k] !== undefined) lh.ro(this, k)[k] = String(init[k]);

      const enums = {
        mode: ['same-origin', 'no-cors', 'cors'],
        credentials: ['omit', 'same-origin', 'include'],
        cache: ['default', 'no-store', 'reload', 'no-cache', 'force-cache', 'only-if-cached'],
        redirect: ['follow', 'error', 'manual']
      };
      for (const k in enums) {
        if (init[k] === undefined) continue;

        if (k === 'mode' && this.mode === 'navigate') {
          throw lh.bindingError(
            TypeError,
            "Failed to construct 'Request': ",
            "Cannot construct a Request with a RequestInit whose mode member is set as 'navigate'."
          );
        }
        if (!enums[k].includes(this[k])) {
          throw lh.bindingError(
            TypeError,
            "Failed to construct 'Request': ",
            "The provided value '" + this[k] + "' is not a valid enum value of type Request" + k[0].toUpperCase() + k.slice(1) + '.'
          );
        }
      }

      if (init.referrer !== undefined) {
        lh.ro(this, 'referrer').referrer = init.referrer === '' ? '' : new URL(String(init.referrer), baseUrl()).href;
      }
      if (init.keepalive !== undefined) lh.ro(this, 'keepalive').keepalive = !!init.keepalive;

      if (this.cache === 'only-if-cached' && this.mode !== 'same-origin') {
        throw new TypeError("'only-if-cached' can be set only with 'same-origin' mode");
      }

      if (init.body !== undefined && init.body !== null) {
        if (this.method === 'GET' || this.method === 'HEAD') throw new TypeError('Request with GET/HEAD method cannot have body.');

        const b = extractBody(init.body);
        this._bytes = b.bytes || null;
        this._stream = b.stream || null;
        if (b.type && !this.headers.has('content-type')) this.headers.set('content-type', b.type);
      }

      const own = new AbortSignal();
      const src = init.signal !== undefined ? init.signal : this.signal;
      if (src) followSignal(own, src);

      lh.ro(this, 'signal').signal = own;
      lh.ro(this, 'destination').destination = '';
      this.priority = init.priority || 'auto';
      lh.ro(this, 'duplex').duplex = init.duplex || 'half';
    }

    clone() {
      if (this.bodyUsed) throw new TypeError('Request body is already used');
      return new Request(this);
    }
  }

  bodyMixin(Request);

  class Response {
    constructor(body, init) {
      init = lh.dict(init, 'headers,status,statusText', "Failed to construct 'Response': ", 'ResponseInit') || {};
      const status = init.status === undefined ? 200 : +init.status;
      if (!(status >= 200 && status <= 599)) {
        throw lh.bindingError(
          RangeError,
          "Failed to construct 'Response': ",
          "The status provided (" + status + ') is outside the range [200, 599].'
        );
      }

      lh.ro(this, 'status').status = status;
      lh.ro(this, 'statusText').statusText = init.statusText === undefined ? '' : String(init.statusText);
      lh.ro(this, 'headers').headers = new Headers(init.headers);
      lh.ro(this, 'type').type = 'default';
      lh.ro(this, 'url').url = '';
      lh.ro(this, 'redirected').redirected = false;

      if (body !== undefined && body !== null) {
        if (status === 204 || status === 205 || status === 304) throw new TypeError('Response with null body status cannot have body');

        const b = extractBody(body);
        this._bytes = b.bytes || null;
        this._stream = b.stream || null;
        if (b.type && !this.headers.has('content-type')) this.headers.set('content-type', b.type);
      }
    }

    get ok() { return this.status >= 200 && this.status < 300; }

    clone() {
      const r = Object.create(Response.prototype);
      lh.roAssign(r, {
        status: this.status,
        statusText: this.statusText,
        headers: new Headers(this.headers),
        type: this.type,
        url: this.url,
        redirected: this.redirected
      });

      cloneBody(this, r);
      return r;
    }

    static error() {
      const r = new Response(null, { status: 200 });
      lh.ro(r, 'status').status = 0;
      lh.ro(r, 'type').type = 'error';
      return r;
    }

    static redirect(url, status) {
      status = status === undefined ? 302 : status;
      if (![301, 302, 303, 307, 308].includes(status)) throw new RangeError('Invalid status code');
      return new Response(null, { status, headers: { location: new URL(String(url), baseUrl()).href } });
    }

    static json(data, init) {
      const r = new Response(JSON.stringify(data), init);
      const given = init && init.headers && new Headers(init.headers).get('content-type');
      r.headers.set('content-type', given || 'application/json');
      return r;
    }
  }

  bodyMixin(Response);

  function headerArray(headers) {
    const h = [];
    for (const [k, v] of headers._list)
      h.push(k, v);
    return h;
  }

  function originOf(url) {
    try {
      return new URL(url).origin;
    } catch (e) {
      return 'null';
    }
  }

  function networkResponse(status, statusText, url, headers, redirected, type) {
    const r = Object.create(Response.prototype);
    lh.ro(r, 'status').status = status;
    lh.ro(r, 'statusText').statusText = statusText;
    lh.ro(r, 'url').url = url;
    lh.ro(r, 'redirected').redirected = redirected;
    lh.ro(r, 'headers').headers = new Headers();

    for (let i = 0; i + 1 < headers.length; i += 2)
      r.headers._list.push([headers[i], headers[i + 1]]);

    lh.ro(r, 'type').type = type || 'basic';
    return r;
  }

  // returns a cancel function, or null when the host has no async requests
  function startRequest(url, method, bytes, headers, options, h) {
    const id = lh.fetchStart(url, method, bytes, headers, options);
    if (!id) return null;

    netHandlers.set(id, {
      head: h.head,
      data: h.data,
      end(error) {
        netHandlers.delete(id);
        h.end(error);
        lh.perfLoaded();
      },
    });

    return () => {
      if (netHandlers.delete(id)) lh.fetchCancel(id);
    };
  }

  const netHandlers = lh.netHandlers;

  function fetchOptions(req) {
    return {
      cache: req.cache,
      redirect: req.redirect,
      keepalive: req.keepalive,
      mode: req.mode === 'no-cors' || req.mode === 'same-origin' ? req.mode : 'cors',
      credentials: req.credentials === 'omit' || req.credentials === 'include' ? req.credentials : 'same-origin',
      referrer: req.referrer === 'about:client' ? '' : req.referrer === '' ? 'no-referrer' : req.referrer,
    };
  }

  global.fetch = function (input, init) {
    return new Promise((resolve, reject) => {
      let req;
      try {
        req = new Request(input, init);
      } catch (e) {
        reject(e);
        return;
      }

      const signal = req.signal;
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }

      let response = null;
      let controller = null;
      let cancel = null;

      // at every stage: while the body is read, while a service worker has the request, while the answer comes in
      const onAbort = () => {
        if (cancel) cancel();
        if (!response) reject(signal.reason);
        else if (controller) {
          try {
            controller.error(signal.reason);
          } catch (e) { }
        }
      };

      lh.listen(signal, 'abort', onAbort);

      const done = () => {
        lh.unlisten(signal, 'abort', onAbort);
        signal._unfollow();
      };

      const scheme = req.url.slice(0, req.url.indexOf(':') + 1).toLowerCase();
      if (scheme === 'blob:') {
        const b = blobUrls.get(req.url.split('#')[0]);

        setTimeout(() => {
          done();
          if (!b || req.method !== 'GET') {
            reject(new TypeError('Failed to fetch'));
            return;
          }

          const r = new Response(b, { headers: { 'content-type': b.type, 'content-length': String(b.size) } });
          lh.ro(r, 'url').url = req.url;
          lh.ro(r, 'type').type = 'basic';

          resolve(r);
        }, 0);
        return;
      }

      if (scheme === 'about:') {
        setTimeout(() => {
          done();
          if (req.url === 'about:blank') {
            const r = new Response('');
            lh.ro(r, 'url').url = req.url;
            resolve(r);
          } else reject(new TypeError('Failed to fetch'));
        }, 0);
        return;
      }

      const begin = bytes => {
        if (signal.aborted) return;

        const options = fetchOptions(req);

        lh.perfRequest(req.url, 'fetch');
        cancel = startRequest(req.url, req.method, bytes, headerArray(req.headers), options, {
          head(status, statusText, url, headers, redirected, type) {
            if (req.redirect === 'manual' && (type === 'opaqueredirect' || (status >= 300 && status < 400))) {
              response = Object.create(Response.prototype);
              lh.roAssign(response, {
                status: 0,
                statusText: '',
                url: req.url,
                redirected: false,
                headers: new Headers(),
                type: 'opaqueredirect',
                _bytes: null
              });

              resolve(response);
              return;
            }

            response = networkResponse(status, statusText, url, headers, redirected, type);
            const nullBody = req.method === 'HEAD' || status === 204 || status === 205 || status === 304 || type === 'opaque';

            if (!nullBody) response._stream = new ReadableStream({
              start: c => {
                controller = c;
              },
              cancel: () => {
                if (cancel) cancel();
              }
            }, { highWaterMark: 0 });

            resolve(response);
          },
          data(buf) {
            if (controller) {
              try {
                controller.enqueue(new Uint8Array(buf));
              } catch (e) { }
            }
          },
          end(error) {
            done();

            if (error) {
              const e = new TypeError('Failed to fetch');
              e.cause = error;
              lh.log(lh.LOG.warn, 'fetch ' + req.url + ': ' + error);

              if (!response) reject(e);
              else if (controller) {
                try {
                  controller.error(e);
                } catch (x) { }
              }
              return;
            }

            if (controller) {
              try {
                controller.close();
              } catch (x) { }
            }
          },
        });

        if (!cancel) {
          setTimeout(() => {
            if (signal.aborted) return;

            done();

            const r = lh.fetch(req.url, req.method, bytes, headerArray(req.headers), options);
            if (r.error) {
              reject(new TypeError('Failed to fetch'));
              return;
            }

            const resp = networkResponse(r.status, r.statusText, r.url, r.headers, r.redirected, r.type);
            resp._bytes = new Uint8Array(r.body);
            resolve(resp);
          }, 0);
          return;
        }
      };

      const route = bytes => {
        if (signal.aborted) return;

        const sw = swFetch(req, bytes);
        if (!sw) {
          begin(bytes);
          return;
        }

        sw.then(answer => {
          if (!answer) {
            begin(bytes);
            return;
          }

          const [r, body] = answer;
          if (!r.url) lh.ro(r, 'url').url = req.url;

          if (body) {
            if (signal.aborted) {
              body.cancel();
              return;
            }
            response = r;
            controller = body.controller;
            cancel = body.cancel;
            body.done = done;
          } else done();

          resolve(r);
        }, e => {
          done();
          reject(e);
        });
      };

      if (req._stream) {
        const s = req._stream;
        req._bodyUsed = true;

        readAllBytes(s).then(route, e => {
          done();
          reject(e);
        });
      } else route(req._bytes || undefined);
    });
  };

  iterableEntries(Headers);
  global.Headers = Headers;
  global.Request = Request;
  global.Response = Response;
  global.AbortController = AbortController;
  global.AbortSignal = AbortSignal;

  // each cache is an IndexedDB database, one part per request
  const cachePrefix = '\u0001cache:';

  // The memo holds no bodies: a service worker's cache is megabytes (YouTube: 17 MB) and every engine of the origin
  // has its own memo. A matched response reads its part again (lh.idb 5).
  // name -> {gen, entries: [{key, db, req, res}]}, res.body true if there is one
  const cacheMemo = new Map();

  // entries keep the order they were put in: two in the same millisecond used to land in a random order
  let lastCacheOrder = 0;

  function cacheEntries(name) {
    const db = cachePrefix + name;
    const gen = lh.idb(lh.IDB_CALL.generation, db);
    const memo = cacheMemo.get(name);
    if (memo && memo.gen === gen) return memo.entries;

    const parts = gen ? lh.idb(lh.IDB_CALL.load, db) || {} : {};
    const entries = [];

    for (const key of Object.keys(parts)) {
      try {
        const e = cloneDecode(parts[key]);
        e.res.body = !!e.res.body;
        entries.push({ key, db, req: e.req, res: e.res, order: e.order || 0 });
      } catch (e) { }
    }

    entries.sort((a, b) => a.order - b.order);
    cacheMemo.set(name, { gen, entries });
    return entries;
  }

  function cacheExists(name) {
    return lh.idb(lh.IDB_CALL.generation, cachePrefix + name) > 0;
  }

  function cacheNames() {
    return lh.idb(lh.IDB_CALL.names).filter(n => n.startsWith(cachePrefix)).map(n => n.slice(cachePrefix.length));
  }

  function toRequest(r) {
    return r instanceof Request ? r : new Request(r);
  }

  function storedRequest(e) {
    return new Request(e.req.url, { method: e.req.method, headers: e.req.headers });
  }

  function storedResponse(e) {
    const s = e.res;
    const r = Object.create(Response.prototype);
    lh.roAssign(r, {
      status: s.status,
      statusText: s.statusText,
      url: s.url,
      redirected: !!s.redirected,
      type: s.type || 'basic',
      headers: new Headers(s.headers)
    });

    r._bytes = null;

    if (s.body) {
      try {
        const part = lh.idb(lh.IDB_CALL.loadPart, e.db, e.key);
        const stored = part && cloneDecode(part);
        r._bytes = stored && stored.res.body ? stored.res.body : null;
      } catch (err) { }
    }

    return r;
  }

  function cacheMatches(req, e, opts) {
    opts = opts || {};
    if (!opts.ignoreMethod && req.method !== 'GET') return false;

    const a = new URL(req.url);
    const b = new URL(e.req.url);
    a.hash = '';
    b.hash = '';

    if (opts.ignoreSearch) {
      a.search = '';
      b.search = '';
    }

    if (a.href !== b.href) return false;

    if (!opts.ignoreVary && e.res.headers) {
      const vary = new Headers(e.res.headers).get('vary');
      if (vary) {
        const stored = new Headers(e.req.headers);
        for (const f of vary.split(',').map(s => s.trim()).filter(Boolean)) {
          if (f === '*') return false;
          if (stored.get(f) !== req.headers.get(f)) return false;
        }
      }
    }

    return true;
  }

  class Cache {
    constructor(name) {
      this._name = name;
    }

    match(request, options) {
      return this.matchAll(request, options).then(list => list[0]);
    }

    matchAll(request, options) {
      try {
        const entries = cacheEntries(this._name);
        if (request === undefined) return Promise.resolve(entries.map(storedResponse));

        const req = toRequest(request);
        return Promise.resolve(entries.filter(e => cacheMatches(req, e, options)).map(storedResponse));
      } catch (e) {
        return Promise.reject(e);
      }
    }

    add(request) {
      return this.addAll([request]);
    }

    addAll(requests) {
      let reqs;
      try {
        reqs = [...requests].map(toRequest);
      } catch (e) {
        return Promise.reject(e);
      }

      for (const r of reqs) {
        if (!/^https?:/i.test(r.url) || r.method !== 'GET') {
          return Promise.reject(lh.bindingError(
            TypeError,
            "Failed to execute 'addAll' on 'Cache': ",
            "Request scheme '" + r.url.split(':')[0] + "' is unsupported"
          ));
        }
      }

      return Promise.all(reqs.map(r => global.fetch(r.clone ? r.clone() : r).then(res => {
        if (!res.ok) throw lh.bindingError(TypeError, "Failed to execute 'addAll' on 'Cache': ", "Request failed");
        return [r, res];
      }))).then(pairs => Promise.all(pairs.map(([r, res]) => this.put(r, res)))).then(() => undefined);
    }

    put(request, response) {
      let req;
      try {
        req = toRequest(request);
      } catch (e) {
        return Promise.reject(e);
      }

      if (!(response instanceof Response)) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'put' on 'Cache': ",
          "parameter 2 is not of type 'Response'."
        ));
      }
      if (req.method !== 'GET') {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'put' on 'Cache': ",
          "Request method '" + req.method + "' is unsupported"
        ));
      }
      if (!/^https?:/i.test(req.url)) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'put' on 'Cache': ",
          "Request scheme '" + req.url.split(':')[0] + "' is unsupported"
        ));
      }
      if (response.status === 206) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'put' on 'Cache': ",
          "Partial response (status code 206) is unsupported"
        ));
      }

      const vary = response.headers.get('vary');
      if (vary && vary.split(',').some(s => s.trim() === '*')) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'put' on 'Cache': ",
          "Vary header contains *"
        ));
      }
      if (response.bodyUsed) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'put' on 'Cache': ",
          "Response body is already used"
        ));
      }

      const body = response._bytes || response._stream ? response._consume() : Promise.resolve(null);

      return body.then(bytes => {
        const url = new URL(req.url);
        url.hash = '';
        const key = 'GET ' + url.href;

        const entry = {
          order: (lastCacheOrder = Math.max(Date.now(), lastCacheOrder + 0.001)),
          req: { url: url.href, method: 'GET', headers: headerArrayPairs(req.headers) },
          res: {
            status: response.status,
            statusText: response.statusText,
            url: response.url || url.href,
            redirected: response.redirected,
            type: response.type === 'default' ? 'basic' : response.type,
            headers: headerArrayPairs(response.headers),
            body: bytes ? new Uint8Array(bytes) : null
          },
        };

        const removed = cacheEntries(this._name).filter(e => e.key !== key && cacheMatches(req, e, { ignoreVary: true })).map(e => e.key);

        lh.idb(lh.IDB_CALL.write, cachePrefix + this._name, { [key]: cloneEncode(entry) }, removed);
        cacheMemo.delete(this._name);
      });
    }

    delete(request, options) {
      try {
        const req = toRequest(request);
        const doomed = cacheEntries(this._name).filter(e => cacheMatches(req, e, options)).map(e => e.key);
        if (!doomed.length) return Promise.resolve(false);

        lh.idb(lh.IDB_CALL.write, cachePrefix + this._name, {}, doomed);
        cacheMemo.delete(this._name);

        return Promise.resolve(true);
      } catch (e) {
        return Promise.reject(e);
      }
    }

    keys(request, options) {
      try {
        const entries = cacheEntries(this._name);
        const list = request === undefined ? entries : entries.filter(e => cacheMatches(toRequest(request), e, options));

        return Promise.resolve(list.map(storedRequest));
      } catch (e) {
        return Promise.reject(e);
      }
    }
  }

  function headerArrayPairs(headers) {
    return headers._list.map(p => p.slice());
  }

  class CacheStorage {
    open(name) {
      name = String(name);
      try {
        if (!cacheExists(name)) lh.idb(lh.IDB_CALL.write, cachePrefix + name, {}, []);
        return Promise.resolve(new Cache(name));
      } catch (e) {
        return Promise.reject(new DOMException(
          'An attempt was made to break through the security policy of the user agent.',
          'SecurityError'
        ));
      }
    }

    has(name) {
      try {
        return Promise.resolve(cacheExists(String(name)));
      } catch (e) {
        return Promise.reject(e);
      }
    }

    delete(name) {
      name = String(name);
      try {
        if (!cacheExists(name)) return Promise.resolve(false);

        lh.idb(lh.IDB_CALL.remove, cachePrefix + name);
        cacheMemo.delete(name);

        return Promise.resolve(true);
      } catch (e) {
        return Promise.reject(e);
      }
    }

    keys() {
      try {
        return Promise.resolve(cacheNames());
      } catch (e) {
        return Promise.reject(e);
      }
    }

    match(request, options) {
      const names = options && options.cacheName !== undefined ? [String(options.cacheName)] : this._namesSafe();
      let p = Promise.resolve(undefined);
      for (const n of names)
        p = p.then(found => found || (cacheExists(n) ? new Cache(n).match(request, options) : undefined));

      return p;
    }

    _namesSafe() {
      try {
        return cacheNames();
      } catch (e) {
        return [];
      }
    }
  }

  defProp(global, 'caches', { value: new CacheStorage(), writable: true, configurable: true, enumerable: true });
  global.Cache = Cache;
  global.CacheStorage = CacheStorage;

  class XMLHttpRequestEventTarget extends global.EventTarget { }
  for (const n of ['loadstart', 'progress', 'abort', 'error', 'load', 'timeout', 'loadend', 'readystatechange']) {
    defGetter(XMLHttpRequestEventTarget.prototype, 'on' + n, function () {
      return this['_on' + n] || null;
    }, function (v) {
      this['_on' + n] = typeof v === 'function' ? v : null;
    });
  }

  class XMLHttpRequestUpload extends XMLHttpRequestEventTarget { }

  const forbiddenRequestHeaders = new Set([
    'accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method', 'connection',
    'content-length', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer', 'te',
    'trailer', 'transfer-encoding', 'upgrade', 'via'
  ]);

  class XMLHttpRequest extends XMLHttpRequestEventTarget {
    constructor() {
      super();
      lh.ro(this, 'readyState').readyState = 0;
      lh.ro(this, 'status').status = 0;
      lh.ro(this, 'statusText').statusText = '';
      this._responseType = '';
      lh.ro(this, 'responseURL').responseURL = '';
      this.timeout = 0;
      lh.ro(this, 'withCredentials').withCredentials = false;
      lh.ro(this, 'upload').upload = new XMLHttpRequestUpload();
      this._reset();
    }

    _reset() {
      this._headers = new Headers();
      this._respHeaders = null;
      this._chunks = [];
      this._loaded = 0;
      this._total = 0;
      this._cancel = null;
      this._sent = false;
      this._error = false;
      this._timer = 0;
      this._cached = undefined;
      this._cachedFor = -1;
    }

    get responseType() { return this._responseType; }

    set responseType(v) {
      if (this.readyState >= 3) {
        throw new DOMException('The response type cannot be set if the object state is LOADING or DONE.', 'InvalidStateError');
      }

      if (['', 'text', 'json', 'arraybuffer', 'blob', 'document'].includes(v)) this._responseType = v;
    }

    open(method, url, async, user, password) {
      if (this._cancel) {
        this._cancel();
        this._cancel = null;
      }
      clearTimeout(this._timer);

      const m = String(method);
      this._method = normalMethods.has(m.toUpperCase()) ? m.toUpperCase() : m;
      if (forbiddenMethods.has(this._method.toUpperCase())) {
        throw new DOMException("'" + m + "' HTTP method is unsupported.", 'SecurityError');
      }

      this._url = new URL(String(url), baseUrl()).href;
      this._async = async === undefined ? true : !!async;

      this._reset();

      lh.ro(this, 'status').status = 0;
      lh.ro(this, 'statusText').statusText = '';
      lh.ro(this, 'responseURL').responseURL = '';

      this._setState(1);
    }

    setRequestHeader(k, v) {
      if (this.readyState !== 1 || this._sent) {
        throw new DOMException(
          "Failed to execute 'setRequestHeader' on 'XMLHttpRequest': The object's state must be OPENED.",
          'InvalidStateError'
        );
      }

      const n = String(k).toLowerCase();
      if (forbiddenRequestHeaders.has(n) || n.startsWith('proxy-') || n.startsWith('sec-')) return;

      if (this._headers.has(n)) this._headers.set(n, this._headers.get(n) + ', ' + String(v));
      else this._headers.append(n, v);
    }

    overrideMimeType(t) {
      this._mime = String(t);
    }

    _setState(s) {
      lh.ro(this, 'readyState').readyState = s;
      lh.dispatch(this, new global.Event('readystatechange'));
    }

    _progress(target, type) {
      lh.dispatch(target, new global.ProgressEvent(type, { lengthComputable: this._total > 0, loaded: this._loaded, total: this._total }));
    }

    _bytes() {
      if (this._chunks.length > 1) this._chunks = [concatBytes(this._chunks)];
      return this._chunks[0] || new Uint8Array(0);
    }

    _charset() {
      const m = /charset=([^;]+)/i.exec(this._mime || (this._respHeaders && this._respHeaders.get('content-type')) || '');
      return m && normalizeEncoding(m[1].trim().replace(/"/g, '')) || 'utf-8';
    }

    send(body) {
      if (this.readyState !== 1 || this._sent) {
        throw new DOMException(
          "Failed to execute 'send' on 'XMLHttpRequest': The object's state must be OPENED.",
          'InvalidStateError'
        );
      }

      if (this._method === 'GET' || this._method === 'HEAD') body = null;

      const b = extractBody(body);
      if (b && b.type && !this._headers.has('content-type')) this._headers.set('content-type', b.type);
      else if (
        b &&
        (typeof body === 'string' || (global.Document && body instanceof global.Document)) &&
        this._headers.has('content-type')
      ) {
        // Blink sends a string body as UTF-8 and says so: the page's charset=utf-8 goes out as charset=UTF-8
        this._headers.set(
          'content-type',
          this._headers.get('content-type').replace(/(;\s*charset\s*=\s*)("[^"]*"|[^;]*)/gi, '$1UTF-8')
        );
      }

      const bytes = b && b.bytes ? b.bytes : undefined;
      this._sent = true;

      const options = {
        mode: 'cors',
        initiator: 'XMLHttpRequest',
        credentials: this.withCredentials ? 'include' : 'same-origin',
        timeout: this.timeout > 0 ? this.timeout : 0
      };

      if (!this._async) {
        const r = lh.fetch(this._url, this._method, bytes, headerArray(this._headers), options);
        if (r.error) {
          this._error = true;
          this._setState(4);
          throw new DOMException('Failed to load ' + this._url + ': ' + r.error, 'NetworkError');
        }

        this._head(r.status, r.statusText, r.url, r.headers);
        this._chunks = [new Uint8Array(r.body)];
        this._loaded = r.body.byteLength;

        this._setState(4);
        this._progress(this, 'load');
        this._progress(this, 'loadend');
        return;
      }

      this._progress(this, 'loadstart');

      const hasUpload = !!bytes && bytes.length > 0;
      if (hasUpload) {
        this._loaded = 0;
        this._total = bytes.length;
        this._progress(this.upload, 'loadstart');
      }

      const fail = (type) => {
        this._cancel = null;
        clearTimeout(this._timer);
        this._error = true;
        lh.ro(this, 'status').status = 0;
        lh.ro(this, 'statusText').statusText = '';
        this._respHeaders = null;
        this._chunks = [];

        this._setState(4);

        if (hasUpload) {
          this._progress(this.upload, type);
          this._progress(this.upload, 'loadend');
        }

        this._loaded = 0;
        this._total = 0;
        this._progress(this, type);
        this._progress(this, 'loadend');
      };

      this._fail = fail;

      // a blob: URL is one of the page's own blobs, as for fetch()
      if (this._url.slice(0, 5).toLowerCase() === 'blob:') {
        const blob = blobUrls.get(this._url.split('#')[0]);
        let dropped = false;
        this._cancel = () => { dropped = true; };

        if (!blob || this._method !== 'GET') {
          setTimeout(() => {
            if (!dropped) fail('error');
          }, 0);
          return;
        }

        blob.arrayBuffer().then(buf => {
          if (dropped) return;
          this._cancel = null;

          this._head(200, 'OK', this._url, ['content-type', blob.type, 'content-length', String(blob.size)]);
          this._chunks.push(new Uint8Array(buf));
          this._loaded = buf.byteLength;

          this._setState(3);
          this._progress(this, 'progress');
          this._setState(4);
          this._progress(this, 'load');
          this._progress(this, 'loadend');
        }, () => {
          if (!dropped) fail('error');
        });

        return;
      }

      lh.perfRequest(this._url, 'xmlhttprequest');
      this._cancel = startRequest(this._url, this._method, bytes, headerArray(this._headers), options, {
        head: (status, statusText, url, headers) => {
          if (hasUpload) {
            this._loaded = this._total;
            this._progress(this.upload, 'progress');
            this._progress(this.upload, 'load');
            this._progress(this.upload, 'loadend');
          }

          this._loaded = 0;
          this._head(status, statusText, url, headers);
        },
        data: buf => {
          this._chunks.push(new Uint8Array(buf));
          this._loaded += buf.byteLength;

          this._setState(3);
          this._progress(this, 'progress');
        },
        end: error => {
          if (error) {
            lh.log(lh.LOG.warn, this._method + ' ' + this._url + ' ' + error);
            fail(/timed? ?out/i.test(error) ? 'timeout' : 'error');
            return;
          }

          this._cancel = null;
          clearTimeout(this._timer);

          if (this.readyState < 3) this._setState(3);
          this._setState(4);
          this._progress(this, 'load');
          this._progress(this, 'loadend');
        },
      });

      if (!this._cancel) {
        setTimeout(() => {
          const r = lh.fetch(this._url, this._method, bytes, headerArray(this._headers), options);
          if (r.error) {
            fail('error');
            return;
          }

          this._head(r.status, r.statusText, r.url, r.headers);
          this._chunks = [new Uint8Array(r.body)];
          this._loaded = r.body.byteLength;

          this._setState(3);
          this._setState(4);
          this._progress(this, 'load');
          this._progress(this, 'loadend');
        }, 0);
        return;
      }

      if (this.timeout > 0) this._timer = setTimeout(() => {
        if (this._cancel) {
          this._cancel();
          fail('timeout');
        }
      }, this.timeout);
    }

    _head(status, statusText, url, headers) {
      lh.ro(this, 'status').status = status;
      lh.ro(this, 'statusText').statusText = statusText || '';
      lh.ro(this, 'responseURL').responseURL = url || this._url;

      this._respHeaders = new Headers();
      for (let i = 0; i + 1 < headers.length; i += 2)
        this._respHeaders._list.push([headers[i], headers[i + 1]]);

      const len = parseInt(this._respHeaders.get('content-length'), 10);
      this._total = len > 0 && !this._respHeaders.has('content-encoding') ? len : 0;

      this._setState(2);
    }

    abort() {
      const busy = this._cancel !== null || (this._sent && this.readyState > 0 && this.readyState < 4);

      if (this._cancel) {
        this._cancel();
        this._cancel = null;
      }

      clearTimeout(this._timer);
      if (busy && this._fail) this._fail('abort');

      // a request opened or sent again by an abort handler stays
      if (this.readyState !== 4) return;

      lh.ro(this, 'readyState').readyState = 0;
      lh.ro(this, 'status').status = 0;
      lh.ro(this, 'statusText').statusText = '';
      this._chunks = [];
    }

    getResponseHeader(k) {
      if (!this._respHeaders || this.readyState < 2) return null;

      const n = String(k).toLowerCase();
      return n === 'set-cookie' ? null : this._respHeaders.get(n);
    }

    getAllResponseHeaders() {
      if (!this._respHeaders || this.readyState < 2) return '';

      return this._respHeaders._sorted()
        .filter(p => p[0] !== 'set-cookie')
        .map(p => p[0] + ': ' + p[1])
        .join('\r\n') + (this._respHeaders._list.length ? '\r\n' : '');
    }

    get responseText() {
      if (this._responseType !== '' && this._responseType !== 'text') {
        throw new DOMException(
          "The value is only accessible if the object's 'responseType' is '' or 'text'.",
          'InvalidStateError'
        );
      }

      if (this.readyState < 3 || this._error) return '';
      return decodeBytes(this._bytes(), this._charset(), false, false);
    }

    get response() {
      const t = this._responseType;
      if (t === '' || t === 'text') return this.responseText;

      if (this.readyState !== 4 || this._error) return null;
      if (this._cachedFor === this._loaded) return this._cached;

      const b = this._bytes();
      let v = null;

      if (t === 'json') {
        try {
          v = JSON.parse(decodeBytes(b, 'utf-8', false, false));
        } catch (e) {
          v = null;
        }
      } else if (t === 'arraybuffer') v = b.slice().buffer;
      else if (t === 'blob') v = new Blob([b], { type: this._mime || (this._respHeaders && this._respHeaders.get('content-type')) || '' });
      else if (t === 'document') {
        v = new global.DOMParser().parseFromString(
          decodeBytes(b, this._charset(), false, false),
          /xml/.test(this._mime || this._respHeaders.get('content-type') || '') &&
          !/html/.test(this._mime || this._respHeaders.get('content-type') || '')
            ? 'application/xml'
            : 'text/html'
        );
      }

      this._cached = v;
      this._cachedFor = this._loaded;

      return v;
    }

    get responseXML() {
      if (this._responseType !== '' && this._responseType !== 'document') {
        throw new DOMException('The value is only accessible if responseType is document.', 'InvalidStateError');
      }

      if (this.readyState !== 4 || this._error) return null;

      const save = this._responseType;
      this._responseType = 'document';
      const d = this.response;
      this._responseType = save;

      return d;
    }
  }

  XMLHttpRequest.UNSENT = 0;
  XMLHttpRequest.OPENED = 1;
  XMLHttpRequest.HEADERS_RECEIVED = 2;
  XMLHttpRequest.LOADING = 3;
  XMLHttpRequest.DONE = 4;
  Object.assign(XMLHttpRequest.prototype, { UNSENT: 0, OPENED: 1, HEADERS_RECEIVED: 2, LOADING: 3, DONE: 4 });
  global.XMLHttpRequest = XMLHttpRequest;
  global.XMLHttpRequestEventTarget = XMLHttpRequestEventTarget;
  global.XMLHttpRequestUpload = XMLHttpRequestUpload;

  class EventSource extends global.EventTarget {
    constructor(url, init) {
      super();
      lh.ro(this, 'url').url = new URL(String(url), baseUrl()).href;
      lh.ro(this, 'withCredentials').withCredentials = !!(init && init.withCredentials);
      lh.ro(this, 'readyState').readyState = 0;

      this._retry = 3000;
      this._lastId = '';
      this._cancel = null;
      this._timer = 0;

      this._connect();
    }

    _connect() {
      lh.ro(this, 'readyState').readyState = 0;

      const decoder = new TextDecoder();
      let buffer = '';
      let data = '';
      let type = '';
      let ok = false;

      const headers = ['accept', 'text/event-stream', 'cache-control', 'no-cache'];
      if (this._lastId) headers.push('last-event-id', this._lastId);

      const dispatchLine = line => {
        if (line === '') {
          if (data) {
            const ev = lh.trust(new global.MessageEvent(type || 'message', {
              data: data.endsWith('\n') ? data.slice(0, -1) : data,
              origin: originOf(this.url),
              lastEventId: this._lastId
            }));
            lh.ro(ev, 'lastEventId').lastEventId = this._lastId;
            lh.dispatch(this, ev);
          }
          data = '';
          type = '';
          return;
        }

        if (line[0] === ':') return;

        const i = line.indexOf(':');
        const field = i < 0 ? line : line.slice(0, i);
        let value = i < 0 ? '' : line.slice(i + 1);
        if (value[0] === ' ') value = value.slice(1);

        if (field === 'data') data += value + '\n';
        else if (field === 'event') type = value;
        else if (field === 'id' && value.indexOf('\0') < 0) this._lastId = value;
        else if (field === 'retry' && /^\d+$/.test(value)) this._retry = +value;
      };

      const fail = reconnect => {
        this._cancel = null;
        if (this.readyState === 2) return;

        if (reconnect) {
          lh.ro(this, 'readyState').readyState = 0;
          lh.dispatch(this, new global.Event('error'));

          if (this.readyState !== 2) this._timer = setTimeout(() => this._connect(), this._retry);
        } else {
          lh.ro(this, 'readyState').readyState = 2;
          lh.dispatch(this, new global.Event('error'));
        }
      };

      this._cancel = startRequest(this.url, 'GET', undefined, headers, {
        cache: 'no-store',
        mode: 'cors',
        initiator: 'EventSource',
        credentials: this.withCredentials ? 'include' : 'same-origin'
      }, {
        head: (status, statusText, url, hdrs) => {
          let ctype = '';
          for (let i = 0; i + 1 < hdrs.length; i += 2)
            if (hdrs[i] === 'content-type') ctype = hdrs[i + 1];

          if (status !== 200 || !/^text\/event-stream/i.test(ctype)) {
            if (this._cancel) this._cancel();
            fail(false);
            return;
          }

          ok = true;

          lh.ro(this, 'readyState').readyState = 1;
          lh.dispatch(this, new global.Event('open'));
        },
        data: buf => {
          if (!ok || this.readyState === 2) return;

          buffer += decoder.decode(buf, { stream: true });
          let m;
          while ((m = /\r\n|\r|\n/.exec(buffer)) !== null) {
            // a \r\n split between two chunks
            if (m[0] === '\r' && m.index === buffer.length - 1) break;

            const line = buffer.slice(0, m.index);
            buffer = buffer.slice(m.index + m[0].length);

            dispatchLine(line);
            if (this.readyState === 2) return;
          }
        },
        end: error => {
          if (ok || error) fail(true);
        },
      });

      if (!this._cancel) setTimeout(() => fail(false), 0);
    }

    close() {
      lh.ro(this, 'readyState').readyState = 2;
      clearTimeout(this._timer);
      if (this._cancel) {
        this._cancel();
        this._cancel = null;
      }
    }
  }

  Object.assign(EventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
  Object.assign(EventSource.prototype, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
  for (const n of ['open', 'message', 'error']) {
    defGetter(EventSource.prototype, 'on' + n, function () {
      return this['_on' + n] || null;
    }, function (v) {
      this['_on' + n] = typeof v === 'function' ? v : null;
    });
  }

  global.EventSource = EventSource;

  class CloseEvent extends global.Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      init = init || {};
      lh.ro(this, 'code').code = init.code || 0;
      lh.ro(this, 'reason').reason = init.reason || '';
      lh.ro(this, 'wasClean').wasClean = !!init.wasClean;
    }
  }

  global.CloseEvent = CloseEvent;

  class WebSocket extends global.EventTarget {
    constructor(url, protocols) {
      if (arguments.length < 1) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'WebSocket': ",
          "1 argument required, but only 0 present."
        );
      }

      super();

      let u;
      try {
        u = new URL(String(url), baseUrl());
      } catch (e) {
        throw new DOMException("Failed to construct 'WebSocket': The URL '" + url + "' is invalid.", 'SyntaxError');
      }

      if (u.protocol === 'http:') lh.ro(u, 'protocol').protocol = 'ws:';
      else if (u.protocol === 'https:') lh.ro(u, 'protocol').protocol = 'wss:';

      if (u.protocol !== 'ws:' && u.protocol !== 'wss:') {
        throw new DOMException(
          "Failed to construct 'WebSocket': The URL's scheme must be either 'http', 'https', 'ws', or 'wss'. '" + u.protocol + "' is not allowed.",
          'SyntaxError'
        );
      }
      if (u.hash) {
        throw new DOMException(
          "Failed to construct 'WebSocket': The URL contains a fragment identifier ('" + u.hash + "').",
          'SyntaxError'
        );
      }

      const list = protocols === undefined ? [] : Array.isArray(protocols) ? protocols.map(String) : [String(protocols)];
      if (new Set(list).size !== list.length) {
        throw new DOMException("Failed to construct 'WebSocket': The subprotocol is duplicated.", 'SyntaxError');
      }

      lh.ro(this, 'url').url = u.href;
      lh.ro(this, 'readyState').readyState = 0;
      lh.ro(this, 'bufferedAmount').bufferedAmount = 0;
      lh.ro(this, 'extensions').extensions = '';
      lh.ro(this, 'protocol').protocol = '';

      this._binaryType = 'blob';
      this._id = lh.wsOpen(this.url, list);

      const fire = ev => lh.dispatch(this, ev);

      if (!this._id) {
        setTimeout(() => {
          lh.ro(this, 'readyState').readyState = 3;
          fire(new global.Event('error'));
          fire(new CloseEvent('close', { code: 1006, reason: '', wasClean: false }));
        }, 0);
        return;
      }

      // the handler keeps the socket alive while it's open
      netHandlers.set(this._id, {
        open: (protocol, extensions) => {
          if (this.readyState !== 0) return;

          lh.ro(this, 'readyState').readyState = 1;
          lh.ro(this, 'protocol').protocol = protocol;
          lh.ro(this, 'extensions').extensions = extensions;

          fire(new global.Event('open'));
        },
        message: data => {
          if (this.readyState !== 1) return;

          if (typeof data !== 'string') data = this._binaryType === 'arraybuffer' ? data : new Blob([data]);
          fire(lh.trust(new global.MessageEvent('message', { data, origin: u.origin })));
        },
        close: (code, reason, clean, error) => {
          netHandlers.delete(this._id);
          const wasOpen = this.readyState === 1;

          lh.ro(this, 'readyState').readyState = 3;
          lh.ro(this, 'bufferedAmount').bufferedAmount = 0;

          if (error || (!clean && wasOpen)) {
            if (error) lh.log(lh.LOG.warn, 'WebSocket ' + this.url + ': ' + error);
            fire(new global.Event('error'));
          }

          fire(new CloseEvent('close', { code: code || 1006, reason: reason || '', wasClean: !!clean }));
        },
      });
    }

    get binaryType() { return this._binaryType; }

    set binaryType(v) {
      if (v === 'blob' || v === 'arraybuffer') this._binaryType = v;
    }

    send(data) {
      if (this.readyState === 0) {
        throw new DOMException("Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.", 'InvalidStateError');
      }

      const payload = typeof data === 'string'
        ? data
        : isBlob(data)
          ? data._bytes
          : ArrayBuffer.isView(data) || lh.isBuffer(data) ? bytesOf(data) : String(data);

      if (this.readyState !== 1) {
        lh.ro(this, 'bufferedAmount').bufferedAmount += typeof payload === 'string' ? utf8Encode(payload).length : payload.length;
        return;
      }

      lh.wsSend(this._id, payload);
    }

    close(code, reason) {
      if (code !== undefined) code = Math.min(65535, Math.max(0, Math.round(Number(code)) || 0));
      if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999)) {
        throw new DOMException(
          "Failed to execute 'close' on 'WebSocket': The close code must be either 1000, or between 3000 and 4999. " + code + ' is neither.',
          'InvalidAccessError'
        );
      }

      reason = reason === undefined ? '' : String(reason);
      if (utf8Encode(reason).length > 123) {
        throw new DOMException(
          "Failed to execute 'close' on 'WebSocket': The message must not be greater than 123 bytes.",
          'SyntaxError'
        );
      }

      if (this.readyState >= 2) return;

      lh.ro(this, 'readyState').readyState = 2;
      if (this._id) lh.wsClose(this._id, code === undefined ? (reason ? 1000 : 0) : code, reason);
    }
  }

  Object.assign(WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  Object.assign(WebSocket.prototype, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  for (const n of ['open', 'message', 'error', 'close']) {
    defGetter(WebSocket.prototype, 'on' + n, function () {
      return this['_on' + n] || null;
    }, function (v) {
      this['_on' + n] = typeof v === 'function' ? v : null;
    });
  }

  global.WebSocket = WebSocket;

  navigator.sendBeacon = function (url, data) {
    if (lh.detached) return false;

    let u;
    try {
      u = new URL(String(url), baseUrl());
    } catch (e) {
      throw lh.bindingError(TypeError, "Failed to execute 'sendBeacon' on 'Navigator': ", "Invalid URL");
    }

    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw lh.bindingError(
        TypeError,
        "Failed to execute 'sendBeacon' on 'Navigator': ",
        "Beacons are only supported over HTTP(S)."
      );
    }

    const b = extractBody(data);
    if (b && b.bytes && b.bytes.length > 65536) return false;

    const headers = b && b.type ? ['content-type', b.type] : [];
    const simple = !b || !b.type || /^(text\/plain|application\/x-www-form-urlencoded|multipart\/form-data)(;|$)/i.test(b.type);
    const options = {
      keepalive: true,
      mode: simple ? 'no-cors' : 'cors',
      initiator: 'sendBeacon',
      credentials: 'include',
      cache: 'no-store'
    };

    lh.perfRequest(u.href, 'beacon');
    const cancel = startRequest(
      u.href,
      'POST',
      b && b.bytes ? b.bytes : undefined,
      headers,
      options,
      { head() { }, data() { }, end() { } }
    );
    if (!cancel) setTimeout(() => lh.fetch(u.href, 'POST', b && b.bytes ? b.bytes : undefined, headers, options), 0);

    return true;
  };

  // V8's serializer copies the message; Blobs, Errors and ports go as markers, {__yhClone: kind, ...}. An object of the
  // page's with that name among its own goes inside a marker ('object'), so it is never taken for one.
  // Format: [markers?, value]
  const hasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
  const isBlob = lh.isBlob = v => v instanceof Blob ||
    (v !== null && typeof v === 'object' && ArrayBuffer.isView(v._bytes) && lh.isBrand(v, Blob.prototype, 'Blob'));
  const isFile = v => v instanceof File || lh.isBrand(v, File.prototype, 'File');
  const isDomException = v => v instanceof DOMException || lh.isBrand(v, DOMException.prototype, 'DOMException');
  const bufferTransfer = ArrayBuffer.prototype.transfer;

  // what the transfer list moves leaves the sender, once the message is made
  function detachTransferred(transfer) {
    if (!Array.isArray(transfer)) return;

    for (const t of transfer) {
      if (lh.isBuffer(t) && bufferTransfer) {
        try {
          bufferTransfer.call(t);
        } catch (e) {
          throw new DOMException('An ArrayBuffer could not be transferred.', 'DataCloneError');
        }
      } else if ((lh.isVideoFrame && lh.isVideoFrame(t)) || (lh.isImageBitmap && lh.isImageBitmap(t))) t.close();
    }
  }

  lh.detachTransferred = detachTransferred;

  function cloneSpecial(v, seen) {
    if (v === null || typeof v !== 'object') return typeof v === 'function' || typeof v === 'symbol';

    if (seen.has(v)) return false;
    seen.add(v);

    const proto = Object.getPrototypeOf(v);

    if (proto === Object.prototype || proto === Array.prototype) return cloneSpecialKeys(v, seen);

    if (lh.crossOriginObjects.has(v)) throw new DOMException('[object Object] could not be cloned.', 'DataCloneError');
    if (
      isBlob(v) ||
      v instanceof Error ||
      isDomException(v) ||
      (global.ImageData && v instanceof global.ImageData) ||
      v.__yhPort
    ) return true;
    if (
      (lh.isVideoFrame && lh.isVideoFrame(v)) ||
      (global.ReadableStream && v instanceof global.ReadableStream) ||
      (global.WritableStream && v instanceof global.WritableStream)
    ) return true;
    if ((lh.isOffscreenCanvas && lh.isOffscreenCanvas(v)) || (lh.isImageBitmap && lh.isImageBitmap(v))) return true;

    const kind = lh.builtinKind(v);
    if (kind === 'View' || kind === 'ArrayBuffer' || kind === 'Date' || kind === 'RegExp') return false;

    if (kind === 'Map') {
      for (const [k, x] of v)
        if (cloneSpecial(k, seen) || cloneSpecial(x, seen)) return true;
      return false;
    }

    if (kind === 'Set') {
      for (const x of v)
        if (cloneSpecial(x, seen)) return true;
      return false;
    }

    return cloneSpecialKeys(v, seen);
  }

  function cloneSpecialKeys(v, seen) {
    if (hasOwn(v, '__yhClone')) return true;

    for (const k of Object.keys(v))
      if (cloneSpecial(v[k], seen)) return true;
    return false;
  }

  function cloneMark(v, seen) {
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'function' || typeof v === 'symbol') {
        throw new DOMException(
          `${typeof v === 'function' ? 'function' : 'Symbol'} could not be cloned.`,
          'DataCloneError'
        );
      }
      return v;
    }

    if (seen.has(v)) return seen.get(v);

    let out;
    let kind;

    if (v.__yhPort) {
      const id = seen.portIds && seen.portIds.get(v);
      if (id === undefined) throw new DOMException('A MessagePort could not be cloned because it was not transferred.', 'DataCloneError');
      out = { __yhClone: 'port', id };
    } else if (isBlob(v)) {
      out = { __yhClone: isFile(v) ? 'file' : 'blob', bytes: v._bytes.slice(), type: v.type };
      if (isFile(v)) {
        lh.ro(out, 'name').name = v.name;
        lh.ro(out, 'lastModified').lastModified = v.lastModified;
      }
    } else if (lh.isVideoFrame && lh.isVideoFrame(v)) out = { __yhClone: 'videoframe', state: lh.videoFrameState(v) };
    else if (lh.isOffscreenCanvas && lh.isOffscreenCanvas(v)) out = { __yhClone: 'offscreen', state: lh.offscreenState(v) };
    else if (lh.isImageBitmap && lh.isImageBitmap(v)) out = { __yhClone: 'imagebitmap', state: lh.imageBitmapState(v) };

    // a stream goes only in the transfer list, as a port its stand-in on the other side reads or writes through
    else if (global.ReadableStream && v instanceof global.ReadableStream || global.WritableStream && v instanceof global.WritableStream) {
      const what = v instanceof global.ReadableStream ? 'ReadableStream' : 'WritableStream';
      const port = seen.streams && seen.streams.get(v);
      if (!port) throw new DOMException(`A ${what} could not be cloned because it was not transferred.`, 'DataCloneError');
      out = { __yhClone: what === 'ReadableStream' ? 'rstream' : 'wstream', id: seen.portIds.get(port) };
    } else if (isDomException(v)) out = { __yhClone: 'domexception', name: v.name, message: v.message, stack: v.stack };
    else if (v instanceof Error) out = { __yhClone: 'error', name: v.name, message: v.message, stack: v.stack };
    else if (global.ImageData && v instanceof global.ImageData) {
      out = {
        __yhClone: 'imagedata',
        data: v.data,
        width: v.width,
        height: v.height,
        colorSpace: v.colorSpace,
      };
    } else if ((kind = lh.builtinKind(v)) === 'View' || kind === 'ArrayBuffer' || kind === 'Date' || kind === 'RegExp') out = v;

    // the serializer passes a compiled module on as it is
    else if (typeof WebAssembly === 'object' && v instanceof WebAssembly.Module) out = v;
    else if (kind === 'Map') {
      out = new Map();
      seen.set(v, out);
      for (const [k, x] of v)
        out.set(cloneMark(k, seen), cloneMark(x, seen));
    } else if (kind === 'Set') {
      out = new Set();
      seen.set(v, out);
      for (const x of v)
        out.add(cloneMark(x, seen));
    } else {
      const copy = Array.isArray(v) ? new Array(v.length) : {};
      out = hasOwn(v, '__yhClone') ? { __yhClone: 'object', value: copy } : copy;
      seen.set(v, out);
      for (const k of Object.keys(v))
        copy[k] = cloneMark(v[k], seen);
    }

    seen.set(v, out);
    return out;
  }

  function cloneRestore(v, seen) {
    if (v === null || typeof v !== 'object' || seen.has(v)) return seen.has(v) ? seen.get(v) : v;

    if (!hasOwn(v, '__yhClone')) return cloneRestoreIn(v, seen);

    if (v.__yhClone === 'object') {
      seen.set(v, v.value);
      return cloneRestoreIn(v.value, seen);
    }

    if (v.__yhClone === 'port') {
      const p = seen.portFor ? seen.portFor(v.id) : null;
      seen.set(v, p);
      return p;
    }

    if (v.__yhClone === 'blob' || v.__yhClone === 'file') {
      const b = v.__yhClone === 'file'
        ? new File([v.bytes], v.name, { type: v.type, lastModified: v.lastModified })
        : new Blob([v.bytes], { type: v.type });
      seen.set(v, b);
      return b;
    }

    if (v.__yhClone === 'imagedata') {
      let d;
      try {
        d = new global.ImageData(v.data, v.width, v.height, { colorSpace: v.colorSpace || 'srgb' });
      } catch (e) {
        d = { data: v.data, width: v.width, height: v.height, colorSpace: v.colorSpace };
      }
      seen.set(v, d);
      return d;
    }

    if (v.__yhClone === 'offscreen') {
      const c = lh.offscreenFromState(v.state);
      seen.set(v, c);
      return c;
    }

    if (v.__yhClone === 'imagebitmap') {
      const b = lh.imageBitmapFromState ? lh.imageBitmapFromState(v.state) : null;
      seen.set(v, b);
      return b;
    }

    if (v.__yhClone === 'rstream' || v.__yhClone === 'wstream') {
      const p = seen.portFor ? seen.portFor(v.id) : null;
      const st = p ? (v.__yhClone === 'rstream' ? proxyReadable(p) : proxyWritable(p)) : null;
      seen.set(v, st);
      return st;
    }

    if (v.__yhClone === 'videoframe') {
      const f = lh.videoFrameFromState ? lh.videoFrameFromState(v.state) : null;
      seen.set(v, f);
      return f;
    }

    if (v.__yhClone === 'error') {
      const E = { EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError }[v.name] || Error;
      const e = new E(v.message);
      if (!(v.name in { EvalError: 1, RangeError: 1, ReferenceError: 1, SyntaxError: 1, TypeError: 1, URIError: 1 })) {
        lh.ro(e, 'name').name = v.name;
      }
      if (v.stack) e.stack = v.stack;
      seen.set(v, e);
      return e;
    }

    if (v.__yhClone === 'domexception') {
      const e = new DOMException(v.message, v.name);
      if (v.stack) defProp(e, 'stack', { value: v.stack, writable: true, configurable: true });
      seen.set(v, e);
      return e;
    }

    throw new DOMException('The object could not be deserialized.', 'DataCloneError');
  }

  function cloneRestoreIn(v, seen) {
    seen.set(v, v);

    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer || v instanceof Date || v instanceof RegExp) return v;

    if (v instanceof Map) {
      const entries = [...v];
      v.clear();
      for (const [k, x] of entries)
        v.set(cloneRestore(k, seen), cloneRestore(x, seen));
      return v;
    }

    if (v instanceof Set) {
      const items = [...v];
      v.clear();
      for (const x of items)
        v.add(cloneRestore(x, seen));
      return v;
    }

    for (const k of Object.keys(v))
      v[k] = cloneRestore(v[k], seen);
    return v;
  }

  // transferred ArrayBuffers are detached after the copy
  function cloneEncode(value, transfer, portIds, streams) {
    if (transfer && !Array.isArray(transfer) && typeof transfer === 'object') transfer = transfer.transfer;
    const special = cloneSpecial(value, new Set());

    let bytes;

    const seen = new Map();
    seen.portIds = portIds;
    seen.streams = streams;

    try {
      bytes = lh.serialize([special ? 1 : 0, special ? cloneMark(value, seen) : value]);
    } catch (e) {
      if (e instanceof DOMException) throw e;
      throw new DOMException(`The object could not be cloned: ${e.message}`, 'DataCloneError');
    }

    detachTransferred(transfer);
    return bytes;
  }

  function cloneDecode(bytes, portFor) {
    return clonePair(lh.deserialize(bytes), portFor);
  }

  function clonePair(pair, portFor) {
    if (!pair[0]) return pair[1];

    const seen = new Map();
    seen.portFor = portFor;

    return cloneRestore(pair[1], seen);
  }

  global.__yhClone = { encode: cloneEncode, decode: cloneDecode };

  // the worker can't see the page's blobs
  function workerSource(url) {
    if (url.startsWith('blob:')) {
      const b = blobUrls.get(url.split('#')[0]);
      if (!b) throw new DOMException(`Failed to construct 'Worker': Script at '${url}' cannot be accessed.`, 'SecurityError');
      return utf8Decode(b._bytes);
    }

    if (url.startsWith('data:')) {
      const r = lh.fetch(url, 'GET', undefined, [], { mode: 'script' });
      return utf8Decode(r.body);
    }

    return null;
  }

  class Worker extends global.EventTarget {
    constructor(url, options) {
      super();
      if (arguments.length < 1) {
        throw lh.bindingError(TypeError, "Failed to construct 'Worker': ", "1 argument required, but only 0 present.");
      }

      url = String(url);
      options = lh.dict(options, 'credentials,name,type', "Failed to construct 'Worker': ", 'WorkerOptions') || {};

      this.onmessage = null;
      this.onmessageerror = null;
      this.onerror = null;

      const abs = new URL(String(url), baseUrl()).href;
      const scheme = abs.slice(0, abs.indexOf(':') + 1).toLowerCase();

      if (scheme !== 'blob:' && scheme !== 'data:' && originOf(abs) !== documentOrigin()) {
        throw new DOMException(
          "Failed to construct 'Worker': Script at '" + abs + "' cannot be accessed from origin '" + documentOrigin() + "'.",
          'SecurityError'
        );
      }

      if (!lh.csp('worker', abs)) {
        throw new DOMException(
          "Failed to construct 'Worker': Access to the script at '" + abs + "' is denied by the document's Content Security Policy.",
          'SecurityError'
        );
      }

      const source = workerSource(abs);
      this._op = lh.workerStart(abs, source, String(options.name || ''), options.type === 'module');
      if (!this._op) {
        setTimeout(() => lh.dispatch(this, new global.ErrorEvent('error', { message: 'Workers are not supported', filename: abs })), 0);
        return;
      }

      const op = this._op;
      this._link = makeLink(bytes => lh.workerPost(op, bytes));

      netHandlers.set(this._op, {
        wmessage: bytes => {
          let m;
          try {
            m = this._link.receive(bytes);
          } catch (e) {
            lh.dispatch(this, lh.trust(new global.MessageEvent('messageerror')));
            return;
          }

          if (m) lh.dispatch(this, lh.trust(new global.MessageEvent('message', { data: m.data, ports: m.ports })));
        },
        werror: (message, filename, lineno) => {
          const ev = new global.ErrorEvent('error', { message, filename, lineno, colno: 0, cancelable: true });
          if (lh.dispatch(this, ev)) console.error(message + ' (worker ' + filename + ')');
        },
      });
    }

    postMessage(message, transfer) {
      if (!this._op) return;
      lh.workerPost(this._op, this._link.encode(message, transfer));
    }

    terminate() {
      if (!this._op) return;
      lh.workerTerminate(this._op);
      netHandlers.delete(this._op);
      this._op = 0;
    }
  }

  global.Worker = Worker;

  // a service worker runs as a worker of this page; only fetch() goes through it, not the engine's loads
  const swDb = '\u0001sw';

  function swStored() {
    const parts = lh.idb(lh.IDB_CALL.load, swDb) || {};
    const out = [];

    for (const k of Object.keys(parts)) {
      try {
        out.push(cloneDecode(parts[k]));
      } catch (e) { }
    }
    return out;
  }

  function swFor(url) {
    let best = null;

    for (const r of swStored())
      if (url.startsWith(r.scope) && (!best || r.scope.length > best.scope.length)) best = r;

    return best;
  }

  class ServiceWorker extends global.EventTarget {
    constructor(runner, scriptURL, state) {
      super();
      this._runner = runner;
      this.scriptURL = scriptURL;
      lh.ro(this, 'state').state = state;
      this.onstatechange = null;
      this.onerror = null;
    }

    postMessage(message, transfer) {
      this._runner.send({ __yhSW: 'message', data: message }, transfer);
    }

    _setState(s) {
      if (this.state === s) return;

      lh.ro(this, 'state').state = s;
      lh.dispatch(this, new global.Event('statechange'));
    }
  }

  class NavigationPreloadManager {
    enable() {
      return Promise.resolve();
    }

    disable() {
      return Promise.resolve();
    }

    setHeaderValue() {
      return Promise.resolve();
    }

    getState() {
      return Promise.resolve({ enabled: false, headerValue: 'true' });
    }
  }

  class ServiceWorkerRegistration extends global.EventTarget {
    constructor(scope) {
      super();
      this.scope = scope;
      this.installing = null;
      this.waiting = null;
      this.active = null;
      this.updateViaCache = 'imports';
      this.navigationPreload = new NavigationPreloadManager();
      this.onupdatefound = null;
      this.pushManager = {
        getSubscription: () => Promise.resolve(null),
        subscribe: () => Promise.reject(new DOMException('Push is not supported', 'NotSupportedError')),
        permissionState: () => Promise.resolve('denied'),
      };
    }

    update() {
      return Promise.resolve(this);
    }

    unregister() {
      try {
        lh.idb(lh.IDB_CALL.write, swDb, {}, [this.scope]);
      } catch (e) {
        return Promise.resolve(false);
      }

      const runner = swRunners.get(this.scope);
      if (runner) runner.stop();

      for (const w of [this.installing, this.waiting, this.active])
        if (w) w._setState('redundant');

      registrations.delete(this.scope);
      return Promise.resolve(true);
    }

    showNotification(title, options) {
      return global.Notification ? global.Notification._show(title, options) : Promise.resolve();
    }

    getNotifications() {
      return Promise.resolve([]);
    }
  }

  const swRunners = new Map();

  class SwRunner {
    constructor(reg, scriptURL) {
      this.reg = reg;
      this.scriptURL = scriptURL;
      this.op = 0;
      this.queue = [];
      this.pending = new Map();
      this.bodies = new Map();
      this.nextId = 1;
      this.started = false;
    }

    start(mode) {
      if (this.started) return;
      this.started = true;
      this.op = lh.workerStart(this.scriptURL, null, '\u0001service:' + this.reg.scope, false);

      if (!this.op) {
        this.fail('Service workers are not supported');
        return;
      }

      // a link, as for a Worker: transferred MessagePorts go both ways
      const op = this.op;
      this.link = makeLink(bytes => lh.workerPost(op, bytes));

      netHandlers.set(this.op, {
        wmessage: bytes => {
          let r;
          try {
            r = this.link.receive(bytes);
          } catch (e) {
            return;
          }
          this.answered = true;
          if (r) this.receive(r.data, r.ports);
        },
        werror: (message, filename) => {
          lh.log(lh.LOG.error, 'service worker ' + filename + ': ' + message);
          // before its first answer the worker can't run at all: the page's requests must not wait for it
          if (this.mode === 'install') this.fail(message);
          else if (!this.answered) this.stop();
        },
      });

      lh.ro(this, 'mode').mode = mode;
      this.send({ __yhSW: 'init', mode, scope: this.reg.scope, scriptURL: this.scriptURL, client: { id: clientId, url: lh.url() } });
    }

    send(m, transfer) {
      if (!this.op) this.start('run');
      if (this.op) lh.workerPost(this.op, this.link.encode(m, transfer));
    }

    stop() {
      if (this.op) {
        lh.workerTerminate(this.op);
        netHandlers.delete(this.op);
      }
      this.op = 0;
      swRunners.delete(this.reg.scope);
      for (const [, p] of this.pending)
        p.reject(new TypeError('Failed to fetch'));

      this.pending.clear();
      for (const id of [...this.bodies.keys()])
        this.endBody(id, new TypeError('network error'));
    }

    endBody(id, error) {
      const body = this.bodies.get(id);
      if (!body) return;

      this.bodies.delete(id);
      if (body.done) body.done();

      try {
        if (error) body.controller.error(error);
        else body.controller.close();
      } catch (e) { }
    }

    fail(message) {
      const w = this.reg.installing;
      this.reg.installing = null;
      if (w) w._setState('redundant');

      if (this.onInstalled) this.onInstalled(new TypeError('Failed to register a ServiceWorker: ' + message));

      this.stop();
    }

    receive(m, ports) {
      if (!m || !m.__yhSW) return;

      const reg = this.reg;

      switch (m.__yhSW) {
        case 'state':
          if (m.state === 'redundant') {
            this.fail(m.error || 'the install event failed');
            return;
          }

          if (m.state === 'installed') {
            reg.waiting = reg.installing;
            reg.installing = null;
            if (reg.waiting) reg.waiting._setState('installed');
          } else if (m.state === 'activating') {
            reg.active = reg.waiting || reg.active;
            reg.waiting = null;
            if (reg.active) reg.active._setState('activating');
          } else if (m.state === 'activated') {
            if (reg.active) reg.active._setState('activated');
            try {
              lh.idb(lh.IDB_CALL.write, swDb, { [reg.scope]: cloneEncode({ scope: reg.scope, scriptURL: this.scriptURL }) }, []);
            } catch (e) { }

            if (this.onInstalled) {
              this.onInstalled(null);
              this.onInstalled = null;
            }

            resolveReady(reg);
          }
          break;
        case 'response': {
          const p = this.pending.get(m.id);
          if (!p) return;

          this.pending.delete(m.id);

          if (m.fallback) p.resolve(null);
          else if (m.error) p.reject(new TypeError('Failed to fetch'));
          else {
            const r = Object.create(Response.prototype);

            const s = m.response;
            lh.roAssign(r, {
              status: s.status,
              statusText: s.statusText,
              url: s.url,
              redirected: !!s.redirected,
              type: s.type || 'basic',
              headers: new Headers(s.headers),
            });

            r._bytes = s.body ? new Uint8Array(s.body) : null;

            let body = null;
            if (m.streamed) {
              // done: called when the body has ended
              body = {
                controller: null,
                done: null,
                cancel: () => {
                  if (this.bodies.delete(m.id)) this.send({ __yhSW: 'cancel', id: m.id });
                  if (body.done) body.done();
                }
              };

              r._stream = new ReadableStream({
                start: c => { body.controller = c; },
                cancel: body.cancel,
              }, { highWaterMark: 0 });

              this.bodies.set(m.id, body);
            }

            p.resolve([r, body]);
          }
          break;
        }
        case 'chunk': {
          const body = this.bodies.get(m.id);

          if (!body) break;

          if (m.end) this.endBody(m.id, m.error ? new TypeError('network error') : null);
          else {
            try {
              body.controller.enqueue(m.data);
            } catch (e) { }
          }
          break;
        }
        case 'clientmsg':
          if (container) container._message(m.data, reg.active, ports);
          break;
        case 'claim':
          if (container && reg.active && (!container.controller || container.controller !== reg.active) && lh.url().startsWith(reg.scope)) {
            lh.ro(container, 'controller').controller = reg.active;
            lh.dispatch(container, new global.Event('controllerchange'));
          }
          break;
      }
    }

    // resolves to null for the network, else to the response and its body still on the way (null: it is all there)
    fetch(req, bytes) {
      return new Promise((resolve, reject) => {
        const id = this.nextId++;
        this.pending.set(id, { resolve, reject });

        this.send({
          __yhSW: 'fetch',
          id,
          request: {
            url: req.url,
            method: req.method,
            headers: withAccept(headerArrayPairs(req.headers)),
            body: bytes || null,
            mode: req.mode,
            credentials: req.credentials,
            cache: req.cache,
            redirect: req.redirect,
            referrer: req.referrer,
          },
        });
      });
    }
  }

  let clientId = '';
  lh.docInit(() => { clientId = lh.randomUUID(); });

  const registrations = new Map(); // scope -> ServiceWorkerRegistration of this page
  let readyResolve = null;
  const readyPromise = new Promise(r => { readyResolve = r; });

  function resolveReady(reg) {
    if (readyResolve && lh.url().startsWith(reg.scope)) {
      readyResolve(reg);
      readyResolve = null;
    }
  }

  function registrationOf(stored) {
    let reg = registrations.get(stored.scope);
    if (reg) return reg;

    reg = new ServiceWorkerRegistration(stored.scope);

    let runner = swRunners.get(stored.scope);
    if (!runner) {
      runner = new SwRunner(reg, stored.scriptURL);
      swRunners.set(stored.scope, runner);
    }

    reg.active = new ServiceWorker(runner, stored.scriptURL, 'activated');
    registrations.set(stored.scope, reg);

    return reg;
  }

  const scriptTypes = /^(?:(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i;

  // the Service-Worker-Allowed header of a worker's script, null without one
  function serviceWorkerAllowed(scriptURL) {
    return new Promise((resolve, reject) => {
      const failed = () => reject(lh.bindingError(
        TypeError,
        "Failed to register a ServiceWorker: ",
        'An unknown error occurred when fetching the script.'
      ));
      let cancel = null;
      cancel = startRequest(scriptURL, 'GET', undefined, ['service-worker', 'script'], {
        cache: 'no-cache',
        mode: 'same-origin',
        credentials: 'same-origin',
        redirect: 'error',
      }, {
        head(status, statusText, url, headers) {
          let allowed = null;
          let type = '';

          for (let i = 0; i + 1 < headers.length; i += 2) {
            const name = headers[i].toLowerCase();
            if (name === 'service-worker-allowed') allowed = headers[i + 1];
            if (name === 'content-type') type = headers[i + 1].split(';')[0].trim();
          }

          if (status < 200 || status >= 300) failed();
          else if (scriptTypes.test(type)) resolve(allowed);
          else {
            reject(new DOMException(
              "Failed to register a ServiceWorker for script ('" + scriptURL + "'): " +
                (type ? "The script has an unsupported MIME type ('" + type + "')." : 'The script does not have a MIME type.'),
              'SecurityError'
            ));
          }

          if (cancel) cancel();
        },
        data() { },
        end(error) {
          if (error) failed();
        },
      });

      if (!cancel) failed();
    });
  }

  class ServiceWorkerContainer extends global.EventTarget {
    constructor() {
      super();
      this.oncontrollerchange = null;
      this.onmessage = null;
      this.onmessageerror = null;
      lh.ro(this, 'controller').controller = null;

      let stored = null;
      try {
        stored = /^https?:/.test(lh.url()) ? swFor(lh.url()) : null;
      } catch (e) { }

      if (stored) {
        const reg = registrationOf(stored);
        lh.ro(this, 'controller').controller = reg.active;
        resolveReady(reg);
      }
    }

    get ready() { return readyPromise; }

    register(url, options) {
      try {
        const scriptURL = new URL(String(url), baseUrl()).href;
        if (!/^https?:/.test(scriptURL) || originOf(scriptURL) !== originOf(lh.url())) {
          throw new DOMException(
            "Failed to register a ServiceWorker: The origin of the provided scriptURL ('" + originOf(scriptURL) +
              "') does not match the current origin ('" + originOf(lh.url()) + "').",
            'SecurityError'
          );
        }

        const scope = new URL(options && options.scope !== undefined ? String(options.scope) : './', scriptURL).href;
        if (originOf(scope) !== originOf(lh.url())) {
          throw new DOMException(
            'Failed to register a ServiceWorker: The scope is not of the current origin.',
            'SecurityError'
          );
        }

        const existing = swStored().find(r => r.scope === scope);
        if (existing && existing.scriptURL === scriptURL) return Promise.resolve(registrationOf(existing));

        const old = swRunners.get(scope);
        if (old) old.stop();
        registrations.delete(scope);

        const install = () => {
          const reg = new ServiceWorkerRegistration(scope);
          registrations.set(scope, reg);

          const runner = new SwRunner(reg, scriptURL);
          swRunners.set(scope, runner);

          reg.installing = new ServiceWorker(runner, scriptURL, 'installing');

          runner.onInstalled = err => {
            if (err) registrations.delete(scope);
          };

          setTimeout(() => {
            lh.dispatch(reg, new global.Event('updatefound'));
            runner.start('install');
          }, 0);

          return reg;
        };

        const path = new URL(scope).pathname;
        const max = new URL('./', scriptURL).pathname;

        // a scope above the script's directory needs the server's word
        return serviceWorkerAllowed(scriptURL).then(allowed => {
          const wider = allowed === null ? null : parseUrl(new URL(allowed, scriptURL).href);
          const most = wider && wider.origin === originOf(scriptURL) ? wider.pathname : max;
          if (path.startsWith(max) || path.startsWith(most)) return install();

          throw new DOMException(
            "Failed to register a ServiceWorker for scope ('" + scope + "') with script ('" + scriptURL +
              "'): The path of the provided scope ('" + path + "') is not under the max scope allowed ('" + most +
              "'). Adjust the scope, move the Service Worker script, or use the Service-Worker-Allowed HTTP header to allow the scope.",
            'SecurityError'
          );
        });
      } catch (e) {
        return Promise.reject(e);
      }
    }

    getRegistration(url) {
      try {
        const stored = swFor(new URL(url === undefined ? lh.url() : String(url), baseUrl()).href);
        return Promise.resolve(stored ? registrationOf(stored) : undefined);
      } catch (e) {
        return Promise.reject(e);
      }
    }

    getRegistrations() {
      try {
        return Promise.resolve(swStored().map(registrationOf));
      } catch (e) {
        return Promise.reject(e);
      }
    }

    startMessages() { }

    _message(data, source, ports) {
      lh.dispatch(this, new global.MessageEvent('message', {
        data,
        source: source || null,
        origin: originOf(lh.url()),
        ports: ports || [],
      }));
    }
  }

  let container = null;

  function swContainer() {
    if (!container && !global.__yhIsWorker) container = new ServiceWorkerContainer();
    return container;
  }

  // fetch() adds `Accept: */*` before a service worker sees the request (Maps' worker reads it)
  function withAccept(pairs) {
    return pairs.some(p => p[0].toLowerCase() === 'accept') ? pairs : pairs.concat([['accept', '*/*']]);
  }

  function swFetch(req, bytes) {
    if (global.__yhIsWorker || !/^https?:/.test(req.url)) return null;

    const c = swContainer();
    const ctl = c && c.controller;

    if (!ctl || ctl.state === 'redundant') return null;

    return ctl._runner.fetch(req, bytes);
  }

  try {
    defGetter(navigator, 'serviceWorker', () => (global.__yhIsWorker ? undefined : swContainer()));
  } catch (e) { }

  Object.assign(global, { ServiceWorker, ServiceWorkerRegistration, ServiceWorkerContainer, NavigationPreloadManager });

  // not shared between pages: each page gets its own worker
  class MessagePortLike extends global.EventTarget {
    constructor(send) {
      super();
      this._send = send;
      this.onmessage = null;
      this.onmessageerror = null;
    }

    postMessage(message, transfer) {
      this._send(message, transfer);
    }

    start() { }
    close() { }
  }

  global.SharedWorker = class SharedWorker extends global.EventTarget {
    constructor(url, options) {
      super();
      if (typeof options === 'string') options = { name: options };
      options = Object.assign({}, options || {});

      this.onerror = null;

      const w = new Worker(url, Object.assign(options, { name: '\u0001shared:' + (options.name || '') }));
      this.port = new MessagePortLike((m, t) => w.postMessage(m, t));

      lh.listen(w, 'message', e => lh.dispatch(this.port, new global.MessageEvent('message', { data: e.data })));
      lh.listen(w, 'error', e => lh.dispatch(this, new global.ErrorEvent('error', { message: e.message, filename: e.filename })));
    }
  };

  const broadcastChannels = new Map();

  global.BroadcastChannel = class BroadcastChannel extends global.EventTarget {
    constructor(name) {
      if (arguments.length < 1) {
        throw lh.bindingError(TypeError, "Failed to construct 'BroadcastChannel': ", "1 argument required, but only 0 present.");
      }

      super();

      this._name = String(name);
      this._closed = false;
      this.onmessage = null;
      this.onmessageerror = null;

      this._id = lh.bcOpen ? lh.bcOpen(this._name) : 0;
      if (this._id) broadcastChannels.set(this._id, this);
    }

    get name() { return this._name; }

    postMessage(message) {
      if (arguments.length < 1) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'postMessage' on 'BroadcastChannel': ",
          "1 argument required, but only 0 present."
        );
      }
      if (this._closed) {
        throw new DOMException("Failed to execute 'postMessage' on 'BroadcastChannel': Channel is closed", 'InvalidStateError');
      }

      const bytes = cloneEncode(message);

      if (this._id) lh.bcPost(this._id, bytes);
    }

    close() {
      if (this._closed) return;

      this._closed = true;
      if (this._id) {
        lh.bcClose(this._id);
        broadcastChannels.delete(this._id);
      }
    }
  };

  lh.broadcastEvent = function (id, bytes) {
    const ch = broadcastChannels.get(id);
    if (!ch || ch._closed) return;

    let data;
    try {
      data = cloneDecode(bytes);
    } catch (e) {
      lh.dispatch(ch, lh.trust(new global.MessageEvent('messageerror', {})));
      return;
    }

    lh.dispatch(ch, lh.trust(new global.MessageEvent('message', { data, origin: documentOrigin() })));
  };

  // same-origin frames share the runtime, so ports move as objects; cross-origin ones are bridged
  function portsOf(t) {
    if (t && typeof t === 'object' && !Array.isArray(t)) t = t.transfer;
    return Array.isArray(t) ? t.filter(p => p && p.__yhPort) : [];
  }

  const remotePorts = lh.remotePorts = new Map();

  // port -> { send, remoteId }
  const portLinks = new WeakMap();
  const portKey = lh.privateSymbol('MessagePort');

  // A port keeps what arrives until start() or onmessage (addEventListener alone doesn't start it), so messages sent
  // before the other side took the port in are not lost: reCAPTCHA's frame writes into its port before the page has it.
  class MessagePort extends global.EventTarget {
    constructor(key) {
      if (key !== portKey) throw new TypeError('Illegal constructor');

      super();

      this._onmessage = null;
      this.onmessageerror = null;
    }

    get onmessage() { return this._onmessage; }

    set onmessage(v) {
      this._onmessage = typeof v === 'function' ? v : null;
      lh.handlerSlot(this, 'message', this._onmessage !== null);
      if (this._onmessage !== null) startPort(this);
    }

    postMessage(message, transfer = undefined) {
      const link = portLinks.get(this);

      if (!link) throw new TypeError('Illegal invocation');

      if (!this._closed) {
        link.send(
          lh.cloneMessage(message, transfer, "Failed to execute 'postMessage' on 'MessagePort': "),
          portsOf(transfer)
        );
      }
    }

    start() {
      if (!portLinks.has(this)) throw new TypeError('Illegal invocation');
      startPort(this);
    }

    close() {
      const link = portLinks.get(this);
      if (!link) throw new TypeError('Illegal invocation');

      this._closed = true;
      this._queue = null;

      // the other end went to a worker: its link lets go of it
      if (link.pair && link.pair._unlink) link.pair._unlink();

      if (link.remoteId !== undefined) remotePorts.delete(link.remoteId);
      else if (this._bridge) remotePorts.delete(this._bridge);
    }
  }

  defProp(MessagePort.prototype, '__yhPort', { value: true });

  function makePort(send, remoteId) {
    const p = new MessagePort(portKey);

    portLinks.set(p, { send, remoteId });

    return p;
  }

  function dispatchPort(p, data, ports) {
    lh.queueTask(() => {
      if (!p._closed) lh.dispatch(p, lh.trust(new global.MessageEvent('message', { data, ports })));
    });
  }

  // a message for a port that lives here
  function portArrived(p, data, ports) {
    if (p._closed) return;

    if (p._started) dispatchPort(p, data, ports);
    else (p._queue || (p._queue = [])).push([data, ports]);
  }

  function startPort(p) {
    if (p._started) return;
    p._started = true;

    const q = p._queue;
    p._queue = null;

    if (q) for (const [data, ports] of q)
      dispatchPort(p, data, ports);
  }

  function deliverTo(to, data, ports) {
    if (to._bridge) {
      if (!to._closed) sendToPort(to._bridge, data, ports);
      return;
    }
    if (to._toLink) {
      if (!to._closed) to._toLink(data, ports);
      return;
    }
    portArrived(to, data, ports);
  }

  global.MessageChannel = class MessageChannel {
    constructor() {
      const a = makePort((d, ports) => {
        if (!b._closed) deliverTo(b, d, ports);
      });
      const b = makePort((d, ports) => {
        if (!a._closed) deliverTo(a, d, ports);
      });

      portLinks.get(a).pair = b;
      portLinks.get(b).pair = a;

      a._fromRemote = (d, ports) => {
        if (!b._closed) deliverTo(b, d, ports);
      };

      b._fromRemote = (d, ports) => {
        if (!a._closed) deliverTo(a, d, ports);
      };

      lh.ro(this, 'port1').port1 = a;
      lh.ro(this, 'port2').port2 = b;
    }
  };

  lh.bridgePorts = (ports, ids) => {
    if (Array.isArray(ids)) ports.forEach((p, i) => {
      if (typeof ids[i] === 'number') {
        p._bridge = ids[i];
        remotePorts.set(ids[i], p);
      }
    });
  };

  // a message for a frame of another origin: a port in it is its place in the list of transferred ones
  const bridgedBytes = (data, transfer, ports) => cloneEncode(data, transfer, new Map(ports.map((p, i) => [p, i])));
  lh.bridgedData = (pair, ports) => clonePair(pair, i => ports[i] || null);
  const sendToPort = (id, data, ports) => lh.bridgePorts(ports, lh.portSend(id, bridgedBytes(data, undefined, ports), ports));

  // el: the iframe, or the level of a window above (1 is the parent)
  lh.postToFrame = (el, data, a) => {
    const target = a.target === '/' ? '/' : postTarget(a.target);
    lh.bridgePorts(a.ports, lh.framePost(el, bridgedBytes(data, a.transfer, a.ports), target, a.ports));
  };

  lh.remotePort = id => {
    const q = makePort((d, ports) => sendToPort(id, d, ports), id);
    q._fromRemote = (d, ports) => portArrived(q, d, ports);
    remotePorts.set(id, q);

    return q;
  };

  global.MessagePort = MessagePort;

  // Transferred streams, as Chrome's: the stream stays here and is read or written through a message channel; the other
  // side gets a stream of its own that forwards to it, one chunk at a time. VideoFrames and AudioData move (the sender's
  // copy is closed); other chunks are copied.
  function transferredStreams(transfer) {
    if (!Array.isArray(transfer)) return null;
    let out = null;
    for (const t of transfer) {
      const r = global.ReadableStream && t instanceof global.ReadableStream;
      const w = global.WritableStream && t instanceof global.WritableStream;
      if (!r && !w) continue;

      if (t.locked) {
        throw new DOMException(`A ${r ? 'ReadableStream' : 'WritableStream'} could not be cloned because it was locked.`, 'DataCloneError');
      }

      if (!out) out = new Map();
      if (out.has(t)) continue;

      const ch = new global.MessageChannel();
      (r ? serveReadable : serveWritable)(t, ch.port1);

      out.set(t, ch.port2);
    }

    return out;
  }

  function errorText(e) {
    return String(e && e.message !== undefined ? e.message : e);
  }

  function encodeChunk(v) {
    if (lh.isVideoFrame && lh.isVideoFrame(v)) {
      const s = lh.videoFrameState(v);
      v.close();
      return { vf: s };
    }

    // RTCEncodedVideoFrame/AudioFrame (17-webrtc): its state, payload included
    if (lh.isEncodedFrame && lh.isEncodedFrame(v)) return { ef: lh.encodedFrameState(v) };

    if (global.AudioData && v instanceof global.AudioData) {
      const ad = {
        format: v.format,
        sampleRate: v.sampleRate,
        numberOfFrames: v.numberOfFrames,
        numberOfChannels: v.numberOfChannels,
        timestamp: v.timestamp,
        data: v._bytes,
      };

      v.close();
      return { ad };
    }

    return { v };
  }

  function decodeChunk(c) {
    return c.vf ? lh.videoFrameFromState(c.vf) : c.ad ? new global.AudioData(c.ad) : c.ef ? lh.encodedFrameFromState(c.ef) : c.v;
  }

  function serveReadable(stream, port) {
    const reader = stream.getReader();

    port.onmessage = (e) => {
      const m = e.data;

      if (m.t === 'pull') {
        reader.read().then(({ done, value }) => port.postMessage(done ? { t: 'close' } : { t: 'chunk', c: encodeChunk(value) }),
          (err) => port.postMessage({ t: 'error', e: errorText(err) }));
      } else if (m.t === 'cancel') {
        reader.cancel(m.r).catch(() => { });
        port.close();
      }
    };
  }

  function proxyReadable(port) {
    let ctl = null;
    let waiting = null;

    port.onmessage = (e) => {
      const m = e.data;
      const w = waiting;
      waiting = null;

      try {
        if (m.t === 'chunk') ctl.enqueue(decodeChunk(m.c));
        else if (m.t === 'close') {
          ctl.close();
          port.close();
        } else if (m.t === 'error') {
          ctl.error(new TypeError(m.e));
          port.close();
        }
      } catch (x) {
        // cancelled meanwhile
      }

      if (w) w();
    };

    return new global.ReadableStream({
      start(c) { ctl = c; },
      pull() {
        return new Promise((resolve) => {
          waiting = resolve;
          port.postMessage({ t: 'pull' });
        });
      },
      cancel(r) {
        port.postMessage({ t: 'cancel', r: errorText(r) });
        port.close();
      },
    }, { highWaterMark: 0 });
  }

  function serveWritable(stream, port) {
    const writer = stream.getWriter();
    const answer = (p) => p.then(() => port.postMessage({ t: 'ack' }), (err) => port.postMessage({ t: 'error', e: errorText(err) }));

    port.onmessage = (e) => {
      const m = e.data;

      if (m.t === 'write') answer(writer.write(decodeChunk(m.c)));
      else if (m.t === 'close') answer(writer.close());
      else if (m.t === 'abort') {
        writer.abort(m.r).catch(() => { });
        port.close();
      }
    };
  }

  function proxyWritable(port) {
    let waiting = null;

    port.onmessage = (e) => {
      const w = waiting;
      waiting = null;
      if (w) {
        if (e.data.t === 'ack') w[0]();
        else w[1](new TypeError(e.data.e));
      }
    };

    const send = (m) => new Promise((resolve, reject) => {
      waiting = [resolve, reject];
      port.postMessage(m);
    });

    return new global.WritableStream({
      write: (v) => send({ t: 'write', c: encodeChunk(v) }),
      close: () => send({ t: 'close' }).then(() => port.close()),
      abort: (r) => {
        port.postMessage({ t: 'abort', r: errorText(r) });
        port.close();
      },
    }, { highWaterMark: 1 });
  }

  // a transferred port stays home under a number; the other side gets a stand-in.
  // Port messages travel as {__yhPortMsg: number, to: 'home' | 'remote', data}.
  function makeLink(sendRaw) {
    const homes = new Map();
    const remotes = new Map();
    let seq = 0;
    const link = {
      encode(message, transfer) {
        if (transfer && !Array.isArray(transfer) && typeof transfer === 'object') transfer = transfer.transfer;

        const streams = transferredStreams(transfer);
        const ports = portsOf(transfer);

        if (!ports.length && !streams) return cloneEncode(message, transfer);

        const ids = new Map();
        const all = streams ? [...ports, ...streams.values()] : ports;

        for (const p of all) {
          const id = ++seq;
          ids.set(p, id);
          homes.set(id, p);
          p._toLink = (d, pp) => sendRaw(link.encode({ __yhPortMsg: id, to: 'remote', data: d }, pp));

          p._unlink = () => {
            if (homes.delete(id)) sendRaw(link.encode({ __yhPortMsg: id, to: 'remote', close: true }));
          };
        }

        // the event's ports are every transferred port in transfer order, also those the message doesn't contain
        // (Google Maps posts {method: 4} with its port only in the transfer list)
        return cloneEncode({ __yhPortList: ports.map((p) => ids.get(p)), m: message }, transfer, ids, streams);
      },
      receive(bytes) {
        let made = [];

        const portFor = (id) => {
          let q = remotes.get(id);
          if (!q) {
            q = makePort((d, pp) => sendRaw(link.encode({ __yhPortMsg: id, to: 'home', data: d }, pp)));

            q.close = () => {
              q._closed = true;
              if (remotes.delete(id)) sendRaw(link.encode({ __yhPortMsg: id, to: 'home', close: true }));
            };

            q._fromRemote = (d, pp) => sendRaw(link.encode({ __yhPortMsg: id, to: 'home', data: d }, pp));
            remotes.set(id, q);
          }

          return q;
        };

        let data = cloneDecode(bytes, portFor);

        if (data && typeof data === 'object' && Array.isArray(data.__yhPortList)) {
          made = data.__yhPortList.map(portFor);
          data = data.m;
        }

        if (data && typeof data === 'object' && data.__yhPortMsg) {
          const id = data.__yhPortMsg;
          if (data.close) {
            // messages that came before it are still delivered, so the port here isn't marked closed
            if (data.to !== 'home') {
              remotes.delete(id);
              return null;
            }

            const p = homes.get(id);
            homes.delete(id);
            if (p) p.close();
            return null;
          }

          if (data.to === 'home') {
            const p = homes.get(id);
            if (p && !p._closed && p._fromRemote) p._fromRemote(data.data, made);
          } else {
            const q = remotes.get(id);
            if (q && !q._closed) deliverTo(q, data.data, made);
          }

          return null;
        }

        return { data, ports: made };
      },
    };

    return link;
  }

  global.__yhClone.link = makeLink;

  // only lists with change listeners are tracked, so the rest can be collected
  const mediaQueryLists = lh.mediaQueryLists;

  class MediaQueryList extends global.EventTarget {
    constructor(query) {
      super();
      lh.ro(this, 'media').media = String(query);
      this._matches = lh.matchMedia(this.media);
      this._onchange = null;
    }

    get matches() { return mediaQueryLists.has(this) ? this._matches : (this._matches = lh.matchMedia(this.media)); }
    get onchange() { return this._onchange; }

    set onchange(v) {
      this._onchange = typeof v === 'function' ? v : null;
      lh.handlerSlot(this, 'change', this._onchange !== null);
      this._sync();
    }

    addEventListener(type, l, o) {
      super.addEventListener(type, l, o);
      if (type === 'change') this._sync();
    }

    removeEventListener(type, l, o) {
      super.removeEventListener(type, l, o);
      if (type === 'change') this._sync();
    }

    addListener(fn) {
      lh.listen(this, 'change', fn);
      this._sync();
    }

    removeListener(fn) {
      lh.unlisten(this, 'change', fn);
      this._sync();
    }

    _sync() {
      if (this._onchange !== null || lh.hasListeners(this, 'change')) {
        if (!mediaQueryLists.has(this)) {
          this._matches = lh.matchMedia(this.media);
          mediaQueryLists.add(this);
        }
      } else mediaQueryLists.delete(this);
    }

    _check() {
      const m = lh.matchMedia(this.media);

      if (m !== this._matches) {
        this._matches = m;

        const ev = lh.trust(new global.Event('change'));
        ev.matches = m;
        lh.ro(ev, 'media').media = this.media;

        lh.dispatch(this, ev);
      }
    }
  }

  global.MediaQueryList = MediaQueryList;
  global.matchMedia = query => new MediaQueryList(query);

  // The objects of this window: an element that was in another frame's document may still hold that window's
  const ownComputed = new WeakSet();

  function computedOf(el, key, pseudo) {
    const had = el[key];
    if (had && ownComputed.has(had)) return had;

    const made = lh.styleObject(new lh.ComputedStyle(el, pseudo));
    ownComputed.add(made);
    return el[key] = made;
  }

  global.getComputedStyle = function (el, pseudo) {
    if (lh.animatedInline) lh.animatedInline(el);

    // an element of another same-origin frame is an Element too, though not of this window's
    if (!el || typeof el !== 'object' || !lh.isNode(el) || el.nodeType !== 1) {
      throw lh.bindingError(TypeError, "Failed to execute 'getComputedStyle' on 'Window': ", "parameter 1 is not of type 'Element'.");
    }

    const m = pseudo == null ? null
      : /^(?:::?(before|after)|:{0,2}(first-line|first-letter)|::(marker|selection|placeholder|backdrop)|::(?:file-selector-button|-webkit-file-upload-button))$/i
        .exec(String(pseudo).trim());
    if (!m) return computedOf(el, '_computed');

    const name = (m[1] || m[2] || m[3] || 'file-selector-button').toLowerCase();
    return computedOf(el, '_computed_' + name, name);
  };

  const cssEscape = s => {
    const str = String(s);
    const n = str.length;

    let out = '';

    for (let i = 0; i < n; i++) {
      const c = str.charCodeAt(i);
      const ch = str[i];

      if (c === 0) out += '\uFFFD';
      else if (
        (c >= 1 && c <= 0x1f) ||
        c === 0x7f ||
        (i === 0 && c >= 0x30 && c <= 0x39) ||
        (i === 1 && c >= 0x30 && c <= 0x39 && str.charCodeAt(0) === 0x2d)
      ) out += '\\' + c.toString(16) + ' ';
      else if (i === 0 && n === 1 && c === 0x2d) out += '\\' + ch;
      else if (
        c >= 0x80 ||
        c === 0x2d ||
        c === 0x5f ||
        (c >= 0x30 && c <= 0x39) ||
        (c >= 0x41 && c <= 0x5a) ||
        (c >= 0x61 && c <= 0x7a)
      ) out += ch;
      else out += '\\' + ch;
    }

    return out;
  };

  global.CSS = {
    supports(p, v) {
      if (v !== undefined) return lh.supports('(' + String(p) + ': ' + String(v) + ')');
      p = String(p);
      return lh.supports(p) || lh.supports('(' + p + ')');
    },
    escape: cssEscape,
    px: v => ({ value: v, unit: 'px', toString() { return v + 'px'; } }),
    number: v => ({ value: v, unit: 'number' }),
    registerProperty(def) {
      if (!def || typeof def !== 'object') {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'registerProperty' on 'CSS': ",
          "parameter 1 is not of type 'PropertyDefinition'."
        );
      }

      if (def.name === undefined) {
        throw lh.bindingError(TypeError, "Failed to execute 'registerProperty' on 'CSS': ", "required member name is undefined.");
      }

      if (def.inherits === undefined) {
        throw lh.bindingError(TypeError, "Failed to execute 'registerProperty' on 'CSS': ", "required member inherits is undefined.");
      }

      const err = lh.registerProperty(
        String(def.name),
        def.syntax === undefined ? '*' : String(def.syntax),
        def.inherits === undefined ? false : !!def.inherits,
        def.initialValue === undefined ? undefined : String(def.initialValue)
      );

      if (err) {
        throw new DOMException(
          "Failed to execute 'registerProperty' on 'CSS': " +
            (err === 'InvalidModificationError'
              ? "The name provided has already been registered."
              : "The syntax or the initial value is invalid."),
          err
        );
      }
    },
    highlights: new Map()
  };

  global.CSSStyleRule = class { };
  global.CSSRule = class { };
  global.CSSMediaRule = class { };
  global.CSSKeyframesRule = class { };

  global.StyleSheet = global.CSSStyleSheet;

  Object.setPrototypeOf(global, global.EventTarget.prototype);

  const windowProps = {
    window: global,
    self: global,
    top: global,
    parent: global,
    frames: global,
    opener: null,
    frameElement: null,
    length: 0,
    name: '',
    status: '',
    closed: false,
    isSecureContext: true,
    crossOriginIsolated: false,
    origin: undefined,
    location,
    history,
    navigator,
    screen,
    clientInformation: navigator,
    speechSynthesis: {
      speak() { },
      cancel() { },
      getVoices() {
        return [];
      },
      pending: false,
      speaking: false,
      paused: false,
      addEventListener() { },
      removeEventListener() { }
    },
  };

  for (const k of Object.keys(windowProps))
    defProp(global, k, { value: windowProps[k], writable: true, configurable: true, enumerable: true });

  // window.opener: see openedWindow(); [Replaceable], and null disowns
  defProp(global, 'opener', {
    get: getOwn({ get opener() { return openerWindow; } }, 'opener').get,
    set: getOwn({
      set opener(v) {
        if (v === null) openerWindow = null;
        else defProp(global, 'opener', { value: v, writable: true, enumerable: true, configurable: true });
      }
    }, 'opener').set,
    enumerable: true, configurable: true
  });

  // matches Chrome: sites detect the engine by window.chrome. Chrome's loadTimes and csi are anonymous functions (with a
  // prototype), app's are named methods, in this order; Google's bot checks read them.
  {
    const nav = () => performance.timing;
    const secs = (ms) => ms ? ms / 1000 : 0;

    const invocationError = (what, why) => new TypeError('Error in invocation of ' + what + ': ' + why);

    // what Chrome answers through the browser process comes a task or two later
    const ipcLater = (fn) => lh.setTaskOnce(fn, 1 + lh.random() * 2);

    // app's methods take no arguments (Chrome's message for any has nothing after the colon)
    const noArgs = (name, args) => {
      if (args.length) throw invocationError('app.' + name + '()', '');
    };

    const chrome = {
      loadTimes: [function () {
        const t = nav();

        return {
          requestTime: secs(t.requestStart || t.navigationStart),
          startLoadTime: secs(t.navigationStart),
          commitLoadTime: secs(t.responseStart),
          finishDocumentLoadTime: secs(t.domContentLoadedEventEnd),
          finishLoadTime: secs(t.loadEventEnd),
          firstPaintTime: secs(t.responseEnd),
          firstPaintAfterLoadTime: 0,
          navigationType: 'Other',
          wasFetchedViaSpdy: true,
          wasNpnNegotiated: true,
          npnNegotiatedProtocol: 'h2',
          wasAlternateProtocolAvailable: false,
          connectionInfo: 'h2'
        };
      }][0],
      // in ms
      csi: [function () {
        const t = nav();

        return { startE: t.navigationStart, onloadT: t.loadEventStart || 0, pageT: performance.now(), tran: 15 };
      }][0],
      app: {
        isInstalled: false,
        getDetails() {
          noArgs('getDetails', arguments);

          return null;
        },
        getIsInstalled() {
          noArgs('getIsInstalled', arguments);

          return false;
        },
        // the answer comes to a callback, later
        installState() {
          const callback = arguments[0];

          if (typeof callback === 'function') ipcLater(() => callback('not_installed'));
        },
        runningState() {
          noArgs('runningState', arguments);

          return 'cannot_run';
        },
        InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
        RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
      },
    };

    // a window's only: Chrome's workers have no chrome
    if (!global.__yhWorker) defProp(global, 'chrome', { value: chrome, writable: true, configurable: true, enumerable: true });

    // chrome.runtime: Chrome's built-in extensions may be messaged from Google's own pages (externally_connectable), so
    // those pages have it; no extension ever answers here, as none of the page's choosing is installed
    const noReceiver = 'Could not establish connection. Receiving end does not exist.';

    const plainProto = () => {
      const p = {};
      Object.defineProperty(p, 'constructor', { value: [function () { }][0], writable: true, configurable: true });

      return p;
    };

    const eventProto = plainProto();
    const portProto = plainProto();

    const makeEvent = () => {
      const listeners = [];
      const e = Object.create(eventProto);

      Object.assign(e, {
        addListener(fn) {
          if (typeof fn === 'function' && !listeners.includes(fn)) listeners.push(fn);
        },
        removeListener(fn) {
          const i = listeners.indexOf(fn);

          if (i >= 0) listeners.splice(i, 1);
        },
        hasListener(fn) { return listeners.includes(fn); },
        hasListeners() { return listeners.length > 0; },
        dispatch(...args) {
          for (const fn of listeners.slice()) {
            try {
              fn(...args);
            } catch (err) {
              lh.reportError(err);
            }
          }
        },
      });

      return e;
    };

    // runtime.lastError exists while a callback that reports an error runs
    const withLastError = (runtime, message, fn) => {
      Object.defineProperty(runtime, 'lastError', {
        get: Object.getOwnPropertyDescriptor({
          get lastError() {
            return { message };
          }
        }, 'lastError').get,
        enumerable: true,
        configurable: true
      });

      try {
        fn();
      } finally {
        delete runtime.lastError;
      }
    };

    const validId = (id) => /^[a-p]{32}$/.test(id);

    const makeRuntime = () => {
      const sendSig = 'runtime.sendMessage(optional string extensionId, any message, optional object options, optional function callback)';
      const connectSig = 'runtime.connect(optional string extensionId, optional object connectInfo)';

      const runtime = {
        dynamicId: undefined,
        id: undefined,
        // Chrome's take no declared parameters (length 0)
        connect() {
          const extensionId = arguments[0];
          const connectInfo = arguments[1];

          if (!arguments.length || extensionId === undefined) {
            throw invocationError(
              connectSig,
              'chrome.runtime.connect() called from a webpage must specify an Extension ID (string) for its first argument.'
            );
          }

          if (typeof extensionId !== 'string' || (connectInfo !== undefined && (connectInfo === null || typeof connectInfo !== 'object'))) {
            throw invocationError(connectSig, 'No matching signature.');
          }

          if (!validId(extensionId)) throw invocationError(connectSig, "Invalid extension id: '" + extensionId + "'");

          const port = Object.create(portProto);
          let open = true;

          Object.assign(port, {
            sender: undefined,
            onMessage: makeEvent(),
            onDisconnect: makeEvent(),
            name: connectInfo && connectInfo.name !== undefined ? String(connectInfo.name) : '',
            disconnect() { open = false; },
            postMessage(message) {
              if (!open) throw new Error('Attempting to use a disconnected port object');
            }
          });

          ipcLater(() => {
            if (!open) return;

            open = false;
            withLastError(runtime, noReceiver, () => port.onDisconnect.dispatch(port));
          });

          return port;
        },
        sendMessage() {
          const extensionId = arguments[0];

          if (!arguments.length) throw invocationError(sendSig, 'No matching signature.');

          if (arguments.length < 2 || typeof extensionId !== 'string') {
            throw invocationError(
              sendSig,
              'chrome.runtime.sendMessage() called from a webpage must specify an Extension ID (string) for its first argument.'
            );
          }
          if (!validId(extensionId)) throw invocationError(sendSig, "Invalid extension id: '" + extensionId + "'");

          const last = arguments[arguments.length - 1];

          if (arguments.length > 2 && typeof last === 'function') {
            ipcLater(() => withLastError(runtime, noReceiver, () => last()));
            return undefined;
          }

          return new Promise((resolve, reject) => ipcLater(() => reject(new Error(noReceiver))));
        },
        ContextType: {
          BACKGROUND: 'BACKGROUND',
          DEVELOPER_TOOLS: 'DEVELOPER_TOOLS',
          OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT',
          POPUP: 'POPUP',
          SIDE_PANEL: 'SIDE_PANEL',
          TAB: 'TAB',
        },
        OnInstalledReason: {
          CHROME_UPDATE: 'chrome_update',
          INSTALL: 'install',
          SHARED_MODULE_UPDATE: 'shared_module_update',
          UPDATE: 'update',
        },
        OnLoadedReason: {
          BROWSER_UPDATE: 'browser_update',
          ENABLE: 'enable',
          INSTALL: 'install',
          RELOAD: 'reload',
          STARTUP: 'startup',
          UPDATE: 'update',
        },
        OnRestartRequiredReason: { APP_UPDATE: 'app_update', OS_UPDATE: 'os_update', PERIODIC: 'periodic' },
        PlatformArch: {
          ARM: 'arm',
          ARM64: 'arm64',
          MIPS: 'mips',
          MIPS64: 'mips64',
          RISCV64: 'riscv64',
          X86_32: 'x86-32',
          X86_64: 'x86-64',
        },
        PlatformNaclArch: { ARM: 'arm', MIPS: 'mips', MIPS64: 'mips64', X86_32: 'x86-32', X86_64: 'x86-64' },
        PlatformOs: { ANDROID: 'android', CROS: 'cros', LINUX: 'linux', MAC: 'mac', OPENBSD: 'openbsd', WIN: 'win' },
        RequestUpdateCheckStatus: { NO_UPDATE: 'no_update', THROTTLED: 'throttled', UPDATE_AVAILABLE: 'update_available' },
      };

      return runtime;
    };

    // accounts.google.com talks to Chrome's sync through these (anonymous, no prototype, at least one argument)
    const syncFunction = () => [(...args) => {
      if (!args.length) throw new TypeError('Insufficient number of arguments.');
    }][0];

    // and has window.OAuthConsent (Chrome's consent dialog answers through it), listed right after chrome (29-order): it
    // is made here for the snapshot and removed in documents of other origins
    if (!global.__yhWorker) {
      defProp(global, 'OAuthConsent', {
        value: { setConsentResult: syncFunction() },
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }

    // which pages get what, as Chrome 158 with its built-in extensions gives them (a page's own window.chrome)
    lh.docInit(() => {
      let host = '';
      let originHost = '';

      try {
        const u = new URL(String(lh.url()));
        if (u.protocol === 'https:') host = u.hostname;
      } catch (e) { }

      // the origin's host: an about:blank or srcdoc frame has its creator's (Chrome gives those frames accounts.google.com's
      // members too, but not www.google.com's chrome.runtime)
      try {
        const o = String(global.origin);
        if (o.startsWith('https://')) originHost = new URL(o).hostname;
      } catch (e) { }

      if (global.__yhWorker) return;

      if (originHost === 'accounts.google.com') {
        chrome.setSyncEncryptionKeys = syncFunction();
        chrome.setClientEncryptionKeys = syncFunction();
        chrome.addTrustedSyncEncryptionRecoveryMethod = syncFunction();
        global.OAuthConsent = { setConsentResult: syncFunction() };
        return;
      }

      delete global.OAuthConsent;
      if (!host) return;

      if (
        host === 'google.com' ||
        /^www\.google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host) ||
        host === 'myaccount.google.com' ||
        host === 'chromewebstore.google.com'
      ) {
        chrome.runtime = makeRuntime();
      }
    });
  }

  // window, document, location and top are [LegacyUnforgeable] in Chrome: getters that can't be redefined or deleted
  // (pages check the descriptors); a worker's global keeps them configurable
  const unforgeableGet = (name, fn) => Object.getOwnPropertyDescriptor({ get [name]() { return fn(); } }, name).get;

  defProp(global, 'location', {
    get: unforgeableGet('location', () => location),
    set: Object.getOwnPropertyDescriptor({
      set location(v) {
        location.href = String(v);
      }
    }, 'location').set,
    configurable: true, enumerable: true
  });

  // a frame's defaults to its <iframe>'s name attribute
  {
    let windowName = null;
    defProp(global, 'name', {
      get: () => windowName !== null ? windowName : (lh.isFrame() && lh.frameName ? lh.frameName() : ''),
      set: v => {
        windowName = String(v);
      },
      configurable: true, enumerable: true
    });
  }

  defProp(global, 'origin', { get: () => documentOrigin(), configurable: true });
  const crossOriginAncestors = [];

  // level: 1 for the parent, 2 for its parent...
  function ancestorWindow(level) {
    const p = lh.frameParent(level);

    if (p) return p;

    // the object a readable parent has for it: window.top is found through that one too
    if (level > 1) {
      const below = lh.frameParent(level - 1);
      if (below || lh.frameParent(1)) return (below || ancestorWindow(level - 1)).parent;
    }

    if (!crossOriginAncestors[level]) {
      const depth = lh.ancestorOrigins().length;
      crossOriginAncestors[level] = lh.crossOriginWindowOf({
        post(data, origin, transfer) { lh.postToFrame(level, data, lh.windowPostArgs(origin, transfer)); },
        closed: () => false,
        // it holds at least the frame below it; which of its frames that is isn't known here
        length: () => 1,
        frame: () => (level === 1 ? global : ancestorWindow(level - 1)),
        parent: () => ancestorWindow(Math.min(level + 1, depth)),
        top: () => ancestorWindow(depth),
        // only the top page can be navigated by a frame of another origin
        navigate(url) {
          if (level === depth) navigateTop(new URL(url, baseUrl()).href);
        },
      });
    }

    return crossOriginAncestors[level];
  }

  lh.ancestorWindow = ancestorWindow;

  const parentWindow = () => (lh.isFrame() ? ancestorWindow(1) : global);

  function navigateTop(url) {
    if (lh.userActivation() && lh.navigateTop(url)) return;
    lh.log(
      lh.LOG.error,
      "Unsafe attempt to initiate navigation for the top frame to '" + url +
        "': the frame attempting it is of another origin and has no user activation, or may not do so."
    );
  }

  defProp(global, 'parent', { get: parentWindow, set() { }, configurable: true, enumerable: true });
  defProp(global, 'top', {
    get: unforgeableGet('top', () => {
      if (lh.detached) return null;

      let w = global;

      for (let i = 0; i < 32; i++) {
        const p = w.parent;
        if (!p || p === w) return w;

        w = p;
      }
      return w;
    }),
    configurable: true, enumerable: true
  });
  defProp(global, 'frameElement', { get: () => lh.frameElement(), set() { }, configurable: true, enumerable: true });

  // not the iframes inside a <template>, which are in the engine's tree until a script asks for its content
  const inertFrame = f => {
    for (let p = lh.parent(f); p; p = lh.parent(p))
      if (lh.nodeType(p) === 1 && lh.tagName(p) === 'template') return true;
    return false;
  };

  defProp(global, 'length', {
    get: () => {
      let n = 0;

      for (const f of document.querySelectorAll('iframe, frame'))
        if (!inertFrame(f)) n++;

      return n;
    },
    set() { }, configurable: true, enumerable: true
  });

  {
    const doc = global.document;

    defProp(global, 'document', {
      get: Object.getOwnPropertyDescriptor({
        get document() {
          return doc;
        }
      }, 'document').get,
      configurable: true, enumerable: true
    });
  }

  defProp(global, 'window', { get: unforgeableGet('window', () => global), configurable: true, enumerable: true });

  // [LegacyUnforgeable] in a window: locked once 29-order has put the window's names in Chrome's order
  if (!global.__yhWorker) lh.heldLocks.push(global, 'location', global, 'top', global, 'document', global, 'window');

  // includes the scrollbars, unlike documentElement.clientWidth
  defGetter(global, 'innerWidth', () => lh.innerSize(0));
  defGetter(global, 'innerHeight', () => lh.innerSize(1));

  // the window's own frame on the screen, as Chrome reports it (a frame without one gets the viewport)
  const windowRect = () => (lh.windowRect && lh.windowRect()) || null;

  defGetter(global, 'outerWidth', () => {
    const w = windowRect();

    return w ? Math.round(w[2]) : Math.floor(lh.viewport(false)[7]);
  });

  defGetter(global, 'outerHeight', () => {
    const w = windowRect();

    return w ? Math.round(w[3]) : Math.floor(lh.viewport(false)[8]) + 80;
  });

  defGetter(global, 'scrollX', () => lh.viewport()[2]);
  defGetter(global, 'scrollY', () => lh.viewport()[3]);
  defGetter(global, 'pageXOffset', () => lh.viewport()[2]);
  defGetter(global, 'pageYOffset', () => lh.viewport()[3]);

  const windowAt = i => {
    const w = windowRect();

    return w ? Math.round(w[i]) : 0;
  };

  defGetter(global, 'screenX', () => windowAt(0));
  defGetter(global, 'screenY', () => windowAt(1));
  defGetter(global, 'screenLeft', () => windowAt(0));
  defGetter(global, 'screenTop', () => windowAt(1));
  defGetter(global, 'devicePixelRatio', () => lh.viewport(false)[4]);

  defGetter(global, 'visualViewport', () => ({
    get width() { return lh.viewport(false)[0]; },
    get height() { return lh.viewport(false)[1]; },
    get offsetLeft() { return 0; },
    get offsetTop() { return 0; },
    get pageLeft() { return lh.viewport()[2]; },
    get pageTop() { return lh.viewport()[3]; },
    scale: 1,
    addEventListener() { },
    removeEventListener() { },
    onresize: null,
    onscroll: null
  }));

  global.scrollTo = function (x, y) {
    if (typeof x === 'object' && x) {
      y = x.top;
      x = x.left;
    }

    const vp = lh.viewport();
    lh.windowScroll(x == null ? vp[2] : +x || 0, y == null ? vp[3] : +y || 0);
  };

  global.scroll = global.scrollTo;

  global.scrollBy = function (x, y) {
    if (typeof x === 'object' && x) {
      y = x.top;
      x = x.left;
    }

    const vp = lh.viewport();
    lh.windowScroll(vp[2] + (+x || 0), vp[3] + (+y || 0));
  };

  // Chrome 158's scroll methods return a promise, settled when the scroll ends (ours are instant); window.scroll is a
  // function of its own there
  {
    const resolved = Promise.resolve.bind(Promise);

    const promised = (k, f) => {
      const w = {
        [k](...args) {
          f.apply(this, args);
          return resolved();
        }
      }[k];

      Object.defineProperty(w, 'length', { value: 0, configurable: true });

      return w;
    };

    const to = global.scrollTo;
    const by = global.scrollBy;

    global.scrollTo = promised('scrollTo', to);
    global.scroll = promised('scroll', to);
    global.scrollBy = promised('scrollBy', by);

    for (const k of ['scroll', 'scrollTo', 'scrollBy', 'scrollIntoView']) {
      const d = Object.getOwnPropertyDescriptor(global.Element.prototype, k);

      if (d && typeof d.value === 'function') {
        Object.defineProperty(global.Element.prototype, k, Object.assign({}, d, { value: promised(k, d.value) }));
      }
    }
  }

  global.alert = v => lh.alert(v === undefined ? '' : String(v));
  global.confirm = v => !!lh.confirm(v === undefined ? '' : String(v));
  global.prompt = (v, def) => lh.prompt(v === undefined ? '' : String(v), def === undefined || def === null ? '' : String(def));

  global.print = () => {
    if (lh.print) lh.print();
  };

  // Windows a script opened are tabs, threads of their own: open() returns a proxy as a cross-origin window reads
  // (postMessage, closed, close, location), the same one for a token, and the window's opener is such a proxy back. The
  // engine keeps the link (lh.windowOp, lh.openerOp) across the window's navigations. Google's sign-in (GSI) opens its
  // account chooser from its button's iframe, takes a null from open() as a blocked pop-up, and gets the answer through
  // window.opener.postMessage.
  const openedWindows = new Map();

  function postTarget(t) {
    if (t === '*') return '*';
    if (t === '/') return documentOrigin();

    try {
      return new URL(t).origin;
    } catch (e) {
      throw new DOMException(
        "Failed to execute 'postMessage' on 'Window': Invalid target origin '" + t + "' in a call to 'postMessage'.",
        'SyntaxError'
      );
    }
  }

  function openedWindow(token) {
    let w = openedWindows.get(token);
    if (w) return w;

    w = lh.crossOriginWindowOf({
      post(data, origin, transfer) {
        const target = postTarget(lh.windowPostArgs(origin, transfer).target);
        lh.windowOp('post', token, cloneEncode(data), target);
      },
      closed: () => lh.windowOp('closed', token),
      close() { lh.windowOp('close', token); },
      length: () => 0,
      frame: () => undefined,
      top: () => w,
      parent: () => w,
      navigate(url) { lh.windowOp('navigate', token, new URL(url, baseUrl()).href); },
    });

    openedWindows.set(token, w);

    return w;
  }

  // openerLink is the source of the opener's messages; window.opener = null only hides it (Chrome's disowning)
  let openerLink = null;
  let openerWindow = null;

  function openerProxy() {
    const w = lh.crossOriginWindowOf({
      post(data, origin, transfer) {
        const target = postTarget(lh.windowPostArgs(origin, transfer).target);
        lh.openerOp('post', cloneEncode(data), target);
      },
      closed: () => lh.openerOp('closed'),
      length: () => 0,
      frame: () => undefined,
      top: () => w,
      parent: () => w,
      navigate() { },
    });

    return w;
  }

  lh.docInit(() => {
    openedWindows.clear();
    openerLink = openerWindow = null;

    const o = lh.windowOpener ? lh.windowOpener() : null;

    if (o) {
      openerLink = openerWindow = openerProxy();
      if (o[1]) global.name = o[1];
    }
  });

  lh.windowEvent = function (op, token, data, origin) {
    if (op === 3) {
      global.close();
      return;
    }

    // a javascript: URL gets here only from an opener of this origin (n_window_op)
    if (op === 4) {
      navigateTo(data, false, origin);
      return;
    }

    const source = op === 1 ? openerLink : openedWindow(token);

    let value;
    try {
      value = cloneDecode(data);
    } catch (e) {
      lh.dispatch(global, lh.trust(new global.MessageEvent('messageerror', { origin, source })));
      return;
    }

    lh.dispatch(global, lh.trust(new global.MessageEvent('message', { data: value, origin, source })));
  };

  // "noopener" or "noreferrer" in the features (as a name, or with a true value): the window gets no opener, open() null
  function noOpener(features) {
    for (const part of String(features).split(/[\s,]+/)) {
      const [k, v] = part.split('=');

      const key = k.trim().toLowerCase();
      if (key !== 'noopener' && key !== 'noreferrer') continue;

      const val = v === undefined ? '' : v.trim().toLowerCase();

      if (val === '' || val === 'yes' || (+val !== 0 && !isNaN(+val))) return true;
    }

    return false;
  }

  // new tabs only right after a user click or key press
  global.open = (url, target, features) => {
    target = target === undefined || target === null || target === '' ? '_blank' : String(target);

    const href = url === undefined || url === null || url === '' ? '' : new URL(String(url), baseUrl()).href;

    if (/^_(self|parent|top)$/i.test(target)) {
      const which = target.toLowerCase();
      const w = which === '_self' ? global : which === '_parent' ? parentWindow() : global.top;

      if (!href || !w) return w;

      if (w === global) navigateTo(String(url));
      else if (!lh.crossOriginObjects.has(w)) w.location.href = href;
      else if (which === '_top') navigateTop(href);
      else w.location = href;

      return w;
    }

    if (!href) return null;

    const name = target.toLowerCase() === '_blank' ? '' : target;

    // a frame of that name in this tab
    const frame = name ? lh.frameNamed(name) : null;

    if (frame) {
      const w = lh.iframeWindow(frame);
      if (href && w) {
        if (lh.crossOriginObjects.has(w)) w.location = href;
        else w.location.href = href;
      }

      return w;
    }

    const opener = !(features !== undefined && features !== null && noOpener(features));

    // a window of that name this page opened is navigated, without a new click
    if (name && opener) {
      const t = lh.windowOp('find', 0, name);

      if (t > 0) {
        lh.windowOp('navigate', t, href);
        return openedWindow(t);
      }
    }

    if (!lh.userActivation || !lh.userActivation()) {
      lh.log(lh.LOG.warn, "window.open: the pop-up of '" + href + "' was blocked (no click or key of the user)");
      return null;
    }

    lh.consumeActivation();
    const token = lh.openWindow(href, name, opener);

    return token > 0 ? openedWindow(token) : null;
  };

  global.close = () => {
    if (!lh.closeWindow || !lh.closeWindow()) lh.log(lh.LOG.warn, 'Scripts may close only the windows that were opened by them.');
  };

  global.focus = () => {
    if (!lh.detached) lh.focusWindow();
  };

  global.blur = () => { };
  global.stop = () => { };
  global.moveTo = () => { };
  global.moveBy = () => { };
  global.resizeTo = () => { };
  global.resizeBy = () => { };

  global.postMessage = function (data, origin, transfer) {
    if (lh.detached) return;

    const a = lh.windowPostArgs(origin, transfer);

    const ports = a.ports;
    const caller = lh.callerWindow();

    // only a window of the same origin gets hold of this function
    const from = documentOrigin();
    const target = postTarget(a.target);

    data = lh.cloneMessage(data, a.transfer, "Failed to execute 'postMessage' on 'Window': ");

    if (target !== '*' && target !== from) return;

    lh.queueTask(() => lh.dispatch(global, lh.trust(new global.MessageEvent('message', {
      data,
      origin: from,
      source: caller || global,
      ports,
    }))));
  };

  global.getSelection = () => {
    const text = lh.selectionText();

    return {
      rangeCount: text ? 1 : 0,
      type: text ? 'Range' : 'None',
      anchorNode: null,
      focusNode: null,
      anchorOffset: 0,
      focusOffset: 0,
      isCollapsed: !text,
      toString() {
        return text;
      },
      removeAllRanges() { },
      addRange() { },
      getRangeAt() {
        return new global.Range();
      },
      collapse() { },
      selectAllChildren() { },
      empty() { },
      containsNode() {
        return false;
      },
      setBaseAndExtent() { },
      addEventListener() { }
    };
  };

  global.reportError = e => reportError(e);
  global.captureEvents = () => { };
  global.releaseEvents = () => { };
  global.find = () => false;
  global.createImageBitmap = () => Promise.reject(new DOMException('not supported', 'NotSupportedError'));
  global.showOpenFilePicker = () => Promise.reject(new DOMException('aborted', 'AbortError'));

  // The performance timeline: marks and measures of the page's scripts, the resources the page loaded (the host tells
  // of them when asked, see takeResources), the navigation, paint and visibility entries. An entry goes into the buffer
  // and to the observers of its type, which get what gathered in one task. Entries are Chrome's interfaces: no own
  // fields (their values sit in perfData), accessors on the prototypes, toJSON in Chrome's key order, illegal
  // constructors; performance is a Performance with timing, navigation and eventCounts objects of their classes.
  const perfData = new WeakMap();
  const perfToken = {};
  const illegalPerf = name => new TypeError("Failed to construct '" + name + "': Illegal constructor");

  const perfField = (o, k) => {
    const s = perfData.get(o);

    if (s === undefined) throw new TypeError('Illegal invocation');
    return s[k];
  };

  function perfAccessors(C, names) {
    for (const n of names) {
      const d = Object.getOwnPropertyDescriptor({ get [n]() { return perfField(this, n); } }, n);

      Object.defineProperty(C.prototype, n, { get: d.get, enumerable: true, configurable: true });
    }
  }

  function perfToJSON(C, keys) {
    Object.defineProperty(C.prototype, 'toJSON', {
      value: {
        toJSON() {
          if (!perfData.has(this)) throw new TypeError('Illegal invocation');

          const o = {};

          for (const k of keys) {
            const v = this[k];
            o[k] = v && typeof v === 'object' && typeof v.toJSON === 'function' ? v.toJSON() : v;
          }

          return o;
        }
      }.toJSON,
      writable: true,
      enumerable: true,
      configurable: true
    });
  }

  const entryKeys = ['name', 'entryType', 'startTime', 'duration', 'navigationId'];
  const resourceKeys = ['initiatorType', 'deliveryType', 'nextHopProtocol', 'renderBlockingStatus', 'contentType', 'contentEncoding', 'workerStart',
    'workerRouterEvaluationStart', 'workerCacheLookupStart', 'workerMatchedRouterSource', 'workerFinalRouterSource', 'workerMatchedSourceType',
    'workerFinalSourceType', 'redirectStart', 'redirectEnd', 'fetchStart', 'domainLookupStart', 'domainLookupEnd', 'connectStart', 'secureConnectionStart',
    'connectEnd', 'requestStart', 'responseStart', 'firstInterimResponseStart', 'finalResponseHeadersStart', 'responseEnd', 'transferSize',
    'encodedBodySize', 'decodedBodySize', 'responseStatus', 'serverTiming'];

  const navKeys = ['unloadEventStart', 'unloadEventEnd', 'domInteractive', 'domContentLoadedEventStart', 'domContentLoadedEventEnd', 'domComplete',
    'loadEventStart', 'loadEventEnd', 'type', 'redirectCount', 'activationStart', 'criticalCHRestart', 'notRestoredReasons', 'confidence'];

  class PerformanceEntry {
    constructor() {
      throw illegalPerf('PerformanceEntry');
    }
  }

  perfAccessors(PerformanceEntry, entryKeys);
  perfToJSON(PerformanceEntry, entryKeys);

  class PerformanceResourceTiming extends PerformanceEntry {
    constructor() {
      throw illegalPerf('PerformanceResourceTiming');
    }
  }

  perfAccessors(PerformanceResourceTiming, resourceKeys);
  perfToJSON(PerformanceResourceTiming, entryKeys.concat(resourceKeys));

  class PerformanceNavigationTiming extends PerformanceResourceTiming {
    constructor() {
      throw illegalPerf('PerformanceNavigationTiming');
    }
  }

  perfAccessors(PerformanceNavigationTiming, navKeys.filter(k => k !== 'confidence'));
  perfToJSON(PerformanceNavigationTiming, entryKeys.concat(resourceKeys, navKeys));

  class PerformanceTimingConfidence {
    constructor() {
      throw illegalPerf('PerformanceTimingConfidence');
    }
  }

  perfAccessors(PerformanceTimingConfidence, ['randomizedTriggerRate', 'value']);
  perfToJSON(PerformanceTimingConfidence, ['randomizedTriggerRate', 'value']);
  Object.defineProperty(PerformanceTimingConfidence.prototype, Symbol.toStringTag, {
    value: 'PerformanceTimingConfidence',
    configurable: true,
  });

  // a new one on each read, as Chrome's; the value is reported with noise (randomizedTriggerRate), so either
  // drawn per document, not once into the snapshot
  let confidenceRate = 0.4994798;
  let confidenceValue = 'high';

  // Chrome's rate is fixed (2 / (1 + e^1.1), epsilon 1.1); a usual load is 'high', flipped to a random answer at that rate
  lh.docInit(() => {
    confidenceRate = 0.4994798;
    confidenceValue = lh.random() < confidenceRate ? (lh.random() < 0.5 ? 'high' : 'low') : 'high';
  });

  Object.defineProperty(PerformanceNavigationTiming.prototype, 'confidence', {
    get: Object.getOwnPropertyDescriptor({
      get confidence() {
        perfField(this, 'name');

        const c = Object.create(PerformanceTimingConfidence.prototype);
        perfData.set(c, { randomizedTriggerRate: confidenceRate, value: confidenceValue });

        return c;
      }
    }, 'confidence').get,
    enumerable: true,
    configurable: true
  });

  class PerformanceMark extends PerformanceEntry {
    constructor(name) {
      if (arguments.length < 1) {
        throw lh.bindingError(TypeError, "Failed to construct 'PerformanceMark': ", "1 argument required, but only 0 present.");
      }

      // a class constructor can't skip its super call; this one builds the object itself
      return makeMark(String(name), arguments[1], new.target);
    }
  }

  perfAccessors(PerformanceMark, ['detail']);

  class PerformanceMeasure extends PerformanceEntry {
    constructor() {
      throw illegalPerf('PerformanceMeasure');
    }
  }

  perfAccessors(PerformanceMeasure, ['detail']);

  class PerformancePaintTiming extends PerformanceEntry {
    constructor() {
      throw illegalPerf('PerformancePaintTiming');
    }
  }

  perfAccessors(PerformancePaintTiming, ['paintTime', 'presentationTime']);
  perfToJSON(PerformancePaintTiming, entryKeys.concat(['paintTime', 'presentationTime']));

  class VisibilityStateEntry extends PerformanceEntry {
    constructor() {
      throw illegalPerf('VisibilityStateEntry');
    }
  }

  class PerformanceServerTiming {
    constructor() {
      throw illegalPerf('PerformanceServerTiming');
    }
  }

  perfAccessors(PerformanceServerTiming, ['name', 'duration', 'description']);
  perfToJSON(PerformanceServerTiming, ['name', 'duration', 'description']);

  // the kinds a page may observe; the engine makes no entries of the others
  const perfTypes = ['element', 'event', 'first-input', 'interaction-contentful-paint', 'largest-contentful-paint', 'layout-shift', 'long-animation-frame',
    'longtask', 'mark', 'measure', 'navigation', 'paint', 'resource', 'soft-navigation', 'visibility-state'];

  const perfMore = {};

  for (const [name, base, members] of [
    ['LargestContentfulPaint', PerformanceEntry, ['renderTime', 'loadTime', 'size', 'id', 'url', 'element']],
    ['LayoutShift', PerformanceEntry, ['value', 'hadRecentInput', 'lastInputTime', 'sources']],
    ['PerformanceEventTiming', PerformanceEntry, ['processingStart', 'processingEnd', 'cancelable', 'target', 'interactionId']],
    ['PerformanceLongTaskTiming', PerformanceEntry, ['attribution']],
    ['PerformanceLongAnimationFrameTiming', PerformanceEntry, [
      'renderStart', 'styleAndLayoutStart', 'firstUIEventTimestamp', 'blockingDuration', 'scripts'
    ]],
    ['PerformanceScriptTiming', PerformanceEntry, [
      'invoker', 'invokerType', 'windowAttribution', 'executionStart', 'forcedStyleAndLayoutDuration', 'pauseDuration', 'sourceURL',
      'sourceFunctionName', 'sourceCharPosition', 'window'
    ]],
    ['TaskAttributionTiming', PerformanceEntry, ['containerType', 'containerSrc', 'containerId', 'containerName']],
    ['PerformanceElementTiming', PerformanceEntry, [
      'renderTime', 'loadTime', 'intersectionRect', 'identifier', 'naturalWidth', 'naturalHeight', 'id', 'element', 'url'
    ]],
    ['LayoutShiftAttribution', null, ['node', 'previousRect', 'currentRect']]
  ]) {
    const C = {
      [name]: class extends (base || Object) {
        constructor() {
          throw illegalPerf(name);
        }
      }
    }[name];

    if (!base) Object.setPrototypeOf(C.prototype, Object.prototype);
    perfAccessors(C, members);
    perfToJSON(C, base ? entryKeys.concat(members) : members);
    perfMore[name] = C;
  }

  const perfEntries = [];
  const perfObservers = new Set();
  let navigationId = 1000;
  lh.docInit(() => { navigationId = 1000 + Math.floor(lh.random() * 9000); });

  function perfEntry(C, fields) {
    const e = Object.create(C.prototype);

    perfData.set(e, Object.assign({ navigationId }, fields));

    return e;
  }

  function perfClear(type, name) {
    for (let i = perfEntries.length - 1; i >= 0; i--)
      if (perfEntries[i].entryType === type && (name === undefined || perfEntries[i].name === String(name))) perfEntries.splice(i, 1);
  }

  function perfAdd(e) {
    perfEntries.push(e);
    for (const o of perfObservers)
      if (observerState.get(o).types.has(e.entryType)) observerQueue(o, e);
  }

  // what a request of a script was made by, until the host tells of it
  const perfInitiators = new Map();

  lh.perfRequest = (url, by) => {
    if (perfInitiators.size < 500) perfInitiators.set(String(url).split('#')[0], by);
  };

  const noServerTiming = Object.freeze([]);

  // a response a page may read (CORS) shows its status; one that allows timing (Timing-Allow-Origin) its details too
  const corsKinds = new Set(['fetch', 'xmlhttprequest', 'css', 'beacon']);

  function resourceFields(url, by, start, end, extra) {
    return Object.assign({
      name: url,
      entryType: 'resource',
      startTime: start,
      duration: end - start,
      initiatorType: by,
      deliveryType: '',
      nextHopProtocol: '',
      renderBlockingStatus: 'non-blocking',
      contentType: '',
      contentEncoding: '',
      workerStart: 0,
      workerRouterEvaluationStart: 0,
      workerCacheLookupStart: 0,
      workerMatchedRouterSource: '',
      workerFinalRouterSource: '',
      workerMatchedSourceType: '',
      workerFinalSourceType: '',
      redirectStart: 0,
      redirectEnd: 0,
      fetchStart: start,
      domainLookupStart: 0,
      domainLookupEnd: 0,
      connectStart: 0,
      secureConnectionStart: 0,
      connectEnd: 0,
      requestStart: 0,
      responseStart: 0,
      firstInterimResponseStart: 0,
      finalResponseHeadersStart: 0,
      responseEnd: end,
      transferSize: 0,
      encodedBodySize: 0,
      decodedBodySize: 0,
      responseStatus: 0,
      serverTiming: noServerTiming
    }, extra);
  }

  // The host gives each resource once it has ended, with times measured back from now.
  function takeResources() {
    if (!lh.resourceTimings) return;

    const now = lh.now();

    for (const r of lh.resourceTimings()) {
      const [url, kind, ago, duration, dns, connect, tls, wait, receive, received, status, cached, allowed, encoding, decoded] = r;
      if (kind === 'navigation') {
        navFromHost(now - ago, duration, dns, connect, tls, wait, receive, received, decoded, encoding, url);
        continue;
      }

      // a request that took any time takes at least one step of the clamped clock
      const start = lh.domTime(Math.max(0, now - ago));
      let end = Math.max(start, lh.domTime(now - ago + duration));
      if (duration > 0 && end <= start) end = lh.domTime(Math.max(0, now - ago) + 0.1);

      const key = url.split('#')[0];
      const by = kind === 'script' ? 'script'
        : kind === 'stylesheet' ? 'link'
          : kind === 'image' ? 'img'
            : kind === 'font' || kind === 'css-image' ? 'css'
              : perfInitiators.get(key) || 'other';

      perfInitiators.delete(key);

      // a script of another origin is read with CORS when its element asks (crossorigin)
      let cors = (corsKinds.has(by) && kind !== 'css-image') || allowed;
      if (!cors && by === 'script' && global.document) {
        for (const s of global.document.scripts)
          if (s.src === url && s.hasAttribute('crossorigin')) {
            cors = true;
            break;
          }
      }

      // the parts of the request, each after the one before; a page of another origin sees them only when allowed
      const at = v => (allowed ? Math.min(end, v) : 0);
      const dnsEnd = start + Math.max(0, dns);
      const connectEnd = dnsEnd + Math.max(0, connect) + Math.max(0, tls);
      const responseStart = connectEnd + Math.max(0, wait);

      perfAdd(perfEntry(PerformanceResourceTiming, resourceFields(url, by, start, end, {
        nextHopProtocol: allowed ? (/^https:/i.test(url) ? 'h2' : 'http/1.1') : '',
        domainLookupStart: at(start),
        domainLookupEnd: at(dnsEnd),
        connectStart: at(dnsEnd),
        connectEnd: at(connectEnd),
        secureConnectionStart: tls > 0 ? at(connectEnd - tls) : 0,
        requestStart: at(connectEnd),
        responseStart: at(responseStart),
        finalResponseHeadersStart: at(responseStart),
        transferSize: allowed && !cached ? received + 300 : 0,
        encodedBodySize: allowed ? received : 0,
        decodedBodySize: allowed ? decoded || received : 0,
        contentEncoding: allowed ? encoding || '' : '',
        responseStatus: cors ? status : 0,
        deliveryType: cached ? 'cache' : ''
      })));
    }

    while (perfEntries.length > 2000) {
      const i = perfEntries.findIndex(x => x.entryType === 'resource');

      if (i < 0) break;

      perfEntries.splice(i, 1);
    }
  }

  // a frame's document, once loaded: an iframe resource entry, its details only for the same origin
  const frameSeen = new WeakMap();

  lh.perfFrameSeen = el => {
    if (!frameSeen.has(el)) frameSeen.set(el, lh.now());
  };

  lh.perfFrameLoaded = el => {
    // a frame without a document of its own to fetch (no src, about:, javascript:) has no entry
    const src = (lh.getAttr(el, 'src') || '').trim();
    if (!src || /^(about|javascript|data|blob):/i.test(src)) return;

    let url = '';
    try {
      url = new URL(src, document.baseURI).href;
    } catch (e) {
      return;
    }

    if (!/^https?:/i.test(url)) return;

    const end = lh.domTime(lh.now());
    const start = Math.min(end, lh.domTime(frameSeen.has(el) ? frameSeen.get(el) : lh.now()));

    let same = false;
    try {
      same = new URL(url).origin === location.origin;
    } catch (e) { }

    perfAdd(perfEntry(PerformanceResourceTiming, resourceFields(url, 'iframe', start, end, same ? {
      nextHopProtocol: /^https:/i.test(url) ? 'h2' : 'http/1.1',
      domainLookupStart: start,
      domainLookupEnd: start,
      connectStart: start,
      connectEnd: start,
      requestStart: start,
      responseStart: end,
      finalResponseHeadersStart: end,
      transferSize: 300,
      encodedBodySize: 0,
      decodedBodySize: 0,
      responseStatus: 200
    } : {})));
  };

  // Observers of resources are told soon after something finished loading: a load or error event anywhere in the
  // document, the end of a request of a script, a phase of the navigation.
  let perfCheck = 0;
  let perfListening = false;

  lh.perfLoaded = () => {
    if (perfCheck || ![...perfObservers].some(o => observerState.get(o).types.has('resource'))) return;

    perfCheck = setTimeout(() => {
      perfCheck = 0;
      takeResources();
    }, 50);
  };

  const entryLists = new WeakMap();

  const listOf = l => {
    const e = entryLists.get(l);

    if (!e) throw new TypeError('Illegal invocation');

    return e;
  };

  const entryListToken = {};

  class PerformanceObserverEntryList {
    constructor(...args) {
      if (args[0] !== entryListToken) throw illegalPerf('PerformanceObserverEntryList');
      entryLists.set(this, args[1]);
    }

    getEntries() {
      return listOf(this).slice();
    }

    getEntriesByType(type) {
      type = String(type);
      return listOf(this).filter(e => e.entryType === type);
    }

    getEntriesByName(name, type) {
      name = String(name);
      return listOf(this).filter(e => e.name === name && (type === undefined || e.entryType === String(type)));
    }
  }

  // an observer's state: callback, types, records, pending, single (observe({type}) or not yet known)
  const observerState = new WeakMap();

  const obsOf = o => {
    const st = observerState.get(o);

    if (!st) throw new TypeError('Illegal invocation');

    return st;
  };

  function observerQueue(o, e) {
    const st = observerState.get(o);

    st.records.push(e);
    if (st.pending) return;

    st.pending = true;

    lh.queueTask(() => {
      st.pending = false;

      const records = st.records;
      st.records = [];

      if (!records.length || !perfObservers.has(o)) return;

      try {
        st.callback.call(o, new PerformanceObserverEntryList(entryListToken, records), o, {});
      } catch (err) {
        reportError(err);
      }
    });
  }

  class PerformanceObserver {
    constructor(callback) {
      if (arguments.length < 1) {
        throw lh.bindingError(TypeError, "Failed to construct 'PerformanceObserver': ", "1 argument required, but only 0 present.");
      }
      if (typeof callback !== 'function') {
        throw lh.bindingError(TypeError, "Failed to construct 'PerformanceObserver': ", "parameter 1 is not of type 'Function'.");
      }

      observerState.set(this, { callback, types: new Set(), records: [], pending: false, single: null });
    }

    static get supportedEntryTypes() { return Object.freeze(perfTypes.slice()); }

    observe(options) {
      const st = obsOf(this);

      options = options || {};

      const many = options.entryTypes !== undefined;
      const one = options.type !== undefined;

      if (many === one) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'observe' on 'PerformanceObserver': ",
          "An observe() call must include either entryTypes or type arguments, and not both."
        );
      }

      if (st.single !== null && st.single !== one) {
        throw new DOMException(
          "Failed to execute 'observe' on 'PerformanceObserver': This PerformanceObserver has performed observe({" +
            (one ? 'entryTypes' : 'type') + '...}), so this call cannot be made.',
          'InvalidModificationError'
        );
      }

      st.single = one;

      const types = (many ? [...options.entryTypes] : [options.type]).map(String).filter(t => perfTypes.includes(t));
      if (many) st.types = new Set(types);
      else for (const t of types)
        st.types.add(t);

      if (!types.length) return;
      perfObservers.add(this);

      if (st.types.has('resource') && !perfListening) {
        perfListening = true;
        if (global.document) for (const type of ['load', 'error'])
          lh.listen(global.document, type, lh.perfLoaded, true);
      }

      // what is in the buffer already, when asked for
      if (one && options.buffered && types.length) {
        takeResources();
        for (const e of perfList())
          if (e.entryType === types[0] && !st.records.includes(e)) observerQueue(this, e);
      }

      lh.perfLoaded();
    }

    disconnect() {
      const st = obsOf(this);

      perfObservers.delete(this);
      st.types = new Set();
      st.records = [];
      st.single = null;
    }

    takeRecords() {
      const st = obsOf(this);

      const r = st.records;
      st.records = [];

      return r;
    }
  }

  // each time is 0 until it happens; the time origin (absolute, 100 us steps) is fixed per document
  let timeOriginAbs = Math.floor(Date.now() * 10) / 10;
  const navTimes = {
    fetchStart: 0,
    domainLookupStart: 0,
    domainLookupEnd: 0,
    connectStart: 0,
    connectEnd: 0,
    secureConnectionStart: 0,
    requestStart: 0,
    responseStart: 0,
    responseEnd: 0,
    domInteractive: 0,
    domContentLoadedEventStart: 0,
    domContentLoadedEventEnd: 0,
    domComplete: 0,
    loadEventStart: 0,
    loadEventEnd: 0
  };

  // the document was made then (performance.timing.domLoading); the connection was one already open (no new TLS)
  let domLoadingAt = 0;
  let navReused = true;

  // The response's end and sizes show once the document is parsed: Chrome's parser runs as the body streams in, so its
  // scripts see responseEnd 0 and no body sizes yet (ours have the whole body before the first script runs)
  let bodyShown = false;

  const navSizes = { transferSize: 300, encodedBodySize: 0, decodedBodySize: 0 };
  const noBody = { transferSize: 300, encodedBodySize: 0, decodedBodySize: 0 };

  const navFields = resourceFields('', 'navigation', 0, 0, {
    entryType: 'navigation',
    nextHopProtocol: 'h2',
    contentType: 'text/html',
    transferSize: 300,
    responseStatus: 200,
    unloadEventStart: 0,
    unloadEventEnd: 0,
    type: 'navigate',
    redirectCount: 0,
    activationStart: 0,
    criticalCHRestart: 0,
    notRestoredReasons: null
  });
  const navEntry = perfEntry(PerformanceNavigationTiming, navFields);

  const navSync = () => {
    const s = perfData.get(navEntry);
    for (const k of Object.keys(navTimes))
      s[k] = navTimes[k] ? lh.domTime(navTimes[k]) : 0;

    s.finalResponseHeadersStart = s.responseStart;
    s.duration = s.loadEventEnd;

    if (!bodyShown) s.responseEnd = 0;
    Object.assign(s, bodyShown ? navSizes : noBody);
  };

  lh.docInit(() => {
    timeOriginAbs = Math.floor((Date.now() - lh.now()) * 10) / 10;
    domLoadingAt = Math.max(0, lh.now());
    navReused = true;
    bodyShown = false;
    Object.assign(navSizes, noBody);

    // until the host tells the request's times (navFromHost, once it has ended)
    navTimes.responseStart = navTimes.responseEnd = domLoadingAt * 0.85;

    // the request's parts before the response, within its time (the host doesn't tell them apart)
    const before = navTimes.responseStart;
    navTimes.fetchStart = before * 0.02;
    navTimes.domainLookupStart = navTimes.domainLookupEnd = navTimes.connectStart = before * 0.05;
    navTimes.connectEnd = navTimes.requestStart = before * 0.1;
    navTimes.secureConnectionStart = /^https:/i.test(String(lh.url())) ? before * 0.07 : 0;

    const s = perfData.get(navEntry);
    lh.ro(s, 'name').name = String(lh.url());
    s.nextHopProtocol = /^https:/i.test(s.name) ? 'h2' : 'http/1.1';

    navSync();

    // the page starts visible (or hidden in a background tab)
    perfAdd(perfEntry(VisibilityStateEntry, {
      name: global.document && global.document.visibilityState === 'hidden' ? 'hidden' : 'visible',
      entryType: 'visibility-state',
      startTime: 0,
      duration: 0,
    }));
  });

  // The document's request as the network measured it: start (on our clock, before the document was made, maybe before
  // the clock began), its duration and parts. Its end times are real; the parts before are placed back from the first
  // byte, none before the navigation's start.
  function navFromHost(start, duration, dns, connect, tls, wait, receive, received, decoded, encoding, url) {
    const end = Math.min(start + duration, Math.max(lh.now(), 0));
    const first = Math.min(domLoadingAt, Math.max(0.1, end - Math.max(0, receive)));
    const floor = Math.min(first, 0.5 + lh.random());
    const back = (t, d) => Math.max(floor, t - Math.max(0, d));

    const requestAt = back(first, wait);
    const tlsAt = back(requestAt, tls);
    const connectAt = back(tlsAt, connect);
    const dnsAt = back(connectAt, dns);

    // Chrome's fetchStart is where the request goes out (its cache lookup ends at once): the time the navigation took
    // before that is before fetchStart, not between it and domainLookupStart
    const fetchAt = Math.max(floor, dnsAt);

    navReused = !(connect > 0 || tls > 0);

    Object.assign(navTimes, {
      fetchStart: fetchAt,
      domainLookupStart: dnsAt,
      domainLookupEnd: connectAt,
      connectStart: connectAt,
      connectEnd: requestAt,
      secureConnectionStart: /^https:/i.test(url) ? (tls > 0 ? tlsAt : connectAt) : 0,
      requestStart: requestAt,
      responseStart: first,
      responseEnd: Math.max(first, Math.min(end, navTimes.domInteractive || end))
    });

    const s = perfData.get(navEntry);

    if (received > 0) {
      navSizes.encodedBodySize = received;
      navSizes.transferSize = received + 300;
    }

    if (decoded > 0) navSizes.decodedBodySize = decoded;
    s.contentEncoding = encoding || '';

    navSync();
  }

  lh.navPhase = (phase) => {
    const t = Math.max(navTimes.responseEnd, lh.now());

    // the page's text is all there once it is parsed
    // (sizes until the host tells the request's own)
    if (phase === 'interactive' && lh.documentBytes) {
      const n = lh.documentBytes();
      if (n > 0 && !navSizes.decodedBodySize) {
        navSizes.encodedBodySize = navSizes.decodedBodySize = n;
        navSizes.transferSize = n + 300;
      }
    }

    if (phase === 'interactive') bodyShown = true;
    if (phase === 'interactive') {
      navTimes.domInteractive = t;

      // the body had all come by the time it was parsed
      if (navTimes.responseEnd <= navTimes.responseStart) {
        navTimes.responseEnd = navTimes.responseStart + (t - navTimes.responseStart) * 0.15;
      }
    } else if (phase === 'dclStart') navTimes.domContentLoadedEventStart = t;
    else if (phase === 'dclEnd') navTimes.domContentLoadedEventEnd = t;
    else if (phase === 'complete') navTimes.domComplete = t;
    else if (phase === 'loadStart') navTimes.loadEventStart = t;
    else if (phase === 'loadEnd') navTimes.loadEventEnd = t;

    lh.perfLoaded();

    // a host frame came before the body, or none was told of: the page was shown by now
    if ((phase === 'interactive' && paintAt >= 0) || phase === 'loadEnd') lh.perfPaint();

    takeResources();
    navSync();
  };

  // the first frame the host presented: first-paint, and first-contentful-paint when the page has text or an image
  let painted = false;
  let paintAt = -1;

  lh.perfPaint = () => {
    if (painted) return;

    // a frame before the body (the head still loading) paints nothing; the entries wait for one that has it
    if (paintAt < 0) paintAt = lh.now();

    if (!global.document || !global.document.body) return;

    painted = true;
    const t = lh.domTime(Math.max(paintAt, navTimes.responseStart));

    const paint = name => perfAdd(perfEntry(PerformancePaintTiming, {
      name,
      entryType: 'paint',
      startTime: t,
      duration: 0,
      paintTime: Math.max(0, t - 2.5),
      presentationTime: t,
    }));

    paint('first-paint');

    const b = global.document.body;
    if ((b.textContent || '').trim() || b.querySelector('img,svg,canvas,video,input,textarea')) paint('first-contentful-paint');
  };

  lh.perfVisibility = (shown) => perfAdd(perfEntry(VisibilityStateEntry, {
    name: shown ? 'visible' : 'hidden',
    entryType: 'visibility-state',
    startTime: lh.domTime(lh.now()),
    duration: 0,
  }));

  const perfStart = (name, what) => {
    if (name === undefined) return 0;
    if (typeof name === 'number') {
      if (name < 0) {
        throw new TypeError("Failed to execute '" + what + "' on 'Performance': '" + name + "' cannot be a negative timestamp.");
      }
      return name;
    }

    name = String(name);

    if (name === 'navigationStart') return 0;
    if (name in navTimes) return navTimes[name] ? lh.domTime(navTimes[name]) : 0;

    for (let i = perfEntries.length - 1; i >= 0; i--)
      if (perfEntries[i].entryType === 'mark' && perfEntries[i].name === name) return perfEntries[i].startTime;

    throw new DOMException("Failed to execute '" + what + "' on 'Performance': The mark '" + name + "' does not exist.", 'SyntaxError');
  };

  const perfList = () => {
    takeResources();
    return [navEntry, ...perfEntries].sort((a, b) => a.startTime - b.startTime);
  };

  function makeMark(name, options, ctor) {
    const e = Object.create((ctor || PerformanceMark).prototype);

    perfData.set(e, {
      navigationId,
      name,
      entryType: 'mark',
      startTime: options && options.startTime !== undefined ? perfStart(+options.startTime, 'mark') : lh.domTime(lh.now()),
      duration: 0,
      detail: options && options.detail !== undefined ? global.structuredClone(options.detail) : null
    });

    return e;
  }

  // performance.memory: a new MemoryInfo each time, its numbers on its prototype, no global name (Chrome's)
  class MemoryInfo {
    get totalJSHeapSize() { return lh.memoryInfo()[1]; }
    get usedJSHeapSize() { return lh.memoryInfo()[0]; }
    get jsHeapSizeLimit() { return lh.memoryInfo()[2]; }
  }

  Object.defineProperty(MemoryInfo.prototype, Symbol.toStringTag, { value: 'MemoryInfo', configurable: true });

  // no interface object: the prototype has no constructor (performance.memory.constructor is Object), and its getters
  // are enumerable (for-in lists them), as Chrome's
  delete MemoryInfo.prototype.constructor;

  for (const k of ['totalJSHeapSize', 'usedJSHeapSize', 'jsHeapSizeLimit'])
    Object.defineProperty(MemoryInfo.prototype, k, { enumerable: true });

  // performance.timing: Navigation Timing 1, absolute times; toJSON in Chrome's key order
  const timingKeys = ['connectStart', 'secureConnectionStart', 'unloadEventEnd', 'domainLookupStart', 'domainLookupEnd', 'responseStart', 'connectEnd',
    'responseEnd', 'requestStart', 'domLoading', 'redirectStart', 'loadEventEnd', 'domComplete', 'navigationStart', 'loadEventStart',
    'domContentLoadedEventEnd', 'unloadEventStart', 'redirectEnd', 'domInteractive', 'fetchStart', 'domContentLoadedEventStart'];

  function legacyTime(k) {
    takeResources();
    const s = perfData.get(navEntry);

    const at = v => Math.floor(timeOriginAbs + v);
    const abs = v => (v ? at(v) : 0);

    switch (k) {
      case 'navigationStart': return Math.floor(timeOriginAbs);
      case 'fetchStart':
      case 'domainLookupStart':
      case 'domainLookupEnd':
      case 'connectStart':
      case 'connectEnd':
      case 'requestStart': return at(s[k]);
      case 'unloadEventStart':
      case 'unloadEventEnd':
      case 'redirectStart':
      case 'redirectEnd': return 0;
      case 'secureConnectionStart': return navReused ? 0 : abs(s[k]);
      case 'domLoading': return at(lh.domTime(domLoadingAt));
      default: return abs(s[k]);
    }
  }

  class PerformanceTiming {
    constructor() {
      throw illegalPerf('PerformanceTiming');
    }
  }

  for (const k of timingKeys.slice().sort()) {
    const d = Object.getOwnPropertyDescriptor({
      get [k]() {
        perfField(this, 'timing');
        return legacyTime(k);
      }
    }, k);
    Object.defineProperty(PerformanceTiming.prototype, k, { get: d.get, enumerable: true, configurable: true });
  }

  perfToJSON(PerformanceTiming, timingKeys);

  class PerformanceNavigation {
    constructor() {
      throw illegalPerf('PerformanceNavigation');
    }
  }

  perfAccessors(PerformanceNavigation, ['type', 'redirectCount']);
  perfToJSON(PerformanceNavigation, ['type', 'redirectCount']);
  for (const [k, v] of [['TYPE_NAVIGATE', 0], ['TYPE_RELOAD', 1], ['TYPE_BACK_FORWARD', 2], ['TYPE_RESERVED', 255]]) {
    Object.defineProperty(PerformanceNavigation, k, { value: v, enumerable: true });
    Object.defineProperty(PerformanceNavigation.prototype, k, { value: v, enumerable: true });
  }

  // Event Timing's counts: the events a user's input makes, how many were dispatched
  const countedEvents = ['auxclick', 'beforeinput', 'click', 'compositionend', 'compositionstart', 'compositionupdate', 'contextmenu', 'dblclick', 'dragend',
    'dragenter', 'dragleave', 'dragover', 'dragstart', 'drop', 'gotpointercapture', 'input', 'keydown', 'keypress', 'keyup', 'lostpointercapture', 'mousedown',
    'mouseenter', 'mouseleave', 'mouseout', 'mouseover', 'mouseup', 'pointercancel', 'pointerdown', 'pointerenter', 'pointerleave', 'pointerout', 'pointerover',
    'pointerup', 'touchcancel', 'touchend', 'touchstart'];

  const eventCountMap = new Map(countedEvents.map(t => [t, 0]));
  let interactions = 0;

  lh.countEvent = (type) => {
    const n = eventCountMap.get(type);

    if (n === undefined) return;

    eventCountMap.set(type, n + 1);
    if (type === 'pointerup' || type === 'keyup') interactions++;
  };

  class EventCounts {
    constructor() {
      throw illegalPerf('EventCounts');
    }

    get size() {
      perfField(this, 'counts');
      return eventCountMap.size;
    }

    entries() {
      perfField(this, 'counts');
      return eventCountMap.entries();
    }

    forEach(fn, thisArg) {
      perfField(this, 'counts');
      eventCountMap.forEach((v, k) => fn.call(thisArg, v, k, this));
    }

    get(k) {
      perfField(this, 'counts');
      return eventCountMap.get(String(k));
    }

    has(k) {
      perfField(this, 'counts');
      return eventCountMap.has(String(k));
    }

    keys() {
      perfField(this, 'counts');
      return eventCountMap.keys();
    }

    values() {
      perfField(this, 'counts');
      return eventCountMap.values();
    }
  }

  Object.defineProperty(EventCounts.prototype, Symbol.iterator, {
    value: EventCounts.prototype.entries,
    writable: true,
    configurable: true,
  });

  const timingObj = Object.create(PerformanceTiming.prototype);
  perfData.set(timingObj, { timing: true });
  const navigationObj = Object.create(PerformanceNavigation.prototype);
  perfData.set(navigationObj, { type: 0, redirectCount: 0 });
  const eventCountsObj = Object.create(EventCounts.prototype);
  perfData.set(eventCountsObj, { counts: true });

  let onBufferFull = null;

  global.performance = {
    // 100 us steps, as Chrome's timers are outside cross-origin isolation (a finer clock marks a browser that isn't)
    get timeOrigin() { return timeOriginAbs; },
    now() { return lh.domTime(lh.now()); },
    mark(name, options) {
      if (arguments.length < 1) {
        throw lh.bindingError(TypeError, "Failed to execute 'mark' on 'Performance': ", "1 argument required, but only 0 present.");
      }

      const e = makeMark(String(name), lh.dict(options, 'detail,startTime'));

      perfAdd(e);
      return e;
    },
    measure(name, start, end) {
      if (arguments.length < 1) {
        throw lh.bindingError(TypeError, "Failed to execute 'measure' on 'Performance': ", "1 argument required, but only 0 present.");
      }

      let from;
      let to;
      let detail = null;

      if (start !== null && typeof start === 'object') start = lh.dict(start, 'detail,duration,end,start');

      // an options object without any of the four counts as none
      if (
        start !== null &&
        typeof start === 'object' &&
        start.start === undefined &&
        start.end === undefined &&
        start.duration === undefined &&
        start.detail === undefined
      ) start = undefined;

      if (start !== null && typeof start === 'object') {
        const o = start;

        if (end !== undefined) {
          throw lh.bindingError(
            TypeError,
            "Failed to execute 'measure' on 'Performance': ",
            "If a non-empty PerformanceMeasureOptions object was passed, |end_mark| must not be passed."
          );
        }

        if (o.start === undefined && o.end === undefined) {
          throw lh.bindingError(
            TypeError,
            "Failed to execute 'measure' on 'Performance': ",
            "If a non-empty PerformanceMeasureOptions object was passed, at least one of its 'start' or 'end' properties must be present."
          );
        }

        if (o.start !== undefined && o.end !== undefined && o.duration !== undefined) {
          throw lh.bindingError(
            TypeError,
            "Failed to execute 'measure' on 'Performance': ",
            "If a non-empty PerformanceMeasureOptions object was passed, it must not have all of its 'start', 'duration', and 'end' properties defined"
          );
        }

        to = o.end !== undefined ? perfStart(o.end, 'measure')
          : o.start !== undefined && o.duration !== undefined ? perfStart(o.start, 'measure') + +o.duration
            : lh.domTime(lh.now());
        from = o.start !== undefined ? perfStart(o.start, 'measure') : o.duration !== undefined ? to - +o.duration : 0;

        if (o.detail !== undefined) detail = global.structuredClone(o.detail);
      } else {
        to = end !== undefined ? perfStart(String(end), 'measure') : lh.domTime(lh.now());
        from = start !== undefined && start !== null ? perfStart(String(start), 'measure') : 0;
      }

      const e = perfEntry(PerformanceMeasure, { name: String(name), entryType: 'measure', startTime: from, duration: to - from, detail });
      perfAdd(e);
      return e;
    },
    clearMarks(name) {
      perfClear('mark', name);
    },
    clearMeasures(name) {
      perfClear('measure', name);
    },
    clearResourceTimings() {
      takeResources();
      perfClear('resource');
    },
    setResourceTimingBufferSize(maxSize) { },
    getEntries() { return perfList(); },
    getEntriesByType(type) {
      type = String(type);

      return perfList().filter(e => e.entryType === type);
    },
    getEntriesByName(name, type) {
      name = String(name);

      return perfList().filter(e => e.name === name && (type === undefined || e.entryType === String(type)));
    },
    get timing() { return timingObj; },
    get navigation() { return navigationObj; },
    get memory() { return Object.create(MemoryInfo.prototype); },
    get eventCounts() { return eventCountsObj; },
    get interactionCount() { return interactions; },
    get onresourcetimingbufferfull() { return onBufferFull; },
    set onresourcetimingbufferfull(v) {
      onBufferFull = typeof v === 'function' || (v && typeof v === 'object') ? v : null;
    },
    toJSON() { return { timeOrigin: this.timeOrigin, timing: timingObj.toJSON(), navigation: navigationObj.toJSON() }; },
  };

  Object.assign(global, {
    PerformanceObserver,
    PerformanceObserverEntryList,
    PerformanceMark,
    PerformanceMeasure,
    PerformancePaintTiming,
    VisibilityStateEntry,
    PerformanceServerTiming,
    PerformanceTiming,
    PerformanceNavigation,
    EventCounts,
    PerformanceTimingConfidence
  }, perfMore);

  Object.assign(global, { PerformanceEntry, PerformanceResourceTiming, PerformanceNavigationTiming });

  // Trusted Types, which Chrome has even with no CSP asking for them: a policy turns strings into TrustedHTML,
  // TrustedScript and TrustedScriptURL, which the sinks take like strings. eval and Function run a TrustedScript
  // (lh.codeLike makes it an object V8 treats as code); Google's BotGuard runs its code that way.
  {
    const texts = new WeakMap();
    const illegal = () => { throw new TypeError('Illegal constructor'); };

    const textOf = (o, C, what) => {
      if (!texts.has(o) || !(o instanceof C)) {
        throw new TypeError("Failed to execute '" + what + "' on '" + C.name + "': Illegal invocation");
      }

      return texts.get(o);
    };

    const make = (C, s) => {
      const o = C === TrustedScript && lh.codeLike ? lh.codeLike(C.prototype, s) : Object.create(C.prototype);

      texts.set(o, s);
      return o;
    };

    class TrustedHTML {
      constructor() {
        illegal();
      }

      toJSON() {
        return textOf(this, TrustedHTML, 'toJSON');
      }

      toString() {
        return textOf(this, TrustedHTML, 'toString');
      }
    }

    class TrustedScript {
      constructor() {
        illegal();
      }

      toJSON() {
        return textOf(this, TrustedScript, 'toJSON');
      }

      toString() {
        return textOf(this, TrustedScript, 'toString');
      }
    }

    class TrustedScriptURL {
      constructor() {
        illegal();
      }

      toJSON() {
        return textOf(this, TrustedScriptURL, 'toJSON');
      }

      toString() {
        return textOf(this, TrustedScriptURL, 'toString');
      }
    }

    const policies = new WeakMap();

    const create = (policy, member, C, input, args) => {
      const p = policies.get(policy);
      if (!p) throw new TypeError("Failed to execute '" + member + "' on 'TrustedTypePolicy': Illegal invocation");

      const fn = p.options[member];
      if (typeof fn !== 'function') {
        throw new TypeError(
          "Failed to execute '" + member + "' on 'TrustedTypePolicy': Policy " + p.name +
            "'s TrustedTypePolicyOptions did not specify a '" + member + "' member."
        );
      }

      const v = fn(String(input), ...args);

      return make(C, v === undefined || v === null ? '' : String(v));
    };

    class TrustedTypePolicy {
      constructor() {
        illegal();
      }

      get name() {
        const p = policies.get(this);

        if (!p) throw new TypeError('Illegal invocation');

        return p.name;
      }

      createHTML(input, ...args) {
        return create(this, 'createHTML', TrustedHTML, input, args);
      }

      createScript(input, ...args) {
        return create(this, 'createScript', TrustedScript, input, args);
      }

      createScriptURL(input, ...args) {
        return create(this, 'createScriptURL', TrustedScriptURL, input, args);
      }
    }

    let defaultPolicy = null;
    let emptyHTML = null;
    let emptyScript = null;
    const factories = new WeakSet();

    const own = f => {
      if (!factories.has(f)) throw new TypeError('Illegal invocation');
    };

    class TrustedTypePolicyFactory {
      constructor() {
        illegal();
      }

      createPolicy(name, options) {
        own(this);
        if (arguments.length < 1) {
          throw lh.bindingError(
            TypeError,
            "Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': ",
            "1 argument required, but only 0 present."
          );
        }

        name = String(name);
        if (options !== undefined && options !== null && typeof options !== 'object' && typeof options !== 'function') {
          throw lh.bindingError(
            TypeError,
            "Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': ",
            "The provided value is not of type 'TrustedTypePolicyOptions'."
          );
        }

        // the options dictionary is read first, each member once in WebIDL order (Chrome 158 has createParserOptions);
        // a member that isn't a function is a TypeError
        const o = {};

        if (options !== undefined && options !== null) {
          for (const k of ['createHTML', 'createParserOptions', 'createScript', 'createScriptURL']) {
            const v = options[k];
            if (v !== undefined && typeof v !== 'function') {
              throw lh.bindingError(
                TypeError,
                "Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': ",
                "Failed to read the '" + k + "' property from 'TrustedTypePolicyOptions': The provided value is not a function."
              );
            }

            o[k] = v;
          }
        }

        if (name === 'default' && defaultPolicy) {
          throw lh.bindingError(
            TypeError,
            "Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': ",
            "Policy with name \"default\" already exists."
          );
        }

        const policy = Object.create(TrustedTypePolicy.prototype);
        policies.set(policy, {
          name,
          options: { createHTML: o.createHTML, createScript: o.createScript, createScriptURL: o.createScriptURL },
        });

        if (name === 'default') defaultPolicy = policy;

        return policy;
      }

      isHTML(v) {
        own(this);
        return v instanceof TrustedHTML && texts.has(v);
      }

      isScript(v) {
        own(this);
        return v instanceof TrustedScript && texts.has(v);
      }

      isScriptURL(v) {
        own(this);
        return v instanceof TrustedScriptURL && texts.has(v);
      }

      get emptyHTML() {
        own(this);
        return emptyHTML || (emptyHTML = make(TrustedHTML, ''));
      }

      get emptyScript() {
        own(this);
        return emptyScript || (emptyScript = make(TrustedScript, ''));
      }

      get defaultPolicy() {
        own(this);
        return defaultPolicy;
      }

      getAttributeType(tagName, attribute, elementNs, attrNs) {
        own(this);

        const tag = String(tagName).toLowerCase();
        const attr = String(attribute).toLowerCase();

        if (attrNs) return null;
        if (/^on/.test(attr)) return 'TrustedScript';

        const ns = elementNs === undefined || elementNs === null || elementNs === '' ? 'http://www.w3.org/1999/xhtml' : String(elementNs);

        if (ns === 'http://www.w3.org/1999/xhtml') {
          if (tag === 'iframe' && attr === 'srcdoc') return 'TrustedHTML';
          if (tag === 'script' && attr === 'src') return 'TrustedScriptURL';
        } else if (ns === 'http://www.w3.org/2000/svg' && tag === 'script' && attr === 'href') return 'TrustedScriptURL';

        return null;
      }

      getPropertyType(tagName, property) {
        own(this);
        const tag = String(tagName).toLowerCase();
        const prop = String(property);

        if (prop === 'innerHTML' || prop === 'outerHTML') return 'TrustedHTML';
        if (tag === 'iframe' && prop === 'srcdoc') return 'TrustedHTML';

        if (tag === 'script') {
          if (prop === 'src') return 'TrustedScriptURL';
          if (prop === 'innerText' || prop === 'textContent' || prop === 'text') return 'TrustedScript';
        }

        return null;
      }
    }

    const factory = Object.create(TrustedTypePolicyFactory.prototype);
    factories.add(factory);
    Object.assign(global, { TrustedHTML, TrustedScript, TrustedScriptURL, TrustedTypePolicy, TrustedTypePolicyFactory });
    global.trustedTypes = factory;
  }

  global.OffscreenCanvas = class {
    constructor(w, h) {
      lh.ro(this, 'width').width = w;
      lh.ro(this, 'height').height = h;
    }

    getContext() {
      return null;
    }

    transferToImageBitmap() {
      return null;
    }

    convertToBlob() {
      return Promise.resolve(new Blob());
    }
  };

  global.ImageData = class {
    constructor(w, h) {
      if (w instanceof Uint8ClampedArray) {
        lh.ro(this, 'data').data = w;
        lh.ro(this, 'width').width = h;
        lh.ro(this, 'height').height = w.length / 4 / h;
      } else {
        lh.ro(this, 'width').width = w;
        lh.ro(this, 'height').height = h;
        lh.ro(this, 'data').data = new Uint8ClampedArray(w * h * 4);
      }
    }
  };

  global.Path2D = class {
    constructor() { }
    addPath() { }
    moveTo() { }
    lineTo() { }
    closePath() { }
    rect() { }
    arc() { }
  };

  global.MediaSource = class {
    static isTypeSupported() {
      return false;
    }
  };

  global.SpeechSynthesisUtterance = class {
    constructor(t) {
      this.text = t;
    }
  };

  global.Geolocation = class { };

  // The document's Permissions-Policy header (a structured-field dictionary: feature=*, feature=(), feature=self,
  // feature=(self "https://a.example")), read once on first use. lh.policyAllows(feature, origin) is false for a
  // feature the header turns off for that origin (this document's by default), undefined for one it doesn't name.
  let policyList = null;

  lh.policyAllows = (feature, origin) => {
    if (policyList === null) {
      policyList = new Map();
      let text = '';
      try {
        text = (lh.permissionsPolicy && lh.permissionsPolicy()) || '';
      } catch (e) { }

      for (const m of text.matchAll(/([a-z][a-z0-9-]*)\s*=\s*(\*|self|\([^)]*\))/gi)) {
        const v = m[2].toLowerCase();
        policyList.set(
          m[1].toLowerCase(),
          v === '*' || v === 'self'
            ? [v]
            : m[2].slice(1, -1).trim().split(/\s+/).filter(Boolean).map((t) => t.replace(/^"|"$/g, ''))
        );
      }
    }

    const list = policyList.get(feature);
    if (!list) return undefined;

    const self = global.location.origin;
    const o = origin || self;

    return list.includes('*') || (list.includes('self') && o === self) || list.includes(o);
  };

  // lh.permission: 0 prompt, 1 granted, 2 denied
  const permissionStates = ['prompt', 'granted', 'denied'];

  function permissionState(name) {
    try {
      return permissionStates[lh.permission(name, false)] || 'denied';
    } catch (e) {
      return 'denied';
    }
  }

  const permissionAsks = new Map(); // request id -> resolve
  let permissionAskIds = 0;

  lh.askPermission = function (names) {
    return new Promise((resolve) => {
      const id = ++permissionAskIds;
      permissionAsks.set(id, resolve);

      let started = false;

      try {
        started = lh.requestPermission(id, names);
      } catch (e) { }

      if (!started) {
        permissionAsks.delete(id);
        resolve(names.map(() => 2));
      }
    });
  };

  const permissionWatchers = new Set();

  class PermissionStatus extends global.EventTarget {
    // key: the name the host knows (lh.permission), name: Chrome's own name for it (status.name: 'video_capture'...)
    constructor(key, name, fixed) {
      super();
      this._key = key;
      this._name = name;
      this._fixed = fixed;
      this._last = this.state;
      this.onchange = null;
      permissionWatchers.add(new WeakRef(this));
    }

    get name() { return this._name; }
    get state() { return this._fixed || permissionState(this._key); }
  }

  function permissionsChanged() {
    for (const ref of [...permissionWatchers]) {
      const st = ref.deref();
      if (!st) {
        permissionWatchers.delete(ref);
        continue;
      }

      const now = st.state;

      if (now !== st._last) {
        st._last = now;
        lh.dispatch(st, new global.Event('change'));
      }
    }
  }

  // Chrome 158's answers for a top-level page: [the host's name for it (it is asked), or null; status.name; the state
  // when the host isn't asked]. The descriptor kinds with members of their own are read again as that kind (WebIDL:
  // name first, then the member), as Blink does.
  const permissionInfo = {
    'accelerometer': [null, 'sensors', 'granted'], 'gyroscope': [null, 'sensors', 'granted'], 'magnetometer': [null, 'sensors', 'granted'],
    'background-fetch': [null, 'background_fetch', 'granted'], 'background-sync': [null, 'background_sync', 'granted'],
    'camera': ['camera', 'video_capture'], 'microphone': ['microphone', 'audio_capture'], 'geolocation': ['geolocation', 'geolocation'],
    'notifications': ['notifications', 'notifications'], 'push': ['notifications', 'notifications'],
    'clipboard-read': [null, 'clipboard_read', 'prompt'], 'clipboard-write': [null, 'clipboard_write', 'granted'],
    'display-capture': [null, 'display_capture', 'prompt'], 'idle-detection': [null, 'idle_detection', 'prompt'],
    'local-fonts': [null, 'local_fonts', 'prompt'], 'midi': [null, 'midi', 'prompt'], 'payment-handler': [null, 'payment_handler', 'granted'],
    'periodic-background-sync': [null, 'periodic_background_sync', 'denied'], 'persistent-storage': [null, 'durable_storage', 'prompt'],
    'screen-wake-lock': [null, 'screen_wake_lock', 'granted'], 'storage-access': [null, 'storage-access', 'granted'],
    'window-management': [null, 'window-management', 'prompt'], 'captured-surface-control': [null, 'captured-surface-control', 'prompt'],
    'keyboard-lock': [null, 'keyboard-lock', 'granted'], 'pointer-lock': [null, 'pointer-lock', 'granted'],
    'local-network-access': [null, 'local-network-access', 'prompt'], 'web-app-installation': [null, 'web-app-installation', 'prompt'],
    'fullscreen': [null, 'fullscreen', 'denied'],
  };

  // names in the enum whose features are off in Chrome 158: the query fails with a message of its own
  const permissionOff = {
    'nfc': 'Web NFC is not enabled.', 'speaker-selection': 'The Speaker Selection API is not enabled.',
    'ambient-light-sensor': 'GenericSensorExtraClasses flag is not enabled.', 'system-wake-lock': 'System Wake Lock is not enabled.'
  };

  const permissionMember = { 'push': 'userVisibleOnly', 'midi': 'sysex', 'camera': 'panTiltZoom', 'fullscreen': 'allowWithoutGesture' };

  // permissions no policy feature controls
  const permissionUnpolicied = new Set([
    'notifications', 'push', 'background-fetch', 'background-sync', 'periodic-background-sync', 'persistent-storage', 'pointer-lock',
    'keyboard-lock'
  ]);

  // navigator.gpu: WebGPU's entry point with Chrome 158's shape. requestAdapter() describes the GPU WebGL draws on,
  // as Chrome's does (on Windows its WebGPU adapter is the GPU process's, whatever powerPreference says): vendor and
  // architecture named from the PCI ids as Dawn does, Chrome's features and limits. Sign-in's BotGuard reads
  // info.vendor/architecture, and Chrome on a D3D12 GPU without an adapter is rare. There is no WebGPU behind it:
  // requestDevice() fails, as when Chrome's GPU process can't make the device. Without a GPU the answer is null.
  {
    const gpuKey = {};
    const illegalCtor = (name) => lh.bindingError(TypeError, "Failed to construct '" + name + "': ", 'Illegal constructor');
    const wgslFeatures = ['packed_4x8_integer_dot_product', 'subgroup_uniformity', 'immediate_address_space', 'linear_indexing', 'subgroup_id',
      'readonly_and_readwrite_storage_textures', 'swizzle_assignment', 'unrestricted_pointer_parameters', 'buffer_view', 'pointer_composite_access',
      'texture_formats_tier1', 'texture_and_sampler_let', 'uniform_buffer_standard_layout'];

    // set-like interfaces (WGSLLanguageFeatures, GPUSupportedFeatures): a frozen list each
    const sets = new WeakMap();

    const setOf = (o) => {
      const v = sets.get(o);

      if (!v) throw new TypeError('Illegal invocation');

      return v;
    };

    const setLike = (name) => {
      const C = {
        [name]: class {
          constructor(key, list) {
            if (key !== gpuKey) throw illegalCtor(name);
            sets.set(this, new Set(list));
          }

          get size() { return setOf(this).size; }

          entries() {
            return setOf(this).entries();
          }

          forEach(fn, thisArg) {
            const set = setOf(this);

            set.forEach((v) => fn.call(thisArg, v, v, this));
          }

          has(v) {
            return setOf(this).has(v);
          }

          keys() {
            return setOf(this).keys();
          }

          values() {
            return setOf(this).values();
          }
        }
      }[name];

      Object.defineProperty(C.prototype, Symbol.toStringTag, { value: name, configurable: true });
      Object.defineProperty(C.prototype, Symbol.iterator, { value: C.prototype.values, writable: true, configurable: true });

      return C;
    };

    const WGSLLanguageFeatures = setLike('WGSLLanguageFeatures');
    const GPUSupportedFeatures = setLike('GPUSupportedFeatures');

    // Dawn's gpu_info.json (Dawn & Tint authors, BSD-3): vendor -> [name, [mask, {architecture: [masked ids]}]...]
    const DAWN_GPUS = {
      0x1002: ['AMD', [0xFFF0, {
        'TeraScale 2': [0x6730, 0x6740, 0x6750, 0x6780], 'GCN 1': [0x1300, 0x1310, 0x6600, 0x6610, 0x6660, 0x6790, 0x6800, 0x6810, 0x6820, 0x6830],
        'GCN 2': [0x6640, 0x6650, 0x67A0, 0x67B0, 0x9830, 0x9850], 'GCN 3': [0x6900, 0x6920, 0x6930, 0x7300, 0x9870, 0x98E0],
        'GCN 4': [0x67C0, 0x67D0, 0x67E0, 0x67F0, 0x6980, 0x6990, 0x6FD0, 0x9920, 0x6940], 'GCN 5': [0x66A0, 0x6860, 0x6870, 0x69A0, 0x15D0],
        'RDNA 1': [0x7310, 0x7340, 0x7360], 'RDNA 2': [0x73A0, 0x73B0, 0x73D0, 0x73E0, 0x73F0, 0x7400, 0x7420, 0x7430, 0x1430, 0x15E0, 0x1640, 0x1680, 0x13C0, 0x13F0],
        'RDNA 3': [0x7440, 0x7470, 0x7480, 0x1500, 0x15B0, 0x15C0, 0x7450, 0x1900, 0x1580, 0x1110], 'RDNA 4': [0x7550, 0x7590], 'CDNA 1': [0x7380]
      }],
        [0xFFFF, { 'GCN 5': [0x1636, 0x1638], 'RDNA 2': [0x163F] }]],
      0x106B: ['Apple'],
      0x13B5: ['ARM', [0xF0000000, { 'Midgard': [0], 'Bifrost': [0x60000000, 0x70000000], 'Valhall': [0x90000000, 0xA0000000, 0xB0000000], 'Gen 5': [0xC0000000, 0xD0000000, 0xE0000000] }]],
      0x8086: ['Intel', [0xFF00, {
        'Gen 7': [0x0100, 0x0400, 0x0A00, 0x0C00, 0x0D00, 0x0F00], 'Gen 8': [0x1600, 0x2200],
        'Gen 9': [0x1900, 0x3100, 0x3E00, 0x5A00, 0x5900, 0x8700, 0x9B00], 'Gen 11': [0x8A00, 0x4500, 0x4E00, 0x9800],
        'Gen 12 LP': [0x4600, 0x4C00, 0x4900, 0x9A00, 0xA700], 'Gen 12 HP': [0x4F00, 0x5600], 'Xe LPG': [0x7D00, 0xB600], 'Xe 2 LPG': [0x6400],
        'Xe 2 HPG': [0xE200], 'Xe 3 LPG': [0xB000], 'Xe 3 LPG XS': [0xFD00]
      }]],
      0x10DE: ['Nvidia', [0xFFFFFF00, {
        'Fermi': [0x0D00], 'Kepler': [0x0F00, 0x1000, 0x1100, 0x1200], 'Maxwell': [0x1300, 0x1400, 0x1600, 0x1700],
        'Pascal': [0x1500, 0x1B00, 0x1C00, 0x1D00], 'Turing': [0x1E00, 0x1F00, 0x2100], 'Ampere': [0x2200, 0x2400, 0x2500, 0x2000],
        'Lovelace': [0x2600, 0x2700, 0x2800], 'Blackwell': [0x2B00, 0x2C00, 0x2D00, 0x2F00]
      }],
        [0xFF000000, { 'Kepler': [0x1E000000], 'Maxwell': [0x92000000], 'Pascal': [0x93000000], 'Ampere': [0x97000000], 'Volta': [0xA5000000] }]],
      0x5143: ['Qualcomm', [0xFF000000, {
        'Adreno 4xx': [0x04000000], 'Adreno 5xx': [0x05000000], 'Adreno 6xx': [0x06000000],
        'Adreno 7xx': [0x07000000, 0x43000000, 0x36000000, 0x37000000], 'Adreno 8xx': [0x44000000]
      }]],
      0x4D4F4351: ['Qualcomm', [0xFFFFFF00, {
        'Adreno 6xx': [0x41333800, 0x36334100, 0x41333400, 0x36333600], 'Adreno 7xx': [0x37314400, 0x36334300],
        'Adreno 8xx': [0x35464600, 0x36334600]
      }]],
      0x144D: ['Samsung', [0xFFFF0000, { 'RDNA 2': [0, 0x01300000, 0x01700000, 0x02300000], 'RDNA 3': [0x02600000, 0x03600000] }]],
      0x19E5: ['Huawei', [0xF0000000, { 'Maleoon': [0x10000000, 0x20000000] }]],
    };

    // Dawn's js_enum_case: lower case, a hyphen between words unless the word before ends in a digit ("Gen 12 LP" -> "gen-12lp")
    const enumCase = (name) => name.split(' ').reduce((s, w, i) => s + (i && !/\d$/.test(s) ? '-' : '') + w.toLowerCase(), '');

    const describe = (vendor, device) => {
      const v = DAWN_GPUS[vendor];

      if (!v) return { vendor: '', architecture: '' };

      for (let i = 1; i < v.length; i++) {
        const [mask, archs] = v[i];

        for (const a in archs)
          if (archs[a].includes((device & mask) >>> 0)) return { vendor: enumCase(v[0]), architecture: enumCase(a) };
      }

      return { vendor: enumCase(v[0]), architecture: '' };
    };

    // what Chrome 158 (Dawn on D3D12) lists for an Intel Gen 12 LP and an NVIDIA Ada GPU; its set order is a hash's
    const FEATURES = ['depth32float-stencil8', 'rg11b10ufloat-renderable', 'texture-formats-tier1', 'bgra8unorm-storage', 'texture-compression-bc',
      'dual-source-blending', 'core-features-and-limits', 'float32-filterable', 'indirect-first-instance', 'float32-blendable', 'subgroup-size-control',
      'texture-compression-unaligned', 'depth-clip-control', 'texture-compression-bc-sliced-3d', 'timestamp-query', 'texture-formats-tier2', 'shader-f16',
      'clip-distances', 'primitive-index', 'texture-component-swizzle', 'subgroups'];

    // GPUFeatureName: what requiredFeatures may name
    const FEATURE_NAMES = new Set(FEATURES.concat(
      'atomic-vec2u-min-max',
      'texture-compression-etc2',
      'texture-compression-astc',
      'texture-compression-astc-sliced-3d'
    ));

    const featuresFor = (vendor) => vendor === 'nvidia'
      ? FEATURES.slice(0, 10).concat('atomic-vec2u-min-max', FEATURES.slice(10))
      : FEATURES;

    const subgroupSizes = (vendor, arch) => vendor === 'intel' ? [8, 16]
      : vendor === 'nvidia' ? [32, 32]
        : vendor === 'amd' ? (arch.startsWith('rdna') ? [32, 64] : [64, 64])
          : [4, 128];

    const LIMITS = {
      maxTextureDimension1D: 16384, maxTextureDimension2D: 16384, maxTextureDimension3D: 2048, maxTextureArrayLayers: 2048, maxBindGroups: 4,
      maxBindGroupsPlusVertexBuffers: 24, maxBindingsPerBindGroup: 1000, maxDynamicUniformBuffersPerPipelineLayout: 10,
      maxDynamicStorageBuffersPerPipelineLayout: 8, maxSampledTexturesPerShaderStage: 48, maxSamplersPerShaderStage: 16,
      maxStorageBuffersPerShaderStage: 16, maxStorageTexturesPerShaderStage: 8, maxUniformBuffersPerShaderStage: 12, maxUniformBufferBindingSize: 65536,
      maxStorageBufferBindingSize: 2147483644, minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 256, maxVertexBuffers: 8,
      maxBufferSize: 2147483648, maxVertexAttributes: 30, maxVertexBufferArrayStride: 2048, maxInterStageShaderVariables: 28, maxColorAttachments: 8,
      maxColorAttachmentBytesPerSample: 128, maxComputeWorkgroupStorageSize: 32768, maxComputeInvocationsPerWorkgroup: 1024,
      maxComputeWorkgroupSizeX: 1024, maxComputeWorkgroupSizeY: 1024, maxComputeWorkgroupSizeZ: 64, maxComputeWorkgroupsPerDimension: 65535,
      maxImmediateSize: 64, maxStorageBuffersInFragmentStage: 16, maxStorageTexturesInFragmentStage: 8, maxStorageBuffersInVertexStage: 16,
      maxStorageTexturesInVertexStage: 8
    };

    // one map per interface: a getter of one on an object of another is an Illegal invocation
    const limitsMap = new WeakMap();
    const infoMap = new WeakMap();
    const adapterMap = new WeakMap();

    const stateOf = (o, map) => {
      const v = map.get(o);

      if (!v) throw new TypeError('Illegal invocation');

      return v;
    };

    class GPUSupportedLimits {
      constructor(key) {
        if (key !== gpuKey) throw illegalCtor('GPUSupportedLimits');
        limitsMap.set(this, LIMITS);
      }
    }

    for (const k in LIMITS) {
      const get = Object.getOwnPropertyDescriptor({ get [k]() { return stateOf(this, limitsMap)[k]; } }, k).get;
      Object.defineProperty(GPUSupportedLimits.prototype, k, { get, enumerable: true, configurable: true });
    }

    class GPUAdapterInfo {
      constructor(key, d) {
        if (key !== gpuKey) throw illegalCtor('GPUAdapterInfo');
        infoMap.set(this, d);
      }

      get vendor() { return stateOf(this, infoMap).vendor; }
      get architecture() { return stateOf(this, infoMap).architecture; }

      get device() {
        stateOf(this, infoMap);
        return '';
      }

      get description() {
        stateOf(this, infoMap);
        return '';
      }

      get subgroupMinSize() { return stateOf(this, infoMap).sub[0]; }
      get subgroupMaxSize() { return stateOf(this, infoMap).sub[1]; }

      get isFallbackAdapter() {
        stateOf(this, infoMap);
        return false;
      }
    }

    class GPUAdapter {
      constructor(key, d) {
        if (key !== gpuKey) throw illegalCtor('GPUAdapter');
        adapterMap.set(this, {
          features: new GPUSupportedFeatures(gpuKey, featuresFor(d.vendor)),
          limits: new GPUSupportedLimits(gpuKey),
          info: new GPUAdapterInfo(gpuKey, d),
        });
      }

      get features() { return stateOf(this, adapterMap).features; }
      get limits() { return stateOf(this, adapterMap).limits; }
      get info() { return stateOf(this, adapterMap).info; }

      requestDevice() {
        const s = stateOf(this, adapterMap);
        const d = arguments[0];

        if (d !== undefined && d !== null && typeof d !== 'object' && typeof d !== 'function') {
          return Promise.reject(new TypeError(
            "Failed to execute 'requestDevice' on 'GPUAdapter': The provided value is not of type 'GPUDeviceDescriptor'."
          ));
        }

        if (d) for (const f of d.requiredFeatures || []) {
          const n = String(f);

          if (!FEATURE_NAMES.has(n)) {
            return Promise.reject(new TypeError(
              "Failed to execute 'requestDevice' on 'GPUAdapter': Failed to read the 'requiredFeatures' property from 'GPUDeviceDescriptor': The provided value '" +
                n + "' is not a valid enum value of type GPUFeatureName."
            ));
          }

          if (!setOf(s.features).has(n)) {
            return Promise.reject(new TypeError("Failed to execute 'requestDevice' on 'GPUAdapter': Unsupported feature: " + n));
          }
        }

        return new Promise((resolve, reject) => lh.setTaskOnce(() => reject(new global.DOMException(
          "Failed to execute 'requestDevice' on 'GPUAdapter': Failed to create a WebGPU device.",
          'OperationError'
        )), 1));
      }
    }

    for (const C of [GPUSupportedLimits, GPUAdapterInfo, GPUAdapter])
      Object.defineProperty(C.prototype, Symbol.toStringTag, { value: C.name, configurable: true });

    const gpus = new WeakMap();

    const gpuOf = (o) => {
      const v = gpus.get(o);

      if (!v) throw new TypeError('Illegal invocation');

      return v;
    };

    let adapterIds; // [vendor, device] of WebGL's GPU, or null; asked once

    class GPU {
      constructor(key) {
        if (key !== gpuKey) throw illegalCtor('GPU');
        gpus.set(this, { wgsl: new WGSLLanguageFeatures(gpuKey, wgslFeatures), asked: false });
      }

      get wgslLanguageFeatures() { return gpuOf(this).wgsl; }

      getPreferredCanvasFormat() {
        gpuOf(this);
        return 'bgra8unorm';
      }

      requestAdapter() {
        const g = gpuOf(this);
        const o = arguments[0];

        if (o !== undefined && o !== null && typeof o !== 'object' && typeof o !== 'function') {
          return Promise.reject(new TypeError(
            "Failed to execute 'requestAdapter' on 'GPU': The provided value is not of type 'GPURequestAdapterOptions'."
          ));
        }

        let fallback = false;
        if (o !== undefined && o !== null) {
          void o.featureLevel;
          fallback = !!o.forceFallbackAdapter;
          void o.powerPreference;
        }

        if (adapterIds === undefined) adapterIds = lh.gpuAdapter();

        // the first request of a document waits for the GPU process (~8 ms in Chrome 158 here), later ones a task
        const wait = g.asked ? 0 : 7 + lh.random() * 2;
        g.asked = true;

        return new Promise((resolve) => lh.setTaskOnce(() => {
          // no adapter for a software rasterizer (Microsoft Basic Render Driver), nor a fallback one: Chrome has none on Windows
          if (!adapterIds || adapterIds[0] === 0x1414 || fallback) return resolve(null);

          const d = describe(adapterIds[0], adapterIds[1]);
          d.sub = subgroupSizes(d.vendor, d.architecture);

          resolve(new GPUAdapter(gpuKey, d));
        }, wait));
      }
    }

    Object.defineProperty(GPU.prototype, Symbol.toStringTag, { value: 'GPU', configurable: true });
    global.GPU = GPU;
    global.WGSLLanguageFeatures = WGSLLanguageFeatures;
    global.GPUSupportedFeatures = GPUSupportedFeatures;
    global.GPUSupportedLimits = GPUSupportedLimits;
    global.GPUAdapterInfo = GPUAdapterInfo;
    global.GPUAdapter = GPUAdapter;
    navigator.gpu = new GPU(gpuKey);
  }

  const permissionsBrand = lh.realmBrand('Permissions');

  navigator.permissions = permissionsBrand.mark({
    query(desc) {
      const fail = (msg) => Promise.reject(new TypeError("Failed to execute 'query' on 'Permissions': " + msg));
      const gone = permissionsBrand.of(this);

      if (!gone) {
        return Promise.reject(lh.bindingError(TypeError, "Failed to execute 'query' on 'Permissions': ", 'Illegal invocation'));
      }

      if (!arguments.length) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'query' on 'Permissions': ",
          "1 argument required, but only 0 present."
        ));
      }

      if (desc === null || (typeof desc !== 'object' && typeof desc !== 'function')) return fail("parameter 1 is not of type 'object'.");

      const readName = () => {
        const v = desc.name;
        if (v === undefined) throw "Failed to read the 'name' property from 'PermissionDescriptor': Required member is undefined.";

        const n = String(v);

        if (!permissionInfo[n] && !permissionOff[n]) {
          throw "Failed to read the 'name' property from 'PermissionDescriptor': The provided value '" + n +
            "' is not a valid enum value of type PermissionName.";
        }

        return n;
      };

      let raw;
      let extra = false;

      try {
        raw = readName();

        const member = permissionMember[raw];

        if (member) {
          readName();
          extra = !!desc[member];
        }
      } catch (e) {
        return typeof e === 'string' ? fail(e) : Promise.reject(e);
      }

      if (permissionOff[raw]) return fail(permissionOff[raw]);

      if (raw === 'push' && !extra) {
        return Promise.reject(new DOMException(
          "Failed to execute 'query' on 'Permissions': Push Permission without userVisibleOnly:true isn't supported yet.",
          'NotSupportedError'
        ));
      }

      if (raw === 'fullscreen' && !extra) return fail("Fullscreen Permission only supports allowWithoutGesture:true.");

      if (gone()) {
        return Promise.reject(new DOMException(
          "Failed to execute 'query' on 'Permissions': The document is not active",
          'InvalidStateError'
        ));
      }

      const [key, name, fixed] = permissionInfo[raw];

      // a feature the document's Permissions-Policy turns off reads as denied, whatever the user chose
      const blocked = !permissionUnpolicied.has(raw) && lh.policyAllows(raw === 'push' ? 'notifications' : raw) === false;

      // the answer comes from the browser process, a task later (after a setTimeout(0) the page made meanwhile)
      return new Promise((resolve) => lh.setTaskOnce(() => {
        const st = new PermissionStatus(
          blocked ? null : key,
          name,
          blocked ? 'denied' : key ? null : fixed
        );

        resolve(st);
      }, 1 + lh.random() * 2));
    },
  });

  const notifications = new Map(); // id -> Notification
  let notificationIds = 0;

  class Notification extends global.EventTarget {
    constructor(title, options) {
      super();

      if (arguments.length < 1) {
        throw lh.bindingError(TypeError, "Failed to construct 'Notification': ", "1 argument required, but only 0 present.");
      }

      title = String(title);
      options = lh.dict(
        options,
        'actions,badge,body,data,dir,icon,image,lang,renotify,requireInteraction,silent,tag,timestamp,vibrate',
        "Failed to construct 'Notification': ",
        'NotificationOptions'
      ) || {};

      this.title = String(title);

      for (const k of ['body', 'tag', 'icon', 'image', 'badge', 'lang'])
        lh.ro(this, k)[k] = options[k] === undefined ? '' : String(options[k]);

      this.dir = options.dir || 'auto';
      lh.ro(this, 'data').data = options.data === undefined ? null : global.structuredClone(options.data);
      this.silent = options.silent === undefined ? null : !!options.silent;
      this.requireInteraction = !!options.requireInteraction;
      this.renotify = !!options.renotify;
      this.timestamp = options.timestamp === undefined ? Date.now() : +options.timestamp;
      this.actions = [];

      this.onclick = null;
      this.onshow = null;
      this.onerror = null;
      this.onclose = null;

      this._id = ++notificationIds;

      setTimeout(() => {
        if (permissionState('notifications') !== 'granted') {
          lh.dispatch(this, new global.Event('error'));
          return;
        }

        // closed before it was shown
        if (this._closed) {
          lh.dispatch(this, new global.Event('close'));
          return;
        }

        if (this.tag) for (const [id, n] of notifications)
          if (n.tag === this.tag) {
            lh.notify(NOTIFY_CALL.close, id);
            notifications.delete(id);
          }

        notifications.set(this._id, this);
        lh.notify(NOTIFY_CALL.show, this._id, this.title, this.body);
        lh.dispatch(this, new global.Event('show'));
      }, 0);
    }

    close() {
      this._closed = true;
      if (!notifications.has(this._id)) return;

      notifications.delete(this._id);
      lh.notify(NOTIFY_CALL.close, this._id);
      lh.dispatch(this, new global.Event('close'));
    }

    static get permission() {
      const s = permissionState('notifications');

      return s === 'prompt' ? 'default' : s;
    }

    static requestPermission(callback) {
      const s = permissionState('notifications');
      const asked = s === 'prompt'
        ? lh.askPermission(['notifications']).then(([st]) => (st === 1 ? 'granted' : st === 2 ? 'denied' : 'default'))
        : Promise.resolve(s);

      return asked.then((r) => {
        if (typeof callback === 'function') callback(r);

        return r;
      });
    }

    static get maxActions() { return 2; }

    static _show(title, options) {
      if (permissionState('notifications') !== 'granted') {
        return Promise.reject(new TypeError('No notification permission has been granted for this origin.'));
      }

      new Notification(title, options);

      return Promise.resolve();
    }
  }

  global.Notification = Notification;

  const geoRequests = new Map(); // id -> {success, error, timer, watch}
  let geoIds = 0;

  class GeolocationPositionError {
    constructor(code, message) {
      lh.ro(this, 'code').code = code;
      lh.ro(this, 'message').message = message;
    }
  }

  Object.assign(GeolocationPositionError, { PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
  Object.assign(GeolocationPositionError.prototype, { PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });

  class GeolocationCoordinates {
    constructor(lat, lon, acc) {
      this.latitude = lat;
      this.longitude = lon;
      this.accuracy = acc;
      this.altitude = null;
      this.altitudeAccuracy = null;
      this.heading = null;
      this.speed = null;
    }

    toJSON() {
      return {
        latitude: this.latitude,
        longitude: this.longitude,
        accuracy: this.accuracy,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
      };
    }
  }

  class GeolocationPosition {
    constructor(coords, timestamp) {
      this.coords = coords;
      this.timestamp = timestamp;
    }

    toJSON() {
      return { coords: this.coords.toJSON(), timestamp: this.timestamp };
    }
  }

  let lastPosition = null;

  function geoFail(req, code, message) {
    if (typeof req.error === 'function') {
      try {
        req.error(new GeolocationPositionError(code, message));
      } catch (e) {
        reportError(e);
      }
    }
  }

  // a watch asks again after each answer, a failed one too; again: not from the last position, which it has reported
  function geoAgain(req, id) {
    if (req.watch) setTimeout(() => {
      if (geoRequests.get(id) === req) geoRequest(req.success, req.error, req.options, id, true);
    }, 10000);
  }

  function geoRequest(success, error, options, watchId, again) {
    options = options || {};

    const id = watchId || ++geoIds;
    const req = { success, error, watch: !!watchId, options };

    if (lh.policyAllows('geolocation') === false) {
      lh.setTaskOnce(() => geoFail(req, 1, 'Geolocation has been disabled in this document by permissions policy.'), 0);
      return id;
    }

    geoRequests.set(id, req);

    let state = 2;
    try {
      state = lh.permission('geolocation', false);
    } catch (e) { }

    const decided = state === 0 ? lh.askPermission(['geolocation']).then(([st]) => st) : Promise.resolve(state);

    decided.then((state) => {
      if (geoRequests.get(id) !== req) return;

      if (state !== 1) {
        if (!req.watch) geoRequests.delete(id);
        geoFail(req, 1, 'User denied Geolocation');
        return;
      }

      const maxAge = +options.maximumAge || 0;

      if (!again && lastPosition && maxAge > 0 && Date.now() - lastPosition.timestamp <= maxAge) {
        if (!req.watch) geoRequests.delete(id);
        try {
          success(lastPosition);
        } catch (e) {
          reportError(e);
        }

        geoAgain(req, id);
        return;
      }

      if (!lh.geolocation(id, !!options.enableHighAccuracy)) {
        if (!req.watch) geoRequests.delete(id);
        geoFail(req, 2, 'Position unavailable');
        geoAgain(req, id);
        return;
      }

      const timeout = options.timeout === undefined ? Infinity : Math.max(0, +options.timeout);

      if (Number.isFinite(timeout)) req.timer = setTimeout(() => {
        // a watch reports the timeout and keeps waiting for positions
        if (!req.watch) {
          geoRequests.delete(id);
          req.timedOut = true;
        }

        geoFail(req, 3, 'Timeout expired');
      }, timeout);
    });

    return id;
  }

  function geoResult(id, error, lat, lon, acc) {
    const req = geoRequests.get(id);
    if (!req || req.timedOut) return;

    clearTimeout(req.timer);
    if (!req.watch) geoRequests.delete(id);

    if (error) {
      geoFail(req, error, error === 1 ? 'User denied Geolocation' : 'Position unavailable');
      if (error !== 1) geoAgain(req, id);
      return;
    }

    lastPosition = new GeolocationPosition(new GeolocationCoordinates(lat, lon, acc), Date.now());

    try {
      req.success(lastPosition);
    } catch (e) {
      reportError(e);
    }

    geoAgain(req, id);
  }

  navigator.geolocation = {
    getCurrentPosition(success, error, options) {
      if (typeof success !== 'function') {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'getCurrentPosition' on 'Geolocation': ",
          "The callback provided as parameter 1 is not a function."
        );
      }

      geoRequest(success, error, options, 0);
    },
    watchPosition(success, error, options) {
      if (typeof success !== 'function') {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'watchPosition' on 'Geolocation': ",
          "The callback provided as parameter 1 is not a function."
        );
      }

      return geoRequest(success, error, options, ++geoIds);
    },
    clearWatch(id) {
      const req = geoRequests.get(id);

      if (req) {
        clearTimeout(req.timer);
        geoRequests.delete(id);
      }
    },
  };

  Object.assign(global, {
    Geolocation: class Geolocation { },
    GeolocationPosition,
    GeolocationCoordinates,
    GeolocationPositionError,
    PermissionStatus,
    Permissions: class Permissions { },
  });

  lh.permissionEvent = function (kind, id, a, b, c, d) {
    if (kind === 'notification') {
      const n = notifications.get(id);
      if (!n) return;

      if (a === 'click') lh.dispatch(n, new global.Event('click', { cancelable: true }));
      else {
        notifications.delete(id);
        lh.dispatch(n, new global.Event('close'));
      }
    } else if (kind === 'geolocation') geoResult(id, a, b, c, d);
    else if (kind === 'display') {
      if (lh.displayEvent) lh.displayEvent(id, a, b, c);
    } else if (kind === 'request') {
      const resolve = permissionAsks.get(id);
      permissionAsks.delete(id);

      if (resolve) resolve(Array.from(a || []));
      permissionsChanged();
    }
  };

  // no payment method: canMakePayment() is false, show() rejects
  function validAmount(a, where) {
    if (!a || typeof a !== 'object') {
      throw lh.bindingError(
        TypeError,
        "Failed to construct 'PaymentRequest': ",
        "" + where + ' is required.'
      );
    }

    if (!/^[A-Za-z]{3}$/.test(String(a.currency))) {
      throw lh.bindingError(
        RangeError,
        "Failed to construct 'PaymentRequest': ",
        "'" + a.currency + "' is not a valid ISO 4217 currency code."
      );
    }

    if (!/^-?[0-9]+(\.[0-9]+)?$/.test(String(a.value))) {
      throw lh.bindingError(
        TypeError,
        "Failed to construct 'PaymentRequest': ",
        "'" + a.value + "' is not a valid amount format for " + where + '.'
      );
    }

  }

  class PaymentRequest extends global.EventTarget {
    constructor(methodData, details, options) {
      super();
      if (!Array.isArray(methodData) && !(methodData && typeof methodData[Symbol.iterator] === 'function')) {
        throw lh.bindingError(TypeError, "Failed to construct 'PaymentRequest': ", "The provided value cannot be converted to a sequence.");
      }

      methodData = [...methodData];

      if (!methodData.length) {
        throw lh.bindingError(TypeError, "Failed to construct 'PaymentRequest': ", "At least one payment method is required");
      }

      for (const m of methodData) {
        if (!m || !m.supportedMethods) {
          throw lh.bindingError(TypeError, "Failed to construct 'PaymentRequest': ", "required member supportedMethods is undefined.");
        }
      }

      if (!details || !details.total) {
        throw lh.bindingError(TypeError, "Failed to construct 'PaymentRequest': ", "required member total is undefined.");
      }

      validAmount(details.total.amount, 'total');

      if (String(details.total.amount.value).startsWith('-')) {
        throw lh.bindingError(TypeError, "Failed to construct 'PaymentRequest': ", "Total amount value should be non-negative");
      }

      for (const item of details.displayItems || [])
        validAmount(item && item.amount, 'display item');

      this._methods = methodData.map(m => String(m.supportedMethods));
      this.id = details.id
        ? String(details.id)
        : (global.crypto && global.crypto.randomUUID ? global.crypto.randomUUID() : String(Date.now()));

      this.shippingAddress = null;
      this.shippingOption = null;
      this.shippingType = options && options.requestShipping ? String(options.shippingType || 'shipping') : null;

      this.onshippingaddresschange = null;
      this.onshippingoptionchange = null;
      this.onpaymentmethodchange = null;

      this._state = 'created';
    }

    show() {
      if (this._state !== 'created') return Promise.reject(new DOMException('Already called show() once', 'InvalidStateError'));

      this._state = 'closed';
      return Promise.reject(new DOMException('The payment method "' + this._methods[0] + '" is not supported.', 'NotSupportedError'));
    }

    abort() {
      if (this._state === 'closed') {
        return Promise.reject(new DOMException('No show() or retry() in progress, so nothing to abort', 'InvalidStateError'));
      }

      this._state = 'closed';
      return Promise.resolve();
    }

    canMakePayment() {
      return Promise.resolve(false);
    }

    hasEnrolledInstrument() {
      return Promise.resolve(false);
    }

    static securePaymentConfirmationAvailability() {
      return Promise.resolve('unavailable-unknown-reason');
    }
  }

  global.PaymentRequest = PaymentRequest;
  global.PaymentResponse = class PaymentResponse extends global.EventTarget { };
  global.PaymentAddress = class PaymentAddress { };
  global.PaymentRequestUpdateEvent = class PaymentRequestUpdateEvent extends global.Event { };

  // V8 doesn't install WebAssembly in the snapshot's context
  lh.docInit(() => {
    // V8 puts the class back into every new context
    delete global.SharedArrayBuffer;

    if (!('WebAssembly' in global)) {
      global.WebAssembly = undefined;
      return;
    }

    // From a Response or a promise of one. V8 has these only where the embedder feeds it the bytes as they come;
    // here the module is compiled once they all have.
    const W = global.WebAssembly;

    const bytesOf = async (source, method) => {
      const r = await source;

      if (!(r instanceof global.Response)) {
        throw new TypeError(
          "Failed to execute '" + method +
            "' on 'WebAssembly': An argument must be provided, which must be a Response or Promise<Response> object"
        );
      }

      if (!r.ok) throw new TypeError("Failed to execute '" + method + "' on 'WebAssembly': HTTP status code is not ok");

      return r.arrayBuffer();
    };

    const add = (name, fn) => {
      if (typeof W[name] !== 'function') {
        Object.defineProperty(W, name, {
          value: fn,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
    };

    add('compileStreaming', {
      async compileStreaming(source) {
        return W.compile(await bytesOf(source, 'compileStreaming'));
      }
    }.compileStreaming);
    add('instantiateStreaming', {
      async instantiateStreaming(source, ...rest) {
        return W.instantiate(await bytesOf(source, 'instantiateStreaming'), rest[0]);
      }
    }.instantiateStreaming);
  });

  // Memory shared between threads is for cross-origin isolated pages, which none is here (crossOriginIsolated is
  // false): a page that finds the class takes it for threads it cannot have.
  delete global.SharedArrayBuffer;

  {
    const WindowCtor = function Window() { throw new TypeError('Illegal constructor'); };

    // Chrome's chain is window -> Window.prototype -> EventTarget.prototype: a prototype of its own, so the
    // EventTarget.prototype keeps its constructor
    const windowProto = Object.create(Object.getPrototypeOf(global));

    try {
      Object.setPrototypeOf(global, windowProto);
    } catch (e) { }

    WindowCtor.prototype = Object.getPrototypeOf(global) === windowProto ? windowProto : Object.getPrototypeOf(global);
    defProp(WindowCtor.prototype, 'constructor', { value: WindowCtor, writable: true, configurable: true });

    for (const [k, v] of [['TEMPORARY', 0], ['PERSISTENT', 1]]) {
      defProp(WindowCtor, k, { value: v, enumerable: true });
      defProp(WindowCtor.prototype, k, { value: v, enumerable: true });
    }

    defProp(global, 'Window', { value: WindowCtor, writable: true, configurable: true });

    // nodes share the global's prototype, so plain instanceof would match them; a frame's window (another realm) and a
    // cross-origin one are not instances of this Window in Chrome either
    defProp(WindowCtor, Symbol.hasInstance, { value: (o) => o === global, configurable: true });
  }
  defineHandlersOnWindow();

  function defineHandlersOnWindow() {
    const names = [
      'abort', 'afterprint', 'animationend', 'animationiteration', 'animationstart', 'beforeprint', 'beforeunload', 'blur', 'change',
      'click', 'contextmenu', 'dblclick', 'error', 'focus', 'hashchange', 'input', 'keydown', 'keypress', 'keyup', 'languagechange',
      'load', 'message', 'messageerror', 'mousedown', 'mousemove', 'mouseout', 'mouseover', 'mouseup', 'offline', 'online', 'pagehide',
      'pageshow', 'popstate', 'rejectionhandled', 'resize', 'scroll', 'storage', 'submit', 'transitionend', 'unhandledrejection',
      'unload', 'wheel', 'pointerdown', 'pointerup', 'pointermove', 'gamepadconnected', 'devicemotion', 'deviceorientation'
    ];

    const reset = Object.create(null);

    for (const n of names) {
      // until set, the body's attribute is the handler
      let handler = null;
      let assigned = false;

      const { get, set } = Object.getOwnPropertyDescriptor({
        get ['on' + n]() { return assigned ? handler : lh.bodyWindowHandler(n); },
        set ['on' + n](v) {
          handler = typeof v === 'function' ? v : null;
          assigned = true;
          lh.handlerSlot(global, n, handler !== null);
        }
      }, 'on' + n);

      defProp(global, 'on' + n, { get, set, configurable: true, enumerable: true });

      reset[n] = has => {
        handler = null;
        assigned = false;
        lh.handlerSlot(global, n, has);
      };
    }

    lh.bodyHandlerChanged = (n, has) => {
      if (reset[n]) reset[n](has);
    };
  }
})(globalThis);
