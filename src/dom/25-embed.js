// window.yurba, the bridge between a view embedded with YurbaEmbed and its game.
'use strict';
(function (global) {
  const lh = global.__yh;

  const listeners = new Map();
  const requests = new Map();

  const yurba = {
    send(type, data) {
      if (arguments.length < 1) throw new TypeError("yurba.send(): 1 argument required, but only 0 present");

      lh.embedSend(String(type), data === undefined ? '' : JSON.stringify(data));
    },
    request(type, data) {
      if (arguments.length < 1) return Promise.reject(new TypeError("yurba.request(): 1 argument required, but only 0 present"));

      return new Promise((resolve, reject) => {
        // the answer always arrives in a later task, so storing the id afterwards is safe
        const id = lh.embedRequest(String(type), data === undefined ? '' : JSON.stringify(data));
        requests.set(id, { resolve, reject });
      });
    },
    on(type, fn) {
      if (typeof fn !== 'function') throw new TypeError('yurba.on(): the listener is not a function');

      type = String(type);
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    off(type, fn) {
      const list = listeners.get(String(type));
      if (!list) return;

      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };

  const parseData = json => {
    try {
      return json === '' ? undefined : JSON.parse(json);
    } catch (e) {
      return json;
    }
  };

  // binary data travels as {$bytes: base64} both ways
  const toBase64 = (bytes) => lh.b64.encode(bytes);
  const fromBase64 = (text) => lh.b64.decode(text) || new Uint8Array(0);

  const toWire = (v, depth = 0) => {
    if (v === null || typeof v !== 'object' || depth > 64) return v;
    if (v instanceof ArrayBuffer) return { $bytes: toBase64(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) return { $bytes: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    if (typeof v.toJSON === 'function') return v;
    if (Array.isArray(v)) return v.map((x) => toWire(x, depth + 1));

    const out = {};
    for (const k of Object.keys(v))
      out[k] = toWire(v[k], depth + 1);

    return out;
  };

  const fromWire = (v, depth = 0) => {
    if (v === null || typeof v !== 'object' || depth > 64) return v;
    if (Array.isArray(v)) return v.map((x) => fromWire(x, depth + 1));

    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === '$bytes' && typeof v.$bytes === 'string') return fromBase64(v.$bytes);

    for (const k of keys)
      v[k] = fromWire(v[k], depth + 1);

    return v;
  };

  const nativePath = (path) => new Proxy(function () { }, {
    get(_, key) {
      if (typeof key !== 'string' || key === 'then' || key === 'toJSON') return undefined;
      return nativePath(path ? path + '.' + key : key);
    },
    apply(_, __, args) {
      if (!path) return Promise.reject(new TypeError('yurba.native is not a function'));
      return yurba.request('yurba.native', { name: path, args: args.map((a) => toWire(a)) }).then((r) => fromWire(r));
    },
  });

  yurba.native = nativePath('');

  lh.embedReceive = (type, json) => {
    const data = parseData(json);

    const run = (fn, ...args) => {
      try {
        fn(...args);
      } catch (e) {
        lh.reportError ? lh.reportError(e) : console.error(e);
      }
    };

    for (const fn of (listeners.get(type) || []).slice())
      run(fn, data);

    for (const fn of (listeners.get('*') || []).slice())
      run(fn, data, type);

    if (global.dispatchEvent && global.CustomEvent) lh.dispatch(global, new CustomEvent('yurba', { detail: { type, data } }));
  };

  lh.embedRespond = (id, ok, json) => {
    const r = requests.get(id);
    if (!r) return;

    requests.delete(id);

    if (!ok) {
      r.reject(new Error(json));
      return;
    }

    r.resolve(parseData(json));
  };

  // <select> popup for games that don't draw their own
  let openList = null;

  lh.embedSelect = (select) => {
    if (openList) openList.close();

    const doc = select.ownerDocument;
    const options = Array.from(select.options || []);
    if (!options.length) return;

    const r = select.getBoundingClientRect();
    const cs = global.getComputedStyle(select);

    const rgb = (cs.color.match(/\d+(\.\d+)?/g) || ['0', '0', '0']).map(Number);
    const dark = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) > 140;

    const bg = dark ? '#1f2333' : '#ffffff';
    const fg = dark ? '#eef0f8' : '#111111';
    const hi = dark ? '#3b54d6' : '#cfe0ff';

    const host = doc.createElement('div');
    const root = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : host;
    const box = doc.createElement('div');

    const itemHeight = Math.max(20, Math.round(parseFloat(cs.fontSize) * 1.6) || 24);
    const height = Math.min(options.length * itemHeight + 8, 300);

    const below = global.innerHeight - r.bottom;
    const top = below >= height || below >= r.top ? r.bottom + 2 : Math.max(0, r.top - height - 2);

    box.style.cssText = `position: fixed; left: ${r.left}px; top: ${top}px; min-width: ${r.width}px; max-height: 300px;
    overflow-y: auto; box-sizing: border-box; padding: 4px 0; margin: 0; z-index: 2147483647; background: ${bg}; color: ${fg};
    font: ${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}; border: 1px solid rgba(128,128,128,.5);
    border-radius: 6px; box-shadow: 0 6px 18px rgba(0,0,0,.35); cursor: default; user-select: none; text-align: left;`;

    let current = select.selectedIndex;
    const items = options.map((opt, i) => {
      const item = doc.createElement('div');
      item.textContent = opt.label || opt.text || ' ';
      const disabled = opt.disabled || (opt.parentElement && opt.parentElement.tagName === 'OPTGROUP' && opt.parentElement.disabled);
      item.style.cssText = `padding: 0 12px; height: ${itemHeight}px; line-height: ${itemHeight}px; white-space: nowrap;` +
        (disabled ? 'opacity: .45;' : '');

      if (!disabled) {
        lh.listen(item, 'mouseenter', () => {
          current = i;
          paint();
        });

        lh.listen(item, 'mousedown', (e) => e.preventDefault());
        lh.listen(item, 'click', () => choose(i));
      }

      box.appendChild(item);
      return { item, disabled };
    });

    const paint = () => items.forEach((x, i) => { x.item.style.background = i === current ? hi : 'transparent'; });

    const choose = (i) => {
      close();

      if (select.selectedIndex !== i) {
        select.selectedIndex = i;
        lh.dispatch(select, new Event('input', { bubbles: true }));
        lh.dispatch(select, new Event('change', { bubbles: true }));
      }

      select.focus();
    };

    const outside = (e) => {
      if (e.target !== host && !host.contains(e.target)) close();
    };

    const keys = (e) => {
      const step = (d) => {
        for (let i = current + d; i >= 0 && i < items.length; i += d)
          if (!items[i].disabled) {
            current = i;
            break;
          }

        paint();
        items[current] && items[current].item.scrollIntoView && items[current].item.scrollIntoView({ block: 'nearest' });
      };

      if (e.key === 'ArrowDown') step(1);
      else if (e.key === 'ArrowUp') step(-1);
      else if (e.key === 'Enter' || e.key === ' ') {
        if (current >= 0 && !items[current].disabled) choose(current);
      } else if (e.key === 'Escape' || e.key === 'Tab') close();
      else return;

      e.preventDefault();
      e.stopPropagation();
    };

    const close = () => {
      if (openList !== list) return;

      openList = null;
      lh.unlisten(doc, 'mousedown', outside, true);
      lh.unlisten(doc, 'keydown', keys, true);
      lh.unlisten(global, 'blur', close);

      host.remove();
    };

    const list = { close };
    openList = list;

    root.appendChild(box);
    paint();
    (doc.body || doc.documentElement).appendChild(host);

    lh.listen(doc, 'mousedown', outside, true);
    lh.listen(doc, 'keydown', keys, true);
    lh.listen(global, 'blur', close);
  };

  // natives can't run at the top level while the startup snapshot is built
  lh.docInit(() => {
    if (!lh.embedded()) return;

    Object.defineProperty(global, 'yurba', { value: Object.freeze(yurba), writable: false, enumerable: false, configurable: false });
  });
})(globalThis);
