// Databases live in memory; the engine writes them on every commit, one part per object store.
'use strict';
(function (global) {
  const lh = global.__yh;
  if (!lh || typeof lh.idb !== 'function' || !global.EventTarget) return;

  const DOMException = global.DOMException;
  const { encode: cloneEncode, decode: cloneDecode } = global.__yhClone;
  const defProp = Object.defineProperty;

  // key type order: number < date < string < binary < array
  const K_NUMBER = 1;
  const K_DATE = 2;
  const K_STRING = 3;
  const K_BINARY = 4;
  const K_ARRAY = 5;

  function keyType(k) {
    if (typeof k === 'number') return K_NUMBER;
    if (typeof k === 'string') return K_STRING;
    if (k instanceof Date) return K_DATE;
    if (k instanceof ArrayBuffer || ArrayBuffer.isView(k)) return K_BINARY;
    if (Array.isArray(k)) return K_ARRAY;
    return 0;
  }

  function toKey(v, seen) {
    const t = keyType(v);
    if (t === K_NUMBER) return Number.isNaN(v) ? undefined : v;
    if (t === K_STRING) return v;

    if (t === K_DATE) {
      const time = v.getTime();
      return Number.isNaN(time) ? undefined : new Date(time);
    }

    if (t === K_BINARY) {
      const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      return bytes.slice().buffer;
    }

    if (t === K_ARRAY) {
      seen = seen || new Set();
      if (seen.has(v)) return undefined;
      seen.add(v);

      const out = [];
      for (let i = 0; i < v.length; i++) {
        if (!(i in v)) return undefined;
        const k = toKey(v[i], seen);
        if (k === undefined) return undefined;
        out.push(k);
      }

      seen.delete(v);
      return out;
    }

    return undefined;
  }

  function cmp(a, b) {
    const ta = keyType(a);
    const tb = keyType(b);
    if (ta !== tb) return ta < tb ? -1 : 1;

    switch (ta) {
      case K_NUMBER: return a < b ? -1 : a > b ? 1 : 0;
      case K_DATE: {
        const x = a.getTime();
        const y = b.getTime();
        return x < y ? -1 : x > y ? 1 : 0;
      }
      case K_STRING: return a < b ? -1 : a > b ? 1 : 0;
      case K_BINARY: {
        const x = new Uint8Array(a);
        const y = new Uint8Array(b);
        const n = Math.min(x.length, y.length);

        for (let i = 0; i < n; i++)
          if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;

        return x.length < y.length ? -1 : x.length > y.length ? 1 : 0;
      }
      case K_ARRAY: {
        const n = Math.min(a.length, b.length);
        for (let i = 0; i < n; i++) {
          const c = cmp(a[i], b[i]);
          if (c) return c;
        }

        return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
      }
    }

    return 0;
  }

  function dataError(what) {
    return new DOMException(what || 'The parameter is not a valid key.', 'DataError');
  }

  function requireKey(v) {
    const k = toKey(v);
    if (k === undefined) throw dataError();
    return k;
  }

  // scripts get a copy so they can't modify the store's keys
  function keyOut(k) {
    if (k instanceof Date) return new Date(k.getTime());
    if (k instanceof ArrayBuffer) return k.slice(0);
    if (Array.isArray(k)) return k.map(keyOut);
    return k;
  }

  class IDBKeyRange {
    constructor(lower, upper, lowerOpen, upperOpen) {
      this._lower = lower;
      this._upper = upper;
      this._lowerOpen = !!lowerOpen;
      this._upperOpen = !!upperOpen;
    }

    get lower() { return keyOut(this._lower); }
    get upper() { return keyOut(this._upper); }
    get lowerOpen() { return this._lowerOpen; }
    get upperOpen() { return this._upperOpen; }

    includes(key) {
      const k = requireKey(key);

      if (this._lower !== undefined) {
        const c = cmp(k, this._lower);
        if (c < 0 || (c === 0 && this._lowerOpen)) return false;
      }

      if (this._upper !== undefined) {
        const c = cmp(k, this._upper);
        if (c > 0 || (c === 0 && this._upperOpen)) return false;
      }

      return true;
    }

    static only(v) {
      const k = requireKey(v);
      return new IDBKeyRange(k, k, false, false);
    }

    static lowerBound(v, open) {
      return new IDBKeyRange(requireKey(v), undefined, open, true);
    }

    static upperBound(v, open) {
      return new IDBKeyRange(undefined, requireKey(v), true, open);
    }

    static bound(l, u, lo, uo) {
      const a = requireKey(l);
      const b = requireKey(u);
      const c = cmp(a, b);
      if (c > 0 || (c === 0 && (lo || uo))) throw dataError('The lower key is greater than the upper key.');

      return new IDBKeyRange(a, b, lo, uo);
    }
  }

  function toRange(q, required) {
    if (q instanceof IDBKeyRange) return q;

    if (q === undefined || q === null) {
      if (required) throw dataError('No key or key range specified.');
      return null;
    }

    const k = requireKey(q);
    return new IDBKeyRange(k, k, false, false);
  }

  function validKeyPath(p) {
    if (typeof p === 'string') return p === '' || p.split('.').every(s => /^[$A-Za-z_À-￿][$\wÀ-￿]*$/.test(s));
    if (Array.isArray(p)) return p.length > 0 && p.every(x => typeof x === 'string' && validKeyPath(x));
    return false;
  }

  function evalPath(value, path) {
    if (Array.isArray(path)) {
      const out = [];
      for (const p of path) {
        const v = evalPath(value, p);
        if (v === undefined) return undefined;
        out.push(v);
      }

      return out;
    }

    if (path === '') return value;

    let v = value;
    for (const part of path.split('.')) {
      if (v === null || v === undefined) return undefined;

      if (part === 'length' && (typeof v === 'string' || Array.isArray(v))) {
        v = v.length;
        continue;
      }

      if (typeof v !== 'object' && typeof v !== 'string') return undefined;
      if (!(part in Object(v))) return undefined;

      v = v[part];
    }

    return v;
  }

  function injectKey(value, path, key) {
    const parts = path.split('.');
    let v = value;

    for (let i = 0; i < parts.length - 1; i++) {
      if (v[parts[i]] === undefined) v[parts[i]] = {};
      v = v[parts[i]];
      if (v === null || typeof v !== 'object') throw dataError('The key path can not be set on the value.');
    }

    v[parts[parts.length - 1]] = key;
  }

  function canInject(value, path) {
    let v = value;
    for (const part of path.split('.').slice(0, -1)) {
      if (v === null || typeof v !== 'object') return false;
      if (v[part] === undefined) return true;
      v = v[part];
    }

    return v !== null && typeof v === 'object';
  }

  function indexKeys(index, value) {
    const v = evalPath(value, index.keyPath);
    if (v === undefined) return [];

    if (index.multiEntry && Array.isArray(v)) {
      const out = [];
      for (const x of v) {
        const k = toKey(x);
        if (k !== undefined && !out.some(o => cmp(o, k) === 0)) out.push(k);
      }

      return out;
    }

    const k = toKey(v);
    return k === undefined ? [] : [k];
  }

  // store: {name, keyPath, autoIncrement, keyGen, records: [{k, v}] sorted, indexes: Map(name -> index)}
  // index: {name, keyPath, unique, multiEntry, entries: [{k, p}] sorted by k then p}
  function findRecord(records, k) {
    let lo = 0;
    let hi = records.length;

    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cmp(records[mid].k, k) < 0) lo = mid + 1;
      else hi = mid;
    }

    return lo;
  }

  function findEntry(entries, k, p) {
    let lo = 0;
    let hi = entries.length;

    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const e = entries[mid];
      const c = cmp(e.k, k) || (p === undefined ? 0 : cmp(e.p, p));

      if (c < 0) lo = mid + 1;
      else hi = mid;
    }

    return lo;
  }

  function buildIndex(store, index) {
    index.entries = [];
    for (const r of store.records)
      for (const k of indexKeys(index, r.v))
        index.entries.push({ k, p: r.k });

    index.entries.sort((a, b) => cmp(a.k, b.k) || cmp(a.p, b.p));
  }

  function unindex(store, rec) {
    for (const index of store.indexes.values()) {
      for (const k of indexKeys(index, rec.v)) {
        const i = findEntry(index.entries, k, rec.k);
        if (
          i < index.entries.length &&
          cmp(index.entries[i].k, k) === 0 &&
          cmp(index.entries[i].p, rec.k) === 0
        ) index.entries.splice(i, 1);
      }
    }
  }

  function recordAt(records, k) {
    const i = findRecord(records, k);
    return i < records.length && cmp(records[i].k, k) === 0 ? records[i] : null;
  }

  function dropRecord(store, k) {
    const r = recordAt(store.records, k);
    if (r) {
      unindex(store, r);
      store.records.splice(store.records.indexOf(r), 1);
    }
  }

  function addRecord(store, rec) {
    store.records.splice(findRecord(store.records, rec.k), 0, rec);

    for (const index of store.indexes.values()) {
      for (const ik of indexKeys(index, rec.v))
        index.entries.splice(findEntry(index.entries, ik, rec.k), 0, { k: ik, p: rec.k });
    }
  }

  // the unique index in which another record has one of this record's keys
  function uniqueClash(store, rec) {
    for (const index of store.indexes.values()) {
      if (!index.unique) continue;

      for (const ik of indexKeys(index, rec.v)) {
        const j = findEntry(index.entries, ik);
        if (j < index.entries.length && cmp(index.entries[j].k, ik) === 0 && cmp(index.entries[j].p, rec.k) !== 0) return index;
      }
    }

    return null;
  }

  function snapshotOf(store) {
    const indexes = new Map();
    for (const [n, i] of store.indexes)
      indexes.set(n, { ...i, entries: i.entries.slice() });

    return { store, records: store.records.slice(), indexes, keyGen: store.keyGen };
  }

  const databases = new Map();

  function storePart(store) {
    return cloneEncode({
      keyPath: store.keyPath, autoIncrement: store.autoIncrement, keyGen: store.keyGen,
      indexes: [...store.indexes.values()].map(i => ({ name: i.name, keyPath: i.keyPath, unique: i.unique, multiEntry: i.multiEntry })),
      records: store.records.map(r => [r.k, r.v]),
    });
  }

  // gen: the generation read before this; parts written in between are only loaded once more
  function loadDatabase(name, gen) {
    const parts = lh.idb(0, name);
    if (!parts || !parts.meta) return null;

    // a database that can't be decoded is treated as missing; the page recreates it
    let meta;
    try {
      meta = cloneDecode(parts.meta);
    } catch (e) {
      return null;
    }

    if (!meta || !Array.isArray(meta.stores)) return null;

    const db = { name, version: meta.version, stores: new Map(), gen, connections: new Set() };

    for (const storeName of meta.stores) {
      const raw = parts['s:' + storeName];
      let data = null;

      if (raw) {
        try {
          data = cloneDecode(raw);
        } catch (e) {
          data = null;
        }
      }

      if (!data || !Array.isArray(data.records)) data = { keyPath: null, autoIncrement: false, keyGen: 1, indexes: [], records: [] };

      const store = {
        name: storeName, keyPath: data.keyPath, autoIncrement: data.autoIncrement, keyGen: data.keyGen || 1,
        records: data.records.map(([k, v]) => ({ k, v })), indexes: new Map()
      };

      for (const i of data.indexes) {
        const index = { name: i.name, keyPath: i.keyPath, unique: i.unique, multiEntry: i.multiEntry, entries: [] };
        buildIndex(store, index);
        store.indexes.set(i.name, index);
      }

      db.stores.set(storeName, store);
    }

    return db;
  }

  function databaseOf(name, gen = lh.idb(4, name)) {
    let db = databases.get(name);
    if (db && db.gen === gen) return db;

    // an upgrade writes the whole database when it ends
    if (db && [...db.connections].some(c => c._upgrade && c._upgrade._state !== 'finished')) return db;

    const fresh = gen ? loadDatabase(name, gen) : null;

    if (db) {
      // connections keep this object, so replace its contents
      if (fresh) rebase(db, fresh);
      else if (!gen) {
        db.stores = new Map();
        db.version = 0;
        db.gen = 0;
      }

      return db;
    }

    if (fresh) databases.set(name, fresh);
    return fresh;
  }

  // Another tab, frame or worker wrote other stores of the database: its contents, with what the open transactions here
  // have changed so far put on top. Two sides never write one store at once (lockDatabase); if they did, a record both
  // added under one key would abort the transaction here.
  function rebase(db, fresh) {
    const bases = new Map();

    for (const conn of db.connections) {
      for (const tx of conn._transactions) {
        for (const [name, snap] of tx._snapshots) {
          const store = fresh.stores.get(name);
          if (!store) {
            tx._lost = true;
            continue;
          }

          if (!bases.has(name)) bases.set(name, snapshotOf(store));

          const before = new Set(snap.records);
          const now = new Set(snap.store.records);
          const base = bases.get(name);
          const indexes = new Map();

          for (const r of snap.records)
            if (!now.has(r)) dropRecord(store, r.k);

          for (const r of snap.store.records) {
            if (before.has(r)) continue;

            if (r.added && recordAt(base.records, r.k) && !recordAt(snap.records, r.k)) {
              tx._lost = true;
              continue;
            }

            if (uniqueClash(store, r)) {
              tx._lost = true;
              continue;
            }

            dropRecord(store, r.k);
            addRecord(store, r);
          }

          if (snap.store.keyGen > store.keyGen) store.keyGen = snap.store.keyGen;

          for (const [n, i] of base.indexes)
            indexes.set(n, { ...i, entries: i.entries.slice() });

          tx._snapshots.set(name, { store, records: base.records.slice(), indexes, keyGen: base.keyGen });
        }
      }
    }

    db.version = fresh.version;
    db.stores = fresh.stores;
    db.gen = fresh.gen;
  }

  function saveDatabase(db, tx) {
    const removed = tx._removed;

    for (; ;) {
      if (tx._lost) throw new Error('another connection changed the same records');

      const parts = {};
      if (tx._schema || !db.gen) parts.meta = cloneEncode({ version: db.version, stores: [...db.stores.keys()] });

      for (const name of tx._changed) {
        const s = db.stores.get(name);
        if (s) parts['s:' + name] = storePart(s);
      }

      // the engine removes after writing, so skip removals of names written again
      const gone = removed.filter(n => !parts['s:' + n]).map(n => 's:' + n);

      if (tx._schema) {
        lh.idb(1, db.name, parts, gone);
        db.gen = lh.idb(4, db.name);
        return;
      }

      // written only if nobody else has written since this copy was read
      const gen = lh.idb(1, db.name, parts, gone, db.gen);
      if (gen) {
        db.gen = gen;
        return;
      }

      const now = lh.idb(4, db.name);
      const fresh = now ? loadDatabase(db.name, now) : null;
      if (!fresh) throw new Error('the database is gone');

      rebase(db, fresh);
    }
  }

  // Locks shared with every tab, frame and worker of the origin: '' is the database itself, exclusive for an upgrade or a
  // delete and shared for the rest; ':name' an object store. fn(generation, lock) runs once they are held, at once or in a
  // task; the generation read then is of data nobody else writes. The lock goes back with lh.releaseLock.
  function lockDatabase(name, items, fn) {
    return lh.acquireLock(name, items, 0, '', (outcome, gen, lock) => {
      // a lock nobody gives back would stop the other tabs
      try {
        fn(gen, lock);
      } catch (e) {
        lh.releaseLock(lock);
        throw e;
      }
    });
  }

  // returns true if the default action (aborting on error) was canceled
  function fire(targets, type, init, extra) {
    const ev = extra ? new IDBVersionChangeEvent(type, { ...init, ...extra }) : new global.Event(type, init);
    let canceled = false;

    for (const t of targets) {
      if (!t) continue;

      lh.dispatch(t, ev);
      canceled = canceled || ev.defaultPrevented;
      if (!init || !init.bubbles || lh.dispatchStopped()) break;
    }

    return canceled;
  }

  const schedule = fn => lh.setTask(fn, 0, false);

  class IDBRequest extends global.EventTarget {
    constructor(source, tx) {
      super();
      this._source = source;
      this._tx = tx;
      this._done = false;
      this._result = undefined;
      this._error = null;
      this.onsuccess = null;
      this.onerror = null;
    }

    get result() {
      if (!this._done) throw new DOMException('The request has not finished.', 'InvalidStateError');
      return this._result;
    }

    get error() {
      if (!this._done) throw new DOMException('The request has not finished.', 'InvalidStateError');
      return this._error;
    }

    get source() { return this._source; }
    get transaction() { return this._tx; }
    get readyState() { return this._done ? 'done' : 'pending'; }
  }

  class IDBOpenDBRequest extends IDBRequest {
    constructor() {
      super(null, null);
      this.onupgradeneeded = null;
      this.onblocked = null;
    }
  }

  const versions = new WeakMap();

  class IDBVersionChangeEvent extends global.Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      versions.set(this, [init && init.oldVersion || 0, init && init.newVersion !== undefined ? init.newVersion : null]);
    }

    get oldVersion() { return versions.get(this)[0]; }
    get newVersion() { return versions.get(this)[1]; }
  }

  class IDBTransaction extends global.EventTarget {
    // lock: the upgrade's; other transactions ask for theirs
    constructor(conn, names, mode, lock) {
      super();

      this._conn = conn;
      this._names = names;
      this._mode = mode;
      this._queue = [];
      this._state = 'active';
      this._error = null;

      // active in the creating task and while its requests' events and their microtasks run
      this._active = true;

      this._snapshots = new Map();
      this._changed = new Set();
      this._removed = [];
      this._schema = false;
      this._schemaBefore = null;
      this._stores = new Map();

      this.oncomplete = null;
      this.onerror = null;
      this.onabort = null;

      this._started = false;
      this._locked = lock !== undefined;
      this._lock = this._locked
        ? lock
        : lockDatabase(
          conn._data.name,
          ['s', ...names.map(n => (mode === 'readwrite' ? 'x:' : 's:') + n)],
          gen => this._granted(gen)
        );
      conn._transactions.add(this);

      schedule(() => {
        this._started = true;
        this._pump();
      });
    }

    get db() { return this._conn; }
    get mode() { return this._mode; }
    get error() { return this._error; }
    get durability() { return 'default'; }
    get objectStoreNames() { return domStringList(this._mode === 'versionchange' ? [...this._conn._data.stores.keys()] : this._names); }

    objectStore(name) {
      if (this._state === 'finished') throw new DOMException('The transaction has finished.', 'InvalidStateError');

      name = String(name);
      const names = this._mode === 'versionchange' ? [...this._conn._data.stores.keys()] : this._names;
      if (!names.includes(name) || !this._conn._data.stores.has(name)) {
        throw new DOMException('One of the specified object stores was not found.', 'NotFoundError');
      }

      let s = this._stores.get(name);
      if (!s) {
        s = new IDBObjectStore(this, name);
        this._stores.set(name, s);
      }

      return s;
    }

    abort() {
      if (this._state === 'finished' || this._state === 'committing' || this._commitAsked) {
        throw new DOMException('The transaction has finished.', 'InvalidStateError');
      }

      this._abort(null);
    }

    commit() {
      if (!this._isActive()) throw new DOMException('The transaction is not active.', 'InvalidStateError');

      // no new requests from here on; the queued ones still run, then it completes
      this._commitAsked = true;
    }

    _isActive() {
      return this._state === 'active' && this._active && !this._commitAsked;
    }

    _request(source, op, req) {
      if (!this._isActive()) throw new DOMException('The transaction is not active.', 'TransactionInactiveError');
      if ((source._storeObj || source)._deleted) throw new DOMException('The object store has been deleted.', 'InvalidStateError');

      req = req || new IDBRequest(source, this);
      this._queue.push({ req, op });
      return req;
    }

    _writable() {
      if (!this._isActive()) throw new DOMException('The transaction is not active.', 'TransactionInactiveError');
      if (this._mode === 'readonly') throw new DOMException('The transaction is read-only.', 'ReadOnlyError');
    }

    _touch(store) {
      if (!this._snapshots.has(store.name)) this._snapshots.set(store.name, snapshotOf(store));
      this._changed.add(store.name);
    }

    _granted(gen) {
      if (this._state === 'finished') return;

      const data = this._conn._data;
      // the database was deleted while this waited
      if (databaseOf(data.name, gen) !== data) {
        this._abort(new DOMException('The database was deleted.', 'AbortError'));
        return;
      }

      this._locked = true;
      if (this._started) this._pump();
    }

    _pump() {
      if (this._state === 'finished') return;

      // a new task: the previous one and its microtasks are over
      this._active = false;
      if (!this._locked) return;

      if (!this._queue.length) {
        this._finish();
        return;
      }

      while (this._queue.length && this._state === 'active') {
        const { req, op } = this._queue.shift();

        let ok = true;
        let result;

        this._running = true;
        try {
          result = op();
        } catch (e) {
          ok = false;
          result = e instanceof DOMException ? e : new DOMException(String(e && e.message || e), 'UnknownError');
        }
        this._running = false;

        req._done = true;
        this._active = true;

        let canceled = true;
        if (ok) {
          req._result = result;
          req._error = null;
          fire([req], 'success', { bubbles: false, cancelable: false });
        } else {
          req._result = undefined;
          req._error = result;
          canceled = fire([req, this, this._conn], 'error', { bubbles: true, cancelable: true });
        }

        // promise jobs run while the transaction is still active
        lh.microtaskCheckpoint();
        this._active = false;

        if (!canceled && this._state === 'active') {
          this._abort(result);
          return;
        }
      }

      if (this._state === 'active') schedule(() => this._pump());
    }

    _finish() {
      if (this._state !== 'active') return;

      this._state = 'committing';

      const conn = this._conn;
      const db = conn._data;

      try {
        if (this._mode !== 'readonly' && (this._changed.size || this._removed.length || this._schema)) saveDatabase(db, this);
      } catch (e) {
        this._state = 'active';
        this._abort(new DOMException('The data could not be written: ' + (e && e.message), 'UnknownError'));
        return;
      }

      this._state = 'finished';
      lh.releaseLock(this._lock);
      conn._transactions.delete(this);

      fire([this], 'complete', { bubbles: false, cancelable: false });
      if (this._onDone) this._onDone(true);
      conn._closeIfPending();
    }

    _abort(error) {
      if (this._state === 'finished') return;

      this._state = 'finished';
      this._error = error;

      const db = this._conn._data;
      for (const snap of this._snapshots.values()) {
        snap.store.records = snap.records;
        snap.store.indexes = snap.indexes;
        snap.store.keyGen = snap.keyGen;
      }

      if (this._schemaBefore) {
        db.stores = this._schemaBefore.stores;
        db.version = this._schemaBefore.version;
      }

      if (this._renames) {
        for (const [wrapper, store, old] of this._renames.reverse()) {
          lh.ro(store, 'name').name = old;
          wrapper._name = old;
        }
      }

      lh.releaseLock(this._lock);

      for (const { req } of this._queue) {
        req._done = true;
        req._error = new DOMException('The transaction was aborted.', 'AbortError');
        fire([req, this, this._conn], 'error', { bubbles: true, cancelable: true });
      }

      this._queue = [];
      this._conn._transactions.delete(this);

      fire([this, this._conn], 'abort', { bubbles: true, cancelable: false });
      if (this._onDone) this._onDone(false);
      this._conn._closeIfPending();
    }
  }

  function domStringList(names) {
    const list = names.slice().sort();

    defProp(list, 'contains', { value: n => list.includes(String(n)) });
    defProp(list, 'item', { value: i => list[i] === undefined ? null : list[i] });

    return list;
  }

  function recordsIn(records, range, reverse) {
    let start = 0;
    let end = records.length;

    if (range && range._lower !== undefined) {
      start = findRecord(records, range._lower);
      if (range._lowerOpen && start < end && cmp(records[start].k, range._lower) === 0) start++;
    }

    if (range && range._upper !== undefined) {
      end = findRecord(records, range._upper);
      if (end < records.length && cmp(records[end].k, range._upper) === 0 && !range._upperOpen) end++;
    }

    const out = records.slice(start, Math.max(start, end));
    return reverse ? out.reverse() : out;
  }

  function entriesIn(entries, range) {
    let start = 0;
    let end = entries.length;

    if (range && range._lower !== undefined) {
      start = findEntry(entries, range._lower);
      if (range._lowerOpen) {
        while (start < end && cmp(entries[start].k, range._lower) === 0)
          start++;
      }
    }

    if (range && range._upper !== undefined) {
      end = findEntry(entries, range._upper);
      if (!range._upperOpen) {
        while (end < entries.length && cmp(entries[end].k, range._upper) === 0)
          end++;
      }
    }

    return entries.slice(start, Math.max(start, end));
  }

  function countArg(count) {
    if (count === undefined) return Infinity;

    const n = Number(count);
    if (!Number.isFinite(n) || n < 0 || n > 4294967295) throw new TypeError('The count is not a valid unsigned long.');

    return n === 0 ? Infinity : Math.floor(n);
  }

  function cloneForStore(value) {
    try {
      return cloneDecode(cloneEncode(value));
    } catch (e) {
      throw e instanceof DOMException ? e : new DOMException('The value could not be cloned.', 'DataCloneError');
    }
  }

  class IDBObjectStore {
    constructor(tx, name) {
      this._tx = tx;
      this._name = name;
    }

    get _store() {
      // requests made before the store was deleted still run on it
      if (this._deleted && this._tx._running) return this._deleted;

      const s = this._deleted ? null : this._tx._conn._data.stores.get(this._name);
      if (!s) throw new DOMException('The object store has been deleted.', 'InvalidStateError');

      return s;
    }

    get name() { return this._name; }

    set name(v) {
      v = String(v);

      const tx = this._tx;
      if (tx._mode !== 'versionchange') {
        throw new DOMException('The database is not running a version change transaction.', 'InvalidStateError');
      }
      if (v === this._name) return;

      const stores = tx._conn._data.stores;
      if (stores.has(v)) throw new DOMException('An object store with the specified name already exists.', 'ConstraintError');

      const s = this._store;
      (tx._renames || (tx._renames = [])).push([this, s, this._name]);
      stores.delete(this._name);
      lh.ro(s, 'name').name = v;
      stores.set(v, s);

      tx._removed.push(this._name);
      tx._changed.add(v);
      tx._schema = true;

      if (tx._stores.get(this._name) === this) tx._stores.delete(this._name);
      tx._stores.set(v, this);

      this._name = v;
    }

    get keyPath() {
      const p = this._store.keyPath;
      return Array.isArray(p) ? p.slice() : p;
    }

    get autoIncrement() { return this._store.autoIncrement; }
    get indexNames() { return domStringList([...this._store.indexes.keys()]); }
    get transaction() { return this._tx; }

    _put(value, key, noOverwrite) {
      const tx = this._tx;
      tx._writable();

      const store = this._store;

      if (store.keyPath !== null && key !== undefined) {
        throw dataError('The object store uses in-line keys and the key parameter was provided.');
      }
      if (store.keyPath === null && !store.autoIncrement && key === undefined) {
        throw dataError(
          'The object store uses out-of-line keys and has no key generator and the key parameter was not provided.'
        );
      }

      let k = key === undefined ? undefined : requireKey(key);
      const v = cloneForStore(value);

      if (store.keyPath !== null) {
        const kv = evalPath(v, store.keyPath);
        if (kv !== undefined) k = requireKey(kv);
        else if (!store.autoIncrement) throw dataError('Evaluating the object store\'s key path did not yield a value.');
        else if (Array.isArray(store.keyPath) || !canInject(v, store.keyPath)) {
          throw dataError('A generated key could not be inserted into the value.');
        }
      }

      return tx._request(this, () => {
        // not the one above: the data may have been read again since
        const store = this._store;

        let keyOfRecord = k;

        if (keyOfRecord === undefined) {
          if (store.keyGen > 9007199254740992) throw new DOMException('The key generator has reached its maximum.', 'ConstraintError');
          tx._touch(store);
          keyOfRecord = store.keyGen++;
          if (store.keyPath !== null) injectKey(v, store.keyPath, keyOfRecord);
        } else if (store.autoIncrement && typeof keyOfRecord === 'number' && keyOfRecord >= store.keyGen) {
          tx._touch(store);
          store.keyGen = Math.floor(keyOfRecord) + 1;
        }

        const records = store.records;
        const i = findRecord(records, keyOfRecord);
        const exists = i < records.length && cmp(records[i].k, keyOfRecord) === 0;

        if (exists && noOverwrite) throw new DOMException('Key already exists in the object store.', 'ConstraintError');

        const rec = { k: keyOfRecord, v, added: noOverwrite || k === undefined };
        const clash = uniqueClash(store, rec);
        if (clash) {
          throw new DOMException(
            'Unable to add key to index \'' + clash.name + '\': at least one key does not satisfy the uniqueness requirements.',
            'ConstraintError'
          );
        }

        tx._touch(store);
        if (exists) {
          unindex(store, records[i]);
          records.splice(i, 1);
        }

        addRecord(store, rec);

        return keyOut(keyOfRecord);
      });
    }

    put(value, key) {
      return this._put(value, key, false);
    }

    add(value, key) {
      return this._put(value, key, true);
    }

    delete(query) {
      this._tx._writable();
      const range = toRange(query, true);

      return this._tx._request(this, () => {
        const store = this._store;

        const doomed = recordsIn(store.records, range, false);

        if (doomed.length) {
          this._tx._touch(store);
          for (const r of doomed) {
            unindex(store, r);
            store.records.splice(findRecord(store.records, r.k), 1);
          }
        }

        return undefined;
      });
    }

    clear() {
      this._tx._writable();

      return this._tx._request(this, () => {
        const store = this._store;
        this._tx._touch(store);

        store.records = [];
        for (const index of store.indexes.values())
          index.entries = [];

        return undefined;
      });
    }

    get(query) {
      const range = toRange(query, true);

      return this._tx._request(this, () => {
        const r = recordsIn(this._store.records, range, false)[0];
        return r ? cloneForStore(r.v) : undefined;
      });
    }

    getKey(query) {
      const range = toRange(query, true);

      return this._tx._request(this, () => {
        const r = recordsIn(this._store.records, range, false)[0];
        return r ? keyOut(r.k) : undefined;
      });
    }

    getAll(query, count) {
      const range = toRange(query);
      const n = countArg(count);

      return this._tx._request(this, () => recordsIn(this._store.records, range, false).slice(0, n).map(r => cloneForStore(r.v)));
    }

    getAllKeys(query, count) {
      const range = toRange(query);
      const n = countArg(count);

      return this._tx._request(this, () => recordsIn(this._store.records, range, false).slice(0, n).map(r => keyOut(r.k)));
    }

    count(query) {
      const range = toRange(query);

      return this._tx._request(this, () => recordsIn(this._store.records, range, false).length);
    }

    openCursor(query, direction) {
      return openCursor(this, toRange(query), direction, true, false);
    }

    openKeyCursor(query, direction) {
      return openCursor(this, toRange(query), direction, false, false);
    }

    index(name) {
      if (this._tx._state === 'finished') throw new DOMException('The transaction has finished.', 'InvalidStateError');

      name = String(name);
      if (!this._store.indexes.has(name)) throw new DOMException('The specified index was not found.', 'NotFoundError');

      return new IDBIndex(this, name);
    }

    createIndex(name, keyPath, options) {
      const tx = this._tx;

      if (tx._mode !== 'versionchange') {
        throw new DOMException('The database is not running a version change transaction.', 'InvalidStateError');
      }

      name = String(name);
      const store = this._store;
      if (store.indexes.has(name)) throw new DOMException('An index with the specified name already exists.', 'ConstraintError');

      if (!validKeyPath(keyPath)) throw new DOMException('The keyPath argument contains an invalid key path.', 'SyntaxError');

      const multiEntry = !!(options && options.multiEntry);
      if (multiEntry && Array.isArray(keyPath)) {
        throw new DOMException('The keyPath argument was an array and the multiEntry option is true.', 'InvalidAccessError');
      }

      tx._touch(store);
      const index = {
        name,
        keyPath: Array.isArray(keyPath) ? keyPath.slice() : String(keyPath),
        unique: !!(options && options.unique),
        multiEntry,
        entries: []
      };
      buildIndex(store, index);

      if (index.unique) {
        for (let i = 1; i < index.entries.length; i++) {
          if (cmp(index.entries[i - 1].k, index.entries[i].k) === 0) {
            schedule(() => {
              if (tx._state === 'active') tx._abort(new DOMException(
                'Unable to create index: the existing records do not satisfy the uniqueness requirements.',
                'ConstraintError'
              ));
            });

            break;
          }
        }
      }

      store.indexes.set(name, index);
      tx._schema = true;

      return new IDBIndex(this, name);
    }

    deleteIndex(name) {
      const tx = this._tx;
      if (tx._mode !== 'versionchange') {
        throw new DOMException('The database is not running a version change transaction.', 'InvalidStateError');
      }

      const store = this._store;
      if (!store.indexes.has(String(name))) throw new DOMException('The specified index was not found.', 'NotFoundError');

      tx._touch(store);
      store.indexes.delete(String(name));
      tx._schema = true;
    }
  }

  class IDBIndex {
    constructor(storeObj, name) {
      this._storeObj = storeObj;
      this._name = name;
    }

    get _index() {
      const i = this._storeObj._store.indexes.get(this._name);
      if (!i) throw new DOMException('The index has been deleted.', 'InvalidStateError');
      return i;
    }

    get name() { return this._name; }
    get objectStore() { return this._storeObj; }

    get keyPath() {
      const p = this._index.keyPath;
      return Array.isArray(p) ? p.slice() : p;
    }

    get unique() { return this._index.unique; }
    get multiEntry() { return this._index.multiEntry; }

    _record(primary) {
      const records = this._storeObj._store.records;
      const i = findRecord(records, primary);
      return i < records.length && cmp(records[i].k, primary) === 0 ? records[i] : null;
    }

    get(query) {
      const range = toRange(query, true);

      return this._storeObj._tx._request(this, () => {
        const e = entriesIn(this._index.entries, range)[0];
        const r = e && this._record(e.p);
        return r ? cloneForStore(r.v) : undefined;
      });
    }

    getKey(query) {
      const range = toRange(query, true);

      return this._storeObj._tx._request(this, () => {
        const e = entriesIn(this._index.entries, range)[0];
        return e ? keyOut(e.p) : undefined;
      });
    }

    getAll(query, count) {
      const range = toRange(query);
      const n = countArg(count);

      return this._storeObj._tx._request(
        this,
        () => entriesIn(this._index.entries, range).slice(0, n).map(e => cloneForStore(this._record(e.p).v))
      );
    }

    getAllKeys(query, count) {
      const range = toRange(query);
      const n = countArg(count);

      return this._storeObj._tx._request(this, () => entriesIn(this._index.entries, range).slice(0, n).map(e => keyOut(e.p)));
    }

    count(query) {
      const range = toRange(query);

      return this._storeObj._tx._request(this, () => entriesIn(this._index.entries, range).length);
    }

    openCursor(query, direction) {
      return openCursor(this, toRange(query), direction, true, true);
    }

    openKeyCursor(query, direction) {
      return openCursor(this, toRange(query), direction, false, true);
    }
  }

  // the key list is built on open; records changed since are looked up again when reached
  class IDBCursor {
    constructor(source, req, list, direction, withValue, isIndex) {
      this._source = source;
      this._req = req;
      this._list = list;
      this._pos = -1;
      this._direction = direction;
      this._withValue = withValue;
      this._isIndex = isIndex;
      this._key = undefined;
      this._primary = undefined;
      this._value = undefined;
      this._got = false;
    }

    get source() { return this._source; }
    get direction() { return this._direction; }
    get key() { return keyOut(this._key); }
    get primaryKey() { return keyOut(this._primary); }
    get request() { return this._req; }
    get _tx() { return this._isIndex ? this._source._storeObj._tx : this._source._tx; }
    get _storeObj() { return this._isIndex ? this._source._storeObj : this._source; }

    _step(count, key, primary) {
      const store = this._storeObj._store;
      const unique = this._direction === 'nextunique' || this._direction === 'prevunique';
      const reverse = this._direction === 'prev' || this._direction === 'prevunique';

      while (true) {
        this._pos++;
        if (this._pos >= this._list.length) return false;

        const item = this._list[this._pos];
        const k = item.k;
        const p = this._isIndex ? item.p : item.k;

        if (key !== undefined) {
          const c = cmp(k, key);
          if (reverse ? c > 0 : c < 0) continue;
          if (primary !== undefined && c === 0) {
            const d = cmp(p, primary);
            if (reverse ? d > 0 : d < 0) continue;
          }
        }

        if (unique && this._got && cmp(k, this._key) === 0) continue;

        const records = store.records;
        const i = findRecord(records, p);
        if (i >= records.length || cmp(records[i].k, p) !== 0) continue;

        if (this._isIndex && !indexKeys(this._source._index, records[i].v).some(x => cmp(x, k) === 0)) continue;

        if (--count > 0) {
          this._key = k;
          this._got = true;
          continue;
        }

        this._key = k;
        this._primary = p;
        this._value = records[i].v;
        this._out = undefined;
        this._got = true;

        return true;
      }
    }

    _checkIterable() {
      if (!this._tx._isActive()) throw new DOMException('The transaction is not active.', 'TransactionInactiveError');
      if (!this._got || this._pending) {
        throw new DOMException('The cursor is being iterated or has iterated past its end.', 'InvalidStateError');
      }
    }

    _schedule(count, key, primary) {
      const tx = this._tx;
      this._checkIterable();

      this._pending = true;
      this._req._done = false;

      tx._request(this._source, () => {
        this._pending = false;
        return this._step(count, key, primary) ? this : null;
      }, this._req);
    }

    advance(count) {
      count = Number(count);
      if (!Number.isFinite(count) || count < 1) {
        throw new TypeError('A count argument with value 0 (zero) was supplied, must be greater than 0.');
      }

      this._schedule(Math.floor(count));
    }

    continue(key) {
      this._checkIterable();

      let k;

      if (key !== undefined) {
        k = requireKey(key);
        const reverse = this._direction === 'prev' || this._direction === 'prevunique';

        const c = cmp(k, this._key);
        if (reverse ? c >= 0 : c <= 0) throw dataError('The parameter is less than or equal to this cursor\'s position.');
      }

      this._schedule(1, k);
    }

    continuePrimaryKey(key, primaryKey) {
      if (!this._isIndex) throw new DOMException('The cursor\'s source is not an index.', 'InvalidAccessError');
      this._checkIterable();

      this._schedule(1, requireKey(key), requireKey(primaryKey));
    }

    update(value) {
      const tx = this._tx;

      tx._writable();

      if (!this._withValue || !this._got || this._pending) {
        throw new DOMException('The cursor is a key cursor or has iterated past its end.', 'InvalidStateError');
      }

      const store = this._storeObj._store;

      if (store.keyPath !== null) {
        const k = toKey(evalPath(value, store.keyPath));
        if (k === undefined || cmp(k, this._primary) !== 0) {
          throw dataError(
            'The effective object store of this cursor uses in-line keys and evaluating the key path of the value parameter results in a different value than the cursor\'s effective key.'
          );
        }
        return this._storeObj.put(value);
      }

      return this._storeObj.put(value, this._primary);
    }

    delete() {
      this._tx._writable();

      if (!this._withValue || !this._got || this._pending) {
        throw new DOMException('The cursor is a key cursor or has iterated past its end.', 'InvalidStateError');
      }

      return this._storeObj.delete(this._primary);
    }
  }

  class IDBCursorWithValue extends IDBCursor {
    // one copy per position: a script changes it and gives it to update()
    get value() {
      if (this._out === undefined && this._value !== undefined) this._out = cloneForStore(this._value);

      return this._out;
    }
  }

  function openCursor(source, range, direction, withValue, isIndex) {
    direction = direction === undefined ? 'next' : String(direction);
    if (!['next', 'nextunique', 'prev', 'prevunique'].includes(direction)) {
      throw new TypeError("The provided value '" + direction + "' is not a valid enum value of type IDBCursorDirection.");
    }

    const storeObj = isIndex ? source._storeObj : source;
    const tx = storeObj._tx;
    const req = new IDBRequest(source, tx);

    return tx._request(source, () => {
      const reverse = direction === 'prev' || direction === 'prevunique';

      let list;

      if (isIndex) {
        list = entriesIn(source._index.entries, range);
        if (reverse) {
          list.reverse();
          // prevunique yields each key's record with the lowest primary key
          if (direction === 'prevunique') {
            const firsts = [];
            for (let i = list.length - 1; i >= 0; i--)
              if (!firsts.length || cmp(firsts[firsts.length - 1].k, list[i].k) !== 0) firsts.push(list[i]);

            list = firsts.reverse();
          }
        }
      } else {
        list = recordsIn(storeObj._store.records, range, reverse).map(r => ({ k: r.k }));
      }

      const cursor = withValue
        ? new IDBCursorWithValue(source, req, list, direction, true, isIndex)
        : new IDBCursor(source, req, list, direction, false, isIndex);

      return cursor._step(1) ? cursor : null;
    }, req);
  }

  class IDBDatabase extends global.EventTarget {
    constructor(data) {
      super();
      this._data = data;
      this._closed = false;
      this._closePending = false;
      this._transactions = new Set();
      this._version = data.version;
      this.onabort = null;
      this.onclose = null;
      this.onerror = null;
      this.onversionchange = null;

      data.connections.add(this);
    }

    get name() { return this._data.name; }
    get version() { return this._data.version; }
    get objectStoreNames() { return domStringList([...this._data.stores.keys()]); }

    transaction(names, mode, options) {
      if (this._closePending) throw new DOMException('The database connection is closing.', 'InvalidStateError');
      if (this._upgrade && this._upgrade._state !== 'finished') {
        throw new DOMException('A version change transaction is running.', 'InvalidStateError');
      }

      mode = mode === undefined ? 'readonly' : String(mode);
      if (mode !== 'readonly' && mode !== 'readwrite') {
        throw new TypeError("The provided value '" + mode + "' is not a valid enum value of type IDBTransactionMode.");
      }

      const list = typeof names === 'string' ? [names] : [...names].map(String);
      if (!list.length) throw new DOMException('The storeNames parameter was empty.', 'InvalidAccessError');

      for (const n of list)
        if (!this._data.stores.has(n)) throw new DOMException('One of the specified object stores was not found.', 'NotFoundError');

      return new IDBTransaction(this, [...new Set(list)], mode);
    }

    createObjectStore(name, options) {
      const tx = this._upgrade;

      if (!tx || tx._state === 'finished') {
        throw new DOMException('The database is not running a version change transaction.', 'InvalidStateError');
      }
      if (!tx._isActive()) throw new DOMException('The transaction is not active.', 'TransactionInactiveError');

      name = String(name);
      if (this._data.stores.has(name)) throw new DOMException('An object store with the specified name already exists.', 'ConstraintError');

      const keyPath = options && options.keyPath !== undefined && options.keyPath !== null ? options.keyPath : null;
      const autoIncrement = !!(options && options.autoIncrement);

      if (keyPath !== null && !validKeyPath(keyPath)) throw new DOMException('The keyPath option is not a valid key path.', 'SyntaxError');
      if (autoIncrement && (keyPath === '' || Array.isArray(keyPath))) {
        throw new DOMException('The autoIncrement option was set but the keyPath option was empty or an array.', 'InvalidAccessError');
      }

      const store = {
        name,
        keyPath: Array.isArray(keyPath) ? keyPath.slice() : keyPath,
        autoIncrement,
        keyGen: 1,
        records: [],
        indexes: new Map()
      };

      this._data.stores.set(name, store);
      tx._changed.add(name);
      tx._schema = true;

      const i = tx._removed.indexOf(name);
      if (i >= 0) tx._removed.splice(i, 1);

      return tx.objectStore(name);
    }

    deleteObjectStore(name) {
      const tx = this._upgrade;

      if (!tx || tx._state === 'finished') {
        throw new DOMException('The database is not running a version change transaction.', 'InvalidStateError');
      }

      name = String(name);
      if (!this._data.stores.has(name)) throw new DOMException('The specified object store was not found.', 'NotFoundError');

      const wrapper = tx._stores.get(name);
      if (wrapper) wrapper._deleted = this._data.stores.get(name);

      this._data.stores.delete(name);
      tx._stores.delete(name);
      tx._changed.delete(name);
      tx._removed.push(name);
      tx._schema = true;
    }

    close() {
      this._closePending = true;
      this._closeIfPending();
    }

    _closeIfPending() {
      if (!this._closePending || this._closed || this._transactions.size) return;

      this._closed = true;
      this._data.connections.delete(this);
      if (this._onClosed) this._onClosed();
    }
  }

  function opaqueCheck(what) {
    try {
      lh.idb(4, '');
    } catch (e) {
      throw new DOMException(
        'Failed to execute \'' + what + '\' on \'IDBFactory\': access to the Indexed Database API is denied in this context.',
        'SecurityError'
      );
    }
  }

  class IDBFactory {
    open(name, version) {
      if (arguments.length < 1) throw lh.bindingError(
        TypeError,
        "Failed to execute 'open' on 'IDBFactory': ",
        "1 argument required, but only 0 present."
      );

      name = String(name);

      if (version !== undefined) {
        version = Number(version);
        if (!Number.isFinite(version) || version < 1 || version > 9007199254740991) {
          throw lh.bindingError(
            TypeError,
            "Failed to execute 'open' on 'IDBFactory': ",
            "The optional version provided (" + version + ') is not a valid integer version.'
          );
        }

        version = Math.floor(version);
      }

      opaqueCheck('open');
      const req = new IDBOpenDBRequest();

      schedule(() => runOpen(req, name, version, false));
      return req;
    }

    deleteDatabase(name) {
      name = String(name);
      opaqueCheck('deleteDatabase');

      const req = new IDBOpenDBRequest();

      schedule(() => lockDatabase(name, ['x'], (gen, lock) => {
        const db = databaseOf(name, gen);
        const oldVersion = db ? db.version : 0;

        if (db) {
          for (const c of [...db.connections]) {
            if (c._closePending) continue;
            fire([c], 'versionchange', null, { oldVersion, newVersion: null });
          }

          for (const c of [...db.connections]) {
            c._closePending = true;
            c._closeIfPending();
          }

          databases.delete(name);
        }

        lh.idb(2, name);
        lh.releaseLock(lock);

        req._done = true;
        req._result = undefined;

        fire([req], 'success', null, { oldVersion, newVersion: null });
      }));

      return req;
    }

    databases() {
      try {
        return Promise.resolve(lh.idb(3).filter(name => name[0] !== '\u0001').map(name => {
          const db = databaseOf(name);
          return { name, version: db ? db.version : 0 };
        }));
      } catch (e) {
        return Promise.reject(new DOMException('Access to the Indexed Database API is denied in this context.', 'SecurityError'));
      }
    }

    cmp(a, b) {
      return cmp(requireKey(a), requireKey(b));
    }
  }

  // waits for an upgrade or a delete in progress; an upgrade of its own needs the database alone
  function runOpen(req, name, version, alone) {
    lockDatabase(name, [alone ? 'x' : 's'], (gen, lock) => openLocked(req, name, version, alone, gen, lock));
  }

  function openLocked(req, name, asked, alone, gen, lock) {
    let data = databaseOf(name, gen);
    let version = asked;
    const current = data ? data.version : 0;

    if (version === undefined) version = current || 1;

    if (version < current) {
      lh.releaseLock(lock);
      req._done = true;
      req._error = new DOMException(
        'The requested version (' + version + ') is less than the existing version (' + current + ').',
        'VersionError'
      );
      fire([req], 'error', { bubbles: false, cancelable: true });
      return;
    }

    if (version !== current && !alone) {
      // another tab may be first: the version is read again
      lh.releaseLock(lock);
      runOpen(req, name, asked, true);
      return;
    }

    if (!data) {
      data = { name, version: 0, stores: new Map(), gen: 0, connections: new Set() };
      databases.set(name, data);
    }

    const conn = new IDBDatabase(data);

    if (version === current) {
      lh.releaseLock(lock);
      req._done = true;
      req._result = conn;
      fire([req], 'success', null);
      return;
    }

    // connections that don't close on versionchange get a blocked event but aren't waited for
    for (const c of [...data.connections]) {
      if (c === conn || c._closePending) continue;
      fire([c], 'versionchange', null, { oldVersion: current, newVersion: version });
    }

    if ([...data.connections].some(c => c !== conn && !c._closePending)) {
      fire([req], 'blocked', null, { oldVersion: current, newVersion: version });
    }

    const before = { stores: new Map([...data.stores].map(([n, s]) => [n, s])), version: current };

    data.version = version;
    const tx = new IDBTransaction(conn, [...data.stores.keys()], 'versionchange', lock);
    tx._schema = true;
    tx._schemaBefore = before;

    conn._upgrade = tx;
    req._tx = tx;

    tx._onDone = committed => {
      req._tx = null;

      if (committed) {
        req._done = true;
        req._result = conn;
        req._error = null;
        fire([req], 'success', null);
      } else {
        conn._closePending = true;
        conn._closeIfPending();

        // nothing was written yet
        if (!current) databases.delete(name);

        req._done = true;
        req._result = undefined;
        req._error = new DOMException('The version change transaction was aborted.', 'AbortError');
        fire([req], 'error', { bubbles: false, cancelable: true });
      }
    };

    req._done = true;
    req._result = conn;
    fire([req], 'upgradeneeded', null, { oldVersion: current, newVersion: version });
  }

  const factory = new IDBFactory();
  const classes = {
    IDBFactory,
    IDBDatabase,
    IDBTransaction,
    IDBObjectStore,
    IDBIndex,
    IDBCursor,
    IDBCursorWithValue,
    IDBKeyRange,
    IDBRequest,
    IDBOpenDBRequest,
    IDBVersionChangeEvent
  };

  for (const [n, c] of Object.entries(classes))
    defProp(global, n, { value: c, writable: true, configurable: true });

  defProp(global, 'indexedDB', { get: () => factory, configurable: true, enumerable: true });
})(globalThis);
