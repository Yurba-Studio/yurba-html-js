// The SVG DOM beyond the element classes of 01-core.js: where a shape is on the page, animated lengths, transform and
// point lists, the length of a path and the points along it, the text measuring methods.
//
// An inline <svg> is drawn as a picture, and its descendants have no boxes. Their geometry comes from the renderer
// (lh.svgShape, see el_svg::shape_geometry), so it is the geometry of what is drawn; where the renderer has nothing
// (a detached element, a tag it does not know) the attributes are computed here.
'use strict';
(function (global) {
  const lh = global.__yh;

  const parts = lh.svgParts;
  const TOKEN = lh.privateSymbol('svg');
  const illegal = () => new TypeError('Illegal constructor');

  const guard = t => {
    if (t !== TOKEN) throw illegal();
  };

  const defGetter = (proto, name, get) => Object.defineProperty(proto, name, { get, configurable: true, enumerable: true });

  const indexError = (what, i, n) => new global.DOMException(
    `Failed to execute '${what}': The index provided (${i}) is greater than the maximum bound (${n}).`,
    'IndexSizeError'
  );

  // the HTML parser lowercases attribute names (viewBox is kept as viewbox)
  const attr = (el, name) => {
    const v = lh.getAttr(el, name);
    return v !== null ? v : lh.getAttr(el, name.toLowerCase());
  };

  const NUMBER = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';
  const numbersIn = text => (String(text || '').match(new RegExp(NUMBER, 'g')) || []).map(Number);

  // one object per element and name, so that el.x === el.x
  const kept = (el, name, make) => {
    const map = el._svgKept || (el._svgKept = new Map());

    let v = map.get(name);
    if (!v) map.set(name, v = make());

    return v;
  };

  const mulMatrix = (p, q) => [
    p[0] * q[0] + p[2] * q[1],
    p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3],
    p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4],
    p[1] * q[4] + p[3] * q[5] + p[5],
  ];

  const { SVGElement, SVGSVGElement, SVGGraphicsElement, SVGGeometryElement, SVGTextContentElement, DOMRect } = global;

  const isRoot = el => el instanceof SVGSVGElement && !(el.parentNode instanceof SVGElement);

  function rootOf(el) {
    let root = null;
    for (let e = el; e; e = e.parentNode) {
      if (e instanceof SVGSVGElement) root = e;
    }

    return root;
  }

  // The content box of the outermost <svg> in client coordinates and how much CSS transforms scale it. A rotated or
  // skewed <svg> is taken by the box around it.

  function rootBox(root) {
    const plain = lh.rect(root);
    const drawn = lh.rect(root, true);
    const vp = lh.viewport();

    const cs = global.getComputedStyle(root);
    const px = name => parseFloat(cs[name]) || 0;

    const sx = plain[2] > 0 ? drawn[2] / plain[2] : 1;
    const sy = plain[3] > 0 ? drawn[3] / plain[3] : 1;

    const left = px('borderLeftWidth') + px('paddingLeft');
    const top = px('borderTopWidth') + px('paddingTop');

    return {
      x: drawn[0] - vp[2] + left * sx,
      y: drawn[1] - vp[3] + top * sy,
      sx,
      sy,
      width: Math.max(0, plain[2] - left - px('borderRightWidth') - px('paddingRight')),
      height: Math.max(0, plain[3] - top - px('borderBottomWidth') - px('paddingBottom'))
    };
  }

  // viewBox and preserveAspectRatio of an <svg> whose viewport is width x height
  function viewMatrix(svg, width, height) {
    const vb = numbersIn(attr(svg, 'viewBox'));
    if (vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) return [1, 0, 0, 1, 0, 0];

    const words = (attr(svg, 'preserveAspectRatio') || 'xMidYMid meet').trim().split(/\s+/);
    const align = words[0] === 'defer' ? words[1] || 'xMidYMid' : words[0];

    let sx = width / vb[2];
    let sy = height / vb[3];
    if (align !== 'none') sx = sy = words.includes('slice') ? Math.max(sx, sy) : Math.min(sx, sy);

    let tx = -vb[0] * sx;
    let ty = -vb[1] * sy;

    if (align !== 'none') {
      if (align.includes('xMid')) tx += (width - vb[2] * sx) / 2;
      else if (align.includes('xMax')) tx += width - vb[2] * sx;

      if (align.includes('YMid')) ty += (height - vb[3] * sy) / 2;
      else if (align.includes('YMax')) ty += height - vb[3] * sy;
    }

    return [sx, 0, 0, sy, tx, ty];
  }

  const drawn = el => {
    if (!lh.connected(el)) return null;

    const v = lh.svgShape(el);

    return v.length ? v : null;
  };

  // the element's coordinates to the corner of the outermost <svg>'s content box, in CSS pixels
  function toRoot(el) {
    const root = rootOf(el);

    if (!root) return [1, 0, 0, 1, 0, 0];

    if (el !== root) {
      const v = lh.connected(el) ? lh.svgShape(el, true) : [];
      if (v.length) return v;
    }

    let m = [1, 0, 0, 1, 0, 0];

    for (let e = el; e && e !== root; e = e.parentNode)
      m = mulMatrix(parts.transform(e), m);

    const box = lh.connected(root) ? rootBox(root) : { width: parts.num(root, 'width'), height: parts.num(root, 'height') };

    return mulMatrix(viewMatrix(root, box.width, box.height), m);
  }

  function clientRect(el) {
    const v = drawn(el);

    if (!v) return new DOMRect(0, 0, 0, 0);

    const o = rootBox(rootOf(el));

    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;

    const [left, top, width, height] = v.slice(4, 8); // the stroke is not in it
    for (const [x, y] of [[left, top], [left + width, top], [left, top + height], [left + width, top + height]]) {
      const cx = (v[8] * x + v[10] * y + v[12]) * o.sx + o.x;
      const cy = (v[9] * x + v[11] * y + v[13]) * o.sy + o.y;

      x0 = Math.min(x0, cx);
      y0 = Math.min(y0, cy);
      x1 = Math.max(x1, cx);
      y1 = Math.max(y1, cy);
    }

    return new DOMRect(x0, y0, x1 - x0, y1 - y0);
  }

  // Element's, not SVGElement's: 22-platform.js wraps these two to return a DOMRectList
  const boxless = el => el instanceof SVGElement && !isRoot(el);
  const elementRect = global.Element.prototype.getBoundingClientRect;
  const elementRects = global.Element.prototype.getClientRects;

  global.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    return boxless(this) ? clientRect(this) : elementRect.call(this);
  };

  global.Element.prototype.getClientRects = function getClientRects() {
    if (!boxless(this)) return elementRects.call(this);

    return drawn(this) ? [clientRect(this)] : [];
  };

  const jsBBox = SVGElement.prototype.getBBox;

  Object.assign(SVGElement.prototype, {
    getBBox() {
      const v = isRoot(this) ? null : drawn(this);

      const r = v ? new DOMRect(v[4], v[5], v[6], v[7]) : jsBBox.call(this);

      return lh.svgRect(r.x, r.y, r.width, r.height);
    },

    getCTM() { return rootOf(this) ? new global.DOMMatrix(toRoot(this)) : null; },

    getScreenCTM() {
      const root = rootOf(this);

      if (!root) return null;

      const m = toRoot(this);
      const o = lh.connected(root) ? rootBox(root) : { x: 0, y: 0, sx: 1, sy: 1 };

      return new global.DOMMatrix([m[0] * o.sx, m[1] * o.sy, m[2] * o.sx, m[3] * o.sy, m[4] * o.sx + o.x, m[5] * o.sy + o.y]);
    },

    createSVGPoint() { return new global.DOMPoint(); },
  });

  for (const name of ['getBBox', 'getCTM', 'getScreenCTM', 'createSVGPoint'])
    Object.defineProperty(SVGElement.prototype, name, { enumerable: false });

  defGetter(SVGElement.prototype, 'nearestViewportElement', function () {
    const p = this.parentElement;

    return p ? p.closest('svg') : null;
  });

  defGetter(SVGElement.prototype, 'farthestViewportElement', function () {
    const r = rootOf(this);

    return r === this ? null : r;
  });

  const UNITS = ['', '', '%', 'em', 'ex', 'px', 'cm', 'mm', 'in', 'pt', 'pc'];
  const TO_PX = { px: 1, cm: 96 / 2.54, mm: 96 / 25.4, in: 96, pt: 96 / 72, pc: 16 };
  const lengthRe = new RegExp('^\\s*(' + NUMBER + ')\\s*(%|em|ex|px|cm|mm|in|pt|pc)?\\s*$', 'i');

  const parseLength = text => {
    const m = lengthRe.exec(text);

    return m ? [Number(m[1]), (m[2] || '').toLowerCase()] : null;
  };

  // the size a percentage of a length refers to: the viewBox of the nearest <svg>, or that <svg>'s own size
  function percentBase(el, dir) {
    let svg = el instanceof SVGSVGElement
      ? (el.parentNode instanceof SVGElement ? el.parentNode.closest('svg') : null)
      : el.closest ? el.closest('svg') : null;

    if (!svg) return 0;

    const vb = numbersIn(attr(svg, 'viewBox'));

    let w;
    let h;

    if (vb.length === 4) {
      w = vb[2];
      h = vb[3];
    } else if (isRoot(svg) && lh.connected(svg)) {
      const b = rootBox(svg);
      w = b.width;
      h = b.height;
    } else {
      w = parts.num(svg, 'width');
      h = parts.num(svg, 'height');
    }

    return dir === 'x' ? w : dir === 'y' ? h : Math.sqrt((w * w + h * h) / 2);
  }

  function userUnits(el, n, unit, dir) {
    if (unit === '' || unit === 'px') return n;

    if (unit === '%') return el ? n * percentBase(el, dir) / 100 : 0;

    if (unit === 'em' || unit === 'ex') {
      const size = el && lh.connected(el) ? parseFloat(global.getComputedStyle(el).fontSize) || 16 : 16;
      return n * (unit === 'em' ? size : size / 2);
    }

    return n * TO_PX[unit];
  }

  // the value of a length attribute in user units
  function lengthOf(el, name, dir, def) {
    const p = parseLength(attr(el, name) ?? '');

    return p ? userUnits(el, p[0], p[1], dir) : def === undefined ? 0 : def;
  }

  class SVGLength {
    constructor(t, el, name, dir, def) {
      guard(t);
      this._el = el;
      this._name = name;
      this._dir = dir;
      this._def = def || '0';
      this._text = this._def;
      this._list = null;
    }

    _get() {
      if (!this._el) return this._text;

      const v = attr(this._el, this._name);

      return v !== null && parseLength(v) ? v : this._def;
    }

    _put(text) {
      if (this._el) {
        this._el.setAttribute(this._name, text);
      } else {
        const list = this._list;

        if (list) list._items();
        this._text = text;

        if (this._list) list._store();
      }
    }

    // the element that em and % refer to
    get _of() { return this._el || (this._list ? this._list._el : null); }

    get unitType() {
      const p = parseLength(this._get());

      return p ? Math.max(1, UNITS.indexOf(p[1], 1)) : 0;
    }

    get value() {
      const el = this._el;
      const p = parseLength(this._get());

      // the outermost <svg> is as large as its box, whatever its attributes say in percent or do not say
      if (
        el && isRoot(el) && lh.connected(el)
        && (this._name === 'width' || this._name === 'height')
        && (attr(el, this._name) === null || p[1] === '%')
      ) {
        const b = rootBox(el);
        return this._name === 'width' ? b.width : b.height;
      }

      return userUnits(this._of, p[0], p[1], this._dir);
    }

    set value(v) {
      v = Number(v);

      if (!Number.isFinite(v))
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'value' property on 'SVGLength': ",
          "The provided float value is non-finite."
        );

      this._put(String(v));
    }

    get valueInSpecifiedUnits() { return parseLength(this._get())[0]; }

    set valueInSpecifiedUnits(v) {
      v = Number(v);

      if (!Number.isFinite(v))
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'valueInSpecifiedUnits' property on 'SVGLength': ",
          "The provided float value is non-finite."
        );

      this._put(v + parseLength(this._get())[1]);
    }

    get valueAsString() {
      const p = parseLength(this._get());

      return p[0] + p[1];
    }

    set valueAsString(text) {
      if (!parseLength(String(text))) throw new global.DOMException(`The value provided ('${text}') is invalid.`, 'SyntaxError');

      this._put(String(text).trim());
    }

    newValueSpecifiedUnits(type, v) {
      if (!(type >= 1 && type <= 10))
        throw new global.DOMException(`Cannot set value with unknown or invalid units (${type}).`, 'NotSupportedError');

      this._put(Number(v) + UNITS[type]);
    }

    convertToSpecifiedUnits(type) {
      if (!(type >= 1 && type <= 10))
        throw new global.DOMException(`Cannot convert to unknown or invalid units (${type}).`, 'NotSupportedError');

      const user = this.value;
      const one = userUnits(this._of, 1, UNITS[type], this._dir);

      this._put((one ? user / one : 0) + UNITS[type]);
    }
  }

  ['UNKNOWN', 'NUMBER', 'PERCENTAGE', 'EMS', 'EXS', 'PX', 'CM', 'MM', 'IN', 'PT', 'PC'].forEach((n, i) => {
    for (const o of [SVGLength, SVGLength.prototype])
      Object.defineProperty(o, 'SVG_LENGTHTYPE_' + n, { value: i, enumerable: true });
  });

  class SVGAnimatedLength {
    constructor(t, el, name, dir, def) {
      guard(t);
      this._base = new SVGLength(TOKEN, el, name, dir, def);
    }

    get baseVal() { return this._base; }
    get animVal() { return this._base; }
  }

  // [property, direction of a percentage, default]; the attribute has the property's name
  function lengths(C, list) {
    for (const [name, dir, def] of list)
      defGetter(C.prototype, name, function () {
        return kept(this, name, () => new SVGAnimatedLength(TOKEN, this, name, dir, def));
      });
  }

  const BOX = [['x', 'x'], ['y', 'y'], ['width', 'x'], ['height', 'y']];

  lengths(global.SVGRectElement, [...BOX, ['rx', 'x'], ['ry', 'y']]);
  lengths(global.SVGCircleElement, [['cx', 'x'], ['cy', 'y'], ['r', 'o']]);
  lengths(global.SVGEllipseElement, [['cx', 'x'], ['cy', 'y'], ['rx', 'x'], ['ry', 'y']]);
  lengths(global.SVGLineElement, [['x1', 'x'], ['y1', 'y'], ['x2', 'x'], ['y2', 'y']]);
  lengths(SVGSVGElement, [['x', 'x'], ['y', 'y'], ['width', 'x', '100%'], ['height', 'y', '100%']]);

  for (const C of [global.SVGUseElement, global.SVGImageElement, global.SVGForeignObjectElement])
    lengths(C, BOX);
  lengths(global.SVGPatternElement, BOX);

  lengths(global.SVGMaskElement, [['x', 'x', '-10%'], ['y', 'y', '-10%'], ['width', 'x', '120%'], ['height', 'y', '120%']]);
  lengths(global.SVGFilterElement, [['x', 'x', '-10%'], ['y', 'y', '-10%'], ['width', 'x', '120%'], ['height', 'y', '120%']]);
  lengths(global.SVGLinearGradientElement, [['x1', 'x'], ['y1', 'y'], ['x2', 'x', '100%'], ['y2', 'y']]);
  lengths(global.SVGRadialGradientElement, [
    ['cx', 'x', '50%'],
    ['cy', 'y', '50%'],
    ['r', 'o', '50%'],
    ['fx', 'x', '50%'],
    ['fy', 'y', '50%'],
    ['fr', 'o'],
  ]);

  lengths(global.SVGMarkerElement, [['refX', 'x'], ['refY', 'y'], ['markerWidth', 'x', '3'], ['markerHeight', 'y', '3']]);
  lengths(SVGTextContentElement, [['textLength', 'x']]);

  // The methods of a list kept in one attribute, for SVGLengthList and SVGPointList. The items stay the same objects while
  // the attribute's text is the one they were made from, and a change of an item writes the attribute (_store).
  // An item asks _items() before it writes: a script that changed the attribute meanwhile has let it go.
  // The class gives _parse(text), _join(items), _own(item): the item to put in the list, and _free(item).
  class AttributeList {
    _items() {
      const text = attr(this._el, this._name) || '';
      if (text !== this._src) {
        for (const t of this._all)
          this._free(t);
        this._all = this._parse(text);
        this._src = text;
      }
      return this._all;
    }

    _store() {
      this._src = this._join(this._all);
      this._el.setAttribute(this._name, this._src);
    }

    _at(method, i) {
      const items = this._items();
      i = i >>> 0;

      if (i >= items.length) throw indexError(method, i, items.length);

      return i;
    }

    get numberOfItems() { return this._items().length; }
    get length() { return this._items().length; }

    getItem(i) {
      i = this._at('getItem', i);
      return this._all[i];
    }

    clear() {
      for (const t of this._items())
        this._free(t);

      this._all = [];
      this._store();
    }

    initialize(t) {
      this._items();
      t = this._own(t);

      for (const o of this._all)
        this._free(o);

      this._all = [t];
      this._store();

      return t;
    }

    appendItem(t) {
      this._items();

      t = this._own(t);

      this._all.push(t);
      this._store();

      return t;
    }

    insertItemBefore(t, i) {
      const items = this._items();

      t = this._own(t);

      items.splice(Math.min(i >>> 0, items.length), 0, t);
      this._store();

      return t;
    }

    replaceItem(t, i) {
      i = this._at('replaceItem', i);

      t = this._own(t);

      this._free(this._all[i]);
      this._all[i] = t;

      this._store();
      return t;
    }

    removeItem(i) {
      i = this._at('removeItem', i);

      const [t] = this._all.splice(i, 1);

      this._free(t);
      this._store();

      return t;
    }

    [Symbol.iterator]() {
      return this._items()[Symbol.iterator]();
    }
  }

  function listMethods(C) {
    for (const k of Reflect.ownKeys(AttributeList.prototype))
      if (k !== 'constructor')
        Object.defineProperty(C.prototype, k, Object.getOwnPropertyDescriptor(AttributeList.prototype, k));
  }

  // a list of lengths in one attribute: x, y, dx, dy of text
  class SVGLengthList {
    constructor(t, el, name, dir) {
      guard(t);
      this._el = el;
      this._name = name;
      this._dir = dir;
      this._src = null;
      this._all = [];
    }

    _item(text) {
      const l = new SVGLength(TOKEN, null, null, this._dir);

      l._text = text;
      l._list = this;

      return l;
    }

    _parse(text) {
      return text.split(/[\s,]+/).filter(s => parseLength(s)).map(s => this._item(s));
    }

    _join(items) {
      return items.map(l => l._text).join(' ');
    }

    // one that is in a list already, or is an attribute of its own, goes in as a copy
    _own(l) {
      if (!(l instanceof SVGLength)) throw new TypeError("parameter 1 is not of type 'SVGLength'.");

      if (l._el || l._list) return this._item(l._get());

      l._list = this;
      l._dir = this._dir;

      return l;
    }

    _free(l) {
      l._list = null;
    }
  }

  listMethods(SVGLengthList);

  class SVGAnimatedLengthList {
    constructor(t, el, name, dir) {
      guard(t);
      this._base = new SVGLengthList(TOKEN, el, name, dir);
    }

    get baseVal() { return this._base; }
    get animVal() { return this._base; }
  }

  class SVGNumber {
    constructor(t) {
      guard(t);
      this.value = 0;
    }
  }

  class SVGAnimatedNumber {
    constructor(t, el, name, def) {
      guard(t);
      this._el = el;
      this._name = name;
      this._def = def || 0;
    }

    get baseVal() {
      const n = parseFloat(attr(this._el, this._name));

      return Number.isFinite(n) ? (/%\s*$/.test(attr(this._el, this._name)) ? n / 100 : n) : this._def;
    }

    set baseVal(v) { this._el.setAttribute(this._name, String(Number(v))); }
    get animVal() { return this.baseVal; }
  }

  class SVGAnimatedEnumeration {
    constructor(t, el, name, words, def) {
      guard(t);
      this._el = el;
      this._name = name;
      this._words = words;
      this._def = def;
    }

    get baseVal() {
      const i = this._words.indexOf(attr(this._el, this._name));

      return i > 0 ? i : this._def;
    }

    set baseVal(v) {
      v = v >>> 0;

      if (v === 0 || v >= this._words.length) throw new TypeError(`The enumeration value provided (${v}) is invalid.`);

      this._el.setAttribute(this._name, this._words[v]);
    }

    get animVal() { return this.baseVal; }
  }

  const number = (C, name, def) => defGetter(C.prototype, name, function () {
    return kept(this, name, () => new SVGAnimatedNumber(TOKEN, this, name, def));
  });

  const enumeration = (C, name, words, def) => defGetter(C.prototype, name, function () {
    return kept(this, name, () => new SVGAnimatedEnumeration(TOKEN, this, name, words, def));
  });

  const UNIT_WORDS = [null, 'userSpaceOnUse', 'objectBoundingBox'];

  number(global.SVGStopElement, 'offset');
  number(SVGGeometryElement, 'pathLength');
  enumeration(SVGTextContentElement, 'lengthAdjust', [null, 'spacing', 'spacingAndGlyphs'], 1);

  for (const C of [global.SVGLinearGradientElement, global.SVGRadialGradientElement]) {
    enumeration(C, 'gradientUnits', UNIT_WORDS, 2);
    enumeration(C, 'spreadMethod', [null, 'pad', 'reflect', 'repeat'], 1);
  }

  enumeration(global.SVGClipPathElement, 'clipPathUnits', UNIT_WORDS, 1);
  enumeration(global.SVGMaskElement, 'maskUnits', UNIT_WORDS, 2);
  enumeration(global.SVGMaskElement, 'maskContentUnits', UNIT_WORDS, 1);
  enumeration(global.SVGPatternElement, 'patternUnits', UNIT_WORDS, 2);
  enumeration(global.SVGPatternElement, 'patternContentUnits', UNIT_WORDS, 1);
  enumeration(global.SVGFilterElement, 'filterUnits', UNIT_WORDS, 2);
  enumeration(global.SVGFilterElement, 'primitiveUnits', UNIT_WORDS, 1);
  enumeration(global.SVGMarkerElement, 'markerUnits', [null, 'userSpaceOnUse', 'strokeWidth'], 2);

  class SVGAnimatedRect {
    constructor(t, el, name) {
      guard(t);

      const rect = new DOMRect(0, 0, 0, 0);

      ['x', 'y', 'width', 'height'].forEach((k, i) => Object.defineProperty(rect, k, {
        get: () => {
          const n = numbersIn(attr(el, name));
          return n.length === 4 ? n[i] : 0;
        },
        set: v => {
          const n = numbersIn(attr(el, name));

          const all = n.length === 4 ? n : [0, 0, 0, 0];
          all[i] = Number(v);

          el.setAttribute(name, all.join(' '));
        },
        configurable: true,
        enumerable: true,
      }));

      this._base = rect;
    }

    get baseVal() { return this._base; }
    get animVal() { return this._base; }
  }

  const ALIGNS = [null, 'none', 'xMinYMin', 'xMidYMin', 'xMaxYMin', 'xMinYMid', 'xMidYMid', 'xMaxYMid', 'xMinYMax', 'xMidYMax', 'xMaxYMax'];

  class SVGPreserveAspectRatio {
    constructor(t, el) {
      guard(t);
      this._el = el;
    }

    _words() {
      const w = (attr(this._el, 'preserveAspectRatio') || '').trim().split(/\s+/).filter(s => s !== 'defer');

      return [ALIGNS.includes(w[0]) ? w[0] : 'xMidYMid', w[1] === 'slice' ? 'slice' : 'meet'];
    }

    get align() { return ALIGNS.indexOf(this._words()[0]); }

    set align(v) {
      if (!(v >= 1 && v <= 10)) throw new global.DOMException('The alignment provided is invalid.', 'NotSupportedError');

      this._el.setAttribute('preserveAspectRatio', ALIGNS[v] + ' ' + this._words()[1]);
    }

    get meetOrSlice() { return this._words()[1] === 'slice' ? 2 : 1; }

    set meetOrSlice(v) {
      if (v !== 1 && v !== 2) throw new global.DOMException('The meetOrSlice provided is invalid.', 'NotSupportedError');

      this._el.setAttribute('preserveAspectRatio', this._words()[0] + (v === 2 ? ' slice' : ' meet'));
    }
  }

  ALIGNS.forEach((n, i) => {
    for (const o of [SVGPreserveAspectRatio, SVGPreserveAspectRatio.prototype])
      Object.defineProperty(o, 'SVG_PRESERVEASPECTRATIO_' + (n ? n.toUpperCase() : 'UNKNOWN'), { value: i, enumerable: true });
  });

  ['UNKNOWN', 'MEET', 'SLICE'].forEach((n, i) => {
    for (const o of [SVGPreserveAspectRatio, SVGPreserveAspectRatio.prototype])
      Object.defineProperty(o, 'SVG_MEETORSLICE_' + n, { value: i, enumerable: true });
  });

  class SVGAnimatedPreserveAspectRatio {
    constructor(t, el) {
      guard(t);
      this._base = new SVGPreserveAspectRatio(TOKEN, el);
    }

    get baseVal() { return this._base; }
    get animVal() { return this._base; }
  }

  for (const C of [SVGSVGElement, global.SVGSymbolElement, global.SVGPatternElement, global.SVGMarkerElement]) {
    defGetter(C.prototype, 'viewBox', function () {
      return kept(this, 'viewBox', () => new SVGAnimatedRect(TOKEN, this, 'viewBox'));
    });

    defGetter(C.prototype, 'preserveAspectRatio', function () {
      return kept(this, 'preserveAspectRatio', () => new SVGAnimatedPreserveAspectRatio(TOKEN, this));
    });
  }

  defGetter(global.SVGImageElement.prototype, 'preserveAspectRatio', function () {
    return kept(this, 'preserveAspectRatio', () => new SVGAnimatedPreserveAspectRatio(TOKEN, this));
  });

  const RAD = Math.PI / 180;
  const fmt = n => String(Math.round(n * 1e6) / 1e6);

  class SVGTransform {
    constructor(t) {
      guard(t);
      this._type = 1;
      this._m = [1, 0, 0, 1, 0, 0];
      this._angle = 0;
      this._args = [1, 0, 0, 1, 0, 0];
      this._list = null;
    }

    _is(type, m, angle, args) {
      this._type = type;
      this._m = m;
      this._angle = angle;
      this._args = args;
      const list = this._list;

      if (list) {
        list._items();
        if (this._list) list._store();
      }
    }

    get type() { return this._type; }
    get angle() { return this._angle; }
    get matrix() { return new global.DOMMatrix(this._m); }

    setMatrix(m) {
      m = m || {};

      const v = ['a', 'b', 'c', 'd', 'e', 'f'].map((k, i) => (m[k] === undefined ? [1, 0, 0, 1, 0, 0][i] : Number(m[k])));

      this._is(1, v, 0, v);
    }

    setTranslate(tx, ty) {
      tx = Number(tx);
      ty = Number(ty);

      this._is(2, [1, 0, 0, 1, tx, ty], 0, [tx, ty]);
    }

    setScale(sx, sy) {
      sx = Number(sx);
      sy = Number(sy);

      this._is(3, [sx, 0, 0, sy, 0, 0], 0, [sx, sy]);
    }

    setRotate(angle, cx, cy) {
      angle = Number(angle);
      cx = Number(cx) || 0;
      cy = Number(cy) || 0;

      const c = Math.cos(angle * RAD);
      const s = Math.sin(angle * RAD);

      this._is(4, [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy], angle, cx || cy ? [angle, cx, cy] : [angle]);
    }

    setSkewX(angle) {
      angle = Number(angle);

      this._is(5, [1, 0, Math.tan(angle * RAD), 1, 0, 0], angle, [angle]);
    }

    setSkewY(angle) {
      angle = Number(angle);

      this._is(6, [1, Math.tan(angle * RAD), 0, 1, 0, 0], angle, [angle]);
    }

    _text() {
      return ['', 'matrix', 'translate', 'scale', 'rotate', 'skewX', 'skewY'][this._type] + '(' + this._args.map(fmt).join(' ') + ')';
    }
  }

  ['UNKNOWN', 'MATRIX', 'TRANSLATE', 'SCALE', 'ROTATE', 'SKEWX', 'SKEWY'].forEach((n, i) => {
    for (const o of [SVGTransform, SVGTransform.prototype])
      Object.defineProperty(o, 'SVG_TRANSFORM_' + n, { value: i, enumerable: true });
  });

  function transformsOf(text) {
    const out = [];
    for (const [, fn, body] of String(text || '').matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
      const a = numbersIn(body);
      const t = new SVGTransform(TOKEN);

      if (fn === 'matrix' && a.length === 6) t.setMatrix({ a: a[0], b: a[1], c: a[2], d: a[3], e: a[4], f: a[5] });
      else if (fn === 'translate' && a.length) t.setTranslate(a[0], a[1] || 0);
      else if (fn === 'scale' && a.length) t.setScale(a[0], a.length > 1 ? a[1] : a[0]);
      else if (fn === 'rotate' && a.length) t.setRotate(a[0], a[1], a[2]);
      else if (fn === 'skewX' && a.length) t.setSkewX(a[0]);
      else if (fn === 'skewY' && a.length) t.setSkewY(a[0]);
      else continue;

      out.push(t);
    }

    return out;
  }

  class SVGTransformList {
    constructor(t, el, name) {
      guard(t);
      this._el = el;
      this._name = name;
      this._src = null;
      this._all = [];
    }

    // the attribute is the truth: a script may have written it since the items were made
    _items() {
      const text = attr(this._el, this._name) || '';
      if (text !== this._src) {
        for (const t of this._all)
          t._list = null;

        this._all = transformsOf(text);

        for (const t of this._all)
          t._list = this;

        this._src = text;
      }
      return this._all;
    }

    _store() {
      const text = this._all.map(t => t._text()).join(' ');
      this._src = text;

      if (text) this._el.setAttribute(this._name, text);
      else this._el.removeAttribute(this._name);
    }

    // an item that is in a list already goes in as a copy
    _own(t) {
      if (!(t instanceof SVGTransform)) throw new TypeError("parameter 1 is not of type 'SVGTransform'.");

      if (t._list) {
        const c = new SVGTransform(TOKEN);
        c._type = t._type;
        c._m = t._m.slice();
        c._angle = t._angle;
        c._args = t._args.slice();
        t = c;
      }

      t._list = this;

      return t;
    }

    get numberOfItems() { return this._items().length; }
    get length() { return this._items().length; }

    getItem(i) {
      const items = this._items();
      i = i >>> 0;

      if (i >= items.length) throw indexError('getItem', i, items.length);

      return items[i];
    }

    clear() {
      for (const t of this._items())
        t._list = null;

      this._all = [];
      this._store();
    }

    initialize(t) {
      this._items();
      for (const o of this._all)
        o._list = null;

      t = this._own(t);

      this._all = [t];
      this._store();

      return t;
    }

    appendItem(t) {
      this._items();

      t = this._own(t);

      this._all.push(t);
      this._store();

      return t;
    }

    insertItemBefore(t, i) {
      const items = this._items();

      t = this._own(t);

      items.splice(Math.min(i >>> 0, items.length), 0, t);
      this._store();

      return t;
    }

    replaceItem(t, i) {
      const items = this._items();

      i = i >>> 0;
      if (i >= items.length) throw indexError('replaceItem', i, items.length);

      t = this._own(t);

      items[i]._list = null;
      items[i] = t;
      this._store();
      return t;
    }

    removeItem(i) {
      const items = this._items();

      i = i >>> 0;
      if (i >= items.length) throw indexError('removeItem', i, items.length);

      const [t] = items.splice(i, 1);

      t._list = null;
      this._store();

      return t;
    }

    consolidate() {
      const items = this._items();

      if (!items.length) return null;

      let m = [1, 0, 0, 1, 0, 0];
      for (const t of items)
        m = mulMatrix(m, t._m);

      for (const t of items)
        t._list = null;

      const one = new SVGTransform(TOKEN);
      one._type = 1;
      one._m = m;
      one._args = m;
      one._list = this;

      this._all = [one];
      this._store();

      return one;
    }

    createSVGTransformFromMatrix(m) {
      const t = new SVGTransform(TOKEN);

      t.setMatrix(m);

      return t;
    }

    [Symbol.iterator]() {
      return this._items()[Symbol.iterator]();
    }
  }

  class SVGAnimatedTransformList {
    constructor(t, el, name) {
      guard(t);
      this._base = new SVGTransformList(TOKEN, el, name);
    }

    get baseVal() { return this._base; }
    get animVal() { return this._base; }
  }

  const transforms = (C, name) => defGetter(C.prototype, name, function () {
    return kept(this, name, () => new SVGAnimatedTransformList(TOKEN, this, name));
  });

  transforms(SVGGraphicsElement, 'transform');
  transforms(SVGSVGElement, 'transform');
  transforms(global.SVGClipPathElement, 'transform');
  transforms(global.SVGLinearGradientElement, 'gradientTransform');
  transforms(global.SVGRadialGradientElement, 'gradientTransform');
  transforms(global.SVGPatternElement, 'patternTransform');

  // A path as absolute M, L, C and Z segments. Reading stops at the first error, and what was read before it stays.
  const numberAt = new RegExp(NUMBER, 'y');

  function pathSegments(d) {
    const s = String(d || '');
    const n = s.length;

    const out = [];

    let i = 0;
    let x = 0;
    let y = 0;
    let sx = 0;
    let sy = 0;
    let cx = 0;
    let cy = 0;

    let prev = '';
    let bad = false;

    const space = () => {
      while (i < n && (s.charCodeAt(i) <= 32 || s[i] === ','))
        i++;
    };

    const num = () => {
      space();

      numberAt.lastIndex = i;
      const m = numberAt.exec(s);

      if (!m) {
        bad = true;
        return 0;
      }

      i = numberAt.lastIndex;
      return Number(m[0]);
    };

    const flag = () => {
      space();

      const c = s[i];
      if (c === '0' || c === '1') {
        i++;
        return c === '1';
      }

      bad = true;
      return false;
    };

    const arc = (rx, ry, phi, large, sweep, ex, ey) => {
      rx = Math.abs(rx);
      ry = Math.abs(ry);

      if (!rx || !ry) {
        out.push(['L', ex, ey]);
        return;
      }

      if (x === ex && y === ey) return;

      const cosp = Math.cos(phi * RAD);
      const sinp = Math.sin(phi * RAD);

      const dx = (x - ex) / 2;
      const dy = (y - ey) / 2;

      const x1 = cosp * dx + sinp * dy;
      const y1 = -sinp * dx + cosp * dy;

      const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);

      if (lambda > 1) {
        rx *= Math.sqrt(lambda);
        ry *= Math.sqrt(lambda);
      }

      const sign = large === sweep ? -1 : 1;
      const k = sign * Math.sqrt(Math.max(
        0,
        (rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1) / (rx * rx * y1 * y1 + ry * ry * x1 * x1)
      ));

      const cxp = k * rx * y1 / ry;
      const cyp = -k * ry * x1 / rx;

      const ox = cosp * cxp - sinp * cyp + (x + ex) / 2;
      const oy = sinp * cxp + cosp * cyp + (y + ey) / 2;

      const angle = (ux, uy, vx, vy) => {
        const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        return a;
      };

      const t1 = angle(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry);
      let dt = angle((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);

      if (!sweep && dt > 0) dt -= 2 * Math.PI;
      else if (sweep && dt < 0) dt += 2 * Math.PI;

      const pieces = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
      const step = dt / pieces;
      const h = 4 / 3 * Math.tan(step / 4);

      const at = t => {
        const c = Math.cos(t);
        const sn = Math.sin(t);

        return [
          ox + rx * c * cosp - ry * sn * sinp,
          oy + rx * c * sinp + ry * sn * cosp,
          -rx * sn * cosp - ry * c * sinp,
          -rx * sn * sinp + ry * c * cosp,
        ];
      };

      let p = at(t1);

      for (let j = 1; j <= pieces; j++) {
        const q = at(t1 + step * j);

        out.push([
          'C',
          p[0] + h * p[2],
          p[1] + h * p[3],
          q[0] - h * q[2],
          q[1] - h * q[3],
          j === pieces ? ex : q[0],
          j === pieces ? ey : q[1],
        ]);
        p = q;
      }
    };

    let cmd = '';
    while (!bad) {
      space();

      if (i >= n) break;

      if (/[a-zA-Z]/.test(s[i])) cmd = s[i++];
      else if (!cmd) break;
      else if (cmd === 'M') cmd = 'L';
      else if (cmd === 'm') cmd = 'l';
      else if (cmd === 'Z' || cmd === 'z') break;

      if (!out.length && cmd !== 'M' && cmd !== 'm') break;

      const rel = cmd === cmd.toLowerCase();
      const C = cmd.toUpperCase();

      const ox = rel ? x : 0;
      const oy = rel ? y : 0;

      const before = out.length;
      const px = x;
      const py = y;

      if (C === 'M') {
        x = ox + num();
        y = oy + num();

        if (!bad) {
          out.push(['M', x, y]);
          sx = x;
          sy = y;
        }
      } else if (C === 'L') {
        x = ox + num();
        y = oy + num();

        if (!bad) out.push(['L', x, y]);
      } else if (C === 'H') {
        x = ox + num();
        if (!bad) out.push(['L', x, y]);
      } else if (C === 'V') {
        y = oy + num();
        if (!bad) out.push(['L', x, y]);
      } else if (C === 'Z') {
        out.push(['Z']);
        x = sx;
        y = sy;
      } else if (C === 'C') {
        const a = [ox + num(), oy + num(), ox + num(), oy + num(), ox + num(), oy + num()];

        if (!bad) {
          out.push(['C', ...a]);
          cx = a[2];
          cy = a[3];
          x = a[4];
          y = a[5];
        }
      } else if (C === 'S') {
        const x1 = prev === 'C' || prev === 'S' ? 2 * x - cx : x;
        const y1 = prev === 'C' || prev === 'S' ? 2 * y - cy : y;
        const a = [ox + num(), oy + num(), ox + num(), oy + num()];

        if (!bad) {
          out.push(['C', x1, y1, ...a]);
          cx = a[0];
          cy = a[1];
          x = a[2];
          y = a[3];
        }
      } else if (C === 'Q' || C === 'T') {
        let qx;
        let qy;

        if (C === 'Q') {
          qx = ox + num();
          qy = oy + num();
        } else {
          qx = prev === 'Q' || prev === 'T' ? 2 * x - cx : x;
          qy = prev === 'Q' || prev === 'T' ? 2 * y - cy : y;
        }

        const ex = ox + num();
        const ey = oy + num();

        if (!bad) {
          out.push(['C', x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y), ex + 2 / 3 * (qx - ex), ey + 2 / 3 * (qy - ey), ex, ey]);
          cx = qx;
          cy = qy;
          x = ex;
          y = ey;
        }
      } else if (C === 'A') {
        const rx = num();
        const ry = num();
        const phi = num();
        const large = flag();
        const sweep = flag();
        const ex = ox + num();
        const ey = oy + num();

        if (!bad) {
          arc(rx, ry, phi, large, sweep, ex, ey);
          x = ex;
          y = ey;
        }
      } else {
        break;
      }

      if (bad) {
        out.length = before;
        x = px;
        y = py;
        break;
      }

      prev = C;
    }

    return out;
  }

  // the segments as lines: [{ pts: [[x, y], ...], closed }]
  function flatten(segments) {
    const subs = [];
    let cur = null;
    let x = 0;
    let y = 0;

    const begin = (px, py) => {
      cur = { pts: [[px, py]], closed: false };
      subs.push(cur);
    };

    for (const g of segments) {
      if (g[0] === 'M') {
        begin(g[1], g[2]);
        x = g[1];
        y = g[2];
      } else if (g[0] === 'Z') {
        if (cur) {
          cur.closed = true;
          x = cur.pts[0][0];
          y = cur.pts[0][1];
          cur = null;
        }
      } else {
        if (!cur) begin(x, y);

        if (g[0] === 'L') {
          cur.pts.push([g[1], g[2]]);
        } else {
          const [, x1, y1, x2, y2, ex, ey] = g;
          const span = Math.hypot(x1 - x, y1 - y) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(ex - x2, ey - y2);

          const steps = Math.min(200, Math.max(8, Math.ceil(span / 2)));

          for (let k = 1; k <= steps; k++) {
            const t = k / steps;
            const u = 1 - t;
            cur.pts.push([
              u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex,
              u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey,
            ]);
          }
        }

        x = g[g.length - 2];
        y = g[g.length - 1];
      }
    }

    return subs;
  }

  function ellipseOutline(cx, cy, rx, ry) {
    if (!(rx > 0) || !(ry > 0)) return [];

    const k = 0.5522847498307936;

    return flatten([
      ['M', cx + rx, cy],
      ['C', cx + rx, cy + k * ry, cx + k * rx, cy + ry, cx, cy + ry],
      ['C', cx - k * rx, cy + ry, cx - rx, cy + k * ry, cx - rx, cy],
      ['C', cx - rx, cy - k * ry, cx - k * rx, cy - ry, cx, cy - ry],
      ['C', cx + k * rx, cy - ry, cx + rx, cy - k * ry, cx + rx, cy],
      ['Z'],
    ]);
  }

  function outlineOf(el) {
    const tag = lh.tagName(el);

    switch (tag) {
      case 'path': return flatten(pathSegments(attr(el, 'd')));
      case 'line': return [{
        pts: [[lengthOf(el, 'x1', 'x'), lengthOf(el, 'y1', 'y')], [lengthOf(el, 'x2', 'x'), lengthOf(el, 'y2', 'y')]],
        closed: false,
      }];
      case 'polyline':
      case 'polygon': {
        const n = numbersIn(attr(el, 'points'));

        const pts = [];
        for (let k = 0; k + 1 < n.length; k += 2)
          pts.push([n[k], n[k + 1]]);

        return pts.length ? [{ pts, closed: tag === 'polygon' }] : [];
      }
      case 'circle': {
        const r = lengthOf(el, 'r', 'o');

        return ellipseOutline(lengthOf(el, 'cx', 'x'), lengthOf(el, 'cy', 'y'), r, r);
      }
      case 'ellipse': {
        const auto = name => {
          const v = attr(el, name);
          return v === null || v.trim() === 'auto';
        };

        let rx = lengthOf(el, 'rx', 'x');
        let ry = lengthOf(el, 'ry', 'y');

        if (auto('rx')) rx = ry;
        else if (auto('ry')) ry = rx;

        return ellipseOutline(lengthOf(el, 'cx', 'x'), lengthOf(el, 'cy', 'y'), rx, ry);
      }
      case 'rect': {
        const x = lengthOf(el, 'x', 'x');
        const y = lengthOf(el, 'y', 'y');
        const w = lengthOf(el, 'width', 'x');
        const h = lengthOf(el, 'height', 'y');

        if (!(w > 0) || !(h > 0)) return [];

        const auto = name => {
          const v = attr(el, name);
          return v === null || v.trim() === 'auto';
        };

        let rx = lengthOf(el, 'rx', 'x');
        let ry = lengthOf(el, 'ry', 'y');
        if (auto('rx')) rx = ry;
        else if (auto('ry')) ry = rx;

        rx = Math.min(Math.max(rx, 0), w / 2);
        ry = Math.min(Math.max(ry, 0), h / 2);

        if (!rx || !ry) return [{ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true }];

        const k = 0.5522847498307936;
        const kx = rx * (1 - k);
        const ky = ry * (1 - k);

        return flatten([
          ['M', x + rx, y],
          ['L', x + w - rx, y],
          ['C', x + w - kx, y, x + w, y + ky, x + w, y + ry],
          ['L', x + w, y + h - ry],
          ['C', x + w, y + h - ky, x + w - kx, y + h, x + w - rx, y + h],
          ['L', x + rx, y + h],
          ['C', x + kx, y + h, x, y + h - ky, x, y + h - ry],
          ['L', x, y + ry],
          ['C', x, y + ky, x + kx, y, x + rx, y],
          ['Z'],
        ]);
      }
    }

    return [];
  }

  const OUTLINE_ATTRS = ['d', 'points', 'x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2'];

  // each line of the outline with the length of the path before it: [x0, y0, x1, y1, from, length]
  function linesOf(el) {
    const key = OUTLINE_ATTRS.map(a => lh.getAttr(el, a)).join('|');

    if (el._svgLines && el._svgLines.key === key) return el._svgLines;

    const lines = [];
    const subs = outlineOf(el);

    let total = 0;

    for (const sub of subs) {
      const pts = sub.closed ? [...sub.pts, sub.pts[0]] : sub.pts;

      for (let k = 1; k < pts.length; k++) {
        const len = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
        lines.push([pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1], total, len]);
        total += len;
      }
    }

    return (el._svgLines = { key, lines, total, subs });
  }

  const pointOf = (p, what) => {
    if (p === undefined || p === null) p = {};

    if (typeof p !== 'object')
      throw new TypeError(
        `Failed to execute '${what}' on 'SVGGeometryElement': parameter 1 is not of type 'DOMPointInit'.`
      );

    return [p.x === undefined ? 0 : Number(p.x), p.y === undefined ? 0 : Number(p.y)];
  };

  Object.assign(SVGGeometryElement.prototype, {
    getTotalLength() { return linesOf(this).total; },

    getPointAtLength(distance) {
      const { lines, total } = linesOf(this);

      distance = Number(distance);

      if (!Number.isFinite(distance))
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'getPointAtLength' on 'SVGGeometryElement': ",
          "The provided float value is non-finite."
        );

      if (!lines.length) {
        const sub = linesOf(this).subs[0];

        if (sub) return new global.DOMPoint(sub.pts[0][0], sub.pts[0][1]);

        throw new global.DOMException(
          "Failed to execute 'getPointAtLength' on 'SVGGeometryElement': The element's path is empty.",
          'InvalidStateError'
        );
      }

      const at = Math.min(Math.max(distance, 0), total);

      let lo = 0;
      let hi = lines.length - 1;

      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lines[mid][4] <= at) lo = mid;
        else hi = mid - 1;
      }

      const l = lines[lo];
      const t = l[5] > 0 ? Math.min(1, (at - l[4]) / l[5]) : 0;

      return new global.DOMPoint(l[0] + (l[2] - l[0]) * t, l[1] + (l[3] - l[1]) * t);
    },

    isPointInFill(point) {
      const [x, y] = pointOf(point, 'isPointInFill');

      let winding = 0;
      let crossings = 0;

      for (const sub of linesOf(this).subs) {
        const pts = sub.pts;

        for (let k = 0; k < pts.length; k++) {
          const a = pts[k];
          const b = pts[(k + 1) % pts.length];

          if ((a[1] <= y) === (b[1] <= y)) continue;

          const side = (b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1]);

          if (a[1] <= y) {
            if (side > 0) {
              winding++;
              crossings++;
            }
          } else if (side < 0) {
            winding--;
            crossings++;
          }
        }
      }

      const rule = lh.connected(this) ? global.getComputedStyle(this).fillRule : attr(this, 'fill-rule');

      return rule === 'evenodd' ? (crossings & 1) === 1 : winding !== 0;
    },

    isPointInStroke(point) {
      const [x, y] = pointOf(point, 'isPointInStroke');

      const declared = (lh.connected(this) ? global.getComputedStyle(this).strokeWidth : null) || attr(this, 'stroke-width');
      const width = declared === null || declared === '' ? 1 : parseFloat(declared) || 0;

      for (const l of linesOf(this).lines) {
        const dx = l[2] - l[0];
        const dy = l[3] - l[1];
        const len2 = dx * dx + dy * dy;

        const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - l[0]) * dx + (y - l[1]) * dy) / len2)) : 0;

        if (Math.hypot(l[0] + t * dx - x, l[1] + t * dy - y) <= width / 2) return true;
      }

      return false;
    },
  });

  for (const name of ['getTotalLength', 'getPointAtLength', 'isPointInFill', 'isPointInStroke'])
    Object.defineProperty(SVGGeometryElement.prototype, name, { enumerable: false });

  // an SVGPoint is a DOMPoint here (18-geometry.js); one that is in a list has this prototype, whose x and y write the
  // attribute
  const listPoint = Object.create(global.DOMPoint.prototype);

  ['x', 'y'].forEach((k, i) => Object.defineProperty(listPoint, k, {
    get() { return this._p[i]; },
    set(n) {
      n = Number(n);
      if (!Number.isFinite(n))
        throw lh.bindingError(
          TypeError,
          `Failed to set the '${k}' property on 'SVGPoint': `,
          'The provided float value is non-finite.'
        );

      const list = this._list;
      list._items();

      this._p[i] = n;

      if (this._list) list._store();
    },
    configurable: true,
    enumerable: true,
  }));

  class SVGPointList {
    constructor(t, el) {
      guard(t);
      this._el = el;
      this._name = 'points';
      this._src = null;
      this._all = [];
    }

    _parse(text) {
      const n = numbersIn(text);

      const out = [];
      for (let k = 0; k + 1 < n.length; k += 2)
        out.push(this._hold(new global.DOMPoint(n[k], n[k + 1])));

      return out;
    }

    _join(items) {
      return items.map(p => p._p[0] + ',' + p._p[1]).join(' ');
    }

    _hold(p) {
      p._list = this;
      Object.setPrototypeOf(p, listPoint);
      return p;
    }

    // one that is in a list already goes in as a copy
    _own(p) {
      if (p === null || typeof p !== 'object')
        throw new TypeError("parameter 1 is not of type 'SVGPoint'.");

      const own = Object.getPrototypeOf(p) === global.DOMPoint.prototype && Number.isFinite(p.x) && Number.isFinite(p.y);

      return this._hold(own ? p : new global.DOMPoint(Number(p.x) || 0, Number(p.y) || 0));
    }

    _free(p) {
      p._list = null;
      Object.setPrototypeOf(p, global.DOMPoint.prototype);
    }
  }

  listMethods(SVGPointList);

  for (const C of [global.SVGPolygonElement, global.SVGPolylineElement]) {
    for (const name of ['points', 'animatedPoints'])
      defGetter(C.prototype, name, function () {
        return kept(this, 'points', () => new SVGPointList(TOKEN, this));
      });
  }

  // The characters are measured with a canvas and stretched over the width the renderer drew the text in: the renderer
  // does not say where each character is.
  function textMetrics(el) {
    const text = el.textContent || '';

    const box = el.getBBox();
    const cs = lh.connected(el) ? global.getComputedStyle(el) : null;

    const size = parseFloat(attr(el, 'font-size')) || (cs && parseFloat(cs.fontSize)) || 16;
    const family = attr(el, 'font-family') || (cs && cs.fontFamily) || 'sans-serif';

    const whole = text ? parts.textWidth(text, size, family) : 0;
    const scale = whole > 0 && box.width > 0 ? box.width / whole : 1;

    return {
      text,
      box,
      width: i => (i <= 0 ? 0 : parts.textWidth(text.slice(0, i), size, family) * scale),
      baseline: box.y + box.height * 0.8,
    };
  }

  const charIndex = (m, i, what) => {
    i = i >>> 0;

    if (i >= m.text.length) throw indexError(what, i, m.text.length);

    return i;
  };

  Object.assign(SVGTextContentElement.prototype, {
    getNumberOfChars() { return (this.textContent || '').length; },
    getComputedTextLength() { return this.getBBox().width; },

    getSubStringLength(start, count) {
      const m = textMetrics(this);
      start = charIndex(m, start, 'getSubStringLength');

      return m.width(Math.min(m.text.length, start + (count >>> 0))) - m.width(start);
    },

    getStartPositionOfChar(i) {
      const m = textMetrics(this);
      i = charIndex(m, i, 'getStartPositionOfChar');

      return new global.DOMPoint(m.box.x + m.width(i), m.baseline);
    },

    getEndPositionOfChar(i) {
      const m = textMetrics(this);
      i = charIndex(m, i, 'getEndPositionOfChar');

      return new global.DOMPoint(m.box.x + m.width(i + 1), m.baseline);
    },

    getExtentOfChar(i) {
      const m = textMetrics(this);
      i = charIndex(m, i, 'getExtentOfChar');

      return new DOMRect(m.box.x + m.width(i), m.box.y, m.width(i + 1) - m.width(i), m.box.height);
    },

    getRotationOfChar(i) {
      charIndex(textMetrics(this), i, 'getRotationOfChar');

      return 0;
    },

    getCharNumAtPosition(point) {
      const m = textMetrics(this);

      const x = point && point.x !== undefined ? Number(point.x) : 0;
      const y = point && point.y !== undefined ? Number(point.y) : 0;

      if (y < m.box.y || y > m.box.y + m.box.height) return -1;

      for (let i = 0; i < m.text.length; i++) {
        if (x >= m.box.x + m.width(i) && x < m.box.x + m.width(i + 1)) return i;
      }

      return -1;
    },

    selectSubString() { },
  });

  for (const name of [
    'getNumberOfChars', 'getComputedTextLength', 'getSubStringLength', 'getStartPositionOfChar', 'getEndPositionOfChar',
    'getExtentOfChar', 'getRotationOfChar', 'getCharNumAtPosition', 'selectSubString',
  ]) {
    Object.defineProperty(SVGTextContentElement.prototype, name, { enumerable: false });
  }

  ['UNKNOWN', 'SPACING', 'SPACINGANDGLYPHS'].forEach((n, i) => {
    for (const o of [SVGTextContentElement, SVGTextContentElement.prototype])
      Object.defineProperty(o, 'LENGTHADJUST_' + n, { value: i, enumerable: true });
  });

  class SVGAngle {
    constructor(t) {
      guard(t);
      this.value = 0;
      this.unitType = 1;
    }

    get valueInSpecifiedUnits() { return this.value; }
    set valueInSpecifiedUnits(v) { this.value = Number(v); }
    get valueAsString() { return String(this.value); }
    set valueAsString(v) { this.value = parseFloat(v) || 0; }

    newValueSpecifiedUnits(type, v) {
      this.value = Number(v);
    }

    convertToSpecifiedUnits() { }
  }

  Object.assign(SVGSVGElement.prototype, {
    createSVGPoint() { return new global.DOMPoint(); },
    createSVGMatrix() { return new global.DOMMatrix(); },
    createSVGRect() { return lh.svgRect(0, 0, 0, 0); },
    createSVGNumber() { return new SVGNumber(TOKEN); },
    createSVGAngle() { return new SVGAngle(TOKEN); },
    createSVGLength() { return new SVGLength(TOKEN, null); },
    createSVGTransform() { return new SVGTransform(TOKEN); },

    createSVGTransformFromMatrix(m) {
      const t = new SVGTransform(TOKEN);
      t.setMatrix(m);

      return t;
    },

    getElementById(id) {
      id = String(id);

      for (const el of this.querySelectorAll('[id]')) {
        if (el.id === id) return el;
      }

      return null;
    },

    // the pictures have no timeline of their own to stop

    pauseAnimations() { },
    unpauseAnimations() { },
    animationsPaused() { return false; },
    setCurrentTime() { },

    getCurrentTime() { return global.performance.now() / 1000; },
    suspendRedraw() { return 1; },
    unsuspendRedraw() { },
    unsuspendRedrawAll() { },
    forceRedraw() { },

    deselectAll() {
      const s = global.getSelection && global.getSelection();

      if (s) s.removeAllRanges();
    },

    checkIntersection() { return false; },
    checkEnclosure() { return false; },
    getIntersectionList() { return this.querySelectorAll(':not(*)'); },
    getEnclosureList() { return this.querySelectorAll(':not(*)'); },
  });

  for (const name of Object.keys(SVGSVGElement.prototype).filter(
    k => typeof Object.getOwnPropertyDescriptor(SVGSVGElement.prototype, k).value === 'function'
  )) {
    Object.defineProperty(SVGSVGElement.prototype, name, { enumerable: false });
  }

  Object.defineProperty(SVGSVGElement.prototype, 'currentScale', { get() { return 1; }, set() { }, configurable: true, enumerable: true });

  defGetter(SVGSVGElement.prototype, 'currentTranslate', function () {
    return kept(this, 'currentTranslate', () => new global.DOMPoint());
  });

  ['UNKNOWN', 'DISABLE', 'MAGNIFY'].forEach((n, i) => {
    for (const o of [SVGSVGElement, SVGSVGElement.prototype])
      Object.defineProperty(o, 'SVG_ZOOMANDPAN_' + n, { value: i, enumerable: true });
  });

  // x, y, dx, dy of text; an <svg> has x and y of its own
  const lists = C => {
    for (const [name, dir] of [['x', 'x'], ['y', 'y'], ['dx', 'x'], ['dy', 'y']])
      defGetter(C.prototype, name, function () {
        return kept(this, name, () => new SVGAnimatedLengthList(TOKEN, this, name, dir));
      });
  };

  class SVGTextPositioningElement extends SVGTextContentElement { }

  lists(SVGTextPositioningElement);

  for (const C of [global.SVGTextElement, global.SVGTSpanElement]) {
    Object.setPrototypeOf(C, SVGTextPositioningElement);
    Object.setPrototypeOf(C.prototype, SVGTextPositioningElement.prototype);
  }

  class SVGGradientElement extends SVGElement { }

  for (const C of [global.SVGLinearGradientElement, global.SVGRadialGradientElement]) {
    Object.setPrototypeOf(C, SVGGradientElement);
    Object.setPrototypeOf(C.prototype, SVGGradientElement.prototype);
  }

  Object.setPrototypeOf(SVGSVGElement, SVGGraphicsElement);
  Object.setPrototypeOf(SVGSVGElement.prototype, SVGGraphicsElement.prototype);

  class SVGTextPathElement extends SVGTextContentElement { }
  lengths(SVGTextPathElement, [['startOffset', 'x']]);

  // SMIL elements are parsed and kept, and never run
  class SVGAnimationElement extends SVGElement {
    get targetElement() {
      const href = attr(this, 'href') || attr(this, 'xlink:href');

      return href && href[0] === '#' ? this.ownerDocument.getElementById(href.slice(1)) : this.parentElement;
    }

    beginElement() { }
    beginElementAt() { }
    endElement() { }
    endElementAt() { }

    getStartTime() {
      return 0;
    }

    getCurrentTime() {
      return 0;
    }

    getSimpleDuration() {
      return 0;
    }
  }

  class SVGAnimateElement extends SVGAnimationElement { }
  class SVGAnimateTransformElement extends SVGAnimationElement { }
  class SVGAnimateMotionElement extends SVGAnimationElement { }
  class SVGSetElement extends SVGAnimationElement { }

  class SVGTitleElement extends SVGElement { }
  class SVGDescElement extends SVGElement { }
  class SVGMetadataElement extends SVGElement { }
  class SVGViewElement extends SVGElement { }
  class SVGMPathElement extends SVGElement { }

  const named = {
    textpath: SVGTextPathElement,
    animate: SVGAnimateElement,
    animatetransform: SVGAnimateTransformElement,
    animatemotion: SVGAnimateMotionElement,
    set: SVGSetElement,
    desc: SVGDescElement,
    metadata: SVGMetadataElement,
    view: SVGViewElement,
    mpath: SVGMPathElement,
  };

  for (const tag in named) {
    if (!parts.protos[tag]) parts.protos[tag] = named[tag].prototype;
  }

  Object.assign(global, {
    SVGLength, SVGAnimatedLength, SVGLengthList, SVGAnimatedLengthList, SVGNumber, SVGAnimatedNumber, SVGAnimatedEnumeration,
    SVGAnimatedRect, SVGPreserveAspectRatio, SVGAnimatedPreserveAspectRatio, SVGTransform, SVGTransformList,
    SVGAnimatedTransformList, SVGPointList, SVGAngle, SVGTextPositioningElement, SVGGradientElement, SVGTextPathElement,
    SVGAnimationElement, SVGAnimateElement, SVGAnimateTransformElement, SVGAnimateMotionElement, SVGSetElement, SVGTitleElement,
    SVGDescElement, SVGMetadataElement, SVGViewElement, SVGMPathElement,
  });

  // an interface with constants only: nothing is ever one of it
  global.SVGUnitTypes = function SVGUnitTypes() {
    throw new TypeError("Failed to construct 'SVGUnitTypes': Illegal constructor");
  };

  Object.defineProperty(global.SVGUnitTypes, 'length', { value: 0 });
  Object.defineProperty(global.SVGUnitTypes, 'prototype', { writable: false });

  for (const [k, v] of Object.entries({ SVG_UNIT_TYPE_UNKNOWN: 0, SVG_UNIT_TYPE_USERSPACEONUSE: 1, SVG_UNIT_TYPE_OBJECTBOUNDINGBOX: 2 })) {
    for (const o of [global.SVGUnitTypes, global.SVGUnitTypes.prototype])
      Object.defineProperty(o, k, { value: v, writable: false, enumerable: true, configurable: false });
  }
})(globalThis);
