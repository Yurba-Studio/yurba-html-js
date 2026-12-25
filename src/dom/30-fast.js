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

  // js_engine_dom.cpp native_members(): interface, member, 'get', 'set' or 'method', and flags: 1 the native ignores the
  // receiver, 2 it answers for the subclasses with their own version too
  const MEMBERS = lh.nativeMembers().trim().split('\n').map(line => line.split(' '));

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
  for (const [row, [iface, key, kind, flags]] of MEMBERS.entries()) {
    const anyReceiver = (flags & 1) !== 0;
    const everySubclass = (flags & 2) !== 0;
    const C = global[iface];
    const holder = typeof C === 'function' ? C.prototype : null;
    const d = holder && getOwn(holder, key);
    const fn = d && (kind === 'method' ? d.value : d[kind]);

    if (!d || !d.configurable || typeof fn !== 'function') {
      skipped.push(iface + '.' + key + ': not there');
      continue;
    }

    if (!everySubclass && routed(holder, key, anyReceiver)) {
      skipped.push(iface + '.' + key + ': a subclass has its own');
      continue;
    }

    const name = kind === 'method' ? key : kind + ' ' + key;
    const native = lh.fastMember(row, fallbacks.push(fn) - 1, name, fn.length);
    if (typeof native !== 'function') {
      skipped.push(iface + '.' + key + ': no native');
      continue;
    }

    if (kind === 'get') define(holder, key, { get: native, set: d.set, enumerable: d.enumerable, configurable: true });
    else if (kind === 'set') define(holder, key, { get: d.get, set: native, enumerable: d.enumerable, configurable: true });
    else define(holder, key, { value: native, writable: d.writable, enumerable: d.enumerable, configurable: true });
  }

  function handlerGetters(o) {
    const getters = Object.create(null);
    for (const k in o) {
      if (!k.startsWith('on')) continue;

      let holder = o;
      while (!Object.prototype.hasOwnProperty.call(holder, k)) holder = Object.getPrototypeOf(holder);
      const { get } = Object.getOwnPropertyDescriptor(holder, k);
      if (get) getters[k] = get;
    }
    return getters;
  }

  const ofWindow = handlerGetters(global);
  if (ofWindow.onclick) lh.setTopHandlers(ofWindow, handlerGetters(global.document));
})(globalThis);
