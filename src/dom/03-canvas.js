(function (global) {
  const lh = global.__yh;
  const { setTimeout, clearTimeout, setInterval, clearInterval } = lh.ownTimers;
  // the element's own attribute methods, not a page's replacements: Chrome's property setters run no page code
  const attrSet = (el, n, v) => (lh.ownAttr ? lh.ownAttr.set : el.setAttribute).call(el, n, v);
  const attrRemove = (el, n) => (lh.ownAttr ? lh.ownAttr.remove : el.removeAttribute).call(el, n);
  const attrGet = (el, n) => (lh.ownAttr ? lh.ownAttr.get : el.getAttribute).call(el, n);
  const attrHas = (el, n) => (lh.ownAttr ? lh.ownAttr.has : el.hasAttribute).call(el, n);

  // workers have no element classes
  const is = (x, name) => typeof global[name] === 'function' && x instanceof global[name];

  // must match canvas_op_code in document_container.h
  const OP = {
    save: 0, restore: 1, setTransform: 2, transform: 3, beginPath: 4, closePath: 5, moveTo: 6, lineTo: 7,
    bezierCurveTo: 8, quadraticCurveTo: 9, arc: 10, rect: 11, fill: 12, stroke: 13, clip: 14, fillRect: 15,
    strokeRect: 16, clearRect: 17, fillText: 18, strokeText: 19, drawImage: 20, drawCanvas: 21, setFillColor: 22,
    setStrokeColor: 23, setFillGradient: 24, setStrokeGradient: 25, createLinear: 26, createRadial: 27, addStop: 28,
    releaseGradient: 29, setLineWidth: 30, setLineCap: 31, setLineJoin: 32, setMiterLimit: 33, setLineDash: 34,
    setGlobalAlpha: 35, setComposite: 36, setFont: 37, setTextAlign: 38, setTextBaseline: 39, clear: 40, drawMedia: 41,
    setShadow: 42, setFilter: 43, setSmoothing: 44, setLineDashOffset: 45, ellipse: 46, setTextStyle: 47,
    createConic: 48, createPattern: 49, setPatternTransform: 50, pathData: 51, setOpaque: 52,
  };

  // must match canvas_query_code in document_container.h
  const Q = { pointInPath: 0, pointInStroke: 1, measureText: 2, color: 3 };

  // must match canvas_composite in document_container.h, same order
  const COMPOSITE = ['source-over', 'copy', 'source-in', 'source-out', 'source-atop', 'destination-over', 'destination-in',
    'destination-out', 'destination-atop', 'xor', 'lighter', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
    'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color',
    'luminosity'];

  const TEXT_ALIGN = { start: 0, end: 1, left: 2, right: 3, center: 4 };
  const TEXT_BASELINE = { alphabetic: 0, top: 1, middle: 2, bottom: 3, hanging: 4, ideographic: 5 };
  const LINE_CAP = { butt: 0, round: 1, square: 2 };
  const LINE_JOIN = { miter: 0, round: 1, bevel: 2 };
  const KERNING = { auto: 0, normal: 1, none: 2 };
  const STRETCH = {
    'ultra-condensed': 1, 'extra-condensed': 2, condensed: 3, 'semi-condensed': 4, normal: 5,
    'semi-expanded': 6, expanded: 7, 'extra-expanded': 8, 'ultra-expanded': 9
  };
  const CAPS = {
    normal: 0, 'small-caps': 1, 'all-small-caps': 2, 'petite-caps': 3, 'all-petite-caps': 4, unicase: 5,
    'titling-caps': 6
  };
  const RENDERING = { auto: 0, optimizeSpeed: 1, optimizeLegibility: 2, geometricPrecision: 3 };
  const DIRECTION = { ltr: 1, rtl: 1, inherit: 1 };
  const QUALITY = { low: 0, medium: 1, high: 2 };

  const REPETITION = { repeat: 0, 'repeat-x': 1, 'repeat-y': 2, 'no-repeat': 3 };

  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  const TAU = Math.PI * 2;
  const IDENTITY = [1, 0, 0, 1, 0, 0];

  function domError(message, name) {
    return new DOMException(message, name);
  }

  function fail(method, iface, message) {
    return "Failed to execute '" + method + "' on '" + iface + "': " + message;
  }

  // getters give #rrggbb when opaque, else rgba()
  const colors = new Map();

  function parseColor(text) {
    let c = colors.get(text);
    if (c !== undefined) return c;

    const r = lh.canvasQuery(0, Q.color, [], text);
    c = r && r.length === 4 ? r : null;

    if (colors.size > 1024) colors.clear();
    colors.set(text, c);

    return c;
  }

  function alphaText(a) {
    for (let d = 1; d <= 3; d++) {
      const p = Math.pow(10, d);
      const v = Math.round(a / 255 * p) / p;
      if (Math.round(v * 255) === a) return String(v);
    }
    return String(Math.round(a / 255 * 1000) / 1000);
  }

  function serializeColor(c) {
    if (c[3] === 255) return '#' + c.slice(0, 3).map(v => (v | 0).toString(16).padStart(2, '0')).join('');
    return 'rgba(' + c[0] + ', ' + c[1] + ', ' + c[2] + ', ' + alphaText(c[3]) + ')';
  }

  const FONT_SIZES = {
    'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32,
    'xxx-large': 48
  };

  const LENGTH = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt|pc|in|cm|mm|q|em|rem|ex|ch|vw|vh|vmin|vmax|%)?$/i;

  function lengthPx(text, base, allowPercent) {
    const m = LENGTH.exec(text);
    if (!m) return null;
    const v = +m[1];

    const unit = (m[2] || '').toLowerCase();
    if (!isFinite(v)) return null;

    // only for vw/vh: the startup snapshot has no window
    const vw = unit[0] === 'v' ? (global.innerWidth || 0) / 100 : 0;
    const vh = unit[0] === 'v' ? (global.innerHeight || 0) / 100 : 0;

    switch (unit) {
      case '': return v === 0 ? 0 : null;
      case 'px': return v;
      case 'pt': return v * 4 / 3;
      case 'pc': return v * 16;
      case 'in': return v * 96;
      case 'cm': return v * 96 / 2.54;
      case 'mm': return v * 96 / 25.4;
      case 'q': return v * 96 / 101.6;
      case 'em': return v * base;
      case 'rem': return v * 16;
      case 'ex':
      case 'ch': return v * base / 2;
      case 'vw': return v * vw;
      case 'vh': return v * vh;
      case 'vmin': return v * Math.min(vw, vh);
      case 'vmax': return v * Math.max(vw, vh);
      case '%': return allowPercent ? v * base / 100 : null;
    }

    return null;
  }

  // base: the canvas element's font size, for em, %, larger and smaller
  function parseFont(text, base) {
    const s = String(text).trim();
    const m = /^((?:[\w.-]+\s+)*?)([+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px|pt|pc|in|cm|mm|q|em|rem|ex|ch|vw|vh|vmin|vmax|%)|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|larger|smaller)(?:\s*\/\s*[^\s]+)?\s+(\S[\s\S]*)$/i.exec(s);
    if (!m) return null;

    const f = { size: 10, weight: 400, italic: false, caps: 'normal', stretch: 'normal', family: '' };

    const seen = new Set();
    for (const p of m[1].trim().split(/\s+/).filter(Boolean)) {
      const k = p.toLowerCase();
      let kind;

      if (k === 'normal') continue;

      if (k === 'italic' || k === 'oblique') {
        kind = 'style';
        f.italic = true;
      } else if (k === 'small-caps') {
        kind = 'variant';
        f.caps = 'small-caps';
      } else if (k === 'bold') {
        kind = 'weight';
        f.weight = 700;
      } else if (k === 'bolder') {
        kind = 'weight';
        f.weight = 700;
      } else if (k === 'lighter') {
        kind = 'weight';
        f.weight = 100;
      } else if (/^\d+(\.\d+)?$/.test(k) && +k >= 1 && +k <= 1000) {
        kind = 'weight';
        f.weight = +k;
      } else if (has(STRETCH, k)) {
        kind = 'stretch';
        f.stretch = k;
      } else return null;

      if (seen.has(kind)) return null;
      seen.add(kind);
    }

    const size = m[2].toLowerCase();
    if (has(FONT_SIZES, size)) f.size = FONT_SIZES[size];
    else if (size === 'larger') f.size = base * 1.2;
    else if (size === 'smaller') f.size = base / 1.2;
    else {
      const px = lengthPx(size, base, true);
      if (px === null || px < 0) return null;
      f.size = px;
    }

    const families = [];
    const re = /\s*(?:"([^"]*)"|'([^']*)'|([^,"']+?))\s*(,|$)/y;
    const list = m[3];
    let pos = 0;
    while (pos < list.length) {
      re.lastIndex = pos;
      const fm = re.exec(list);
      if (!fm || fm.index !== pos) return null;

      const name = fm[1] !== undefined ? fm[1]
        : fm[2] !== undefined ? fm[2]
        : fm[3].replace(/\s+/g, ' ');

      if (fm[3] !== undefined && /^(inherit|initial|unset|revert|default)$/i.test(name)) return null;
      if (!name) return null;

      families.push(name);
      pos = re.lastIndex;

      if (!fm[4]) break;
      if (re.lastIndex >= list.length) return null;
    }

    if (!families.length || pos < list.length) return null;

    f.family = families.join(', ');
    f.families = families;

    return f;
  }

  function fontText(f) {
    let s = '';

    if (f.italic) s += 'italic ';
    if (f.weight === 700) s += 'bold ';
    else if (f.weight !== 400) s += Math.round(f.weight) + ' ';
    if (f.caps === 'small-caps') s += 'small-caps ';

    s += Number(f.size.toPrecision(6)) + 'px ';
    s += f.families.map(n => n.includes(' ') ? '"' + n + '"' : n).join(', ');

    return s;
  }

  const DEFAULT_FONT = parseFont('10px sans-serif', 10);

  function spacing(v) {
    const m = LENGTH.exec(String(v).trim());
    if (!m || m[2] === '%' || !m[2] || !isFinite(+m[1])) return null;

    const unit = (m[2] || 'px').toLowerCase();
    return { text: (+m[1]) + unit, value: +m[1], unit };
  }

  // parsed fonts whose size depends on nothing else
  const fonts = new Map();

  function fontOf(text, canvas) {
    let f = fonts.get(text);
    if (f !== undefined) return f;

    if (/[\d.](?:em|ex|ch|%|v\w)|larger|smaller/i.test(text)) return parseFont(text, baseFontSize(canvas));

    f = parseFont(text, 10);
    if (fonts.size > 256) fonts.clear();
    fonts.set(text, f);

    return f;
  }

  // [a, b, c, d, e, f]: x' = a x + c y + e
  function mul(m, n) {
    return [
      m[0] * n[0] + m[2] * n[1],
      m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3],
      m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4],
      m[1] * n[4] + m[3] * n[5] + m[5],
    ];
  }

  function matrixInit(o, method, iface) {
    if (o === undefined || o === null) return IDENTITY.slice();
    if (typeof o !== 'object') throw new TypeError(fail(method, iface, "The provided value is not of type 'DOMMatrix2DInit'."));

    const matrix = global.DOMMatrixReadOnly && o instanceof global.DOMMatrixReadOnly;

    const pick = (a, m, def) => {
      const x = o[a];
      const y = matrix ? undefined : o[m];
      if (x !== undefined && y !== undefined && !(+x === +y || (isNaN(x) && isNaN(y))))
        throw new TypeError(fail(method, iface, "Property mismatch on 'DOMMatrix2DInit'."));
      return x !== undefined ? +x : y !== undefined ? +y : def;
    };

    const r = [
      pick('a', 'm11', 1),
      pick('b', 'm12', 0),
      pick('c', 'm21', 0),
      pick('d', 'm22', 1),
      pick('e', 'm41', 0),
      pick('f', 'm42', 0),
    ];
    return r.every(isFinite) ? r : null;
  }

  function domMatrix(t) {
    const M = global.DOMMatrix;
    const m = new M([t[0], t[1], t[2], t[3], t[4], t[5]]);
    const pairs = [['m11', 0], ['m12', 1], ['m21', 2], ['m22', 3], ['m41', 4], ['m42', 5]];

    for (const [k, i] of pairs) {
      try {
        if (m[k] !== t[i]) m[k] = t[i];
      } catch (e) { }
    }

    return m;
  }

  // straight to C++: the registry calls this outside the page's tasks
  lh.canvasRelease = (id, handle) => lh.canvasOp(id, OP.releaseGradient, [handle], '');

  // each context using a gradient or pattern gets its own handle
  let nextHandle = 1;
  const KEY = lh.privateSymbol('canvas');

  const releaseHandles = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry((bound) => {
    for (const [id, h] of bound)
      lh.canvasRelease(id, h);
  }) : null;

  // Calls wait here, so that one costs a few writes and not a trip to C++: [next free index], then for each its canvas,
  // operation, count of numbers, index of its text (-1: none) and the numbers. They run when the buffer is full, at the
  // end of the task and before any native that looks at a canvas (engine::impl::flush_canvas_ops).
  const BATCH_SIZE = 8192;
  const BATCH_HEAD = 4;
  const batchTexts = [];
  let batch = null;

  function emptyBatch() {
    if (!batch) {
      batch = new Float64Array(BATCH_SIZE);
      batch[0] = 1;
    }

    lh.canvasFlush(batch.buffer, batchTexts);
    batch[0] = 1;
    batchTexts.length = 0;
  }

  // the index of the first number, for the caller to write; count is at most 9
  function put(id, op, count, text) {
    if (!batch || batch[0] + BATCH_HEAD + count > BATCH_SIZE) emptyBatch();

    const at = batch[0];
    batch[at] = id;
    batch[at + 1] = op;
    batch[at + 2] = count;
    batch[at + 3] = text === '' ? -1 : batchTexts.push(text) - 1;
    batch[0] = at + BATCH_HEAD + count;

    return at + BATCH_HEAD;
  }

  function put2(id, op, a, b) {
    const at = put(id, op, 2, '');
    batch[at] = a;
    batch[at + 1] = b;
  }

  function put4(id, op, a, b, c, d) {
    const at = put(id, op, 4, '');
    batch[at] = a;
    batch[at + 1] = b;
    batch[at + 2] = c;
    batch[at + 3] = d;
  }

  function putAll(id, op, nums, text) {
    const count = nums.length;
    const at = put(id, op, count, text);
    for (let i = 0; i < count; i++)
      batch[at + i] = nums[i];
  }

  // how many numbers a path operation has
  function segCount(op) {
    if (op === OP.closePath) return 0;
    if (op === OP.moveTo || op === OP.lineTo) return 2;
    if (op === OP.quadraticCurveTo || op === OP.rect) return 4;
    return op === OP.ellipse ? 8 : 6;
  }

  class CanvasGradient {
    constructor(key, kind, nums) {
      if (key !== KEY) throw new TypeError('Illegal constructor');
      this._kind = kind;
      this._nums = nums;
      this._stops = [];
      this._bound = new Map();
      if (releaseHandles) releaseHandles.register(this, this._bound);
    }

    _handle(ctx) {
      let h = this._bound.get(ctx._id);
      if (h === undefined) {
        h = nextHandle++;
        this._bound.set(ctx._id, h);
        putAll(ctx._id, this._kind, [h, ...this._nums], '');
        for (const [offset, color] of this._stops)
          putAll(ctx._id, OP.addStop, [h, offset], color);
      }

      return h;
    }

    addColorStop(offset, color) {
      if (arguments.length < 2)
        throw new TypeError(fail('addColorStop', 'CanvasGradient', '2 arguments required, but only ' + arguments.length + ' present.'));
      offset = +offset;
      if (!isFinite(offset)) throw new TypeError(fail('addColorStop', 'CanvasGradient', "The provided double value is non-finite."));
      if (!(offset >= 0 && offset <= 1))
        throw domError(
          fail('addColorStop', 'CanvasGradient', "The provided value (" + offset + ") is outside the range (0.0, 1.0)."),
          'IndexSizeError'
        );

      const text = String(color);
      if (!parseColor(text))
        throw domError(
          fail('addColorStop', 'CanvasGradient', "The value provided ('" + text + "') could not be parsed as a color."),
          'SyntaxError'
        );

      this._stops.push([offset, text]);
      for (const [id, h] of this._bound)
        putAll(id, OP.addStop, [h, offset], text);
    }
  }

  const freeBitmaps = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry((id) => lh.canvasFree(id)) : null;

  class CanvasPattern {
    // source: { url }, or { bitmap }, a copy freed with the pattern
    constructor(key, source, repetition) {
      if (key !== KEY) throw new TypeError('Illegal constructor');
      this._source = source;
      this._repetition = repetition;
      this._matrix = null;
      this._bound = new Map();

      if (releaseHandles) releaseHandles.register(this, this._bound);
      if (source.bitmap && freeBitmaps) freeBitmaps.register(this, source.bitmap);
    }

    _handle(ctx) {
      let h = this._bound.get(ctx._id);
      if (h === undefined) {
        h = nextHandle++;
        this._bound.set(ctx._id, h);

        if (this._source.url) lh.canvasOp(ctx._id, OP.createPattern, [h, this._repetition], this._source.url);
        else lh.canvasOp(ctx._id, OP.createPattern, [h, this._repetition, this._source.bitmap], '');
        if (this._matrix) putAll(ctx._id, OP.setPatternTransform, [h, ...this._matrix], '');
      }

      return h;
    }

    setTransform(transform) {
      const m = matrixInit(transform, 'setTransform', 'CanvasPattern');
      if (!m) return;

      this._matrix = m;

      for (const [id, h] of this._bound)
        putAll(id, OP.setPatternTransform, [h, ...m], '');
    }
  }

  function colorSpaceOf(settings, method) {
    settings = lh.dict(settings, lh.D.imageData);
    const cs = settings && settings.colorSpace !== undefined ? String(settings.colorSpace) : 'srgb';
    if (cs !== 'srgb' && cs !== 'display-p3')
      throw new TypeError(fail(
        method,
        'ImageData',
        "The provided value '" + cs + "' is not a valid enum value of type PredefinedColorSpace."
      ));

    return cs;
  }

  // under a symbol: ImageData and TextMetrics have no own properties
  const PIX = lh.privateSymbol('fields');

  class ImageData {
    constructor(a, b, c, d) {
      if (arguments.length < 2)
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'ImageData': ",
          "2 arguments required, but only " + arguments.length + " present."
        );

      if (a instanceof Uint8ClampedArray) {
        const len = a.length;
        const w = b >>> 0;

        if (!len || len % 4)
          throw domError("Failed to construct 'ImageData': The input data length is not a multiple of 4.", 'InvalidStateError');
        if (!w)
          throw domError("Failed to construct 'ImageData': The source width is zero or not a number.", 'IndexSizeError');
        if ((len / 4) % w)
          throw domError("Failed to construct 'ImageData': The input data length is not a multiple of (4 * width).", 'IndexSizeError');

        const h = len / 4 / w;
        if (c !== undefined && c !== null && (c >>> 0) !== h)
          throw domError(
            "Failed to construct 'ImageData': The input data length is not equal to (4 * width * height).",
            'IndexSizeError'
          );

        this[PIX] = { w, h, data: a, cs: colorSpaceOf(d, 'constructor') };
      } else {
        const w = a >>> 0;
        const h = b >>> 0;

        if (!w)
          throw domError("Failed to construct 'ImageData': The source width is zero or not a number.", 'IndexSizeError');
        if (!h)
          throw domError("Failed to construct 'ImageData': The source height is zero or not a number.", 'IndexSizeError');

        if (w * h * 4 > 0x7fffffff)
          throw lh.bindingError(
            RangeError,
            "Failed to construct 'ImageData': ",
            "Out of memory at ImageData creation."
          );

        this[PIX] = { w, h, data: new Uint8ClampedArray(w * h * 4), cs: colorSpaceOf(c, 'constructor') };
      }
    }

    get width() { return this[PIX].w; }
    get height() { return this[PIX].h; }
    get data() { return this[PIX].data; }
    get colorSpace() { return this[PIX].cs; }
    get pixelFormat() { return 'rgba-unorm8'; }
  }

  // order must match canvas_query_measure_text
  const METRICS = ['width', 'actualBoundingBoxLeft', 'actualBoundingBoxRight', 'actualBoundingBoxAscent',
    'actualBoundingBoxDescent', 'fontBoundingBoxAscent', 'fontBoundingBoxDescent', 'emHeightAscent', 'emHeightDescent',
    'hangingBaseline', 'alphabeticBaseline', 'ideographicBaseline'];

  const MEASURED_TEXTS = 256; // kept by a context

  class TextMetrics {
    constructor(key, values) {
      if (key !== KEY) throw new TypeError('Illegal constructor');
      this[PIX] = values;
    }
  }

  METRICS.forEach((name, i) => {
    if (name.startsWith('emHeight')) return;

    Object.defineProperty(TextMetrics.prototype, name, {
      configurable: true,
      enumerable: true,
      get() { return this[PIX][i]; },
    });
  });

  // Shared by the context and Path2D. _cur and _start are kept for arcTo: [x, y], or [center x, center y, radius, angle] for
  // an end of an arc, since hardly any path needs the point itself.
  const KAPPA = 0.5522847498307936;
  const pointOf = p => p.length === 2 ? p : [p[0] + Math.cos(p[3]) * p[2], p[1] + Math.sin(p[3]) * p[2]];

  const pathMethods = {
    closePath() {
      if (this._start) this._cur = this._start.slice();
      this._seg0(OP.closePath);
    },

    moveTo(x, y) {
      x = +x;
      y = +y;
      if (!(isFinite(x) && isFinite(y))) return;

      const point = [x, y];
      this._start = point;
      this._cur = point;
      this._seg2(OP.moveTo, x, y);
    },

    lineTo(x, y) {
      x = +x;
      y = +y;
      if (!(isFinite(x) && isFinite(y))) return;

      const point = [x, y];
      if (!this._cur) this._start = point;
      this._cur = point;
      this._seg2(OP.lineTo, x, y);
    },

    bezierCurveTo(x1, y1, x2, y2, x, y) {
      const n = [+x1, +y1, +x2, +y2, +x, +y];
      if (!n.every(isFinite)) return;

      if (!this._cur) this._start = [n[0], n[1]];
      this._cur = [n[4], n[5]];
      this._seg(OP.bezierCurveTo, n);
    },

    quadraticCurveTo(x1, y1, x, y) {
      const n = [+x1, +y1, +x, +y];
      if (!n.every(isFinite)) return;

      if (!this._cur) this._start = [n[0], n[1]];
      this._cur = [n[2], n[3]];
      this._seg(OP.quadraticCurveTo, n);
    },

    arc(x, y, r, start, end, counterclockwise) {
      if (arguments.length < 5)
        throw new TypeError(fail('arc', this._iface, '5 arguments required, but only ' + arguments.length + ' present.'));

      x = +x;
      y = +y;
      r = +r;
      start = +start;
      end = +end;

      if (!(isFinite(x) && isFinite(y) && isFinite(r) && isFinite(start) && isFinite(end))) return;
      if (r < 0) throw domError(fail('arc', this._iface, 'The radius provided (' + r + ') is negative.'), 'IndexSizeError');

      if (!this._cur) this._start = [x, y, r, start];
      this._cur = [x, y, r, end];
      this._seg(OP.arc, [x, y, r, start, end, counterclockwise ? 1 : 0]);
    },

    ellipse(x, y, rx, ry, rotation, start, end, counterclockwise) {
      if (arguments.length < 7)
        throw new TypeError(fail('ellipse', this._iface, '7 arguments required, but only ' + arguments.length + ' present.'));

      const n = [+x, +y, +rx, +ry, +rotation, +start, +end];
      if (!n.every(isFinite)) return;
      if (n[2] < 0)
        throw domError(fail('ellipse', this._iface, 'The major-axis radius provided (' + n[2] + ') is negative.'), 'IndexSizeError');
      if (n[3] < 0)
        throw domError(fail('ellipse', this._iface, 'The minor-axis radius provided (' + n[3] + ') is negative.'), 'IndexSizeError');

      const at = (a) => {
        const cx = Math.cos(a) * n[2];
        const cy = Math.sin(a) * n[3];
        const cr = Math.cos(n[4]);
        const sr = Math.sin(n[4]);
        return [n[0] + cx * cr - cy * sr, n[1] + cx * sr + cy * cr];
      };

      if (!this._cur) this._start = at(n[5]);
      this._cur = at(n[6]);
      n.push(counterclockwise ? 1 : 0);
      this._seg(OP.ellipse, n);
    },

    arcTo(x1, y1, x2, y2, r) {
      x1 = +x1;
      y1 = +y1;
      x2 = +x2;
      y2 = +y2;
      r = +r;

      if (![x1, y1, x2, y2, r].every(isFinite)) return;
      if (r < 0) throw domError(fail('arcTo', this._iface, 'The radius provided (' + r + ') is negative.'), 'IndexSizeError');

      if (!this._cur) {
        this.moveTo(x1, y1);
        return;
      }

      const p0 = pointOf(this._cur);
      const d0 = [p0[0] - x1, p0[1] - y1];
      const d1 = [x2 - x1, y2 - y1];
      const l0 = Math.hypot(d0[0], d0[1]);
      const l1 = Math.hypot(d1[0], d1[1]);

      if (l0 === 0 || l1 === 0 || r === 0) {
        this.lineTo(x1, y1);
        return;
      }

      const u0 = [d0[0] / l0, d0[1] / l0];
      const u1 = [d1[0] / l1, d1[1] / l1];
      const cos = u0[0] * u1[0] + u0[1] * u1[1];
      const angle = Math.acos(Math.max(-1, Math.min(1, cos)));

      if (Math.abs(Math.sin(angle)) < 1e-9) {
        this.lineTo(x1, y1);
        return;
      }

      const dist = r / Math.tan(angle / 2);
      const t0 = [x1 + u0[0] * dist, y1 + u0[1] * dist];
      const t1 = [x1 + u1[0] * dist, y1 + u1[1] * dist];

      const bisect = [u0[0] + u1[0], u0[1] + u1[1]];
      const bl = Math.hypot(bisect[0], bisect[1]);
      const cx = x1 + bisect[0] / bl * r / Math.sin(angle / 2);
      const cy = y1 + bisect[1] / bl * r / Math.sin(angle / 2);

      const a0 = Math.atan2(t0[1] - cy, t0[0] - cx);
      const a1 = Math.atan2(t1[1] - cy, t1[0] - cx);
      const cross = u0[0] * u1[1] - u0[1] * u1[0];

      this.lineTo(t0[0], t0[1]);
      this._seg(OP.arc, [cx, cy, r, a0, a1, cross < 0 ? 0 : 1]);
      this._cur = t1;
    },

    rect(x, y, w, h) {
      const n = [+x, +y, +w, +h];
      if (!n.every(isFinite)) return;

      this._seg(OP.rect, n);
      this._start = [n[0], n[1]];
      this._cur = [n[0], n[1]];
    },

    roundRect(x, y, w, h, radii) {
      if (arguments.length < 4)
        throw new TypeError(fail('roundRect', this._iface, '4 arguments required, but only ' + arguments.length + ' present.'));

      x = +x;
      y = +y;
      w = +w;
      h = +h;
      if (![x, y, w, h].every(isFinite)) return;

      let list = radii === undefined ? [0] : radii;
      if (
        typeof list !== 'object' || list === null
        || typeof list[Symbol.iterator] !== 'function'
        || list instanceof global.DOMPointReadOnly
      ) list = [list];
      else list = Array.from(list);

      if (list.length < 1 || list.length > 4)
        throw new RangeError(fail('roundRect', this._iface, list.length + ' radii provided. Between one and four radii are necessary.'));

      const r = [];
      for (const v of list) {
        let rx;
        let ry;
        if (v !== null && typeof v === 'object') {
          rx = +(v.x === undefined ? 0 : v.x);
          ry = +(v.y === undefined ? 0 : v.y);
        } else {
          rx = ry = +v;
        }

        if (!isFinite(rx) || !isFinite(ry)) return;
        if (rx < 0 || ry < 0)
          throw new RangeError(fail('roundRect', this._iface, 'Radius value ' + (rx < 0 ? rx : ry) + ' is negative.'));

        r.push([rx, ry]);
      }

      // upper left, upper right, lower right, lower left
      let c;
      if (r.length === 4) c = [r[0], r[1], r[2], r[3]];
      else if (r.length === 3) c = [r[0], r[1], r[2], r[1]];
      else if (r.length === 2) c = [r[0], r[1], r[0], r[1]];
      else c = [r[0], r[0], r[0], r[0]];

      const W = Math.abs(w);
      const H = Math.abs(h);
      const sums = [[W, c[0][0] + c[1][0]], [H, c[1][1] + c[2][1]], [W, c[2][0] + c[3][0]], [H, c[0][1] + c[3][1]]];

      let scale = 1;
      for (const [len, sum] of sums)
        if (sum > 0) scale = Math.min(scale, len / sum);

      if (scale < 1) c = c.map(([a, b]) => [a * scale, b * scale]);

      const sx = w < 0 ? -1 : 1;
      const sy = h < 0 ? -1 : 1;

      const out = [];
      const P = (u, v) => [x + sx * u, y + sy * v];

      const push = (op, ...pts) => {
        out.push(op);
        for (const p of pts)
          out.push(p[0], p[1]);
      };

      const corner = (from, to, c1, c2, flat) => {
        if (flat) push(OP.lineTo, to);
        else push(OP.bezierCurveTo, c1, c2, to);
      };

      const [ul, ur, lr, ll] = c;

      push(OP.moveTo, P(ul[0], 0));
      push(OP.lineTo, P(W - ur[0], 0));
      corner(P(W - ur[0], 0), P(W, ur[1]), P(W - ur[0] + KAPPA * ur[0], 0), P(W, ur[1] - KAPPA * ur[1]), !ur[0] || !ur[1]);

      push(OP.lineTo, P(W, H - lr[1]));
      corner(P(W, H - lr[1]), P(W - lr[0], H), P(W, H - lr[1] + KAPPA * lr[1]), P(W - lr[0] + KAPPA * lr[0], H), !lr[0] || !lr[1]);

      push(OP.lineTo, P(ll[0], H));
      corner(P(ll[0], H), P(0, H - ll[1]), P(ll[0] - KAPPA * ll[0], H), P(0, H - ll[1] + KAPPA * ll[1]), !ll[0] || !ll[1]);

      push(OP.lineTo, P(0, ul[1]));
      corner(P(0, ul[1]), P(ul[0], 0), P(0, ul[1] - KAPPA * ul[1]), P(ul[0] - KAPPA * ul[0], 0), !ul[0] || !ul[1]);

      out.push(OP.closePath);
      push(OP.moveTo, [x, y]);

      this._segs(out);
      this._start = [x, y];
      this._cur = [x, y];
    },
  };

  // drawn up to the first error
  function parseSvgPath(d, path) {
    let i = 0;
    const n = d.length;

    const ws = () => {
      while (i < n && /[\s,]/.test(d[i]))
        i++;
    };

    const num = () => {
      ws();
      const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(d.slice(i, i + 64));
      if (!m) return null;
      i += m[0].length;
      return +m[0];
    };

    const flag = () => {
      ws();
      if (d[i] === '0' || d[i] === '1') return d[i++] === '1';
      return null;
    };

    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;

    let cmd = '';
    let pcx = 0;
    let pcy = 0;
    let pcmd = '';

    for (; ;) {
      ws();

      if (i >= n) return;

      if (/[MmLlHhVvCcSsQqTtAaZz]/.test(d[i])) cmd = d[i++];
      else if (!cmd || cmd === 'Z' || cmd === 'z') return;

      const rel = cmd === cmd.toLowerCase();
      const ox = rel ? cx : 0;
      const oy = rel ? cy : 0;

      switch (cmd.toUpperCase()) {
        case 'M': {
          const x = num();
          const y = num();
          if (x === null || y === null) return;

          cx = ox + x;
          cy = oy + y;

          sx = cx;
          sy = cy;

          path.moveTo(cx, cy);
          cmd = rel ? 'l' : 'L'; // extra pairs after M are lines
          break;
        }
        case 'L': {
          const x = num();
          const y = num();
          if (x === null || y === null) return;

          cx = ox + x;
          cy = oy + y;
          path.lineTo(cx, cy);
          break;
        }
        case 'H': {
          const x = num();
          if (x === null) return;

          cx = ox + x;
          path.lineTo(cx, cy);
          break;
        }
        case 'V': {
          const y = num();
          if (y === null) return;

          cy = (rel ? cy : 0) + y;
          path.lineTo(cx, cy);
          break;
        }
        case 'C': {
          const v = [num(), num(), num(), num(), num(), num()];
          if (v.includes(null)) return;

          path.bezierCurveTo(ox + v[0], oy + v[1], ox + v[2], oy + v[3], ox + v[4], oy + v[5]);

          pcx = ox + v[2];
          pcy = oy + v[3];

          cx = ox + v[4];
          cy = oy + v[5];
          break;
        }
        case 'S': {
          const v = [num(), num(), num(), num()];
          if (v.includes(null)) return;

          const smooth = /[CcSs]/.test(pcmd);
          const x1 = smooth ? 2 * cx - pcx : cx;
          const y1 = smooth ? 2 * cy - pcy : cy;

          path.bezierCurveTo(x1, y1, ox + v[0], oy + v[1], ox + v[2], oy + v[3]);

          pcx = ox + v[0];
          pcy = oy + v[1];

          cx = ox + v[2];
          cy = oy + v[3];
          break;
        }
        case 'Q': {
          const v = [num(), num(), num(), num()];
          if (v.includes(null)) return;

          path.quadraticCurveTo(ox + v[0], oy + v[1], ox + v[2], oy + v[3]);

          pcx = ox + v[0];
          pcy = oy + v[1];

          cx = ox + v[2];
          cy = oy + v[3];
          break;
        }
        case 'T': {
          const v = [num(), num()];
          if (v.includes(null)) return;

          const smooth = /[QqTt]/.test(pcmd);
          const x1 = smooth ? 2 * cx - pcx : cx;
          const y1 = smooth ? 2 * cy - pcy : cy;

          path.quadraticCurveTo(x1, y1, ox + v[0], oy + v[1]);

          pcx = x1;
          pcy = y1;

          cx = ox + v[0];
          cy = oy + v[1];
          break;
        }
        case 'A': {
          const rx0 = num();
          const ry0 = num();
          const rot = num();
          const large = flag();
          const sweep = flag();
          const x = num();
          const y = num();

          if ([rx0, ry0, rot, large, sweep, x, y].includes(null)) return;

          svgArc(path, cx, cy, Math.abs(rx0), Math.abs(ry0), rot * Math.PI / 180, large, sweep, ox + x, oy + y);

          cx = ox + x;
          cy = oy + y;
          break;
        }
        case 'Z':
          path.closePath();
          cx = sx;
          cy = sy;
          break;
      }

      pcmd = cmd;
    }
  }

  function svgArc(path, x1, y1, rx, ry, phi, large, sweep, x2, y2) {
    if (x1 === x2 && y1 === y2) return;

    if (!rx || !ry) {
      path.lineTo(x2, y2);
      return;
    }

    const cp = Math.cos(phi);
    const sp = Math.sin(phi);

    const dx = (x1 - x2) / 2;
    const dy = (y1 - y2) / 2;

    const x1p = cp * dx + sp * dy;
    const y1p = -sp * dx + cp * dy;

    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);

    if (lambda > 1) {
      const s = Math.sqrt(lambda);
      rx *= s;
      ry *= s;
    }

    const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;

    let k = Math.sqrt(Math.max(0, num / den));
    if (large === sweep) k = -k;

    const cxp = k * rx * y1p / ry;
    const cyp = -k * ry * x1p / rx;

    const cx = cp * cxp - sp * cyp + (x1 + x2) / 2;
    const cy = sp * cxp + cp * cyp + (y1 + y2) / 2;

    const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);

    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);

    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dt > 0) dt -= TAU;
    else if (sweep && dt < 0) dt += TAU;

    path.ellipse(cx, cy, rx, ry, phi, t1, t1 + dt, !sweep);
  }

  class Path2D {
    constructor(path) {
      this._ops = [];
      this._buf = null;
      this._cur = null;
      this._start = null;

      if (path instanceof Path2D) {
        this._ops = path._ops.slice();
        this._cur = path._cur && path._cur.slice();
        this._start = path._start && path._start.slice();
      } else if (path !== undefined) {
        parseSvgPath(String(path), this);
      }
    }

    get _iface() { return 'Path2D'; }

    _seg0(op) {
      this._ops.push(op);
      this._buf = null;
    }

    _seg2(op, a, b) {
      this._ops.push(op, a, b);
      this._buf = null;
    }

    _seg(op, nums) {
      this._ops.push(op, ...nums);
      this._buf = null;
    }

    _segs(list) {
      for (let i = 0; i < list.length; i++)
        this._ops.push(list[i]);
      this._buf = null;
    }

    // layout read by canvas_op_path_data
    _buffer() {
      if (!this._buf) this._buf = new Float64Array(this._ops).buffer;
      return this._buf;
    }

    addPath(path, transform) {
      if (!(path instanceof Path2D))
        throw new TypeError(fail('addPath', 'Path2D', "parameter 1 is not of type 'Path2D'."));

      const m = matrixInit(transform, 'addPath', 'Path2D');
      if (!m) return;

      const ident = m.every((v, i) => v === IDENTITY[i]);
      const src = path._ops;

      if (!ident) this._ops.push(OP.setTransform, ...m);

      for (let i = 0; i < src.length;) {
        const op = src[i];
        const count = segCount(op);

        if (op === OP.setTransform && !ident) this._ops.push(op, ...mul(m, src.slice(i + 1, i + 7)));
        else for (let k = 0; k <= count; k++)
          this._ops.push(src[i + k]);

        i += count + 1;
      }

      if (!ident) this._ops.push(OP.setTransform, ...IDENTITY);
      this._buf = null;

      if (path._cur) {
        const p = pointOf(path._cur);
        this._cur = [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
      }
    }
  }

  function mixinPath(proto) {
    for (const name of Object.keys(pathMethods)) {
      Object.defineProperty(proto, name, { configurable: true, writable: true, enumerable: false, value: pathMethods[name] });
    }
  }

  mixinPath(Path2D.prototype);

  // the engine tracks tainting, so scripts can't fake it
  function resolveImageUrl(url) {
    try {
      return new URL(String(url), global.document.baseURI).href;
    } catch (e) {
      return String(url);
    }
  }

  function tainted(what, on) {
    return new DOMException(
      "Failed to execute '" + what + "' on '" + on + "': The canvas has been tainted by cross-origin data.",
      'SecurityError'
    );
  }

  // arrays are replaced, never mutated, so saved copies can share them
  class DrawingState {
    constructor(s) {
      this.fillStyle = s ? s.fillStyle : '#000000';
      this.strokeStyle = s ? s.strokeStyle : '#000000';
      // the colour as the page wrote it, null for a gradient or a pattern
      this.fillText = s ? s.fillText : '#000000';
      this.strokeText = s ? s.strokeText : '#000000';
      this.globalAlpha = s ? s.globalAlpha : 1;
      this.composite = s ? s.composite : 'source-over';
      this.lineWidth = s ? s.lineWidth : 1;
      this.lineCap = s ? s.lineCap : 'butt';
      this.lineJoin = s ? s.lineJoin : 'miter';
      this.miterLimit = s ? s.miterLimit : 10;
      this.lineDash = s ? s.lineDash : [];
      this.lineDashOffset = s ? s.lineDashOffset : 0;
      this.font = s ? s.font : '10px sans-serif';
      this.fontParsed = s ? s.fontParsed : DEFAULT_FONT;
      this.textAlign = s ? s.textAlign : 'start';
      this.textBaseline = s ? s.textBaseline : 'alphabetic';
      this.direction = s ? s.direction : 'inherit';
      this.letterSpacing = s ? s.letterSpacing : '0px';
      this.wordSpacing = s ? s.wordSpacing : '0px';
      this.letterSpacingValue = s ? s.letterSpacingValue : null;
      this.wordSpacingValue = s ? s.wordSpacingValue : null;
      this.fontKerning = s ? s.fontKerning : 'auto';
      this.fontStretch = s ? s.fontStretch : 'normal';
      this.fontVariantCaps = s ? s.fontVariantCaps : 'normal';
      this.textRendering = s ? s.textRendering : 'auto';
      this.lang = s ? s.lang : 'inherit';
      // the last setFont and setTextStyle
      this.fontSent = s ? s.fontSent : '';
      this.styleSent = s ? s.styleSent : '';
      this.shadowBlur = s ? s.shadowBlur : 0;
      this.shadowColor = s ? s.shadowColor : 'rgba(0, 0, 0, 0)';
      this.shadowOffsetX = s ? s.shadowOffsetX : 0;
      this.shadowOffsetY = s ? s.shadowOffsetY : 0;
      lh.ro(this, 'filter').filter = s ? s.filter : 'none';
      this.imageSmoothingEnabled = s ? s.imageSmoothingEnabled : true;
      this.imageSmoothingQuality = s ? s.imageSmoothingQuality : 'low';
      this.transform = s ? s.transform : IDENTITY;
    }
  }

  function defaultState() {
    return new DrawingState(null);
  }

  function copyState(s) {
    return new DrawingState(s);
  }

  function baseFontSize(canvas) {
    try {
      if (canvas && canvas.isConnected && canvas.ownerDocument === global.document && global.getComputedStyle) {
        const v = parseFloat(global.getComputedStyle(canvas).fontSize);
        if (v > 0) return v;
      }
    } catch (e) { }
    return 10;
  }

  // An <img crossorigin> of another origin is drawn from a CORS load of its own, which the page may read: the one on
  // screen may have come with cookies. 0: draw the image itself, which taints unless it is of this origin.
  const corsBitmaps = new Map(); // by mode and URL: a WeakRef to the bitmap, null once refused
  let corsImages = new WeakMap(); // image -> { key, bitmap }, which keeps the bitmap

  function corsPicture(image, url) {
    const co = image && image.getAttribute ? image.getAttribute('crossorigin') : null;
    if (co === null || co === undefined || !/^https?:/i.test(url) || lh.canvasImageClean(url)) return 0;

    const credentials = co.toLowerCase() === 'use-credentials' ? 'include' : 'omit';
    const key = credentials + ' ' + url;
    const held = corsImages.get(image);

    if (held && held.key === key && held.bitmap._id) return held.bitmap._id;

    const known = corsBitmaps.get(key);
    if (known === null) return 0;

    let bitmap = known && known.deref();

    if (!bitmap || !bitmap._id) {
      bitmap = null;
      try {
        const r = lh.fetch(url, 'GET', undefined, [], { mode: 'cors', credentials, destination: 'image' });

        const ok = !r.error && r.status >= 200 && r.status < 300 && (r.type === 'cors' || r.type === 'basic');
        const d = ok && lh.canvasDecode(r.body, '');
        if (d) bitmap = new ImageBitmap(BITMAP, d[0], d[1], d[2]);
      } catch (e) {
        // refused
      }

      corsBitmaps.set(key, bitmap && new WeakRef(bitmap));
      if (!bitmap) return 0;
    }

    corsImages.set(image, { key, bitmap });
    return bitmap._id;
  }

  // an <img> or SVG <image> into a canvas; nums as drawImage() takes them
  lh.canvasDrawImage = (id, image, src, nums) => {
    const url = resolveImageUrl(src);
    const picture = corsPicture(image, url);
    if (picture) lh.canvasOp(id, OP.drawCanvas, [picture, ...nums], '');
    else lh.canvasOp(id, OP.drawImage, nums, url);
  };

  // The window whose document has the pixels of a canvas or a bitmap: the ids are that document's
  const OWNER = lh.privateSymbol('lh.canvasOwner', true);
  lh.canvasOwned = (x) => { x[OWNER] = lh; };

  function isForeign(x) {
    const owner = x[OWNER];
    return owner !== undefined && owner !== lh && owner.canvasPlace() !== lh.canvasPlace();
  }

  // a copy of another document's canvas or bitmap in this one, 0 if it has no pixels; the caller frees it
  function copyForeign(x) {
    const owner = x[OWNER];
    const w = x.width;
    const h = x.height;
    const from = x._canvasId;

    if (!from || !w || !h || !owner.canvasPlace()) return 0;

    const pixels = owner.canvasRead(from, 0, 0, w, h);
    const id = detached(w, h);

    if (pixels === false) lh.canvasTaint(id);
    else if (pixels) lh.canvasWrite(id, 0, 0, w, h, pixels);

    return id;
  }

  lh.canvasCopyForeign = (x) => (isForeign(x) ? copyForeign(x) : 0);

  function isSource(x) {
    return is(x, 'HTMLImageElement') || is(x, 'HTMLCanvasElement') || is(x, 'HTMLVideoElement') ||
      (global.SVGImageElement && is(x, 'SVGImageElement')) || (x && typeof x === 'object' && '_canvasId' in x);
  }

  class CanvasRenderingContext2D {
    constructor(key, canvas, id, options) {
      if (key !== KEY) throw new TypeError('Illegal constructor');
      initContext(this, canvas, id, options);
    }

    get canvas() { return this._canvas; }
    get _iface() { return 'CanvasRenderingContext2D'; }

    _seg0(op) {
      put(this._id, op, 0, '');
    }

    _seg2(op, a, b) {
      put2(this._id, op, a, b);
    }

    _seg(op, nums) {
      putAll(this._id, op, nums, '');
    }

    _segs(list) {
      for (let i = 0; i < list.length;) {
        const op = list[i++];
        const count = segCount(op);
        const at = put(this._id, op, count, '');
        for (let k = 0; k < count; k++)
          batch[at + k] = list[i++];
      }
    }

    get fillStyle() { return this._s.fillStyle; }
    set fillStyle(v) { this._setStyle(v, true); }
    get strokeStyle() { return this._s.strokeStyle; }
    set strokeStyle(v) { this._setStyle(v, false); }

    _setStyle(v, fill) {
      if (v instanceof CanvasGradient || v instanceof CanvasPattern) {
        putAll(this._id, fill ? OP.setFillGradient : OP.setStrokeGradient, [v._handle(this)], '');
        if (fill) {
          this._s.fillStyle = v;
          this._s.fillText = null;
        } else {
          this._s.strokeStyle = v;
          this._s.strokeText = null;
        }
        return;
      }

      const text = String(v);
      if (text === (fill ? this._s.fillText : this._s.strokeText)) return;

      const c = parseColor(text);
      if (!c) return;

      putAll(this._id, fill ? OP.setFillColor : OP.setStrokeColor, [], text);

      if (fill) {
        this._s.fillStyle = serializeColor(c);
        this._s.fillText = text;
      } else {
        this._s.strokeStyle = serializeColor(c);
        this._s.strokeText = text;
      }
    }

    get globalAlpha() { return this._s.globalAlpha; }

    set globalAlpha(v) {
      v = +v;
      if (!(v >= 0 && v <= 1) || v === this._s.globalAlpha) return;

      this._s.globalAlpha = v;
      putAll(this._id, OP.setGlobalAlpha, [v], '');
    }

    get globalCompositeOperation() { return this._s.composite; }

    set globalCompositeOperation(v) {
      const index = COMPOSITE.indexOf(String(v));
      if (index < 0) return;

      this._s.composite = String(v);
      putAll(this._id, OP.setComposite, [index], '');
    }

    get lineWidth() { return this._s.lineWidth; }

    set lineWidth(v) {
      v = +v;
      if (!(v > 0) || !isFinite(v) || v === this._s.lineWidth) return;

      this._s.lineWidth = v;
      putAll(this._id, OP.setLineWidth, [v], '');
    }

    get lineCap() { return this._s.lineCap; }

    set lineCap(v) {
      v = String(v);
      if (has(LINE_CAP, v)) {
        this._s.lineCap = v;
        putAll(this._id, OP.setLineCap, [LINE_CAP[v]], '');
      }
    }

    get lineJoin() { return this._s.lineJoin; }

    set lineJoin(v) {
      v = String(v);
      if (has(LINE_JOIN, v)) {
        this._s.lineJoin = v;
        putAll(this._id, OP.setLineJoin, [LINE_JOIN[v]], '');
      }
    }

    get miterLimit() { return this._s.miterLimit; }

    set miterLimit(v) {
      v = +v;
      if (v > 0 && isFinite(v)) {
        this._s.miterLimit = v;
        putAll(this._id, OP.setMiterLimit, [v], '');
      }
    }

    getLineDash() {
      return this._s.lineDash.slice();
    }

    setLineDash(segments) {
      if (segments === null || typeof segments !== 'object' || typeof segments[Symbol.iterator] !== 'function')
        throw new TypeError(fail('setLineDash', this._iface, "The provided value cannot be converted to a sequence."));

      let list = Array.from(segments, Number);
      if (list.some(d => !(d >= 0) || !isFinite(d))) return;

      if (list.length % 2) list = list.concat(list);
      if (!list.length && !this._s.lineDash.length) return;

      this._s.lineDash = list;
      if (list.length <= 8) putAll(this._id, OP.setLineDash, list, '');
      else lh.canvasOp(this._id, OP.setLineDash, [], '', new Float64Array(list).buffer);
    }

    get lineDashOffset() { return this._s.lineDashOffset; }

    set lineDashOffset(v) {
      v = +v;

      if (!isFinite(v)) return;

      this._s.lineDashOffset = v;
      putAll(this._id, OP.setLineDashOffset, [v], '');
    }

    _sendShadow(color) {
      const s = this._s;
      putAll(this._id, OP.setShadow, [s.shadowBlur, s.shadowOffsetX, s.shadowOffsetY], color || '');
    }

    get shadowBlur() { return this._s.shadowBlur; }

    set shadowBlur(v) {
      v = +v;
      if (isFinite(v) && v >= 0) {
        this._s.shadowBlur = v;
        this._sendShadow();
      }
    }

    get shadowOffsetX() { return this._s.shadowOffsetX; }

    set shadowOffsetX(v) {
      v = +v;
      if (isFinite(v)) {
        this._s.shadowOffsetX = v;
        this._sendShadow();
      }
    }

    get shadowOffsetY() { return this._s.shadowOffsetY; }

    set shadowOffsetY(v) {
      v = +v;
      if (isFinite(v)) {
        this._s.shadowOffsetY = v;
        this._sendShadow();
      }
    }

    get shadowColor() { return this._s.shadowColor; }

    set shadowColor(v) {
      const text = String(v);
      const c = parseColor(text);
      if (!c) return;

      this._s.shadowColor = serializeColor(c);
      this._sendShadow(text);
    }

    get filter() { return this._s.filter; }

    set filter(v) {
      const text = String(v).trim();
      if (text !== 'none') {
        // url() filters are kept but draw unfiltered
        try {
          if (!/url\(/i.test(text) && global.CSS && global.CSS.supports && !global.CSS.supports('filter', text)) return;
        } catch (e) { }
      }

      lh.ro(this._s, 'filter').filter = String(v);
      putAll(this._id, OP.setFilter, [], text === 'none' ? '' : text);
    }

    get imageSmoothingEnabled() { return this._s.imageSmoothingEnabled; }

    set imageSmoothingEnabled(v) {
      this._s.imageSmoothingEnabled = !!v;
      putAll(this._id, OP.setSmoothing, [v ? 1 : 0, QUALITY[this._s.imageSmoothingQuality]], '');
    }

    get imageSmoothingQuality() { return this._s.imageSmoothingQuality; }

    set imageSmoothingQuality(v) {
      v = String(v);
      if (!has(QUALITY, v)) return;

      this._s.imageSmoothingQuality = v;
      putAll(this._id, OP.setSmoothing, [this._s.imageSmoothingEnabled ? 1 : 0, QUALITY[v]], '');
    }

    get font() { return this._s.font; }

    set font(v) {
      const f = fontOf(String(v), this._canvas);

      if (!f) return;

      const s = this._s;
      s.fontParsed = f;
      s.font = fontText(f);
      s.fontStretch = f.stretch;
      s.fontVariantCaps = f.caps;

      this._sendFont();

      if (
        (s.letterSpacingValue && s.letterSpacingValue.unit !== 'px')
        || (s.wordSpacingValue && s.wordSpacingValue.unit !== 'px')
      ) this._sendTextStyle();
    }

    _sendFont() {
      const s = this._s;
      const f = s.fontParsed;
      const nums = [f.size, f.weight, f.italic ? 1 : 0, STRETCH[s.fontStretch], CAPS[s.fontVariantCaps]];
      putAll(this._id, OP.setFont, nums, f.family);

      s.fontSent = nums.join() + f.family;
      this._textChanged();
    }

    // C++ makes a new font when these change, so a text measured before is measured again
    _textChanged() {
      const m = this._measured;
      const s = this._s;
      if (m && (m.font !== s.fontSent || m.style !== s.styleSent || m.align !== s.textAlign || m.baseline !== s.textBaseline))
        this._measured = null;
    }

    _spacingPx(v) {
      return v ? (v.unit === 'px' ? v.value : lengthPx(v.text, this._s.fontParsed.size, false) || 0) : 0;
    }

    _direction() {
      const d = this._s.direction;
      if (d !== 'inherit') return d;

      const c = this._canvas;
      const el = c && c.closest ? c.closest('[dir]') : null;

      return el && String(el.getAttribute('dir')).toLowerCase() === 'rtl' ? 'rtl' : 'ltr';
    }

    _sendTextStyle() {
      const s = this._s;
      const nums = [
        this._spacingPx(s.letterSpacingValue),
        this._spacingPx(s.wordSpacingValue),
        KERNING[s.fontKerning],
        STRETCH[s.fontStretch],
        CAPS[s.fontVariantCaps],
        RENDERING[s.textRendering],
        this._direction() === 'rtl' ? 1 : 0,
      ];
      const lang = s.lang === 'inherit'
        ? (this._canvas && this._canvas.closest && (this._canvas.closest('[lang]') || {}).lang) || ''
        : s.lang;
      putAll(this._id, OP.setTextStyle, nums, lang);

      s.styleSent = nums.join() + lang;
      this._textChanged();
    }

    get textAlign() { return this._s.textAlign; }

    set textAlign(v) {
      v = String(v);

      if (has(TEXT_ALIGN, v)) {
        this._s.textAlign = v;
        putAll(this._id, OP.setTextAlign, [TEXT_ALIGN[v]], '');
        this._textChanged();
      }
    }

    get textBaseline() { return this._s.textBaseline; }

    set textBaseline(v) {
      v = String(v);

      if (has(TEXT_BASELINE, v)) {
        this._s.textBaseline = v;
        putAll(this._id, OP.setTextBaseline, [TEXT_BASELINE[v]], '');
        this._textChanged();
      }
    }

    // inherit reads as the canvas's direction
    get direction() { return this._s.direction === 'inherit' ? this._direction() : this._s.direction; }

    set direction(v) {
      v = String(v);

      if (has(DIRECTION, v)) {
        this._s.direction = v;
        this._sendTextStyle();
      }
    }

    get letterSpacing() { return this._s.letterSpacing; }

    set letterSpacing(v) {
      const sp = spacing(v);
      if (!sp) return;

      this._s.letterSpacing = sp.text;
      this._s.letterSpacingValue = sp.value ? sp : null;

      this._sendTextStyle();
    }

    get wordSpacing() { return this._s.wordSpacing; }

    set wordSpacing(v) {
      const sp = spacing(v);
      if (!sp) return;

      this._s.wordSpacing = sp.text;
      this._s.wordSpacingValue = sp.value ? sp : null;

      this._sendTextStyle();
    }

    get fontKerning() { return this._s.fontKerning; }

    set fontKerning(v) {
      v = String(v);

      if (has(KERNING, v)) {
        this._s.fontKerning = v;
        this._sendTextStyle();
      }
    }

    get fontStretch() { return this._s.fontStretch; }

    set fontStretch(v) {
      v = String(v);

      if (has(STRETCH, v)) {
        this._s.fontStretch = v;
        this._sendTextStyle();
      }
    }

    get fontVariantCaps() { return this._s.fontVariantCaps; }

    set fontVariantCaps(v) {
      v = String(v);

      if (has(CAPS, v)) {
        this._s.fontVariantCaps = v;
        this._sendTextStyle();
      }
    }

    get textRendering() { return this._s.textRendering; }

    set textRendering(v) {
      v = String(v);

      if (has(RENDERING, v)) {
        this._s.textRendering = v;
        this._sendTextStyle();
      }
    }

    get lang() { return this._s.lang; }

    set lang(v) {
      this._s.lang = String(v);
      this._sendTextStyle();
    }

    save() {
      this._stack.push(copyState(this._s));
      putAll(this._id, OP.save, [], '');
    }

    restore() {
      if (!this._stack.length) return;

      this._s = this._stack.pop();
      putAll(this._id, OP.restore, [], '');
      this._textChanged();
    }

    reset() {
      this._s = defaultState();
      this._stack = [];
      this._cur = this._start = null;
      this._measured = null;
      putAll(this._id, OP.clear, [], '');
    }

    isContextLost() {
      return lostCanvases.has(this._canvas);
    }

    getContextAttributes() {
      return Object.assign({}, this._attrs, { toneMapping: { mode: 'standard' } });
    }

    scale(x, y) {
      this.transform(x, 0, 0, y, 0, 0);
    }

    rotate(angle) {
      angle = +angle;
      if (!isFinite(angle)) return;

      const c = Math.cos(angle);
      const s = Math.sin(angle);

      this.transform(c, s, -s, c, 0, 0);
    }

    translate(x, y) {
      this.transform(1, 0, 0, 1, x, y);
    }

    transform(a, b, c, d, e, f) {
      a = +a;
      b = +b;
      c = +c;
      d = +d;
      e = +e;
      f = +f;

      if (!(isFinite(a) && isFinite(b) && isFinite(c) && isFinite(d) && isFinite(e) && isFinite(f))) return;

      const m = [a, b, c, d, e, f];

      this._s.transform = mul(this._s.transform, m);
      putAll(this._id, OP.transform, m, '');
    }

    setTransform(a, b, c, d, e, f) {
      let m;
      if (arguments.length <= 1) {
        m = matrixInit(a, 'setTransform', this._iface);
        if (!m) return;
      } else {
        m = [+a, +b, +c, +d, +e, +f];
        if (!m.every(isFinite)) return;
      }

      this._s.transform = m;
      putAll(this._id, OP.setTransform, m, '');
    }

    resetTransform() {
      this._s.transform = IDENTITY.slice();
      putAll(this._id, OP.setTransform, IDENTITY, '');
    }

    getTransform() {
      return domMatrix(this._s.transform);
    }

    beginPath() {
      this._cur = this._start = null;
      putAll(this._id, OP.beginPath, [], '');
    }

    _pathArgs(method, a, b, withRule) {
      let path = null;
      let rule = 'nonzero';
      if (a instanceof Path2D) {
        path = a;
        if (withRule && b !== undefined) rule = String(b);
      } else if (a !== undefined) {
        if (!withRule)
          throw new TypeError(fail(method, this._iface, "parameter 1 is not of type 'Path2D'."));
        rule = String(a);
      }

      if (rule !== 'nonzero' && rule !== 'evenodd')
        throw new TypeError(fail(
          method,
          this._iface,
          "The provided value '" + rule + "' is not a valid enum value of type CanvasFillRule."
        ));

      if (path) lh.canvasOp(this._id, OP.pathData, [1], '', path._buffer());

      return [rule === 'evenodd' ? 1 : 0, path ? 1 : 0];
    }

    fill(a, b) {
      putAll(this._id, OP.fill, this._pathArgs('fill', a, b, true), '');
    }

    stroke(path) {
      if (path !== undefined && !(path instanceof Path2D))
        throw new TypeError(fail('stroke', this._iface, "parameter 1 is not of type 'Path2D'."));

      putAll(this._id, OP.stroke, this._pathArgs('stroke', path, undefined, false), '');
    }

    clip(a, b) {
      putAll(this._id, OP.clip, this._pathArgs('clip', a, b, true), '');
    }

    isPointInPath(a, b, c, d) {
      let args;
      if (a instanceof Path2D) args = [b, c, d];
      else args = [a, b, c];

      const x = +args[0];
      const y = +args[1];

      const flags = this._pathArgs(
        'isPointInPath',
        a instanceof Path2D ? a : args[2],
        a instanceof Path2D ? args[2] : undefined,
        true
      );
      if (!isFinite(x) || !isFinite(y)) return false;

      const r = lh.canvasQuery(this._id, Q.pointInPath, [x, y, flags[0], flags[1]], '');

      return !!(r && r[0]);
    }

    isPointInStroke(a, b, c) {
      let path = null;
      let x = a;
      let y = b;

      if (a instanceof Path2D) {
        path = a;
        x = b;
        y = c;
      }

      x = +x;
      y = +y;
      if (!isFinite(x) || !isFinite(y)) return false;

      if (path) lh.canvasOp(this._id, OP.pathData, [1], '', path._buffer());

      const r = lh.canvasQuery(this._id, Q.pointInStroke, [x, y, 0, path ? 1 : 0], '');

      return !!(r && r[0]);
    }

    // ignores shadows, alpha, compositing, filter and line styles; keeps the clip
    drawFocusIfNeeded(a, b) {
      const path = a instanceof Path2D ? a : null;
      const element = path ? b : a;

      if (!(element instanceof global.Element))
        throw new TypeError(fail('drawFocusIfNeeded', this._iface, "parameter " + (path ? 2 : 1) + " is not of type 'Element'."));

      const canvas = this._canvas;
      if (!canvas || element === canvas || !canvas.contains(element)) return;
      if (lh.activeElement() !== element) return;

      putAll(this._id, OP.save, [], '');
      putAll(this._id, OP.setShadow, [0, 0, 0], 'transparent');
      putAll(this._id, OP.setFilter, [], '');
      putAll(this._id, OP.setGlobalAlpha, [1], '');
      putAll(this._id, OP.setComposite, [0], '');
      putAll(this._id, OP.setLineDash, [], '');
      putAll(this._id, OP.setLineWidth, [2], '');
      putAll(this._id, OP.setLineJoin, [LINE_JOIN.round], '');
      putAll(this._id, OP.setStrokeColor, [], '#101010');

      if (path) lh.canvasOp(this._id, OP.pathData, [1], '', path._buffer());
      putAll(this._id, OP.stroke, [0, path ? 1 : 0], '');

      putAll(this._id, OP.restore, [], '');
    }

    _rect(op, x, y, w, h) {
      x = +x;
      y = +y;
      w = +w;
      h = +h;
      if (isFinite(x) && isFinite(y) && isFinite(w) && isFinite(h)) put4(this._id, op, x, y, w, h);
    }

    fillRect(x, y, w, h) {
      this._rect(OP.fillRect, x, y, w, h);
    }

    strokeRect(x, y, w, h) {
      this._rect(OP.strokeRect, x, y, w, h);
    }

    clearRect(x, y, w, h) {
      this._rect(OP.clearRect, x, y, w, h);
    }

    _text(op, text, x, y, maxWidth, n) {
      if (n < 3)
        throw new TypeError(fail(
          op === OP.fillText ? 'fillText' : 'strokeText',
          this._iface,
          '3 arguments required, but only ' + n + ' present.'
        ));

      const t = String(text).replace(/[\t\n\f\r]/g, ' ');
      x = +x;
      y = +y;
      if (maxWidth !== undefined) maxWidth = +maxWidth;
      if (!isFinite(x) || !isFinite(y)) return;

      if (maxWidth !== undefined) {
        if (!(maxWidth > 0)) return;
        if (isFinite(maxWidth)) {
          putAll(this._id, op, [x, y, maxWidth], t);
          return;
        }
      }

      putAll(this._id, op, [x, y], t);
    }

    fillText(text, x, y, maxWidth) {
      this._text(OP.fillText, text, x, y, maxWidth, arguments.length);
    }

    strokeText(text, x, y, maxWidth) {
      this._text(OP.strokeText, text, x, y, maxWidth, arguments.length);
    }

    measureText(text) {
      const t = String(text).replace(/[\t\n\f\r]/g, ' ');
      const known = this._measured && this._measured.texts[t];
      if (known) return new TextMetrics(KEY, known);

      let r = lh.canvasQuery(this._id, Q.measureText, [], t);

      if (r && r.length >= METRICS.length) {
        const s = this._s;
        if (!this._measured || this._measured.count >= MEASURED_TEXTS) {
          this._measured = {
            font: s.fontSent, style: s.styleSent, align: s.textAlign, baseline: s.textBaseline, count: 0, texts: Object.create(null)
          };
        }

        this._measured.count++;
        this._measured.texts[t] = r;
      } else {
        const width = lh.canvasTextWidth(this._id, t);
        r = [width, 0, width, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      }

      return new TextMetrics(KEY, r);
    }

    drawImage(image, ...nums) {
      const n = nums.length;
      if (n !== 2 && n !== 4 && n !== 8)
        throw new TypeError(fail('drawImage', this._iface, 'Valid arities are: [3, 5, 9], but ' + (n + 1) + ' arguments provided.'));

      if (!isSource(image))
        throw new TypeError(fail(
          'drawImage',
          this._iface,
          "The provided value is not of type '(CSSImageValue or HTMLCanvasElement or HTMLImageElement or HTMLVideoElement or ImageBitmap or OffscreenCanvas or SVGImageElement or VideoFrame)'."
        ));

      for (let i = 0; i < n; i++)
        nums[i] = +nums[i];
      if (!nums.every(isFinite)) return;

      if (image._canvasId !== undefined || is(image, 'HTMLCanvasElement')) {
        if (!image._canvasId && !is(image, 'HTMLCanvasElement'))
          throw domError(
            fail('drawImage', this._iface, 'The image source is detached.'),
            'InvalidStateError'
          );

        if ((image.width === 0 || image.height === 0))
          throw domError(
            fail('drawImage', this._iface, 'The image argument is a canvas element with a width or height of 0.'),
            'InvalidStateError'
          );

        const foreign = isForeign(image);
        const id = foreign ? copyForeign(image) : image._canvasId;

        // another realm's calls wait in its own buffer, and a WebGL canvas or a VideoFrame changes without one
        const waits = image[OWNER] === lh && (image instanceof ImageBitmap || contexts.has(image) || image._ctx);

        if (id && waits) putAll(this._id, OP.drawCanvas, [id, ...nums], '');
        else if (id) lh.canvasOp(this._id, OP.drawCanvas, [id, ...nums], '');
        if (foreign && id) lh.canvasFree(id);

        return;
      }
      if (is(image, 'HTMLVideoElement')) {
        const s = image._media;
        if (s && s.id) lh.canvasOp(this._id, OP.drawMedia, [s.id, ...nums], '');
        return;
      }

      // images are cached by absolute URL
      const src = image && (
        image.currentSrc
        || image.src
        || (image.getAttribute && (image.getAttribute('src') || image.getAttribute('href')))
      );

      if (!src) {
        if (image instanceof ImageBitmap)
          throw domError(
            fail('drawImage', this._iface, 'The image source is detached.'),
            'InvalidStateError'
          );
        return;
      }

      if (image._failed && image.complete)
        throw domError(
          fail('drawImage', this._iface, "The HTMLImageElement provided is in the 'broken' state."),
          'InvalidStateError'
        );

      lh.canvasDrawImage(this._id, image, src, nums);
    }

    createImageData(a, b, c) {
      if (a instanceof ImageData) return new ImageData(a.width, a.height, { colorSpace: a.colorSpace });

      if (arguments.length < 2)
        throw new TypeError(fail('createImageData', this._iface, "parameter 1 is not of type 'ImageData'."));

      const w = Math.abs(a | 0);
      const h = Math.abs(b | 0);

      if (!w || !h)
        throw domError(
          fail('createImageData', this._iface, 'The source ' + (!w ? 'width' : 'height') + ' is 0.'),
          'IndexSizeError'
        );

      return new ImageData(w, h, c);
    }

    getImageData(x, y, w, h, settings) {
      if (arguments.length < 4)
        throw new TypeError(fail('getImageData', this._iface, '4 arguments required, but only ' + arguments.length + ' present.'));

      x |= 0;
      y |= 0;
      w |= 0;
      h |= 0;

      if (!w || !h)
        throw domError(
          fail('getImageData', this._iface, 'The source ' + (!w ? 'width' : 'height') + ' is 0.'),
          'IndexSizeError'
        );

      if (w < 0) {
        x += w;
        w = -w;
      }
      if (h < 0) {
        y += h;
        h = -h;
      }

      const buf = lh.canvasRead(this._id, x, y, w, h);
      if (buf === false) throw tainted('getImageData', this._iface);

      const out = new ImageData(w, h, settings);

      if (!buf) return out;

      const src = new Uint8Array(buf);
      const dst = out.data;

      for (let i = 0; i < dst.length; i += 4) {
        // premultiplied BGRA -> RGBA
        const a = src[i + 3];

        if (a === 0) continue;

        if (a === 255) {
          dst[i] = src[i + 2];
          dst[i + 1] = src[i + 1];
          dst[i + 2] = src[i];
          dst[i + 3] = 255;
          continue;
        }

        dst[i] = Math.min(255, Math.round(src[i + 2] * 255 / a));
        dst[i + 1] = Math.min(255, Math.round(src[i + 1] * 255 / a));
        dst[i + 2] = Math.min(255, Math.round(src[i] * 255 / a));
        dst[i + 3] = a;
      }

      return out;
    }

    putImageData(imageData, dx, dy, dirtyX, dirtyY, dirtyW, dirtyH) {
      if (!(imageData instanceof ImageData))
        throw new TypeError(fail('putImageData', this._iface, "parameter 1 is not of type 'ImageData'."));
      if (arguments.length !== 3 && arguments.length !== 7)
        throw new TypeError(fail(
          'putImageData',
          this._iface,
          'Valid arities are: [3, 7], but ' + arguments.length + ' arguments provided.'
        ));

      dx |= 0;
      dy |= 0;

      const w = imageData.width;
      const h = imageData.height;
      const src = imageData.data;

      let x0 = 0;
      let y0 = 0;
      let x1 = w;
      let y1 = h;

      if (arguments.length === 7) {
        let rx = dirtyX | 0;
        let ry = dirtyY | 0;
        let rw = dirtyW | 0;
        let rh = dirtyH | 0;

        if (rw < 0) {
          rx += rw;
          rw = -rw;
        }
        if (rh < 0) {
          ry += rh;
          rh = -rh;
        }

        x0 = Math.max(0, rx);
        y0 = Math.max(0, ry);
        x1 = Math.min(w, rx + rw);
        y1 = Math.min(h, ry + rh);

        if (x1 <= x0 || y1 <= y0) return;
      }

      const cw = x1 - x0;
      const ch = y1 - y0;
      const bytes = new Uint8Array(cw * ch * 4);

      for (let row = 0; row < ch; row++) {
        let s = ((y0 + row) * w + x0) * 4;
        let d = row * cw * 4;

        for (let col = 0; col < cw; col++, s += 4, d += 4) {
          // RGBA -> premultiplied BGRA
          const a = src[s + 3];

          if (a === 255) {
            bytes[d] = src[s + 2];
            bytes[d + 1] = src[s + 1];
            bytes[d + 2] = src[s];
            bytes[d + 3] = 255;
            continue;
          }

          bytes[d] = Math.round(src[s + 2] * a / 255);
          bytes[d + 1] = Math.round(src[s + 1] * a / 255);
          bytes[d + 2] = Math.round(src[s] * a / 255);
          bytes[d + 3] = a;
        }
      }

      lh.canvasWrite(this._id, dx + x0, dy + y0, cw, ch, bytes.buffer);
    }

    createLinearGradient(x0, y0, x1, y1) {
      const n = [+x0, +y0, +x1, +y1];

      if (arguments.length < 4)
        throw new TypeError(fail('createLinearGradient', this._iface, '4 arguments required, but only ' + arguments.length + ' present.'));
      if (!n.every(isFinite))
        throw new TypeError(fail('createLinearGradient', this._iface, 'The provided double value is non-finite.'));

      return new CanvasGradient(KEY, OP.createLinear, n);
    }

    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      const n = [+x0, +y0, +r0, +x1, +y1, +r1];

      if (arguments.length < 6)
        throw new TypeError(fail('createRadialGradient', this._iface, '6 arguments required, but only ' + arguments.length + ' present.'));
      if (!n.every(isFinite))
        throw new TypeError(fail('createRadialGradient', this._iface, 'The provided double value is non-finite.'));
      if (n[2] < 0 || n[5] < 0)
        throw domError(
          fail('createRadialGradient', this._iface, 'The ' + (n[2] < 0 ? 'r0' : 'r1') + ' provided is less than 0.'),
          'IndexSizeError'
        );

      return new CanvasGradient(KEY, OP.createRadial, n);
    }

    // clockwise from the x axis (y points down)
    createConicGradient(startAngle, x, y) {
      const n = [+startAngle, +x, +y];

      if (arguments.length < 3)
        throw new TypeError(fail('createConicGradient', this._iface, '3 arguments required, but only ' + arguments.length + ' present.'));
      if (!n.every(isFinite))
        throw new TypeError(fail('createConicGradient', this._iface, 'The provided double value is non-finite.'));

      return new CanvasGradient(KEY, OP.createConic, n);
    }

    createPattern(image, repetition) {
      if (!isSource(image))
        throw new TypeError(fail(
          'createPattern',
          this._iface,
          "The provided value is not of type '(CSSImageValue or HTMLCanvasElement or HTMLImageElement or HTMLVideoElement or ImageBitmap or OffscreenCanvas or SVGImageElement or VideoFrame)'."
        ));

      const rep = repetition === null || repetition === undefined || repetition === '' ? 'repeat' : String(repetition);

      if (!has(REPETITION, rep))
        throw domError(
          fail(
            'createPattern',
            this._iface,
            "The provided type ('" + rep + "') is not one of 'repeat', 'no-repeat', 'repeat-x', or 'repeat-y'."
          ),
          'SyntaxError'
        );

      const r = REPETITION[rep];

      if (is(image, 'HTMLImageElement') || (global.SVGImageElement && is(image, 'SVGImageElement'))) {
        if (is(image, 'HTMLImageElement') && !(image.complete && image.naturalWidth)) {
          if (image.complete && image.getAttribute('src'))
            throw domError(
              fail('createPattern', this._iface, 'The HTMLImageElement provided is in the \'broken\' state.'),
              'InvalidStateError'
            );
          return null;
        }

        const src = image.currentSrc || image.src || (image.getAttribute && (image.getAttribute('src') || image.getAttribute('href')));
        if (!src) return null;

        const url = resolveImageUrl(src);
        const picture = corsPicture(image, url);

        if (!picture) return new CanvasPattern(KEY, { url }, r);

        const own = detached(image.naturalWidth, image.naturalHeight);
        lh.canvasOp(own, OP.drawCanvas, [picture, 0, 0, image.naturalWidth, image.naturalHeight], '');

        return new CanvasPattern(KEY, { bitmap: own }, r);
      }

      let w;
      let h;
      let from = 0;
      let media = 0;

      if (is(image, 'HTMLVideoElement')) {
        w = image.videoWidth;
        h = image.videoHeight;
        const s = image._media;
        if (!w || !h || !s || !s.id) return null;

        media = s.id;
      } else {
        w = image.width;
        h = image.height;

        if (!w || !h)
          throw domError(
            fail('createPattern', this._iface, 'The image argument is a canvas element with a width or height of 0.'),
            'InvalidStateError'
          );

        from = image._canvasId;
        if (!from && image instanceof ImageBitmap)
          throw domError(
            fail('createPattern', this._iface, 'The image source is detached.'),
            'InvalidStateError'
          );
      }

      if (!media && isForeign(image)) return from ? new CanvasPattern(KEY, { bitmap: copyForeign(image) }, r) : null;

      const copy = detached(w, h);
      if (media) lh.canvasOp(copy, OP.drawMedia, [media, 0, 0, w, h], '');
      else if (from) lh.canvasOp(copy, OP.drawCanvas, [from, 0, 0], '');

      return new CanvasPattern(KEY, { bitmap: copy }, r);
    }
  }

  mixinPath(CanvasRenderingContext2D.prototype);

  function initContext(ctx, canvas, id, options) {
    const o = options && typeof options === 'object' ? options : {};

    ctx._canvas = canvas;
    if (!ctx._id && canvas) track(ctx); // one without a canvas only draws a bitmap
    ctx._id = id;

    lostCanvases.delete(canvas);
    ctx._s = defaultState();
    ctx._stack = [];
    ctx._cur = ctx._start = null;
    ctx._measured = null;

    ctx._attrs = {
      alpha: o.alpha === undefined ? true : !!o.alpha,
      colorSpace: o.colorSpace === 'display-p3' ? 'display-p3' : 'srgb',
      colorType: 'unorm8',
      desynchronized: !!o.desynchronized,
      toneMapping: { mode: 'standard' },
      willReadFrequently: !!o.willReadFrequently,
    };

    if (!ctx._attrs.alpha && id) putAll(id, OP.setOpaque, [1], '');
    if (canvas && canvas.closest && canvas.closest('[dir="rtl" i]')) ctx._sendTextStyle();
  }

  // the 2D contexts alive, for when the process that draws them dies
  let live = [];
  let liveLimit = 64;
  const lostCanvases = new WeakSet(); // not the contexts: a worker's is behind a proxy (committing)

  function track(ctx) {
    if (live.length >= liveLimit) {
      live = live.filter((r) => r.deref());
      liveLimit = Math.max(64, live.length * 2);
    }

    // a worker's canvas that a page shows: its script may hold it no more, but the picture is still on screen
    live.push(ctx._canvas._link ? { deref: () => ctx } : new WeakRef(ctx));
  }

  // As Chrome does: contextlost, then a blank context and contextrestored, unless the page cancelled the first event.
  // A canvas handed to a worker only gets its bitmap back here; its context is the worker's.
  lh.canvasesLost = () => {
    corsImages = new WeakMap();
    corsBitmaps.clear();

    const lost = live.map((r) => r.deref()).filter(Boolean);
    const again = [];

    for (const ctx of lost) {
      const canvas = ctx._canvas;

      if (transferred.has(canvas) || ctx instanceof ImageBitmapRenderingContext) {
        resize(canvas);
        continue;
      }

      if (lostCanvases.has(canvas)) continue;

      lostCanvases.add(canvas);
      again.push(ctx);
    }

    setTimeout(() => {
      for (const ctx of again) {
        const canvas = ctx._canvas;

        if (!lh.dispatch(canvas, lh.trust(new global.Event('contextlost', { cancelable: true })))) continue;
        if (!lostCanvases.has(canvas)) continue; // resized since: it has a new bitmap

        if (canvas._placeholder) rebind(ctx, canvas._id = contexts.get(canvas._placeholder)._id); // it draws into the element's
        else if (canvas instanceof OffscreenCanvas) canvas._resize();
        else resize(canvas);

        lh.dispatch(canvas, lh.trust(new global.Event('contextrestored')));
      }
    }, 0);
  };

  function rebind(ctx, id) {
    initContext(ctx, ctx._canvas, id, ctx._attrs);
  }

  const contexts = new WeakMap();
  const transferred = new WeakSet();

  function bitmapSize(canvas) {
    return [canvas.width, canvas.height];
  }

  class ImageBitmapRenderingContext {
    constructor(key, canvas, id, options) {
      if (key !== KEY) throw new TypeError('Illegal constructor');
      this._canvas = canvas;
      this._id = id;
      this._alpha = !(options && options.alpha === false);
      track(this);
    }

    get canvas() { return this._canvas; }

    transferFromImageBitmap(bitmap) {
      if (bitmap !== null && !(bitmap instanceof ImageBitmap))
        throw new TypeError(fail(
          'transferFromImageBitmap',
          'ImageBitmapRenderingContext',
          "parameter 1 is not of type 'ImageBitmap'."
        ));
      if (bitmap && !bitmap._id)
        throw domError(
          fail('transferFromImageBitmap', 'ImageBitmapRenderingContext', 'The input ImageBitmap has been detached'),
          'InvalidStateError'
        );

      const [w, h] = bitmapSize(this._canvas);
      putAll(this._id, OP.clear, [], '');

      if (bitmap) {
        lh.canvasOp(this._id, OP.drawCanvas, [bitmap._id, 0, 0, bitmap.width, bitmap.height, 0, 0, w, h], '');
        bitmap.close();
      }
    }
  }

  HTMLCanvasElement.prototype.getContext = function (type, options) {
    type = String(type);

    if (transferred.has(this))
      throw new DOMException(
        'Cannot get context from a canvas that has transferred its control to offscreen.',
        'InvalidStateError'
      );

    let ctx = contexts.get(this);
    if (ctx) {
      if (type === '2d') return ctx instanceof CanvasRenderingContext2D ? ctx : null;
      if (type === 'bitmaprenderer') return ctx instanceof ImageBitmapRenderingContext ? ctx : null;
      return null;
    }

    if (type !== '2d' && type !== 'bitmaprenderer') return null;

    const [w, h] = bitmapSize(this);
    const id = lh.canvasCreate(this, w, h);
    if (!id) return null;

    ctx = type === '2d' ? new CanvasRenderingContext2D(KEY, this, id, options) : new ImageBitmapRenderingContext(KEY, this, id, options);

    contexts.set(this, ctx);
    lh.canvasOwned(this);

    return ctx;
  };

  const widthGetter = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
  const heightGetter = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'height');

  // width/height are unsigned long: a fraction is dropped (pdf.js sets 892.5), and what does not fit is the default
  function bitmapSide(v, byDefault) {
    const n = Math.trunc(+v) >>> 0;
    return n <= 2147483647 ? n : byDefault;
  }

  function resize(canvas) {
    const ctx = contexts.get(canvas);
    if (!ctx) return;

    const [w, h] = bitmapSize(canvas);
    const id = lh.canvasCreate(canvas, w, h);

    if (ctx instanceof CanvasRenderingContext2D) rebind(ctx, id);
    else ctx._id = id;
  }

  Object.defineProperty(HTMLCanvasElement.prototype, 'width', {
    configurable: true,
    get: widthGetter.get,
    set(v) {
      attrSet(this, 'width', bitmapSide(v, 300));
      resize(this);
    },
  });

  Object.defineProperty(HTMLCanvasElement.prototype, 'height', {
    configurable: true,
    get: heightGetter.get,
    set(v) {
      attrSet(this, 'height', bitmapSide(v, 150));
      resize(this);
    },
  });

  function isTainted(canvas) {
    const ctx = contexts.get(canvas);
    return !!ctx && lh.canvasTainted(ctx._id);
  }

  function encode(id, type, quality) {
    type = String(type || 'image/png').toLowerCase();
    if (type !== 'image/jpeg') type = 'image/png';

    const q = typeof quality === 'number' && quality >= 0 && quality <= 1 ? quality : 0.92;
    const buf = id ? lh.canvasEncode(id, type, q) : null;

    return buf ? { bytes: new Uint8Array(buf), type } : null;
  }

  function dataUrl(file) {
    if (!file) return 'data:,';

    let s = '';
    for (let i = 0; i < file.bytes.length; i += 0x8000)
      s += String.fromCharCode.apply(null, file.bytes.subarray(i, i + 0x8000));

    return 'data:' + file.type + ';base64,' + lh.btoa(s);
  }

  function canvasId(canvas) {
    if (!canvas.width || !canvas.height) return 0;

    const own = canvas._canvasId;
    if (own) return own;

    const ctx = contexts.get(canvas) || canvas.getContext('2d');
    return ctx ? ctx._id : 0;
  }

  HTMLCanvasElement.prototype.toDataURL = function (type, quality) {
    if (isTainted(this)) throw tainted('toDataURL', 'HTMLCanvasElement');
    return dataUrl(encode(canvasId(this), type, quality));
  };

  HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
    if (typeof callback !== 'function')
      throw lh.bindingError(
        TypeError,
        "Failed to execute 'toBlob' on 'HTMLCanvasElement': ",
        "The callback provided as parameter 1 is not a function."
      );

    if (isTainted(this)) throw tainted('toBlob', 'HTMLCanvasElement');

    const file = encode(canvasId(this), type, quality);

    setTimeout(() => callback(file ? new global.Blob([file.bytes], { type: file.type }) : null), 0);
  };

  function detached(w, h) {
    const id = lh.canvasDetached(w, h);
    if (!id) throw new DOMException('The bitmap could not be allocated.', 'InvalidStateError');

    return id;
  }

  // a new detached canvas with the source's (sx, sy, sw, sh) drawn at width x height; VideoFrame's display size
  lh.canvasResized = (source, sx, sy, sw, sh, width, height) => {
    const id = lh.canvasDetached(width, height);
    if (id) lh.canvasOp(id, OP.drawCanvas, [source, sx, sy, sw, sh, 0, 0, width, height], '');
    return id;
  };

  const BITMAP = lh.privateSymbol('ImageBitmap');

  class ImageBitmap {
    constructor(key, id, w, h) {
      if (key !== BITMAP) throw new TypeError('Illegal constructor');

      this._id = id;
      this._w = w;
      this._h = h;
      lh.canvasOwned(this);
      if (freeBitmaps) freeBitmaps.register(this, id, this);
    }

    get width() { return this._id ? this._w : 0; }
    get height() { return this._id ? this._h : 0; }
    get _canvasId() { return this._id || undefined; }

    close() {
      if (!this._id) return;

      if (freeBitmaps) freeBitmaps.unregister(this);
      lh.canvasFree(this._id);
      this._id = 0;
    }
  }

  class OffscreenCanvasRenderingContext2D {
    constructor(key, canvas, id, options) {
      if (key !== KEY) throw new TypeError('Illegal constructor');
      initContext(this, canvas, id, options);
    }

    get _iface() { return 'OffscreenCanvasRenderingContext2D'; }
  }

  for (const name of Object.getOwnPropertyNames(CanvasRenderingContext2D.prototype)) {
    if (name === 'constructor' || name === 'drawFocusIfNeeded' || name === '_iface') continue;
    Object.defineProperty(
      OffscreenCanvasRenderingContext2D.prototype,
      name,
      Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, name)
    );
  }

  class OffscreenCanvas extends global.EventTarget {
    constructor(width, height) {
      super();
      this._w = Math.max(0, width >>> 0);
      this._h = Math.max(0, height >>> 0);
      this._ctx = null;
      this._id = 0;
      this._owned = true;
      lh.canvasOwned(this);
    }

    get width() { return this._w; }

    set width(v) {
      this._w = v >>> 0;
      this._resize();
    }

    get height() { return this._h; }

    set height(v) {
      this._h = v >>> 0;
      this._resize();
    }

    _resize() {
      // the element shows the new, blank bitmap
      if (this._placeholder && !this._gl && !this._moved) {
        const own = contexts.get(this._placeholder);
        own._id = lh.canvasCreate(this._placeholder, this._w, this._h);
        if (this._ctx) rebind(this._ctx, this._id = own._id);

        return;
      }

      if (!this._ctx || !this._owned) return;

      const old = this._id;
      this._id = detached(this._w, this._h);
      rebind(this._ctx, this._id);

      if (freeBitmaps) {
        freeBitmaps.unregister(this);
        freeBitmaps.register(this, this._id, this);
      }

      lh.canvasFree(old);
    }

    get _canvasId() { return this._id || undefined; }

    getContext(type, options) {
      if (String(type) !== '2d') return null;

      if (!this._ctx && this._placeholder) {
        this._id = contexts.get(this._placeholder)._id;
        this._ctx = new OffscreenCanvasRenderingContext2D(KEY, this, this._id, options);
      }

      if (!this._ctx) {
        this._id = detached(this._w, this._h);
        if (freeBitmaps) freeBitmaps.register(this, this._id, this);
        this._ctx = new OffscreenCanvasRenderingContext2D(KEY, this, this._id, options);
        if (this._link) this._ctx = committing(this._ctx, this);
      }

      return this._ctx;
    }

    // a worker's transferred canvas: its drawing goes to the page's element after the task
    _commitSoon() {
      if (!this._link || this._commitTimer) return;

      this._commitTimer = setTimeout(() => {
        this._commitTimer = 0;
        if (this._id) lh.canvasCommit(this._link, this._id, this._w, this._h);
      }, 0);
    }

    transferToImageBitmap() {
      // a WebGL context's frame (16-webgl.js): reading it ends the frame, a new drawing buffer follows
      if (this._gl) {
        const bmp = new ImageBitmap(BITMAP, detached(this._w, this._h), this._w, this._h);
        lh.canvasOp(bmp._id, OP.drawCanvas, [this._canvasId, 0, 0], '');

        return bmp;
      }

      const ctx = this.getContext('2d');
      const bmp = new ImageBitmap(BITMAP, detached(this._w, this._h), this._w, this._h);

      lh.canvasOp(bmp._id, OP.drawCanvas, [ctx._id, 0, 0], '');
      // a new drawing buffer: the transform and the clip stay, and don't limit it
      putAll(ctx._id, OP.clear, [1], '');

      return bmp;
    }

    convertToBlob(options) {
      const o = options || {};

      if (lh.canvasTainted(this._id)) return Promise.reject(tainted('convertToBlob', 'OffscreenCanvas'));
      if (!this._w || !this._h) return Promise.reject(new DOMException('The size of the canvas is 0.', 'IndexSizeError'));

      this.getContext('2d');

      const file = encode(this._id, o.type, o.quality);

      return file
        ? Promise.resolve(new global.Blob([file.bytes], { type: file.type }))
        : Promise.reject(new DOMException('Encoding failed.', 'EncodingError'));
    }
  }

  OffscreenCanvas.prototype.oncontextlost = null;
  OffscreenCanvas.prototype.oncontextrestored = null;

  HTMLCanvasElement.prototype.transferControlToOffscreen = function () {
    if (contexts.has(this) || transferred.has(this))
      throw new DOMException('Cannot transfer control from a canvas that has a rendering context.', 'InvalidStateError');

    const ctx = this.getContext('2d');
    if (!ctx) throw new DOMException('Cannot transfer control from a canvas that has a rendering context.', 'InvalidStateError');

    transferred.add(this);

    const off = new OffscreenCanvas(this.width, this.height);
    off._owned = false;
    off._placeholder = this;

    return off;
  };

  function committing(ctx, canvas) {
    const wrapped = new Map();
    return new Proxy(ctx, {
      get(target, key) {
        const v = target[key];

        if (typeof v !== 'function' || key === 'constructor') return v;

        let w = wrapped.get(key);
        if (!w) {
          w = function (...args) {
            const r = v.apply(target, args);
            canvas._commitSoon();
            return r;
          };

          wrapped.set(key, w);
        }

        return w;
      },

      set(target, key, value) {
        target[key] = value;
        return true;
      },
    });
  }

  lh.isOffscreenCanvas = (v) => v instanceof OffscreenCanvas;

  // structured clone (02-window.js) of a canvas moving to another thread
  lh.offscreenState = (c) => {
    c._moved = !!c._placeholder;
    return { link: c._placeholder ? lh.canvasLink(c._placeholder, c._w, c._h) : 0, width: c._w, height: c._h };
  };

  lh.offscreenFromState = (s) => {
    const c = new OffscreenCanvas(s.width, s.height);
    c._link = s.link;
    return c;
  };

  // structured clone (02-window.js): the pixels go as they are stored (premultiplied BGRA), the other side gets
  // a bitmap of its own
  lh.isImageBitmap = (v) => v instanceof ImageBitmap;

  lh.imageBitmapState = (b) => {
    if (!b._id) throw new DOMException('An ImageBitmap is detached and could not be cloned.', 'DataCloneError');

    const pixels = lh.canvasRead(b._id, 0, 0, b._w, b._h);
    if (pixels === false) throw new DOMException('Non-origin-clean ImageBitmap cannot be cloned.', 'DataCloneError');

    return { width: b._w, height: b._h, pixels: pixels || null };
  };

  lh.imageBitmapFromState = (s) => {
    const id = detached(s.width, s.height);
    if (s.pixels) lh.canvasWrite(id, 0, 0, s.width, s.height, s.pixels);
    return new ImageBitmap(BITMAP, id, s.width, s.height);
  };

  function sourceSize(s) {
    if (is(s, 'HTMLImageElement')) return [s.naturalWidth, s.naturalHeight];
    if (is(s, 'HTMLVideoElement')) return [s.videoWidth, s.videoHeight];
    if (is(s, 'HTMLCanvasElement') || s instanceof OffscreenCanvas || s instanceof ImageBitmap || s instanceof ImageData)
      return [s.width, s.height];
    if (global.VideoFrame && s instanceof global.VideoFrame) return [s.displayWidth, s.displayHeight];

    if (global.SVGImageElement && is(s, 'SVGImageElement')) {
      const r = s.getBBox ? s.getBBox() : { width: 0, height: 0 };
      return [r.width, r.height];
    }

    if (s && typeof s === 'object' && s[OWNER]) return [s.width, s.height]; // another window's
    return null;
  }

  function loadImage(url) {
    const img = new global.Image();
    img.src = url;
    return img.decode().then(() => img, () => {
      throw new DOMException('The source image could not be decoded.', 'InvalidStateError');
    });
  }

  function makeBitmap(source, rect, o) {
    const size = sourceSize(source);

    if (!size)
      throw lh.bindingError(
        TypeError,
        "Failed to execute 'createImageBitmap' on 'Window': ",
        "The provided value is not of type '(Blob or HTMLCanvasElement or HTMLImageElement or HTMLVideoElement or ImageBitmap or ImageData or OffscreenCanvas or SVGImageElement or VideoFrame)'."
      );

    let [sx, sy, sw, sh] = rect || [0, 0, size[0], size[1]];

    if (sw < 0) {
      sx += sw;
      sw = -sw;
    }
    if (sh < 0) {
      sy += sh;
      sh = -sh;
    }

    if (!sw || !sh) throw new DOMException("The crop rect width or height is 0.", 'InvalidStateError');

    let dw = o.resizeWidth >>> 0;
    let dh = o.resizeHeight >>> 0;

    if (!dw && !dh) {
      dw = sw;
      dh = sh;
    } else if (!dw) dw = Math.ceil(sw * dh / sh);
    else if (!dh) dh = Math.ceil(sh * dw / sw);

    dw = Math.max(1, Math.round(dw));
    dh = Math.max(1, Math.round(dh));

    const id = detached(dw, dh);
    const bmp = new ImageBitmap(BITMAP, id, dw, dh);

    const ctx = new CanvasRenderingContext2D(KEY, null, id);
    if (o.resizeQuality === 'pixelated') ctx.imageSmoothingEnabled = false;
    else if (o.resizeQuality && has(QUALITY, o.resizeQuality)) ctx.imageSmoothingQuality = o.resizeQuality;

    if (o.imageOrientation === 'flipY' || o.imageOrientation === 'flip') ctx.setTransform(1, 0, 0, -1, 0, dh);

    if (source instanceof ImageData) {
      const tmp = detached(source.width, source.height);
      new CanvasRenderingContext2D(KEY, null, tmp).putImageData(source, 0, 0);
      lh.canvasOp(id, OP.drawCanvas, [tmp, sx, sy, sw, sh, 0, 0, dw, dh], '');
      lh.canvasFree(tmp);
    } else {
      ctx.drawImage(source, sx, sy, sw, sh, 0, 0, dw, dh);
    }

    return bmp;
  }

  global.createImageBitmap = function createImageBitmap(source, ...rest) {
    let rect = null;
    let o = {};
    if (rest.length >= 4) {
      rect = rest.slice(0, 4).map(Number);
      o = rest[4] || {};
    } else if (rest.length && rest[0] && typeof rest[0] === 'object') o = rest[0];

    try {
      if (source instanceof global.Blob && typeof global.Image !== 'function') {
        // a worker: no <img>, the container decodes the bytes
        return source.arrayBuffer().then((bytes) => {
          const r = lh.canvasDecode(bytes, source.type);
          if (!r) throw new DOMException('The source image could not be decoded.', 'InvalidStateError');

          const bmp = new ImageBitmap(BITMAP, r[0], r[1], r[2]);

          if (
            !rect && !o.resizeWidth && !o.resizeHeight
            && o.imageOrientation !== 'flipY' && o.imageOrientation !== 'flip'
          ) return bmp;

          try {
            return makeBitmap(bmp, rect, o);
          } finally {
            bmp.close();
          }
        });
      }

      if (source instanceof global.Blob) {
        const url = global.URL.createObjectURL(source);
        return loadImage(url).then((img) => {
          global.URL.revokeObjectURL(url);
          return makeBitmap(img, rect, o);
        }, (e) => {
          global.URL.revokeObjectURL(url);
          throw e;
        });
      }

      if (is(source, 'HTMLImageElement') && !(source.complete && source.naturalWidth)) {
        if (source.complete)
          return Promise.reject(new DOMException(
            'The image element contains no image data.',
            'InvalidStateError'
          ));
        return source.decode().then(() => makeBitmap(source, rect, o));
      }

      if (source instanceof ImageBitmap && !source._id)
        return Promise.reject(new DOMException(
          'The image source is detached.',
          'InvalidStateError'
        ));

      return Promise.resolve(makeBitmap(source, rect, o));
    } catch (e) {
      return Promise.reject(e);
    }
  };

  global.ImageBitmap = ImageBitmap;
  global.OffscreenCanvas = OffscreenCanvas;
  global.OffscreenCanvasRenderingContext2D = OffscreenCanvasRenderingContext2D;
  global.ImageBitmapRenderingContext = ImageBitmapRenderingContext;
  Object.defineProperty(HTMLCanvasElement.prototype, "_canvasId", {
    configurable: true,
    get() {
      // transferred: the worker's frames replace the element's canvas
      if (transferred.has(this)) return lh.canvasHandle(this) || undefined;
      const c = contexts.get(this);
      return c ? c._id : undefined;
    }
  });

  global.CanvasRenderingContext2D = CanvasRenderingContext2D;
  global.CanvasGradient = CanvasGradient;
  global.CanvasPattern = CanvasPattern;
  global.ImageData = ImageData;
  global.TextMetrics = TextMetrics;
  global.Path2D = Path2D;
})(globalThis);
