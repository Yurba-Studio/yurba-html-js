// Offsets are DOM offsets: UTF-16 units and child indexes.
'use strict';
(function (global) {
  const lh = global.__yh;

  // the element's own attribute methods, not a page's replacements: Chrome's property setters run no page code
  const attrSet = (el, n, v) => (lh.ownAttr ? lh.ownAttr.set : el.setAttribute).call(el, n, v);
  const attrRemove = (el, n) => (lh.ownAttr ? lh.ownAttr.remove : el.removeAttribute).call(el, n);
  const attrGet = (el, n) => (lh.ownAttr ? lh.ownAttr.get : el.getAttribute).call(el, n);
  const attrHas = (el, n) => (lh.ownAttr ? lh.ownAttr.has : el.hasAttribute).call(el, n);

  if (!lh.selGet) return;

  const defProp = Object.defineProperty;

  const { trust } = lh;

  const document = global.document;
  const DOMException = global.DOMException;
  const Event = global.Event;
  const Node = global.Node;

  class DataTransferItem {
    constructor(dt, kind, type, value) {
      this._dt = dt;
      this.kind = kind;
      lh.ro(this, 'type').type = type;
      this._v = value;
    }

    getAsString(cb) {
      if (this.kind === 'string' && typeof cb === 'function') lh.queueTask(() => cb(this._v));
    }

    getAsFile() {
      return this.kind === 'file' ? this._v : null;
    }

    webkitGetAsEntry() {
      return null;
    }
  }

  class DataTransferItemList {
    constructor(dt) {
      this._dt = dt;
    }

    get length() { return this._dt._items.length; }

    item(i) {
      return this._dt._items[i] || null;
    }

    add(data, type) {
      if (this._dt._mode !== 'rw') return null;

      if (data instanceof global.File) {
        const it = new DataTransferItem(this._dt, 'file', data.type, data);
        this._dt._items.push(it);
        return it;
      }

      type = String(type).toLowerCase();

      if (this._dt._items.some((x) => x.kind === 'string' && x.type === type)) {
        throw new DOMException(
          `Failed to execute 'add' on 'DataTransferItemList': An item already exists for type '${type}'.`,
          'NotSupportedError'
        );
      }

      const it = new DataTransferItem(this._dt, 'string', type, String(data));

      this._dt._items.push(it);
      return it;
    }

    remove(i) {
      if (this._dt._mode === 'rw') this._dt._items.splice(i, 1);
    }

    clear() {
      if (this._dt._mode === 'rw') this._dt._items = [];
    }

    [Symbol.iterator]() {
      return this._dt._items[Symbol.iterator]();
    }
  }

  class DataTransfer {
    constructor() {
      this._items = [];
      this._mode = 'rw';
      this.dropEffect = 'none';
      this.effectAllowed = 'all';
      this._list = new DataTransferItemList(this);
    }

    get items() { return this._list; }

    get types() {
      const t = [];

      for (const it of this._items) {
        const n = it.kind === 'file' ? 'Files' : it.type;
        if (!t.includes(n)) t.push(n);
      }

      return Object.freeze(t);
    }

    get files() {
      const f = this._items.filter((x) => x.kind === 'file').map((x) => x._v);

      if (global.FileList) return new global.FileList(f);

      f.item = (i) => f[i] || null;
      return f;
    }

    getData(type) {
      if (this._mode === 'protected') return '';

      type = String(type).toLowerCase();
      if (type === 'text') type = 'text/plain';
      if (type === 'url') type = 'text/uri-list';

      const it = this._items.find((x) => x.kind === 'string' && x.type === type);
      return it ? it._v : '';
    }

    setData(type, data) {
      if (this._mode !== 'rw') return;

      type = String(type).toLowerCase();
      if (type === 'text') type = 'text/plain';
      if (type === 'url') type = 'text/uri-list';

      this._items = this._items.filter((x) => !(x.kind === 'string' && x.type === type));
      this._items.push(new DataTransferItem(this, 'string', type, String(data)));
    }

    clearData(type) {
      if (this._mode !== 'rw') return;

      if (type === undefined) this._items = this._items.filter((x) => x.kind === 'file');
      else {
        type = String(type).toLowerCase();
        this._items = this._items.filter((x) => !(x.kind === 'string' && x.type === type));
      }
    }

    setDragImage(img, x, y) {
      this._image = [img, x, y];
    }
  }

  class ClipboardEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      this._data = (init && init.clipboardData) || null;
    }

    get clipboardData() { return this._data; }
  }

  global.DataTransfer = DataTransfer;
  global.DataTransferItem = DataTransferItem;
  global.DataTransferItemList = DataTransferItemList;
  global.ClipboardEvent = ClipboardEvent;

  const isText = (n) => n && (n.nodeType === 3 || n.nodeType === 4);
  const isCharData = (n) => n && (n.nodeType === 3 || n.nodeType === 4 || n.nodeType === 8 || n.nodeType === 7);

  function nodeLength(n) {
    return isCharData(n) ? n.data.length : n.nodeType === 10 ? 0 : n.childNodes.length;
  }

  function indexOf(n) {
    let i = 0;
    for (let c = n.previousSibling; c; c = c.previousSibling)
      i++;

    return i;
  }

  function rootOf(n) {
    while (n.parentNode)
      n = n.parentNode;

    return n;
  }

  function ancestors(n) {
    const a = [];
    for (; n; n = n.parentNode)
      a.push(n);

    return a.reverse();
  }

  function contains(a, b) {
    for (let n = b; n; n = n.parentNode)
      if (n === a) return true;

    return false;
  }

  // -1 before, 0 equal, 1 after
  function comparePoints(na, oa, nb, ob) {
    if (na === nb) return oa === ob ? 0 : oa < ob ? -1 : 1;

    const A = ancestors(na);
    const B = ancestors(nb);

    if (A[0] !== B[0]) return -1;

    let i = 0;
    while (i < A.length && i < B.length && A[i] === B[i])
      i++;

    // na is an ancestor of nb: compare oa with the index of na's child toward nb
    if (i === A.length) {
      const idx = indexOf(B[i]);
      return idx < oa ? 1 : -1;
    }

    if (i === B.length) {
      const idx = indexOf(A[i]);
      return idx < ob ? -1 : 1;
    }

    return indexOf(A[i]) < indexOf(B[i]) ? -1 : 1;
  }

  // held weakly; lh.rangeHooks moves their boundaries on tree changes
  const live = new Set();

  function track(r) {
    const ref = new WeakRef(r);

    r._ref = ref;
    live.add(ref);
    noteLive();
  }

  // while a range is there to move or a selection to read, the native insert (30-fast.js) leaves inserts to 01-core.js
  function noteLive() {
    lh.treeWatch(lh.WATCH.ranges, live.size !== 0 || (selectionReady && (selection._dirty || (!selection._range && !selection._none))));
  }

  const START_TO_START = 0;
  const START_TO_END = 1;
  const END_TO_END = 2;
  const END_TO_START = 3;

  class AbstractRangeBase {
    get startContainer() { return this._sc; }
    get startOffset() { return this._so; }
    get endContainer() { return this._ec; }
    get endOffset() { return this._eo; }
    get collapsed() { return this._sc === this._ec && this._so === this._eo; }
  }

  class StaticRange extends AbstractRangeBase {
    constructor(init) {
      super();

      if (!init || !init.startContainer || !init.endContainer) {
        throw lh.bindingError(TypeError, "Failed to construct 'StaticRange': ", "required members are undefined.");
      }

      this._sc = init.startContainer;
      this._so = init.startOffset >>> 0;
      this._ec = init.endContainer;
      this._eo = init.endOffset >>> 0;
    }
  }

  class Range extends AbstractRangeBase {
    constructor() {
      super();

      this._sc = this._ec = document;
      this._so = this._eo = 0;
      this._sel = null;
      track(this);
    }

    get commonAncestorContainer() {
      const A = ancestors(this._sc);
      const B = ancestors(this._ec);

      let i = 0;
      while (i < A.length && i < B.length && A[i] === B[i])
        i++;

      return A[i - 1] || this._sc;
    }

    _check(n, o, what) {
      if (!n || typeof n.nodeType !== 'number') {
        throw new TypeError(`Failed to execute '${what}' on 'Range': parameter 1 is not of type 'Node'.`);
      }

      if (n.nodeType === 10) {
        throw new DOMException(
          `Failed to execute '${what}' on 'Range': The node provided is of type 'DocumentType'.`,
          'InvalidNodeTypeError'
        );
      }

      if (o > nodeLength(n)) {
        throw new DOMException(
          `Failed to execute '${what}' on 'Range': The offset ${o} is larger than the node's length (${nodeLength(n)}).`,
          'IndexSizeError'
        );
      }
    }

    _set(sc, so, ec, eo) {
      this._sc = sc;
      this._so = so;
      this._ec = ec;
      this._eo = eo;

      if (this._sel) this._sel._fromRange(this);
    }

    setStart(n, o) {
      o = o >>> 0;

      this._check(n, o, 'setStart');

      if (rootOf(n) !== rootOf(this._ec) || comparePoints(n, o, this._ec, this._eo) > 0) this._set(n, o, n, o);
      else this._set(n, o, this._ec, this._eo);
    }

    setEnd(n, o) {
      o = o >>> 0;
      this._check(n, o, 'setEnd');

      if (rootOf(n) !== rootOf(this._sc) || comparePoints(n, o, this._sc, this._so) < 0) this._set(n, o, n, o);
      else this._set(this._sc, this._so, n, o);
    }

    _parentOf(n, what) {
      const p = n && n.parentNode;

      if (!p) throw new DOMException(`Failed to execute '${what}' on 'Range': the given Node has no parent.`, 'InvalidNodeTypeError');

      return p;
    }

    setStartBefore(n) {
      this.setStart(this._parentOf(n, 'setStartBefore'), indexOf(n));
    }

    setStartAfter(n) {
      this.setStart(this._parentOf(n, 'setStartAfter'), indexOf(n) + 1);
    }

    setEndBefore(n) {
      this.setEnd(this._parentOf(n, 'setEndBefore'), indexOf(n));
    }

    setEndAfter(n) {
      this.setEnd(this._parentOf(n, 'setEndAfter'), indexOf(n) + 1);
    }

    collapse(toStart) {
      if (toStart) this._set(this._sc, this._so, this._sc, this._so);
      else this._set(this._ec, this._eo, this._ec, this._eo);
    }

    selectNode(n) {
      const p = this._parentOf(n, 'selectNode');
      const i = indexOf(n);

      this._set(p, i, p, i + 1);
    }

    selectNodeContents(n) {
      if (n.nodeType === 10) {
        throw new DOMException(
          "Failed to execute 'selectNodeContents' on 'Range': The node provided is of type 'DocumentType'.",
          'InvalidNodeTypeError'
        );
      }

      this._set(n, 0, n, nodeLength(n));
    }

    compareBoundaryPoints(how, other) {
      if (how > 3 || how < 0) {
        throw new DOMException(
          "Failed to execute 'compareBoundaryPoints' on 'Range': The comparison method provided must be one of 'START_TO_START', 'START_TO_END', 'END_TO_END', or 'END_TO_START'.",
          'NotSupportedError'
        );
      }

      if (rootOf(this._sc) !== rootOf(other._sc)) {
        throw new DOMException(
          "Failed to execute 'compareBoundaryPoints' on 'Range': The source range is in a different document than this range.",
          'WrongDocumentError'
        );
      }

      const [n1, o1] = how === START_TO_START || how === END_TO_START ? [this._sc, this._so] : [this._ec, this._eo];
      const [n2, o2] = how === START_TO_START || how === START_TO_END ? [other._sc, other._so] : [other._ec, other._eo];

      return comparePoints(n1, o1, n2, o2);
    }

    comparePoint(n, o) {
      if (rootOf(n) !== rootOf(this._sc)) {
        throw new DOMException(
          "Failed to execute 'comparePoint' on 'Range': The node provided and the Range are not in the same tree.",
          'WrongDocumentError'
        );
      }

      o = o >>> 0;
      this._check(n, o, 'comparePoint');

      if (comparePoints(n, o, this._sc, this._so) < 0) return -1;
      if (comparePoints(n, o, this._ec, this._eo) > 0) return 1;
      return 0;
    }

    isPointInRange(n, o) {
      if (rootOf(n) !== rootOf(this._sc)) return false;

      o = o >>> 0;
      this._check(n, o, 'isPointInRange');
      return comparePoints(n, o, this._sc, this._so) >= 0 && comparePoints(n, o, this._ec, this._eo) <= 0;
    }

    intersectsNode(n) {
      if (rootOf(n) !== rootOf(this._sc)) return false;

      const p = n.parentNode;
      if (!p) return true;

      const i = indexOf(n);

      return comparePoints(p, i, this._ec, this._eo) < 0 && comparePoints(p, i + 1, this._sc, this._so) > 0;
    }

    cloneRange() {
      const r = new Range();

      r._sc = this._sc;
      r._so = this._so;
      r._ec = this._ec;
      r._eo = this._eo;

      return r;
    }

    detach() { }

    toString() {
      if (this._sc === this._ec && isText(this._sc)) return this._sc.data.slice(this._so, this._eo);

      let s = '';
      if (isText(this._sc)) s += this._sc.data.slice(this._so);

      for (const n of nodesBetween(this))
        if (isText(n) && n !== this._sc && n !== this._ec) s += n.data;

      if (isText(this._ec)) s += this._ec.data.slice(0, this._eo);

      return s;
    }

    _process(mode) {
      // mode: 0 delete, 1 extract, 2 clone
      const frag = mode ? document.createDocumentFragment() : null;

      if (this.collapsed) return frag;

      const sc = this._sc;
      const so = this._so;
      const ec = this._ec;
      const eo = this._eo;

      if (sc === ec && isCharData(sc)) {
        if (frag) {
          const c = sc.cloneNode(false);
          lh.ro(c, 'data').data = sc.data.slice(so, eo);
          frag.appendChild(c);
        }

        if (mode !== 2) sc.replaceData(so, eo - so, '');
        return frag;
      }

      let common = sc;
      while (!contains(common, ec))
        common = common.parentNode;

      const firstPartial = !contains(sc, ec) ? childOn(common, sc) : null;
      const lastPartial = !contains(ec, sc) ? childOn(common, ec) : null;

      const contained = [];

      for (const c of common.childNodes)
        if (c !== firstPartial && c !== lastPartial && this._contains(c)) contained.push(c);

      let newNode;
      let newOffset;

      if (contains(sc, ec)) {
        newNode = sc;
        newOffset = so;
      } else {
        let ref = sc;
        while (ref.parentNode && !contains(ref.parentNode, ec))
          ref = ref.parentNode;

        newNode = ref.parentNode;
        newOffset = indexOf(ref) + 1;
      }

      if (firstPartial) {
        if (isCharData(firstPartial)) {
          if (frag) {
            const c = sc.cloneNode(false);
            lh.ro(c, 'data').data = sc.data.slice(so);
            frag.appendChild(c);
          }

          if (mode !== 2) sc.replaceData(so, sc.data.length - so, '');
        } else {
          const c = firstPartial.cloneNode(false);
          if (frag) frag.appendChild(c);

          const sub = new Range();
          sub._sc = sc;
          sub._so = so;
          sub._ec = firstPartial;
          sub._eo = nodeLength(firstPartial);

          const inner = sub._process(mode);

          if (frag && inner) c.appendChild(inner);
          dropRange(sub);
        }
      }

      for (const c of contained) {
        if (mode === 2) frag.appendChild(c.cloneNode(true));
        else if (mode === 1) frag.appendChild(c);
        else c.parentNode.removeChild(c);
      }

      if (lastPartial) {
        if (isCharData(lastPartial)) {
          if (frag) {
            const c = ec.cloneNode(false);
            lh.ro(c, 'data').data = ec.data.slice(0, eo);
            frag.appendChild(c);
          }

          if (mode !== 2) ec.replaceData(0, eo, '');
        } else {
          const c = lastPartial.cloneNode(false);
          if (frag) frag.appendChild(c);

          const sub = new Range();
          sub._sc = lastPartial;
          sub._so = 0;
          sub._ec = ec;
          sub._eo = eo;

          const inner = sub._process(mode);

          if (frag && inner) c.appendChild(inner);
          dropRange(sub);
        }
      }

      if (mode !== 2) this._set(newNode, newOffset, newNode, newOffset);

      return frag;
    }

    _contains(n) {
      const p = n.parentNode;
      if (!p) return false;

      const i = indexOf(n);

      return comparePoints(p, i, this._sc, this._so) >= 0 && comparePoints(p, i + 1, this._ec, this._eo) <= 0;
    }

    deleteContents() {
      this._process(0);
    }

    extractContents() {
      return this._process(1);
    }

    cloneContents() {
      return this._process(2);
    }

    insertNode(node) {
      let sc = this._sc;
      let so = this._so;
      if (sc.nodeType === 8 || sc.nodeType === 7 || (isText(sc) && !sc.parentNode) || sc === node) {
        throw new DOMException(
          "Failed to execute 'insertNode' on 'Range': The range start is in a node that can't have children.",
          'HierarchyRequestError'
        );
      }

      let ref;
      let parent;

      if (isText(sc)) {
        ref = sc.splitText(so);
        parent = ref.parentNode;
      } else {
        parent = sc;
        ref = sc.childNodes[so] || null;
      }

      if (ref === node) ref = node.nextSibling;

      const collapsed = this.collapsed;
      const count = node.nodeType === 11 ? node.childNodes.length : 1;

      if (node.parentNode) node.parentNode.removeChild(node);

      const at = ref ? indexOf(ref) : parent.childNodes.length;
      parent.insertBefore(node, ref);

      if (collapsed) this._set(this._sc, this._so, parent, at + count);
    }

    surroundContents(newParent) {
      // partially selected: it holds one boundary and not the other
      for (const [from, other] of [[this._sc, this._ec], [this._ec, this._sc]]) {
        for (let n = from; n && !contains(n, other); n = n.parentNode) {
          if (!isText(n)) {
            throw new DOMException(
              "Failed to execute 'surroundContents' on 'Range': The Range has partially selected a non-Text node.",
              'InvalidStateError'
            );
          }
        }
      }

      if ([9, 10, 11].includes(newParent.nodeType)) {
        throw new DOMException(
          `Failed to execute 'surroundContents' on 'Range': The node provided is of type '${newParent.nodeName}'.`,
          'InvalidNodeTypeError'
        );
      }

      const frag = this.extractContents();

      while (newParent.firstChild)
        newParent.removeChild(newParent.firstChild);

      this.insertNode(newParent);
      newParent.appendChild(frag);
      this.selectNode(newParent);
    }

    // TODO: parse in the context of the start container instead of as a template
    createContextualFragment(html) {
      const t = document.createElement('template');
      t.innerHTML = String(html);

      const f = document.createDocumentFragment();

      for (const n of [...t.content.childNodes])
        f.appendChild(n);

      return f;
    }

    getClientRects() {
      const vp = lh.viewport();

      if (this.collapsed) {
        const r = lh.caretRect(this._sc, this._so);
        return r ? [new DOMRect(r[0] - vp[2], r[1] - vp[3], 0, r[3])] : [];
      }

      // five values a rect, the last is its text
      const a = lh.rangeRects(this._sc, this._so, this._ec, this._eo);

      const out = [];
      let i = 0;
      const addText = () => {
        out.push(new DOMRect(a[i] - vp[2], a[i + 1] - vp[3], a[i + 2], a[i + 3]));
        i += 5;
      };

      // among them, in tree order, the border boxes of the elements the range holds whole while it doesn't hold their parent, as the DOM
      // standard says and Chrome does: a range over a cell whose content is a <div> spans the div, not only its text
      const stop = this._ec.nodeType === 1 || this._ec.nodeType === 9 || this._ec.nodeType === 11
        ? (this._ec.childNodes[this._eo] || nextAfter(this._ec))
        : nextAfter(this._ec);

      let n = this._sc.nodeType === 1 || this._sc.nodeType === 9 || this._sc.nodeType === 11
        ? (this._sc.childNodes[this._so] || nextAfter(this._sc))
        : this._sc;

      for (let guard = 0; n && n !== stop && guard < 200000; guard++) {
        if (n.nodeType === 1 && this._contains(n)) {
          const at = i < a.length ? indexOf(n) : 0;
          while (i < a.length && comparePoints(a[i + 4], 0, n.parentNode, at) < 0)
            addText();

          for (const r of n.getClientRects())
            out.push(r);
          n = nextAfter(n);
        } else n = nextNode(n);
      }

      while (i < a.length)
        addText();

      return out;
    }

    // the union of the rectangles that have an area; the first one when none has (CSSOM)
    getBoundingClientRect() {
      const list = this.getClientRects();

      if (!list.length) return new DOMRect(0, 0, 0, 0);

      let l = Infinity;
      let t = Infinity;
      let r = -Infinity;
      let b = -Infinity;
      let any = false;

      for (const x of list) {
        if (!x.width || !x.height) continue;
        any = true;
        l = Math.min(l, x.left);
        t = Math.min(t, x.top);
        r = Math.max(r, x.right);
        b = Math.max(b, x.bottom);
      }

      if (!any) return new DOMRect(list[0].x, list[0].y, list[0].width, list[0].height);

      return new DOMRect(l, t, r - l, b - t);
    }
  }

  for (const [k, v] of Object.entries({ START_TO_START, START_TO_END, END_TO_END, END_TO_START })) {
    defProp(Range, k, { value: v, enumerable: true });
    defProp(Range.prototype, k, { value: v, enumerable: true });
  }

  function dropRange(r) {
    if (r._ref) live.delete(r._ref);
    noteLive();
  }

  function childOn(ancestor, n) {
    while (n.parentNode !== ancestor)
      n = n.parentNode;

    return n;
  }

  function nodesBetween(r) {
    const out = [];

    let n = r._sc.nodeType === 1 || r._sc.nodeType === 9 || r._sc.nodeType === 11
      ? (r._sc.childNodes[r._so] || nextAfter(r._sc))
      : r._sc;

    const stop = r._ec.nodeType === 1 || r._ec.nodeType === 9 || r._ec.nodeType === 11
      ? (r._ec.childNodes[r._eo] || nextAfter(r._ec))
      : nextAfter(r._ec);

    let guard = 0;

    while (n && n !== stop && guard++ < 200000) {
      out.push(n);
      n = nextNode(n);
    }

    return out;
  }

  function nextNode(n) {
    if (n.firstChild) return n.firstChild;

    return nextAfter(n);
  }

  function nextAfter(n) {
    while (n) {
      if (n.nextSibling) return n.nextSibling;
      n = n.parentNode;
    }

    return null;
  }

  function eachLive(fn) {
    for (const ref of live) {
      const r = ref.deref();

      if (!r) {
        live.delete(ref);
        continue;
      }

      fn(r);
    }

    noteLive();
  }

  // before a tree change the selection is read from the engine; moved boundaries are written back
  let selectionReady = false;

  function selectionTracked() {
    if (selectionReady && (selection._dirty || (!selection._range && !selection._none))) selection._read();
  }

  function moved(r) {
    if (r._sel) r._sel._fromRange(r);
  }

  lh.rangeHooks = {
    removing(node) {
      const parent = node.parentNode;
      if (!parent) return;

      selectionTracked();
      if (!live.size) return;

      const i = indexOf(node);

      eachLive((r) => {
        let changed = false;

        if (contains(node, r._sc)) {
          r._sc = parent;
          r._so = i;
          changed = true;
        } else if (r._sc === parent && r._so > i) {
          r._so--;
          changed = true;
        }

        if (contains(node, r._ec)) {
          r._ec = parent;
          r._eo = i;
          changed = true;
        } else if (r._ec === parent && r._eo > i) {
          r._eo--;
          changed = true;
        }

        if (changed) moved(r);
      });
    },
    inserted(parent, ref, count) {
      if (!parent) return;

      selectionTracked();
      if (!live.size) return;

      const i = (ref ? indexOf(ref) : parent.childNodes.length) - count;

      eachLive((r) => {
        let changed = false;

        if (r._sc === parent && r._so > i) {
          r._so += count;
          changed = true;
        }

        if (r._ec === parent && r._eo > i) {
          r._eo += count;
          changed = true;
        }

        if (changed) moved(r);
      });
    },
    replaced(parent) {
      selectionTracked();

      if (!live.size) return;

      eachLive((r) => {
        const sc = r._sc;
        const so = r._so;
        const ec = r._ec;
        const eo = r._eo;

        if (r._sc !== parent && contains(parent, r._sc)) {
          r._sc = parent;
          r._so = 0;
        } else if (r._sc === parent) r._so = 0;

        if (r._ec !== parent && contains(parent, r._ec)) {
          r._ec = parent;
          r._eo = 0;
        } else if (r._ec === parent) r._eo = 0;

        if (sc !== r._sc || so !== r._so || ec !== r._ec || eo !== r._eo) moved(r);
      });
    },
    data(node, oldData, newData) {
      if (oldData === newData) return;

      selectionTracked();
      if (!live.size) return;

      // only offsets inside the replaced middle move; the common prefix and suffix are kept
      let p = 0;
      const max = Math.min(oldData.length, newData.length);
      while (p < max && oldData[p] === newData[p])
        p++;

      let s = 0;
      while (s < max - p && oldData[oldData.length - 1 - s] === newData[newData.length - 1 - s])
        s++;

      const removedEnd = oldData.length - s;
      const added = newData.length - s - p;
      const fix = (o) => (o <= p ? o : o <= removedEnd ? p : o - (removedEnd - p) + added);

      eachLive((r) => {
        const so = r._so;
        const eo = r._eo;

        if (r._sc === node) r._so = Math.min(fix(r._so), newData.length);
        if (r._ec === node) r._eo = Math.min(fix(r._eo), newData.length);

        if (so !== r._so || eo !== r._eo) moved(r);
      });
    },
    split(node, offset, rest) {
      selectionTracked();

      if (!live.size) return;

      eachLive((r) => {
        let changed = false;

        if (r._sc === node && r._so > offset) {
          r._sc = rest;
          r._so -= offset;
          changed = true;
        }

        if (r._ec === node && r._eo > offset) {
          r._ec = rest;
          r._eo -= offset;
          changed = true;
        }

        if (changed) moved(r);
      });
    },
  };

  // getRangeAt returns the same Range while the selection lasts, and changing that Range changes the selection.
  class Selection {
    // _none: the engine had no selection when last synced, so tree changes skip reading it
    constructor() {
      this._range = null;
      this._anchor = null;
      this._backward = false;
      this._dirty = false;
      this._none = true;
    }

    _read() {
      const s = lh.selGet();

      this._none = !s || !s[0] || !s[2];

      if (this._none) {
        if (this._range) {
          this._range._sel = null;
          this._range = null;
        }
        this._dirty = false;
        noteLive();
        return null;
      }

      const [an, ao, fn, fo] = s;

      const back = comparePoints(an, ao, fn, fo) > 0;
      const r = this._range && !this._dirty ? this._range : (this._range = new Range());

      r._sel = this;

      if (back) {
        r._sc = fn;
        r._so = fo;
        r._ec = an;
        r._eo = ao;
      } else {
        r._sc = an;
        r._so = ao;
        r._ec = fn;
        r._eo = fo;
      }

      this._backward = back;
      this._dirty = false;
      noteLive();

      return r;
    }

    _fromRange(r) {
      if (this._range !== r) return;

      if (this._backward) lh.selSet(r._ec, r._eo, r._sc, r._so);
      else lh.selSet(r._sc, r._so, r._ec, r._eo);
      queueSelectionChange();
    }

    // detaches the selection from any Range the page got earlier, in both directions
    _write(an, ao, fn, fo) {
      if (this._range) {
        this._range._sel = null;
        this._range = null;
      }

      lh.selSet(an, ao, fn, fo);
      this._dirty = false;
      this._none = !an || !fn;
      noteLive();
      queueSelectionChange();
    }

    get anchorNode() {
      const r = this._read();
      return r ? (this._backward ? r._ec : r._sc) : null;
    }

    get anchorOffset() {
      const r = this._read();
      return r ? (this._backward ? r._eo : r._so) : 0;
    }

    get focusNode() {
      const r = this._read();
      return r ? (this._backward ? r._sc : r._ec) : null;
    }

    get focusOffset() {
      const r = this._read();
      return r ? (this._backward ? r._so : r._eo) : 0;
    }

    get isCollapsed() {
      const r = this._read();
      return !r || r.collapsed;
    }

    get rangeCount() { return this._read() ? 1 : 0; }

    get type() {
      const r = this._read();
      return !r ? 'None' : r.collapsed ? 'Caret' : 'Range';
    }

    get direction() {
      const r = this._read();
      return !r || r.collapsed ? 'none' : this._backward ? 'backward' : 'forward';
    }

    getRangeAt(i) {
      const r = this._read();

      if (!r || Number(i) >>> 0 !== 0) {
        throw new DOMException(`Failed to execute 'getRangeAt' on 'Selection': ${i} is not a valid index.`, 'IndexSizeError');
      }

      return r;
    }

    getComposedRanges() {
      const r = this._read();
      return r ? [new StaticRange({ startContainer: r._sc, startOffset: r._so, endContainer: r._ec, endOffset: r._eo })] : [];
    }

    addRange(r) {
      if (!(r instanceof Range)) {
        throw lh.bindingError(TypeError, "Failed to execute 'addRange' on 'Selection': ", "parameter 1 is not of type 'Range'.");
      }

      // matches Chrome: one range
      if (this._read()) return;

      this._backward = false;
      this._write(r._sc, r._so, r._ec, r._eo);
      this._range = r;
      r._sel = this;
    }

    removeRange(r) {
      if (this._read() === r) this.removeAllRanges();
    }

    removeAllRanges() {
      if (this._range) this._range._sel = null;

      this._range = null;
      this._write(null, 0, null, 0);
    }

    empty() {
      this.removeAllRanges();
    }

    collapse(n, o) {
      if (n == null) {
        this.removeAllRanges();
        return;
      }

      o = o >>> 0;

      if (o > nodeLength(n)) {
        throw new DOMException(`Failed to execute 'collapse' on 'Selection': There is no child at offset ${o}.`, 'IndexSizeError');
      }

      this._write(n, o, n, o);
    }

    setPosition(n, o) {
      this.collapse(n, o);
    }

    collapseToStart() {
      const r = this._read();

      if (!r) {
        throw new DOMException("Failed to execute 'collapseToStart' on 'Selection': there is no selection.", 'InvalidStateError');
      }

      this._write(r._sc, r._so, r._sc, r._so);
    }

    collapseToEnd() {
      const r = this._read();

      if (!r) {
        throw new DOMException("Failed to execute 'collapseToEnd' on 'Selection': there is no selection.", 'InvalidStateError');
      }

      this._write(r._ec, r._eo, r._ec, r._eo);
    }

    extend(n, o) {
      const r = this._read();

      if (!r) {
        throw new DOMException(
          "Failed to execute 'extend' on 'Selection': This Selection object doesn't have any Ranges.",
          'InvalidStateError'
        );
      }

      const an = this._backward ? r._ec : r._sc;
      const ao = this._backward ? r._eo : r._so;

      this._write(an, ao, n, o >>> 0);
    }

    setBaseAndExtent(an, ao, fn, fo) {
      this._write(an, ao >>> 0, fn, fo >>> 0);
    }

    selectAllChildren(n) {
      this._write(n, 0, n, n.childNodes.length);
    }

    deleteFromDocument() {
      const r = this._read();
      if (r) r.deleteContents();
    }

    containsNode(n, partial) {
      const r = this._read();
      if (!r || !n) return false;

      if (partial) return r.intersectsNode(n);

      const p = n.parentNode;
      if (!p) return false;

      const i = indexOf(n);

      return comparePoints(p, i, r._sc, r._so) >= 0 && comparePoints(p, i + 1, r._ec, r._eo) <= 0;
    }

    toString() {
      const r = this._read();
      return r ? r.toString() : '';
    }

    modify(alter, direction, granularity) {
      const r = this._read();
      if (!r) return;

      const forward = direction === 'forward' || direction === 'right';
      const fn = this._backward ? r._sc : r._ec;
      const fo = this._backward ? r._so : r._eo;
      const an = this._backward ? r._ec : r._sc;
      const ao = this._backward ? r._eo : r._so;
      const host = lh.editingHost(fn.nodeType === 1 ? fn : fn.parentNode) || document.body;

      const to = movePoint(host, fn, fo, forward, granularity || 'character');
      if (!to) return;

      if (alter === 'extend') this._write(an, ao, to[0], to[1]);
      else if (!r.collapsed && (granularity || 'character') === 'character') {
        if (forward) this._write(r._ec, r._eo, r._ec, r._eo);
        else this._write(r._sc, r._so, r._sc, r._so);
      } else this._write(to[0], to[1], to[0], to[1]);
    }
  }

  const selection = new Selection();
  selectionReady = true;

  let selectionChangeQueued = false;

  function queueSelectionChange() {
    if (selectionChangeQueued) return;
    selectionChangeQueued = true;

    lh.queueTask(() => {
      selectionChangeQueued = false;
      lh.dispatch(document, trust(new Event('selectionchange')));
    });
  }

  lh.selectionChanged = () => {
    selection._dirty = true;
    noteLive();
    queueSelectionChange();
  };

  global.getSelection = () => (lh.detached ? null : selection);
  defProp(Object.getPrototypeOf(document), 'getSelection', { value: () => selection, writable: true, configurable: true });

  function textsOf(host) {
    const out = [];
    (function walk(n) {
      for (const c of n.childNodes) {
        if (isText(c)) out.push(c);
        else if (c.nodeType === 1 && c.getAttribute('contenteditable') !== 'false') walk(c);
      }
    })(host);

    return out;
  }

  function textPoint(host, n, o) {
    o = Math.min(o, nodeLength(n));

    if (isText(n)) return [n, o];

    const kids = n.childNodes;
    if (o < kids.length) {
      const t = textsOf(kids[o]);

      if (isText(kids[o])) return [kids[o], 0];
      if (t.length) return [t[0], 0];
    }

    if (o > 0) {
      const k = kids[o - 1];
      if (isText(k)) return [k, k.data.length];

      const t = textsOf(k);
      if (t.length) return [t[t.length - 1], t[t.length - 1].data.length];
    }

    return [n, o];
  }

  const isLowSurrogate = (c) => c >= 0xDC00 && c <= 0xDFFF;
  const isWordChar = (ch) => /[\p{L}\p{N}_]/u.test(ch);

  function movePoint(host, n, o, forward, granularity) {
    if (granularity === 'documentboundary' || granularity === 'paragraphboundary') {
      const t = textsOf(host);

      if (!t.length) return [host, forward ? host.childNodes.length : 0];

      return forward ? [t[t.length - 1], t[t.length - 1].data.length] : [t[0], 0];
    }
    if (granularity === 'line' || granularity === 'lineboundary') {
      const c = lh.caretRect(n, o);

      if (!c) return null;

      const hr = lh.rect(host);
      let p;

      if (granularity === 'lineboundary') {
        p = lh.caretFromPoint(forward ? hr[0] + hr[2] + 1 : hr[0] - 1, c[1] + c[3] / 2, host);
      } else {
        const x = selection._goalX !== undefined ? selection._goalX : c[0];
        p = lh.caretFromPoint(x, forward ? c[1] + c[3] * 1.5 : c[1] - c[3] * 0.5, host);

        if (p) {
          const pr = lh.caretRect(p[0], p[1]);
          if (pr && Math.abs(pr[1] - c[1]) < c[3] / 2) p = movePoint(host, n, o, forward, 'documentboundary');
        }
      }

      return p;
    }

    let [tn, to] = textPoint(host, n, o);
    const texts = textsOf(host);

    if (!isText(tn)) {
      if (!texts.length) return null;
      return forward ? [texts[0], 0] : [texts[texts.length - 1], texts[texts.length - 1].data.length];
    }

    let i = texts.indexOf(tn);

    const step = () => {
      if (forward) {
        if (to < tn.data.length) {
          const ch = String.fromCodePoint(tn.data.codePointAt(to));
          to += ch.length;
          return ch;
        }

        if (i + 1 >= texts.length) return null;

        tn = texts[++i];
        to = 0;
        return '\n'; // into the next text node, counted as a line break
      }

      if (to > 0) {
        to -= to > 1 && isLowSurrogate(tn.data.charCodeAt(to - 1)) ? 2 : 1;
        return String.fromCodePoint(tn.data.codePointAt(to));
      }

      if (i <= 0) return null;

      tn = texts[--i];
      to = tn.data.length;
      return '\n';
    };

    if (granularity === 'word') {
      let ch;
      while ((ch = step()) !== null && !isWordChar(ch)) { }

      if (ch === null) return [tn, to];

      for (; ;) {
        const sn = tn;
        const so = to;

        ch = step();
        if (ch === null) break;

        if (!isWordChar(ch)) {
          tn = sn;
          to = so;
          break;
        }
      }

      return [tn, to];
    }

    return step() === null ? null : [tn, to];
  }

  const HTMLElement = global.HTMLElement;

  defProp(HTMLElement.prototype, 'isContentEditable', {
    get() {
      return !!lh.editingHost(this) && lh.connected(this);
    },
    configurable: true, enumerable: true
  });

  defProp(HTMLElement.prototype, 'contentEditable', {
    get() {
      const v = attrGet(this, 'contenteditable');

      if (v === null) return 'inherit';

      const l = v.toLowerCase();
      return l === '' || l === 'true' ? 'true'
        : l === 'false' ? 'false'
          : l === 'plaintext-only' ? 'plaintext-only'
            : 'inherit';
    },
    set(v) {
      const l = String(v).toLowerCase();
      if (l === 'inherit') attrRemove(this, 'contenteditable');
      else if (l === 'true' || l === 'false' || l === 'plaintext-only') attrSet(this, 'contenteditable', l);
      else {
        throw new DOMException(
          "Failed to set the 'contentEditable' property on 'HTMLElement': The value provided ('" + v +
            "') is not one of 'true', 'false', 'plaintext-only', or 'inherit'.",
          'SyntaxError'
        );
      }
    },
    configurable: true, enumerable: true,
  });

  const docProto = Object.getPrototypeOf(document);

  defProp(docProto, 'designMode', {
    get() {
      return lh.designMode() ? 'on' : 'off';
    },
    set(v) {
      lh.designMode(String(v).toLowerCase() === 'on');
    },
    configurable: true, enumerable: true
  });

  function activeHost() {
    const a = lh.activeElement();

    return a && lh.editingHost(a) === a ? a : null;
  }

  const plainOnly = (host) => (host.getAttribute('contenteditable') || '').toLowerCase() === 'plaintext-only';

  const histories = new WeakMap();

  function pathOf(host, n) {
    const p = [];

    for (; n && n !== host; n = n.parentNode)
      p.unshift(indexOf(n));

    return n === host ? p : null;
  }

  function nodeAt(host, p) {
    let n = host;

    for (const i of p) {
      n = n.childNodes[i];
      if (!n) return null;
    }

    return n;
  }

  function snapshot(host) {
    const r = selection._read();

    const s = r && contains(host, r._sc) && contains(host, r._ec)
      ? [pathOf(host, r._sc), r._so, pathOf(host, r._ec), r._eo]
      : null;

    return { html: host.innerHTML, sel: s };
  }

  function restore(host, snap) {
    host.innerHTML = snap.html;

    if (snap.sel) {
      const a = nodeAt(host, snap.sel[0]);
      const b = nodeAt(host, snap.sel[2]);

      if (a && b) {
        selection._write(a, Math.min(snap.sel[1], nodeLength(a)), b, Math.min(snap.sel[3], nodeLength(b)));
        return;
      }
    }

    placeAtEnd(host);
  }

  function remember(host, kind) {
    let h = histories.get(host);
    if (!h) histories.set(host, (h = { undo: [], redo: [], last: '', at: 0 }));

    // typing in quick succession is one undo step
    const now = lh.now();

    if (kind === 'insertText' && h.last === kind && now - h.at < 1000) {
      h.at = now;
      return;
    }

    h.undo.push(snapshot(host));
    if (h.undo.length > 100) h.undo.shift();

    h.redo = [];
    h.last = kind;
    h.at = now;
  }

  function fireInput(host, type, inputType, data, ranges, dataTransfer) {
    const ev = trust(new global.InputEvent(type, {
      bubbles: true,
      cancelable: type === 'beforeinput',
      composed: true,
      inputType,
      data: data === undefined ? null : data,
      dataTransfer: dataTransfer || null,
    }));
    if (type === 'beforeinput') defProp(ev, 'getTargetRanges', { value: () => ranges || [] });

    lh.dispatch(host, ev);
    return !ev.defaultPrevented;
  }

  function currentRange(host) {
    const r = selection._read();

    if (r && contains(host, r._sc) && contains(host, r._ec)) return r;

    placeAtEnd(host);
    return selection._read();
  }

  function staticOf(r) {
    return new StaticRange({ startContainer: r._sc, startOffset: r._so, endContainer: r._ec, endOffset: r._eo });
  }

  function placeAtEnd(host) {
    const t = textsOf(host);

    if (t.length) selection._write(t[t.length - 1], t[t.length - 1].data.length, t[t.length - 1], t[t.length - 1].data.length);
    else selection._write(host, host.childNodes.length, host, host.childNodes.length);
  }

  function edit(host, inputType, data, change, dataTransfer) {
    const r = currentRange(host);
    if (!r) return false;

    if (!fireInput(host, 'beforeinput', inputType, data, [staticOf(r)], dataTransfer)) return true;

    remember(host, inputType);
    change(r);

    selection._goalX = undefined;
    fireInput(host, 'input', inputType, data, null, dataTransfer);

    return true;
  }

  const BLOCKS = new Set([
    'DIV', 'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TD', 'TH', 'DT', 'DD', 'SECTION', 'ARTICLE', 'HEADER',
    'FOOTER', 'ADDRESS'
  ]);

  function blockOf(host, n) {
    for (; n && n !== host; n = n.parentNode)
      if (n.nodeType === 1 && BLOCKS.has(n.tagName)) return n;
    return host;
  }

  // a table cell is edited as a host of its own: no edit at its edge splits it or joins it with another
  function cellOf(host, n) {
    for (; n && n !== host; n = n.parentNode)
      if (n.nodeType === 1 && /^(TD|TH|CAPTION)$/.test(n.tagName)) return n;
    return host;
  }

  const startsLine = (n) => n.nodeType === 1 &&
    (BLOCKS.has(n.tagName) || /^(UL|OL|DL|TABLE|HR|FIGURE|FORM|MAIN|NAV|ASIDE)$/.test(n.tagName));

  function fillEmpty(block) {
    if (!textsOf(block).some((t) => t.data.length) && !block.querySelector('br,img,video,iframe,input,hr')) {
      block.appendChild(document.createElement('br'));
    }
  }

  function collapseTo(n, o) {
    selection._write(n, o, n, o);
  }

  function insertTextAt(host, r, text) {
    if (!r.collapsed) r.deleteContents();

    let [n, o] = textPoint(host, r._sc, r._so);

    // a no-break space where a normal one would collapse
    if (text === ' ' && isText(n)) {
      const prev = o > 0 ? n.data[o - 1] : '';
      const next = n.data[o] || '';
      if (o === 0 || prev === ' ' || prev === ' ' || o === n.data.length || next === ' ') text = ' ';
    }

    if (isText(n)) {
      // a no-break space before new text becomes a normal space
      if (
        text !== ' ' &&
        o > 1 &&
        n.data[o - 1] === ' ' &&
        n.data[o - 2] !== ' ' &&
        n.data[o - 2] !== ' '
      ) n.replaceData(o - 1, 1, ' ');

      // the <br> that held an empty block's line goes away with the first text
      const block = blockOf(host, n);
      const last = block.lastChild;
      const placeholder = last &&
        last.nodeName === 'BR' &&
        !(last.previousSibling && last.previousSibling.nodeName === 'BR') &&
        !textsOf(block).some((t) => t.data.length)
          ? last
          : null;

      n.insertData(o, text);
      if (placeholder) placeholder.remove();

      collapseTo(n, o + text.length);
      return;
    }

    const t = document.createTextNode(text === ' ' ? ' ' : text);
    const at = n.childNodes[o] || null;

    if (at && at.nodeName === 'BR' && !at.nextSibling && (!at.previousSibling || at.previousSibling.nodeName === 'BR')) {
      n.replaceChild(t, at);
    } else n.insertBefore(t, at);

    collapseTo(t, t.data.length);
  }

  function insertNodesAt(host, r, nodes) {
    if (!r.collapsed) r.deleteContents();

    let [n, o] = [r._sc, r._so];
    let parent;
    let ref;

    if (isText(n)) {
      ref = o === 0 ? n : o >= n.data.length ? n.nextSibling : n.splitText(o);
      parent = n.parentNode;
    } else {
      parent = n;
      ref = n.childNodes[o] || null;
    }

    let last = null;
    for (const node of nodes) {
      parent.insertBefore(node, ref);
      last = node;
    }

    if (last) {
      if (isText(last)) collapseTo(last, last.data.length);
      else collapseTo(last.parentNode, indexOf(last) + 1);
    }
  }

  function insertParagraph(host, r) {
    if (!r.collapsed) r.deleteContents();

    const [n, o] = textPoint(host, r._sc, r._so);

    host = cellOf(host, n);
    const block = blockOf(host, n);

    if (block === host) {
      if (!host.childNodes.length) {
        const a = document.createElement('div');
        const b = document.createElement('div');

        fillEmpty(a);
        fillEmpty(b);

        host.append(a, b);
        collapseTo(b, 0);
        return;
      }

      // matches Chrome: inline content in the host splits as "ab<div>c</div>"
      let top = n === host ? null : n;
      while (top && top.parentNode !== host)
        top = top.parentNode;

      let end = top ? top.nextSibling : host.childNodes[o] || null;
      while (end && !(end.nodeType === 1 && BLOCKS.has(end.tagName)))
        end = end.nextSibling;

      const rest = new Range();
      rest.setStart(n, o);
      if (end) rest.setEndBefore(end);
      else rest.setEnd(host, host.childNodes.length);

      const frag = rest.extractContents();
      dropRange(rest);

      const div = document.createElement('div');
      div.appendChild(frag);
      host.insertBefore(div, end);

      let before = div.previousSibling;
      while (before && isText(before) && !before.data.length)
        before = before.previousSibling;

      if (!before || (before.nodeType === 1 && BLOCKS.has(before.tagName))) {
        host.insertBefore(document.createElement('br'), div);
      }

      fillEmpty(div);

      const t = textsOf(div);
      if (t.length && t[0].data.length) collapseTo(t[0], 0);
      else collapseTo(div, 0);

      return;
    }

    const tail = new Range();
    tail.setStart(n, o);
    tail.setEnd(block, block.childNodes.length);

    const frag = tail.extractContents();
    dropRange(tail);

    if (/^H[1-6]$/.test(block.tagName) && !frag.textContent) {
      const d = document.createElement('div');

      block.parentNode.insertBefore(d, block.nextSibling);

      fillEmpty(block);
      fillEmpty(d);

      collapseTo(d, 0);
      return;
    }

    const next = block.cloneNode(false);
    next.removeAttribute && next.removeAttribute('id');
    next.appendChild(frag);

    block.parentNode.insertBefore(next, block.nextSibling);

    fillEmpty(block);
    fillEmpty(next);

    const t = textsOf(next);
    if (t.length && t[0].data.length) collapseTo(t[0], 0);
    else collapseTo(next, 0);
  }

  function insertLineBreak(host, r) {
    if (!r.collapsed) r.deleteContents();

    const br = document.createElement('br');
    insertNodesAt(host, selection._read(), [br]);

    // a <br> at the end of a block needs another one for the empty line to show
    const after = br.nextSibling;
    if (!after || (isText(after) && !after.data.length && !after.nextSibling)) {
      br.parentNode.insertBefore(document.createElement('br'), br.nextSibling);
    }

    collapseTo(br.parentNode, indexOf(br) + 1);
  }

  // the line that starts in the block "from" goes to the end of the line before it, which is in the block "to"; scope is
  // the host or the table cell they are in
  function joinBlocks(host, scope, to, from) {
    const moved = [];

    // where in "to"
    let before = null;

    if (contains(from, to)) {
      // text beside the block: only its own line moves
      for (let c = childOn(from, to).nextSibling; c && !startsLine(c); c = c.nextSibling) {
        moved.push(c);
        if (c.nodeName === 'BR') break;
      }
    } else {
      moved.push(...from.childNodes);
      if (contains(to, from)) before = childOn(to, from);
    }

    const last = before ? before.previousSibling : to.lastChild;
    if (last && last.nodeName === 'BR') to.removeChild(last);

    const at = before ? indexOf(before) : to.childNodes.length;

    for (const c of moved)
      to.insertBefore(c, before);

    if (!contains(from, to)) {
      // what follows it in "to" stays on a line of its own
      const next = before === from ? from.nextSibling : null;

      if (next && !startsLine(next) && next.nodeName !== 'BR' && !(isText(next) && !next.data.trim())) {
        to.insertBefore(document.createElement('br'), from);
      }

      let gone = from;
      while (
        gone.parentNode !== scope &&
        gone.parentNode !== to &&
        ![...gone.parentNode.childNodes].some((c) => c !== gone && !(isText(c) && !c.data.trim()))
      )
        gone = gone.parentNode;

      gone.parentNode.removeChild(gone);
    }

    if (to !== scope) fillEmpty(to);

    const p = textPoint(host, to, at);
    collapseTo(p[0], p[1]);
  }

  function deleteBy(host, r, forward, granularity) {
    if (!r.collapsed) {
      r.deleteContents();
      afterDelete(host);
      return;
    }

    const [n, o] = textPoint(host, r._sc, r._so);
    const to = movePoint(host, n, o, forward, granularity);
    if (!to) return;

    const scope = cellOf(host, n);
    if (cellOf(host, to[0]) !== scope) return;

    const del = new Range();
    if (forward) {
      del.setStart(n, o);
      del.setEnd(to[0], to[1]);
    } else {
      del.setStart(to[0], to[1]);
      del.setEnd(n, o);
    }

    const startBlock = blockOf(scope, del._sc);
    const endBlock = blockOf(scope, del._ec);

    if (startBlock !== endBlock) {
      dropRange(del);
      joinBlocks(host, scope, startBlock, endBlock);
      return;
    }

    // a <br> between the two points counts as a character
    const brs = nodesBetween(del).filter((x) => x.nodeName === 'BR');

    if (!del.collapsed || brs.length) {
      if (del.collapsed && brs.length) {
        const br = brs[0];

        collapseTo(br.parentNode, indexOf(br));
        br.parentNode.removeChild(br);
      } else {
        del.deleteContents();
        collapseTo(del._sc, del._so);
      }
    }

    dropRange(del);
    afterDelete(host);
  }

  function afterDelete(host) {
    const r = selection._read();
    if (!r) return;

    const block = blockOf(host, r._sc);
    if (block !== host) fillEmpty(block);

    if (isText(r._sc) && !r._sc.data.length && r._sc.parentNode) {
      const p = r._sc.parentNode;
      const i = indexOf(r._sc);

      p.removeChild(r._sc);
      collapseTo(p, i);
    }
  }

  const STYLES = {
    bold: ['B', 'STRONG'],
    italic: ['I', 'EM'],
    underline: ['U'],
    strikethrough: ['S', 'STRIKE', 'DEL'],
    subscript: ['SUB'],
    superscript: ['SUP'],
  };

  function inStyle(n, tags, host) {
    for (; n && n !== host; n = n.parentNode)
      if (n.nodeType === 1 && tags.includes(n.tagName)) return n;
    return null;
  }

  function toggleStyle(host, r, name) {
    const tags = STYLES[name];

    const outer = inStyle(r.commonAncestorContainer, tags, host);

    if (outer) {
      const p = outer.parentNode;

      while (outer.firstChild)
        p.insertBefore(outer.firstChild, outer);

      p.removeChild(outer);
      return;
    }

    if (r.collapsed) return;

    const el = document.createElement(tags[0].toLowerCase());
    el.appendChild(r.extractContents());
    r.insertNode(el);

    selection._write(el, 0, el, el.childNodes.length);
  }

  function fromHtml(html) {
    const t = document.createElement('template');
    t.innerHTML = html;

    return [...t.content.childNodes];
  }

  function insertPlainText(host, r, text) {
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');

    if (lines.length === 1) {
      insertTextAt(host, r, lines[0]);
      return;
    }

    if (!r.collapsed) r.deleteContents();

    for (let i = 0; i < lines.length; i++) {
      if (i > 0) {
        if (plainOnly(host)) insertLineBreak(host, selection._read());
        else insertParagraph(host, selection._read());
      }

      if (lines[i]) insertTextAt(host, selection._read(), lines[i]);
    }
  }

  const commands = {
    inserttext: (h, r, v) => insertTextAt(h, r, String(v)),
    insertparagraph: (h, r) => insertParagraph(h, r),
    insertlinebreak: (h, r) => insertLineBreak(h, r),
    delete: (h, r) => deleteBy(h, r, false, 'character'),
    forwarddelete: (h, r) => deleteBy(h, r, true, 'character'),
    inserthtml: (h, r, v) => insertNodesAt(h, r, fromHtml(String(v))),
    insertimage: (h, r, v) => {
      const img = document.createElement('img');

      img.src = String(v);

      insertNodesAt(h, r, [img]);
    },
    createlink: (h, r, v) => {
      if (r.collapsed) return;

      const a = document.createElement('a');
      a.href = String(v);
      a.appendChild(r.extractContents());

      r.insertNode(a);
    },
    unlink: (h, r) => {
      const a = inStyle(r.commonAncestorContainer, ['A'], h);

      if (a) {
        const p = a.parentNode;

        while (a.firstChild)
          p.insertBefore(a.firstChild, a);

        p.removeChild(a);
      }
    },
    removeformat: (h, r) => {
      if (r.collapsed) return;

      const text = r.toString();

      r.deleteContents();
      insertTextAt(h, selection._read(), text);
    },
    insertorderedlist: (h, r) => makeList(h, r, 'ol'),
    insertunorderedlist: (h, r) => makeList(h, r, 'ul'),
    formatblock: (h, r, v) => {
      const tag = String(v).replace(/[<>]/g, '').toLowerCase() || 'p';

      h = cellOf(h, r._sc);
      const b = blockOf(h, r._sc);

      const nb = document.createElement(tag);

      if (b === h) {
        while (h.firstChild)
          nb.appendChild(h.firstChild);
        h.appendChild(nb);
      } else {
        while (b.firstChild)
          nb.appendChild(b.firstChild);
        b.parentNode.replaceChild(nb, b);
      }
    },
    selectall: (h) => selection._write(h, 0, h, h.childNodes.length),
  };

  for (const k of Object.keys(STYLES))
    commands[k] = (h, r) => toggleStyle(h, r, k);

  const INPUT_TYPES = {
    inserttext: 'insertText',
    insertparagraph: 'insertParagraph',
    insertlinebreak: 'insertLineBreak',
    delete: 'deleteContentBackward',
    forwarddelete: 'deleteContentForward',
    inserthtml: 'insertHTML',
    bold: 'formatBold',
    italic: 'formatItalic',
    underline: 'formatUnderline',
    strikethrough: 'formatStrikeThrough',
    subscript: 'formatSubscript',
    superscript: 'formatSuperscript',
    createlink: 'insertLink',
    removeformat: 'formatRemove',
    insertorderedlist: 'insertOrderedList',
    insertunorderedlist: 'insertUnorderedList',
    insertimage: 'insertFromPaste',
    unlink: 'insertLink',
    formatblock: 'formatBlock'
  };

  function makeList(host, r, tag) {
    host = cellOf(host, r._sc);
    const b = blockOf(host, r._sc);

    const list = document.createElement(tag);
    const li = document.createElement('li');
    list.appendChild(li);

    if (b === host) {
      while (host.firstChild)
        li.appendChild(host.firstChild);
      host.appendChild(list);
    } else {
      while (b.firstChild)
        li.appendChild(b.firstChild);
      b.parentNode.replaceChild(list, b);
    }

    fillEmpty(li);
  }

  // a focused <input> or <textarea>
  function focusedField() {
    const a = lh.activeElement();

    if (!a || (a.localName !== 'input' && a.localName !== 'textarea') || a.disabled) return null;

    return lh.fieldValue(a) !== null &&
      !['checkbox', 'radio', 'range', 'color', 'file', 'hidden', 'submit', 'reset', 'button', 'image'].includes(a.type) ? a : null;
  }

  // one that takes text
  function activeField() {
    const f = focusedField();

    return f && !f.readOnly ? f : null;
  }

  // the focused field with [start, end] of its selection, if some text in it is selected (never a password)
  function selectedField() {
    const f = activeHost() ? null : focusedField();

    if (!f || f.type === 'password') return null;
    const s = lh.fieldSelection(f);

    return s && s[0] !== s[1] ? [f, Math.min(s[0], s[1]), Math.max(s[0], s[1])] : null;
  }

  function canCopy(cut) {
    if (!lh.userActivation()) return false;

    const f = selectedField();

    return f ? !cut || !f[0].readOnly : !selection.isCollapsed && (!cut || !!activeHost());
  }

  function execCommand(cmd, showUI, value) {
    cmd = String(cmd).toLowerCase();

    // a text field's undo history is the engine's (Ctrl+Z works on it too)
    if ((cmd === 'undo' || cmd === 'redo') && !activeHost()) {
      const f = activeField();
      return f ? lh.fieldHistory(f, cmd === 'redo') : false;
    }

    const host = activeHost();

    if (cmd === 'copy' || cmd === 'cut') return clipboardAction(cmd, host);

    // only the user pastes
    if (cmd === 'paste') return false;

    if (cmd === 'undo' || cmd === 'redo') return host ? history(host, cmd === 'redo') : false;
    if (!host || !commands[cmd]) return false;

    if (cmd === 'selectall') {
      commands.selectall(host);
      return true;
    }

    const r = currentRange(host);
    if (!r) return false;

    // execCommand fires input but not beforeinput
    remember(host, INPUT_TYPES[cmd] || cmd);

    commands[cmd](host, r, value === undefined ? '' : value);

    fireInput(host, 'input', INPUT_TYPES[cmd] || '', cmd === 'inserttext' ? String(value) : null);
    return true;
  }

  const docExtras = {
    execCommand,
    queryCommandSupported(c) {
      c = String(c).toLowerCase();

      return !!commands[c] || ['copy', 'cut', 'paste', 'undo', 'redo'].includes(c);
    },
    queryCommandEnabled(c) {
      c = String(c).toLowerCase();

      return c === 'copy' || c === 'cut' ? canCopy(c === 'cut')
        : (c === 'undo' || c === 'redo') && !activeHost() ? !!activeField()
          : !!activeHost() && (!!commands[c] || c === 'undo' || c === 'redo');
    },
    queryCommandState(c) {
      const t = STYLES[String(c).toLowerCase()];
      const r = selection._read();
      const h = activeHost();

      return !!(t && r && h && inStyle(r.commonAncestorContainer, t, h));
    },
    queryCommandValue(c) {
      if (String(c).toLowerCase() === 'formatblock') {
        const r = selection._read();
        const h = activeHost();

        if (r && h) {
          const cell = cellOf(h, r._sc);
          const b = blockOf(cell, r._sc);
          return b === cell ? '' : b.tagName.toLowerCase();
        }
      }

      return String(this.queryCommandState(c));
    },
    queryCommandIndeterm() { return false; },
  };

  for (const [k, v] of Object.entries(docExtras))
    defProp(docProto, k, { value: v, writable: true, configurable: true });

  function history(host, redo) {
    const h = histories.get(host);

    if (!h) return false;

    const from = redo ? h.redo : h.undo;
    const to = redo ? h.undo : h.redo;

    if (!from.length) return false;

    if (!fireInput(host, 'beforeinput', redo ? 'historyRedo' : 'historyUndo', null, [])) return true;

    to.push(snapshot(host));
    restore(host, from.pop());

    h.last = '';
    fireInput(host, 'input', redo ? 'historyRedo' : 'historyUndo', null);

    return true;
  }

  function DataTransferOf(text, html) {
    const dt = new global.DataTransfer();

    if (text !== undefined && text !== null) dt.setData('text/plain', text);
    if (html) dt.setData('text/html', html);

    return dt;
  }

  function selectedHtml() {
    const r = selection._read();

    if (!r || r.collapsed) return '';

    const d = document.createElement('div');
    d.appendChild(r.cloneContents());

    return d.innerHTML;
  }

  // only for the user's click or key; cut deletes only in an editing host or a field that takes text
  function clipboardAction(kind, host) {
    if (!lh.userActivation()) return false;

    const field = selectedField();
    const target = (host || (field && field[0]) || (selection._read() && selection._read()._sc.parentNode)) || document.body;

    const dt = DataTransferOf();

    const ev = trust(new global.ClipboardEvent(kind, { bubbles: true, cancelable: true, composed: true, clipboardData: dt }));
    lh.dispatch(target, ev);

    if (ev.defaultPrevented) return lh.clipboardWrite(dt.getData('text/plain'), dt.getData('text/html'));

    // the copy listener may have changed the selection
    const now = selectedField();

    if (now) {
      const [f, start, end] = now;
      if (kind === 'cut' && f.readOnly) return false;

      if (!lh.clipboardWrite(String(lh.fieldValue(f)).slice(start, end), '')) return false;

      if (kind === 'cut') {
        f.setRangeText('', start, end);
        lh.dispatch(f, trust(new global.InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteByCut', data: null })));
      }

      return true;
    }

    if (selection.isCollapsed) return false;
    if (!lh.clipboardWrite(selection.toString(), selectedHtml())) return false;

    if (kind === 'cut' && host) edit(host, 'deleteByCut', null, (r) => {
      r.deleteContents();
      afterDelete(host);
    });

    return true;
  }

  // Pasted HTML comes from another page: nothing in it may run. The methods are the prototypes' own: a <form> gives its
  // fields under their names.
  const attributeNames = global.Element.prototype.getAttributeNames;
  const elementRemove = global.Element.prototype.remove;
  const getOwn = global.Element.prototype.getAttribute;
  const removeOwn = global.Element.prototype.removeAttribute;
  const UNSAFE = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'link', 'meta']);

  function withoutScripts(parent) {
    for (const n of [...lh.childNodes(parent)]) {
      if (lh.nodeType(n) !== 1) continue;

      const tag = String(lh.tagName(n)).toLowerCase().replace(/^.*:/, '');

      if (UNSAFE.has(tag)) {
        elementRemove.call(n);
        continue;
      }

      const animates = tag === 'set' || tag.startsWith('animate');

      for (const name of attributeNames.call(n)) {
        const value = String(getOwn.call(n, name)).replace(/[\u0000-\u0020]/g, '').toLowerCase();
        if (
          /^on/i.test(name) ||
          name.toLowerCase() === 'srcdoc' ||
          value.startsWith('javascript:') ||
          (animates && value.includes('javascript:'))
        ) removeOwn.call(n, name);
      }

      if (tag === 'template' && n.content) withoutScripts(n.content);
      withoutScripts(n);
    }
  }

  function pastedNodes(html) {
    const t = document.createElement('template');
    t.innerHTML = html;

    withoutScripts(t.content);

    return [...t.content.childNodes];
  }

  function paste(host, plain) {
    const data = lh.clipboardPaste();
    if (!data) return;

    const [text, html] = data;
    const dt = DataTransferOf(text, plain ? '' : html);
    const ev = trust(new global.ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true, clipboardData: dt }));
    lh.dispatch(host, ev);
    if (ev.defaultPrevented) return;

    const rich = !plain && html && !plainOnly(host);

    edit(host, 'insertFromPaste', rich ? null : text, (r) => {
      if (rich) insertNodesAt(host, r, pastedNodes(html));
      else insertPlainText(host, r, text);
    }, dt);
  }

  lh.editText = function (text) {
    const host = activeHost();
    if (!host) return false;

    edit(host, 'insertText', text, (r) => insertTextAt(host, r, text));
    return true;
  };

  lh.editKey = function (target, init) {
    const host = activeHost();
    if (!host || !init) return false;

    const key = init.key;
    const ctrl = !!(init.ctrlKey || init.metaKey);
    const shift = !!init.shiftKey;

    const move = (forward, granularity) => {
      const r = selection._read();
      if (!r) {
        placeAtEnd(host);
        return true;
      }

      // moving up and down keeps the caret's column
      if (granularity === 'line') {
        if (selection._goalX === undefined) {
          const c = lh.caretRect(selection.focusNode, selection.focusOffset);
          if (c) selection._goalX = c[0];
        }
      } else selection._goalX = undefined;

      const goal = selection._goalX;

      selection.modify(shift ? 'extend' : 'move', forward ? 'forward' : 'backward', granularity);
      if (granularity === 'line') selection._goalX = goal;

      return true;
    };

    switch (key) {
      case 'Backspace': return edit(
        host,
        ctrl ? 'deleteWordBackward' : 'deleteContentBackward',
        null,
        (r) => deleteBy(host, r, false, ctrl ? 'word' : 'character')
      );
      case 'Delete': return edit(
        host,
        ctrl ? 'deleteWordForward' : 'deleteContentForward',
        null,
        (r) => deleteBy(host, r, true, ctrl ? 'word' : 'character')
      );
      case 'Enter':
        if (shift || plainOnly(host)) return edit(host, 'insertLineBreak', null, (r) => insertLineBreak(host, r));
        return edit(host, 'insertParagraph', null, (r) => insertParagraph(host, r));
      case 'ArrowLeft': return move(false, ctrl ? 'word' : 'character');
      case 'ArrowRight': return move(true, ctrl ? 'word' : 'character');
      case 'ArrowUp': return move(false, 'line');
      case 'ArrowDown': return move(true, 'line');
      case 'Home': return move(false, ctrl ? 'documentboundary' : 'lineboundary');
      case 'End': return move(true, ctrl ? 'documentboundary' : 'lineboundary');
    }

    if (!ctrl || init.altKey) return false;

    switch (String(key).toLowerCase()) {
      case 'a':
      case 'ф':
        selection._write(host, 0, host, host.childNodes.length);
        return true;
      case 'c':
      case 'с':
        clipboardAction('copy', host);
        return true;
      case 'x':
      case 'ч':
        clipboardAction('cut', host);
        return true;
      case 'v':
      case 'м':
        paste(host, shift);
        return true;
      case 'z':
      case 'я':
        history(host, shift);
        return true;
      case 'y':
      case 'н':
        history(host, true);
        return true;
      case 'b':
      case 'и': return plainOnly(host) ? false : edit(host, 'formatBold', null, (r) => toggleStyle(host, r, 'bold'));
      case 'i':
      case 'ш': return plainOnly(host) ? false : edit(host, 'formatItalic', null, (r) => toggleStyle(host, r, 'italic'));
      case 'u':
      case 'г': return plainOnly(host) ? false : edit(host, 'formatUnderline', null, (r) => toggleStyle(host, r, 'underline'));
    }

    return false;
  };

  // matches Chrome: focus() on an editing host puts the caret at its start
  const origFocus = HTMLElement.prototype.focus;
  if (origFocus) {
    defProp(HTMLElement.prototype, 'focus', {
      value: function (options) {
        const editable = lh.editingHost(this) === this;
        const had = lh.activeElement() === this;

        origFocus.call(this, options);

        if (editable && !had && lh.activeElement() === this) {
          const r = selection._read();
          if (!r || !contains(this, r._sc)) {
            const t = textsOf(this);
            if (t.length) collapseTo(t[0], 0);
            else collapseTo(this, 0);
          }
        }
      },
      writable: true,
      configurable: true
    });
  }

  class CaretPosition {
    constructor(n, o) {
      this.offsetNode = n;
      lh.ro(this, 'offset').offset = o;
    }

    getClientRect() {
      const r = new Range();
      r.setStart(this.offsetNode, this.offset);

      const b = r.getBoundingClientRect();

      dropRange(r);
      return b;
    }
  }

  function caretAt(x, y) {
    const vp = lh.viewport();

    return lh.caretFromPoint(Number(x) + vp[2], Number(y) + vp[3], null);
  }

  defProp(docProto, 'caretPositionFromPoint', {
    value(x, y) {
      const p = caretAt(x, y);

      return p ? new CaretPosition(p[0], p[1]) : null;
    },
    writable: true,
    configurable: true
  });

  defProp(docProto, 'caretRangeFromPoint', {
    value(x, y) {
      const p = caretAt(x, y);

      if (!p) return null;

      const r = new Range();
      r.setStart(p[0], p[1]);

      return r;
    },
    writable: true,
    configurable: true
  });

  const clip = global.navigator.clipboard;
  if (clip) {
    // the engine looks at the user's activation and the permission too: a page can replace the promise methods used here
    const store = (text, html) => {
      if (!lh.clipboardWrite(text, html)) throw new DOMException('Document is not focused.', 'NotAllowedError');
    };

    const load = () => {
      const data = lh.clipboardRead();

      if (!data) throw new DOMException('Read permission denied.', 'NotAllowedError');

      return data;
    };

    clip.writeText = (text) => {
      if (!(lh.userActivation && lh.userActivation())) {
        return Promise.reject(new DOMException('Document is not focused.', 'NotAllowedError'));
      }

      try {
        store(String(text), '');
      } catch (e) {
        return Promise.reject(e);
      }

      return Promise.resolve();
    };

    clip.readText = () => lh.askPermission(['clipboard-read']).then(([st]) => {
      if (st !== 1) throw new DOMException('Read permission denied.', 'NotAllowedError');

      return load()[0];
    });

    clip.write = (items) => {
      if (!(lh.userActivation && lh.userActivation())) {
        return Promise.reject(new DOMException('Document is not focused.', 'NotAllowedError'));
      }

      if (items && items.length > 1) {
        return Promise.reject(new DOMException('Support for multiple ClipboardItems is not implemented.', 'NotAllowedError'));
      }
      const item = items && items[0];

      if (!item || !item.getType) return Promise.resolve();

      // the host takes text only
      if (!item.types.some((t) => global.ClipboardItem.supports(t))) {
        return Promise.reject(new DOMException(`Type ${item.types[0]} not supported on write.`, 'NotAllowedError'));
      }

      const get = (t) => (item.types.includes(t) ? item.getType(t).then((b) => b.text()) : Promise.resolve(''));

      return Promise.all([get('text/plain'), get('text/html')]).then(([t, h]) => { store(t, h); });
    };

    clip.read = () => lh.askPermission(['clipboard-read']).then(([st]) => {
      if (st !== 1) throw new DOMException('Read permission denied.', 'NotAllowedError');

      const [t, h] = load();

      const data = { 'text/plain': new global.Blob([t], { type: 'text/plain' }) };
      if (h) data['text/html'] = new global.Blob([h], { type: 'text/html' });

      return [new global.ClipboardItem(data)];
    });
  }

  if (!global.ClipboardItem) {
    global.ClipboardItem = class ClipboardItem {
      constructor(items) {
        this._items = Object.assign({}, items);
        if (!Object.keys(this._items).length) throw new TypeError("Failed to construct 'ClipboardItem': Empty dictionary argument");
      }

      get types() { return Object.freeze(Object.keys(this._items)); }

      // each value is a string, a Blob or a promise of one
      getType(t) {
        t = String(t);

        if (!Object.hasOwn(this._items, t)) {
          return Promise.reject(new DOMException(
            "Failed to execute 'getType' on 'ClipboardItem': The type was not found",
            'NotFoundError'
          ));
        }

        return Promise.resolve(this._items[t]).then((v) => (v instanceof global.Blob ? v : new global.Blob([String(v)], { type: t })));
      }

      static supports(t) {
        return t === 'text/plain' || t === 'text/html';
      }
    };
  }

  for (const [name, cls] of Object.entries({ Range, StaticRange, Selection, CaretPosition })) {
    defProp(cls.prototype, Symbol.toStringTag, { value: name, configurable: true });
    defProp(global, name, { value: cls, writable: true, configurable: true });
  }

  if (global.AbstractRange) Object.setPrototypeOf(AbstractRangeBase.prototype, global.AbstractRange.prototype);
  else defProp(global, 'AbstractRange', { value: AbstractRangeBase, writable: true, configurable: true });
})(globalThis);
