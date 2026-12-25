// DevTools agent of the inspected page, and the host objects of the browser's about: pages.
'use strict';
(function (global) {
  const lh = global.__yh;
  const stackFrames = lh.stackFrames;

  if (global.__yhWorker) return;

  // captured before page scripts run, so a page can't replace them
  const apply = Reflect.apply;
  const call = (fn, self, ...args) => apply(fn, self, args);
  const _String = String;
  const _Error = Error;
  const _Map = Map;
  const _Set = Set;
  const _Promise = Promise;
  const _RegExp = RegExp;
  const _Date = Date;
  const _WeakMap = WeakMap;
  const _WeakSet = WeakSet;
  const _ArrayBuffer = ArrayBuffer;
  const _DataView = DataView;
  const _Function = Function;
  const jsonStringify = JSON.stringify;
  const jsonParse = JSON.parse;
  const dateNow = Date.now;
  const objectKeys = Object.keys;
  const objectEntries = Object.entries;
  const objectValues = Object.values;
  const getProto = Object.getPrototypeOf;
  const getOwnDesc = Object.getOwnPropertyDescriptor;
  const objectIs = Object.is;
  const defineProp = Object.defineProperty;
  const getOwnNames = Object.getOwnPropertyNames;
  const objectProto = Object.prototype;
  const ownKeys = Reflect.ownKeys;
  const isArray = Array.isArray;
  const arrayFrom = Array.from;
  const isView = ArrayBuffer.isView;
  const hasOwn = Object.prototype.hasOwnProperty;
  const fnToString = Function.prototype.toString;
  const symToString = Symbol.prototype.toString;
  const arrSlice = Array.prototype.slice;
  const arrIncludes = Array.prototype.includes;
  const arrSort = Array.prototype.sort;
  const strSlice = String.prototype.slice;
  const strIndexOf = String.prototype.indexOf;
  const reExec = RegExp.prototype.exec;
  const promiseThen = Promise.prototype.then;
  const mapGet = Map.prototype.get;
  const mapSet = Map.prototype.set;
  const mapDelete = Map.prototype.delete;
  const mapClear = Map.prototype.clear;
  const mapKeys = Map.prototype.keys;
  const mapSize = getOwnDesc(Map.prototype, 'size').get;
  const mapIterNext = getProto(new Map().keys()).next;
  const setAdd = Set.prototype.add;
  const setHas = Set.prototype.has;

  // own data property, so no setter on the page's prototypes runs
  const def = (o, k, v) => {
    defineProp(o, k, { __proto__: null, value: v, writable: true, enumerable: true, configurable: true });
    return o;
  };

  const push = (a, v) => { def(a, a.length, v); };
  const slice = (s, a, b) => isArray(s) ? call(arrSlice, s, a, b) : call(strSlice, s, a, b);
  const exec = (re, s) => call(reExec, re, s);
  const has = (o, k) => call(hasOwn, o, k);
  const isIndex = k => _String(k >>> 0) === k;

  // no toJSON and no page getters: only own data properties are read
  function toJson(v, depth) {
    if (v === null || v === undefined) return 'null';

    const t = typeof v;
    if (t === 'string') return jsonStringify(v);
    if (t === 'number') return v === v && v !== Infinity && v !== -Infinity ? _String(v) : 'null';
    if (t === 'boolean') return v ? 'true' : 'false';
    if (t !== 'object' || (depth | 0) > 64) return 'null';

    let out = '';

    if (isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const d = getOwnDesc(v, i);
        out += (i ? ',' : '') + (d && has(d, 'value') ? toJson(d.value, (depth | 0) + 1) : 'null');
      }

      return '[' + out + ']';
    }

    const keys = objectKeys(v);

    for (let i = 0; i < keys.length; i++) {
      const d = getOwnDesc(v, keys[i]);
      if (!d || !has(d, 'value')) continue;

      const x = d.value;
      const tx = typeof x;
      if (x === undefined || tx === 'function' || tx === 'symbol' || tx === 'bigint') continue;

      out += (out ? ',' : '') + jsonStringify(keys[i]) + ':' + toJson(x, (depth | 0) + 1);
    }

    return '{' + out + '}';
  }

  lh.docInit(() => {
    if (/^about:devtools([?#]|$)/.test(lh.url())) {
      // items: {id, text, shortcut, disabled, checked}, {separator: true} or {header, text}; resolves with an id or 0
      const menus = new Map();
      let nextMenu = 1;

      global.DevToolsHost = {
        send(message) { lh.dtSend(String(message)); },
        command(name, arg) { lh.dtCommand(String(name), arg === undefined ? '' : String(arg)); },
        showContextMenu(items) {
          const id = nextMenu++;
          const list = Array.from(items || [], it => it.separator ? { separator: true } : {
            id: it.id | 0,
            text: String(it.text || ''),
            shortcut: it.shortcut ? String(it.shortcut) : '',
            disabled: !!it.disabled,
            header: !!it.header,
            checked: 'checked' in it ? !!it.checked : undefined,
          });

          return new Promise(resolve => {
            menus.set(id, resolve);
            lh.dtCommand('menu', JSON.stringify({ id, items: list }));
          });
        },
        copyText(text) { lh.dtCommand('copy', String(text)); },
        onmessage: null,
      };

      lh.dtHostMessage = json => {
        if (json.indexOf('{"hostMenu":') !== 0) return false;

        const m = JSON.parse(json);

        const resolve = menus.get(m.hostMenu);
        menus.delete(m.hostMenu);

        if (resolve) resolve(m.choice | 0);

        return true;
      };
    }
  });

  // the about: hosts only ask; the browser checks which page sent a command
  lh.docInit(() => {
    if (/^about:history([?#]|$)/.test(lh.url())) {
      const pages = new Map();
      let nextPage = 1;

      global.HistoryHost = {
        remove(time) { lh.dtCommand('history-remove', String(time)); },
        clear() { lh.dtCommand('history-clear', ''); },
        confirm(text, button) { return !!lh.confirm(String(text), String(button)); },
        query(q, offset, count) {
          const id = nextPage++;

          return new Promise(resolve => {
            pages.set(id, resolve);
            lh.dtCommand('history-query', JSON.stringify({ id, q: String(q || ''), offset: offset | 0, count: count | 0 }));
          });
        },
      };

      lh.dtHostMessage = json => {
        if (json.indexOf('{"historyPage":') !== 0) return false;

        const m = JSON.parse(json);

        const resolve = pages.get(m.historyPage);
        pages.delete(m.historyPage);

        if (resolve) resolve(m.data);

        return true;
      };
    }
  });

  lh.docInit(() => {
    if (/^about:bookmarks([?#]|$)/.test(lh.url())) {
      global.BookmarksHost = {
        remove(url) { lh.dtCommand('bookmarks-remove', String(url)); },
        onupdate: null,
      };

      lh.dtHostMessage = json => {
        if (json.indexOf('{"bookmarks":') !== 0) return false;

        const host = global.BookmarksHost;
        if (host && typeof host.onupdate === 'function') host.onupdate(JSON.parse(json).bookmarks);

        return true;
      };
    }
  });

  lh.docInit(() => {
    if (/^about:settings([?#]|$)/.test(lh.url())) {
      const dnsWaits = [];
      const adblockWaits = [];

      global.SettingsHost = {
        set(name, value) { lh.dtCommand('settings-set', String(name) + '=' + String(value)); },
        clear(what) { lh.dtCommand('settings-clear', String(what)); },
        confirm(text, button) { return !!lh.confirm(String(text), String(button)); },

        // the Secure DNS settings and what the resolver does now
        dns() {
          return new Promise(resolve => {
            dnsWaits.push(resolve);
            lh.dtCommand('settings-dns', '');
          });
        },

        // the content blocker's lists, their downloads and the filters in force
        adblock() {
          return new Promise(resolve => {
            adblockWaits.push(resolve);
            lh.dtCommand('settings-adblock', '');
          });
        },
      };

      lh.dtHostMessage = json => {
        if (json.indexOf('{"adblockState":') === 0) {
          const state = JSON.parse(json).adblockState;
          for (const resolve of adblockWaits.splice(0))
            resolve(state);
          return true;
        }

        if (json.indexOf('{"dnsState":') !== 0) return false;

        const state = JSON.parse(json).dnsState;
        for (const resolve of dnsWaits.splice(0))
          resolve(state);

        return true;
      };
    }
  });

  lh.docInit(() => {
    if (/^about:downloads([?#]|$)/.test(lh.url())) {
      global.DownloadsHost = {
        // open, folder, pause, resume, cancel, retry, remove (take an id); clear, openfolder
        command(name, id) { lh.dtCommand('dl-' + String(name), id === undefined ? '' : String(id)); },
        confirm(text, button) { return !!lh.confirm(String(text), String(button)); },
        onupdate: null,
      };

      lh.dtHostMessage = json => {
        if (json.indexOf('{"downloads":') !== 0) return false;

        const host = global.DownloadsHost;
        if (host && typeof host.onupdate === 'function') host.onupdate(JSON.parse(json).downloads);

        return true;
      };
    }
  });

  lh.docInit(() => {
    if (/^about:print([?#]|$)/.test(lh.url())) {
      global.PrintHost = {
        // init, caps (printer name or 'pdf'), preview, go, system (settings as JSON), cancel
        command(name, arg) {
          lh.dtCommand('print-' + String(name), arg === undefined ? '' : (typeof arg === 'string' ? arg : call(jsonStringify, JSON, arg)));
        },
        onmessage: null,
      };

      lh.dtHostMessage = json => {
        if (json.indexOf('{"print') !== 0) return false;

        const host = global.PrintHost;
        if (host && typeof host.onmessage === 'function') host.onmessage(JSON.parse(json));

        return true;
      };
    }
  });

  lh.docInit(() => {
    if (/^about:newtab([?#]|$)/.test(lh.url())) {
      global.NewTabHost = {
        // [{u: address, n: name}]
        save(list) { lh.dtCommand('newtab-shortcuts', call(jsonStringify, JSON, list)); },
      };
    }
  });

  const objects = new _Map();
  const objectIds = new _Map();
  let nextObjectId = 1;
  const MAX_OBJECTS = 20000;

  function objectOf(id) {
    return call(mapGet, objects, id);
  }

  function forgetObjects() {
    call(mapClear, objects);
    call(mapClear, objectIds);
  }

  function idOf(v) {
    let id = call(mapGet, objectIds, v);
    if (id) return id;

    id = nextObjectId++;
    call(mapSet, objects, id, v);
    call(mapSet, objectIds, v, id);

    // forget the oldest so a console.log in a loop doesn't keep everything alive
    if (call(mapSize, objects) > MAX_OBJECTS) {
      const first = call(mapIterNext, call(mapKeys, objects)).value;
      call(mapDelete, objectIds, call(mapGet, objects, first));
      call(mapDelete, objects, first);
    }

    return id;
  }

  function safe(fn, def) {
    try {
      return fn();
    } catch (e) {
      return def;
    }
  }

  function str(v, def) {
    return safe(() => _String(v), def === undefined ? '' : def);
  }

  function subtypeOf(v) {
    if (isArray(v)) return 'array';
    if (global.Node && safe(() => v instanceof global.Node, false)) return 'node';
    if (safe(() => v instanceof _Error, false)) return 'error';
    if (safe(() => v instanceof _RegExp, false)) return 'regexp';
    if (safe(() => v instanceof _Date, false)) return 'date';
    if (safe(() => v instanceof _Map, false)) return 'map';
    if (safe(() => v instanceof _Set, false)) return 'set';
    if (safe(() => v instanceof _WeakMap, false)) return 'weakmap';
    if (safe(() => v instanceof _WeakSet, false)) return 'weakset';
    if (safe(() => v instanceof _Promise, false)) return 'promise';
    if (isView(v) && !safe(() => v instanceof _DataView, false)) return 'typedarray';
    if (safe(() => v instanceof _ArrayBuffer, false)) return 'arraybuffer';
    if (global.NodeList && (safe(() => v instanceof global.NodeList, false) || safe(() => v instanceof global.HTMLCollection, false))) {
      return 'array';
    }

    return '';
  }

  function classNameOf(v) {
    return safe(() => {
      const tag = v[Symbol.toStringTag];
      if (typeof tag === 'string' && tag) return tag;

      const c = getProto(v);
      if (c === null) return 'Object';

      const name = c.constructor && c.constructor.name;

      return typeof name === 'string' && name ? name : 'Object';
    }, 'Object');
  }

  function nodeDescription(n) {
    return safe(() => {
      if (n.nodeType === 1) {
        let s = str(n.localName);
        if (n.id) s += '#' + str(n.id);

        const attr = n.getAttribute('class');
        const cls = attr === null || attr === undefined ? '' : str(attr);

        let dots = '';
        let gap = true;

        for (let i = 0; i < cls.length; i++) {
          const c = cls[i];
          if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f') {
            gap = true;
            continue;
          }

          if (gap) dots += '.';
          gap = false;
          dots += c;
        }

        return s + dots;
      }

      return str(n.nodeName);
    }, 'Node');
  }

  function errorDescription(e) {
    const head = safe(
      () => str(e.name || 'Error', 'Error') + (e.message !== undefined && e.message !== '' ? ': ' + str(e.message) : ''),
      'Error'
    );

    let stack = str(safe(() => stackFrames(e.stack), ''));

    if (stack[stack.length - 1] === '\n') stack = slice(stack, 0, -1);

    return stack ? head + '\n' + stack : head;
  }

  function firstLine(s) {
    const i = call(strIndexOf, s, '\n');
    return i < 0 ? s : slice(s, 0, i);
  }

  function lines(s) {
    const out = [];
    for (let start = 0; ;) {
      const i = call(strIndexOf, s, '\n', start);
      if (i < 0) {
        push(out, slice(s, start));
        return out;
      }

      push(out, slice(s, start, i));
      start = i + 1;
    }
  }

  function functionDescription(f) {
    const src = safe(() => call(fnToString, f), 'function');
    return src.length > 2000 ? slice(src, 0, 2000) + '…' : src;
  }

  function describe(v, subtype, className) {
    switch (subtype) {
      case 'array': return className + '(' + (safe(() => v.length, 0) | 0) + ')';
      case 'typedarray': return className + '(' + (safe(() => v.length, 0) | 0) + ')';
      case 'node': return nodeDescription(v);
      case 'error': return errorDescription(v);
      case 'regexp': return str(v);
      case 'date': return str(safe(() => v.toString(), 'Invalid Date'), 'Invalid Date');
      case 'map':
      case 'set': return className + '(' + (safe(() => v.size, 0) | 0) + ')';
      case 'arraybuffer': return 'ArrayBuffer(' + (safe(() => v.byteLength, 0) | 0) + ')';
      case 'promise': return 'Promise';
    }

    return className;
  }

  function previewValue(v) {
    const t = typeof v;

    if (v === null) return { type: 'object', subtype: 'null', value: 'null' };

    if (t === 'string') return { type: 'string', value: v.length > 100 ? slice(v, 0, 100) + '…' : v };
    if (t === 'object') {
      const subtype = subtypeOf(v);
      const className = classNameOf(v);

      let d = describe(v, subtype, className);

      if (subtype === 'error') d = firstLine(d);
      if (!subtype && className === 'Object') d = '{…}';
      if (subtype === 'array' && className === 'Array') d = 'Array(' + (safe(() => v.length, 0) | 0) + ')';

      return { type: 'object', subtype, value: d };
    }

    if (t === 'function') return { type: 'function', value: 'ƒ' };
    if (t === 'bigint') return { type: 'bigint', value: str(v) + 'n' };
    if (t === 'symbol') return { type: 'symbol', value: call(symToString, v) };

    return { type: t, value: objectIs(v, -0) ? '-0' : _String(v) };
  }

  function preview(v, subtype) {
    const props = [];

    let overflow = false;
    const max = subtype === 'array' || subtype === 'typedarray' ? 100 : 5;

    const add = (name, value) => {
      if (props.length >= max) {
        overflow = true;
        return false;
      }

      push(props, def(previewValue(value), 'name', str(name)));
      return true;
    };

    safe(() => {
      if (subtype === 'map') {
        for (const [k, val] of v)
          if (!add(previewValue(k).value, val)) break;
      } else if (subtype === 'set') {
        let i = 0;
        for (const val of v)
          if (!add(i++, val)) break;
      } else if (subtype === 'promise') {
        const st = lh.dtPromise(v);
        if (st) {
          push(props, { name: '[[PromiseState]]', type: 'string', value: ['pending', 'fulfilled', 'rejected'][st[0]] });
          if (st[0]) push(props, def(previewValue(st[1]), 'name', '[[PromiseResult]]'));
        }
      } else if (subtype === 'array' || subtype === 'typedarray') {
        const n = v.length;
        for (let i = 0; i < n; i++)
          if (!add(i, v[i])) break;

        const keys = objectKeys(v);
        for (let i = 0; i < keys.length; i++)
          if (!isIndex(keys[i]))
            if (!add(keys[i], v[keys[i]])) break;
      } else {
        const keys = objectKeys(v);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          const d = getOwnDesc(v, k);
          if (d && !has(d, 'value')) {
            if (props.length >= max) {
              overflow = true;
              break;
            }
            push(props, { name: k, type: 'accessor', value: '(...)' });
            continue;
          }

          if (!add(k, v[k])) break;
        }
      }
    }, null);

    return { overflow, properties: props };
  }

  function remote(v, withPreview) {
    const t = typeof v;

    if (v === null) return { type: 'object', subtype: 'null', description: 'null' };
    if (t === 'undefined') return { type: 'undefined', description: 'undefined' };
    if (t === 'string') return { type: 'string', value: v.length > 100000 ? slice(v, 0, 100000) + '…' : v };
    if (t === 'number') return { type: 'number', description: objectIs(v, -0) ? '-0' : _String(v) };
    if (t === 'boolean') return { type: 'boolean', description: v ? 'true' : 'false' };
    if (t === 'bigint') return { type: 'bigint', description: str(v) + 'n' };
    if (t === 'symbol') return { type: 'symbol', description: call(symToString, v), objectId: idOf(v) };

    const id = idOf(v);

    if (t === 'function') {
      const name = safe(() => v.name, '');

      return {
        type: t,
        objectId: id,
        className: 'Function',
        description: functionDescription(v),
        name: typeof name === 'string' ? name : ''
      };
    }

    const subtype = subtypeOf(v);
    const className = classNameOf(v);
    const r = { type: t, objectId: id, subtype, className, description: describe(v, subtype, className) };

    if (subtype === 'node') {
      def(r, 'nodeId', lh.dtNodeId(v) | 0);

      const nodeType = safe(() => v.nodeType, 1) | 0;
      def(r, 'nodeType', nodeType);

      if (nodeType === 3 || nodeType === 8) def(r, 'text', str(safe(() => v.data, '')));
    }

    if (withPreview && subtype !== 'node') def(r, 'preview', preview(v, subtype));

    return r;
  }

  function getProperties(p) {
    const obj = objectOf(p.objectId);

    if (obj === undefined || obj === null) return { result: [], internal: [] };

    const result = [];
    const internal = [];
    const seen = new _Set();

    const see = k => { call(setAdd, seen, k); };

    safe(() => {
      const keys = ownKeys(obj);
      const arrayLike = isArray(obj) || isView(obj);
      const limit = 5000;

      for (let i = 0; i < keys.length && result.length < limit; i++) {
        const k = keys[i];
        const name = typeof k === 'symbol' ? call(symToString, k) : k;

        if (arrayLike && name === 'length') continue;

        see(k);

        const d = getOwnDesc(obj, k);
        if (!d) continue;

        if (has(d, 'value')) push(result, { name, value: remote(d.value, false), enumerable: !!d.enumerable });
        else push(result, { name, accessor: true, enumerable: !!d.enumerable, key: idOf(k) });
      }

      if (arrayLike) push(result, { name: 'length', value: remote(obj.length, false), enumerable: false });
    }, null);

    safe(() => {
      if (typeof obj !== 'object' || obj === objectProto) return;

      let proto = getProto(obj);

      while (proto && proto !== objectProto) {
        const keys = ownKeys(proto);

        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];

          if (call(setHas, seen, k) || k === 'constructor' || typeof k === 'symbol') continue;

          const d = getOwnDesc(proto, k);
          if (!d || !has(d, 'get') || !d.get) continue;

          see(k);
          push(result, { name: k, accessor: true, enumerable: false, key: idOf(k), inherited: true });
        }

        proto = getProto(proto);
      }
    }, null);

    safe(() => {
      const sub = subtypeOf(obj);

      if (sub === 'map' || sub === 'set') {
        const entries = [];
        for (const e of obj)
          push(entries, sub === 'map' ? { key: e[0], value: e[1] } : { value: e });

        push(internal, { name: '[[Entries]]', value: remote(entries, false) });
      }

      if (sub === 'promise') {
        const st = lh.dtPromise(obj);
        if (st) {
          push(internal, { name: '[[PromiseState]]', value: remote(['pending', 'fulfilled', 'rejected'][st[0]]) });
          if (st[0]) push(internal, { name: '[[PromiseResult]]', value: remote(st[1], true) });
        }
      }

      push(internal, { name: '[[Prototype]]', value: remote(getProto(obj), false) });
    }, null);

    return { result, internal };
  }

  function getProperty(p) {
    const obj = objectOf(p.objectId);
    const key = objectOf(p.key);

    if (obj === undefined || key === undefined) return { result: remote(undefined) };

    try {
      return { result: remote(obj[key], true) };
    } catch (e) {
      return { exception: remote(e, true), text: 'Uncaught ' + firstLine(errorDescription(e)) };
    }
  }

  const levels = ['log', 'info', 'warning', 'error', 'debug'];

  function callerFrame(skip) {
    const frames = lines(str(safe(() => new _Error().stack, '')));

    for (let i = skip; i < frames.length; i++) {
      const m = exec(/\(?((?:https?|file|blob|data|about):[^\s()]*?|<[^>]+>):(\d+)(?::(\d+))?\)?\s*$/, frames[i]);

      if (!m) continue;

      if (m[1] === 'dom.js' || m[1] === '<console>') continue;

      return { url: m[1], line: +m[2] };
    }

    return null;
  }

  function dtConsole(level, type, args, text) {
    const msg = { level: levels[level] || 'log', type: str(type), text: str(text), time: dateNow() };

    const n = args.length | 0;
    if (n) {
      const list = [];
      for (let i = 0; i < n; i++)
        push(list, remote(args[i], true));

      def(msg, 'args', list);
    }

    const frame = callerFrame(3);

    if (frame) {
      def(msg, 'url', frame.url);
      def(msg, 'line', frame.line);
    }

    if (type === 'trace') {
      const frames = lines(str(safe(() => new _Error().stack, '')));

      let stack = '';
      for (let i = 3; i < frames.length; i++)
        stack += (i > 3 ? '\n' : '') + frames[i];

      def(msg, 'stack', stack);
    }

    if (type === 'table' && n && args[0] && typeof args[0] === 'object') def(msg, 'table', tableOf(args[0], args[1]));

    lh.log(level, text, toJson(msg));
  }

  function tableOf(data, columns) {
    return safe(() => {
      const rows = [];
      const cols = [];

      const addCol = c => {
        if (!call(arrIncludes, cols, c)) push(cols, c);
      };

      const wanted = c => !columns || !isArray(columns) || call(arrIncludes, columns, c);

      let entries;

      if (safe(() => data instanceof _Map, false)) {
        entries = [];
        for (const e of data) {
          if (entries.length >= 500) break;
          push(entries, [e[0], e[1]]);
        }
      } else {
        entries = slice(objectEntries(data), 0, 500);
      }

      for (let i = 0; i < entries.length; i++) {
        const key = entries[i][0];
        const row = entries[i][1];
        const cells = {};

        if (row !== null && typeof row === 'object') {
          const keys = objectKeys(row);
          for (let j = 0; j < keys.length; j++) {
            const c = keys[j];
            if (!wanted(c)) continue;
            addCol(c);
            def(cells, c, previewValue(row[c]).value);
          }
        } else {
          addCol('Value');
          def(cells, 'Value', previewValue(row).value);
        }

        push(rows, { index: str(key), cells });
      }

      return { columns: cols, rows };
    }, null);
  }

  let lastResult;
  let selectedNodes = [];

  function commandLineApi() {
    const doc = global.document;

    const api = {
      $: (sel, root) => (root || doc).querySelector(sel),
      $$: (sel, root) => arrayFrom((root || doc).querySelectorAll(sel)),
      $_: lastResult,
      clear: () => { lh.dtEvent(toJson({ method: 'Console.cleared', params: {} })); },

      copy: v => {
        let text = typeof v === 'string' ? v : safe(() => jsonStringify(v, null, 2), undefined);

        if (typeof text !== 'string') text = str(v);

        lh.dtEvent(toJson({ method: 'Runtime.copy', params: { text } }));
      },

      inspect: v => {
        if (v && safe(() => v instanceof global.Node, false)) {
          lh.dtEvent(toJson({ method: 'DOM.inspect', params: { nodeId: lh.dtNodeId(v) | 0 } }));
        }

        return v;
      },

      keys: o => objectKeys(o),
      values: o => objectValues(o),
      dir: o => global.console.dir(o),
      table: (d, c) => global.console.table(d, c),
    };

    for (let i = 0; i < 5; i++)
      api['$' + i] = selectedNodes[i] ? lh.dtNode(selectedNodes[i]) : undefined;

    return api;
  }

  // $, $$, copy() and the rest stay defined while any console evaluation, including one paused at an await, is running
  let apiUsers = 0;
  let apiAdded = [];

  function releaseApi() {
    if (--apiUsers > 0) return;

    // not one the expression gave a value of its own ($ = ...)
    for (let i = 0; i < apiAdded.length; i++)
      if (global[apiAdded[i][0]] === apiAdded[i][1]) delete global[apiAdded[i][0]];

    apiAdded = [];
  }

  function withApi(fn, untilSettled) {
    if (apiUsers++ === 0) {
      const api = commandLineApi();
      const names = objectKeys(api);

      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (has(global, name)) continue;

        defineProp(global, name, { __proto__: null, value: api[name], configurable: true, writable: true, enumerable: false });
        push(apiAdded, [name, api[name]]);
      }
    }

    let pending = false;

    try {
      const r = fn();
      if (untilSettled && safe(() => r instanceof _Promise, false)) {
        pending = true;
        call(promiseThen, r, releaseApi, releaseApi);
      }

      return r;
    } finally {
      if (!pending) releaseApi();
    }
  }

  let nextEvalId = 1;

  function evaluate(p) {
    if (isArray(p.selected)) selectedNodes = p.selected;

    let code = str(p.expression || '');

    // {a: 1} typed alone is an object, not a block
    if (exec(/^\s*\{/, code) && !exec(/;\s*$/, code)) {
      // not new Function: it fails under a CSP without 'unsafe-eval'
      if (lh.dtCompiles('(' + code + ')')) code = '(' + code + ')';
    }

    const async = !!exec(/\bawait\b/, code);

    try {
      const value = withApi(() => lh.dtEval(code, async), async);

      if (async && safe(() => value instanceof _Promise, false)) {
        const evalId = nextEvalId++;

        value.then(r => {
          lastResult = r && r.value;
          lh.dtEvent(toJson({ method: 'Runtime.asyncResult', params: { evalId, result: remote(lastResult, true) } }));
        }, e => {
          lh.dtEvent(toJson({
            method: 'Runtime.asyncResult',
            params: { evalId, exception: remote(e, true), text: 'Uncaught ' + firstLine(errorDescription(e)) }
          }));
        });

        return { pending: evalId };
      }

      if (!p.silent) lastResult = value;

      return { result: remote(value, true) };
    } catch (e) {
      return { exception: remote(e, true), text: 'Uncaught ' + firstLine(errorDescription(e)) };
    }
  }

  function completions(p) {
    const expr = str(p.expression || '');

    let obj = global;

    if (expr) {
      try {
        obj = withApi(() => lh.dtEval(expr, false));
      } catch (e) {
        return { names: [] };
      }
    }

    const seen = new _Set();
    const names = [];

    const add = k => {
      if (typeof k === 'string' && !call(setHas, seen, k)) {
        call(setAdd, seen, k);
        push(names, k);
      }
    };

    safe(() => {
      for (let o = obj === null || obj === undefined ? null : Object(obj); o && names.length < 2000; o = getProto(o)) {
        const keys = getOwnNames(o);

        for (let i = 0; i < keys.length; i++)
          if (exec(/^[A-Za-z_$][\w$]*$/, keys[i])) add(keys[i]);
      }
    }, null);

    if (!expr) {
      const keys = objectKeys(commandLineApi());

      for (let i = 0; i < keys.length; i++)
        add(keys[i]);
    }

    call(arrSort, names);

    return { names };
  }

  // DOM edits from the tools go through the DOM API, so observers and scripts see them
  function nodeOf(p) {
    const n = lh.dtNode(p.nodeId);

    if (!n) throw new _Error('Node not found');

    return n;
  }

  // matches Chrome's "Copy selector"
  function cssPath(el) {
    const parts = [];
    const doc = global.document;
    const ident = /^-?[A-Za-z_][\w-]*$/;

    for (; el && el.nodeType === 1; el = el.parentElement) {
      const tag = el.localName;
      const id = el.getAttribute('id');

      if (id && exec(ident, id) && safe(() => doc.querySelectorAll('#' + id).length, 0) === 1) {
        parts.unshift('#' + id);
        break;
      }

      const parent = el.parentElement;
      let part = tag;

      if (parent && tag !== 'body' && tag !== 'head') {
        const sibs = arrayFrom(parent.children);
        if (sibs.filter(s => s.localName === tag).length > 1) {
          const classes = str(el.getAttribute('class') || '').trim().split(/\s+/).filter(c => exec(ident, c));
          const unique = classes.find(c => sibs.filter(s => s.classList && s.classList.contains(c)).length === 1);

          part += unique ? '.' + unique : ':nth-child(' + (sibs.indexOf(el) + 1) + ')';
        }
      }

      parts.unshift(part);

      if (tag === 'body' || tag === 'head') break;
    }

    return parts.join(' > ');
  }

  function xPath(n) {
    const parts = [];

    for (; n && (n.nodeType === 1 || n.nodeType === 3 || n.nodeType === 8); n = n.parentNode) {
      if (n.nodeType === 1) {
        const id = n.getAttribute('id');
        if (id && !/"/.test(id)) {
          parts.unshift('//*[@id="' + id + '"]');
          return parts.join('/');
        }
      }

      const name = n.nodeType === 1
        ? n.localName
        : n.nodeType === 3 ? 'text()' : 'comment()';

      const same = n.parentNode
        ? arrayFrom(n.parentNode.childNodes)
          .filter(s => s.nodeType === n.nodeType && (n.nodeType !== 1 || s.localName === n.localName))
        : [n];

      parts.unshift(same.length > 1 ? name + '[' + (same.indexOf(n) + 1) + ']' : name);
    }

    return '/' + parts.join('/');
  }

  function storageOf(name) {
    return name === 'session' ? global.sessionStorage : global.localStorage;
  }

  const methods = {
    __proto__: null,

    attach() {
      lh.dtConsole = dtConsole;
      return {};
    },

    detach() {
      delete lh.dtConsole;
      forgetObjects();
      return {};
    },

    evaluate,
    completions,
    getProperties,
    getProperty,

    release() {
      forgetObjects();
      return {};
    },

    setAttribute(p) {
      nodeOf(p).setAttribute(p.name, p.value);
      return {};
    },

    removeAttribute(p) {
      nodeOf(p).removeAttribute(p.name);
      return {};
    },

    setAttributesText(p) {
      // p.text is attributes as typed in the tree: name="value" ...
      const n = nodeOf(p);
      const tmp = global.document.createElement('div');
      tmp.innerHTML = '<span ' + p.text + '></span>';
      const parsed = tmp.firstChild;

      if (p.name) n.removeAttribute(p.name);

      const attrs = parsed ? arrayFrom(parsed.attributes) : [];

      for (let i = 0; i < attrs.length; i++)
        n.setAttribute(attrs[i].name, attrs[i].value);

      return {};
    },

    setText(p) {
      nodeOf(p).data = p.text;
      return {};
    },

    getOuterHTML(p) {
      const n = nodeOf(p);
      return { html: n.nodeType === 1 ? n.outerHTML : n.textContent };
    },

    setOuterHTML(p) {
      nodeOf(p).outerHTML = p.html;
      return {};
    },

    remove(p) {
      nodeOf(p).remove();
      return {};
    },

    duplicate(p) {
      const n = nodeOf(p);

      n.after(n.cloneNode(true));
      return {};
    },

    toggleHidden(p) {
      const s = nodeOf(p).style;
      const hidden = s.getPropertyValue('visibility') !== 'hidden';

      if (hidden) s.setProperty('visibility', 'hidden', 'important');
      else s.removeProperty('visibility');

      return { hidden };
    },

    nodePaths(p) {
      let n = nodeOf(p);
      if (n.nodeType !== 1) n = n.parentElement || n;

      return { selector: cssPath(n), jsPath: 'document.querySelector(' + jsonStringify(cssPath(n)) + ')', xpath: xPath(nodeOf(p)) };
    },

    storeGlobal(p) {
      const v = p.nodeId ? nodeOf(p) : objectOf(p.objectId);

      let i = 1;
      while (has(global, 'temp' + i))
        i++;

      def(global, 'temp' + i, v);

      return { name: 'temp' + i, result: remote(v, true) };
    },

    copyValue(p) {
      const v = p.nodeId ? nodeOf(p) : objectOf(p.objectId);

      if (v && safe(() => v instanceof global.Node, false)) return { text: str(v.nodeType === 1 ? v.outerHTML : v.textContent) };

      let text = typeof v === 'string' ? v : safe(() => jsonStringify(v, null, 2), undefined);
      if (typeof text !== 'string') text = str(v);

      return { text };
    },

    storage() {
      const dump = s => safe(() => {
        const out = [];
        const n = s.length | 0;

        for (let i = 0; i < n; i++) {
          const k = s.key(i);
          if (k === null || k === undefined) continue;

          const v = s.getItem(k);
          push(out, [str(k), v === null || v === undefined ? '' : str(v)]);
        }

        return out;
      }, []);

      return { local: dump(global.localStorage), session: dump(global.sessionStorage) };
    },

    storageSet(p) {
      storageOf(p.storage).setItem(p.key, p.value);
      return {};
    },

    storageRemove(p) {
      storageOf(p.storage).removeItem(p.key);
      return {};
    },

    storageClear(p) {
      storageOf(p.storage).clear();
      return {};
    },
  };

  lh.devtoolsAgent = function (method, params) {
    const fn = methods[method];

    if (typeof fn !== 'function') return toJson({ error: 'Unknown method ' + str(method) });

    try {
      const r = fn(params ? jsonParse(params) : {});
      return r && typeof r === 'object' ? toJson(r) : '{}';
    } catch (e) {
      return toJson({ error: str(safe(() => e && e.message || e, 'error'), 'error') });
    }
  };
})(globalThis);
