// Native DOM members: the accessors and methods pages use in hot loops (tree walks, attributes) become native functions
// (lh.fastMember, js_engine.cpp) in place of the JavaScript ones, each with what it replaced as its fallback for what
// it doesn't answer itself (shadow trees, other receivers, odd arguments, errors). Last of the files: the replaced
// member is the finished one (conform's dispatcher, the guards, the arity check), and the property keeps its place
// in Chrome's order and its flags; only the function changes, to a built-in as Chrome's is.
'use strict';
(function (global) {
  const lh = global.__yh;
  if (global.__yhWorker || typeof lh.fastMember !== 'function' || typeof global.Node !== 'function') return;

  const getOwn = Object.getOwnPropertyDescriptor;
  const define = Object.defineProperty;
  const protoOf = Object.getPrototypeOf;

  // [interface, member, 'get' or 'method', native id, true: the native ignores the receiver]
  const MEMBERS = [
    ['Node', 'nodeType', 'get', 'nodeType'],
    ['Node', 'isConnected', 'get', 'isConnected'],
    ['Node', 'parentNode', 'get', 'parentNode'],
    ['Node', 'parentElement', 'get', 'parentElement'],
    ['Node', 'nextSibling', 'get', 'nextSibling'],
    ['Node', 'previousSibling', 'get', 'previousSibling'],
    ['Node', 'firstChild', 'get', 'firstChild'],
    ['Node', 'lastChild', 'get', 'lastChild'],
    ['Element', 'nextElementSibling', 'get', 'nextElementSibling'],
    ['Element', 'previousElementSibling', 'get', 'previousElementSibling'],
    ['CharacterData', 'nextElementSibling', 'get', 'nextElementSibling'],
    ['CharacterData', 'previousElementSibling', 'get', 'previousElementSibling'],
    ['Element', 'firstElementChild', 'get', 'firstElementChild'],
    ['Element', 'lastElementChild', 'get', 'lastElementChild'],
    ['DocumentFragment', 'firstElementChild', 'get', 'firstElementChild'],
    ['DocumentFragment', 'lastElementChild', 'get', 'lastElementChild'],
    ['Element', 'id', 'get', 'id'],
    ['Element', 'className', 'get', 'className'],
    ['Element', 'getAttribute', 'method', 'getAttribute'],
    ['Element', 'hasAttribute', 'method', 'hasAttribute'],
    ['Document', 'createElement', 'method', 'createElement', true],
  ];

  // every prototype an engine node's wrapper starts with (01-core's tag table) and their ancestors
  const nodeProtos = new Set();
  const table = lh.svgParts && lh.svgParts.protos;
  if (table) for (const k of Object.keys(table))
    for (let p = table[k]; p; p = protoOf(p))
      nodeProtos.add(p);

  // A member conform turned into a dispatcher runs a subclass's own version for that subclass's instances; the native
  // answers by the engine node alone, so it would skip that version if engine nodes can be such instances (SVG's
  // className). Those members stay JavaScript.
  // One that ignores the receiver would skip any subclass's version.
  function routed(holder, key, anyReceiver) {
    const r = lh.conformRoutes && lh.conformRoutes.get(holder);
    const route = r && r.get(key);
    if (!route) return false;

    for (const sub of route.subs.keys())
      if (anyReceiver || nodeProtos.has(sub)) return true;
    return false;
  }

  const skipped = lh.fastSkipped = [];

  // the replaced functions, by the index each native has as its data (js_engine.cpp reads the table as a context starts)
  const fallbacks = global.__yhFastFallbacks = [];
  for (const [iface, key, kind, id, anyReceiver] of MEMBERS) {
    const C = global[iface];
    const holder = typeof C === 'function' ? C.prototype : null;
    const d = holder && getOwn(holder, key);
    const fn = d && (kind === 'get' ? d.get : d.value);

    if (!d || !d.configurable || typeof fn !== 'function') {
      skipped.push(iface + '.' + key + ': not there');
      continue;
    }

    if (routed(holder, key, !!anyReceiver)) {
      skipped.push(iface + '.' + key + ': a subclass has its own');
      continue;
    }

    const native = lh.fastMember(id, fallbacks.push(fn) - 1, kind === 'get' ? 'get ' + key : key, kind === 'get' ? 0 : fn.length);
    if (typeof native !== 'function') {
      skipped.push(iface + '.' + key + ': no native');
      continue;
    }

    if (kind === 'get') define(holder, key, { get: native, set: d.set, enumerable: d.enumerable, configurable: true });
    else define(holder, key, { value: native, writable: d.writable, enumerable: d.enumerable, configurable: true });
  }
})(globalThis);
