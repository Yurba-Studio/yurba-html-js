// DOMMatrix, DOMPoint and DOMQuad (Geometry Interfaces Module). SVGMatrix, SVGPoint and WebKitCSSMatrix are the same
// classes under their older names.
'use strict';
(function (global) {
  const lh = global.__yh;

  // A matrix is sixteen numbers, column after column: m11 m12 m13 m14 is the first column, so a point goes
  // x' = m11 x + m21 y + m31 z + m41 w. The 2D six are a b c d e f = m11 m12 m21 m22 m41 m42.
  const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const NAMES = ['m11', 'm12', 'm13', 'm14', 'm21', 'm22', 'm23', 'm24', 'm31', 'm32', 'm33', 'm34', 'm41', 'm42', 'm43', 'm44'];
  const ALIAS = { a: 0, b: 1, c: 4, d: 5, e: 12, f: 13 };
  // the places a 2D matrix leaves as in the identity
  const FLAT = [2, 3, 6, 7, 8, 9, 10, 11, 14, 15];
  const isFlat = v => FLAT.every(i => v[i] === IDENTITY[i]);
  const RAD = Math.PI / 180;
  const ANGLE = { deg: RAD, rad: 1, grad: Math.PI / 200, turn: 2 * Math.PI };

  function mul(A, B) {
    const o = new Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++)
        o[c * 4 + r] = A[r] * B[c * 4] + A[4 + r] * B[c * 4 + 1] + A[8 + r] * B[c * 4 + 2] + A[12 + r] * B[c * 4 + 3];
    }

    return o;
  }

  function translation(x, y, z) {
    const t = IDENTITY.slice();
    t[12] = x;
    t[13] = y;
    t[14] = z;
    return t;
  }

  function scaling(x, y, z) {
    const t = IDENTITY.slice();
    t[0] = x;
    t[5] = y;
    t[10] = z;
    return t;
  }

  function rotation(x, y, z, rad) {
    const t = IDENTITY.slice();
    const l = Math.hypot(x, y, z);
    if (!l) return t;

    x /= l;
    y /= l;
    z /= l;

    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const k = 1 - c;

    t[0] = k * x * x + c;
    t[1] = k * x * y + s * z;
    t[2] = k * x * z - s * y;
    t[4] = k * x * y - s * z;
    t[5] = k * y * y + c;
    t[6] = k * y * z + s * x;
    t[8] = k * x * z + s * y;
    t[9] = k * y * z - s * x;
    t[10] = k * z * z + c;

    return t;
  }

  function skewing(ax, ay) {
    const t = IDENTITY.slice();
    t[4] = Math.tan(ax);
    t[1] = Math.tan(ay);
    return t;
  }

  // null if the matrix has no inverse
  function invert(m) {
    const inv = new Array(16);
    inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15]
      + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
    inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15]
      - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
    inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15]
      + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
    inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14]
      - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
    inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15]
      - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
    inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15]
      + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
    inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15]
      - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
    inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14]
      + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
    inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15]
      + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
    inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15]
      - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
    inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15]
      + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
    inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14]
      - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
    inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11]
      - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
    inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11]
      + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
    inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11]
      - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
    inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10]
      + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];

    const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
    if (!det || !Number.isFinite(det)) return null;

    for (let i = 0; i < 16; i++)
      inv[i] /= det;

    return inv;
  }

  const NUMBER = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?';
  const numberRe = new RegExp('^' + NUMBER + '$', 'i');
  const lengthRe = new RegExp('^(' + NUMBER + ')(px)?$', 'i');
  const angleRe = new RegExp('^(' + NUMBER + ')(deg|rad|grad|turn)?$', 'i');
  const syntax = () => new global.DOMException("Failed to parse the transform list.", 'SyntaxError');

  // a CSS transform list ("translate(10px, 20px) scale(2)"); lengths are px, as nothing here says what else they are
  function fromString(text) {
    let v = IDENTITY.slice();
    let flat = true;
    const s = String(text).trim();
    if (s === '' || s === 'none') return [v, true];

    const re = /\s*([a-zA-Z][a-zA-Z0-9]*)\(([^()]*)\)\s*/y;
    let pos = 0;
    while (pos < s.length) {
      re.lastIndex = pos;
      const m = re.exec(s);
      if (!m) throw syntax();
      pos = re.lastIndex;

      const name = m[1].toLowerCase();
      const body = m[2].trim();
      const args = body === '' ? [] : body.split(/\s*,\s*|\s+/);

      const num = a => {
        if (!numberRe.test(a)) throw syntax();
        return Number(a);
      };

      const len = a => {
        const k = lengthRe.exec(a);
        if (!k || (!k[2] && Number(k[1]) !== 0)) throw syntax();
        return Number(k[1]);
      };

      const ang = a => {
        const k = angleRe.exec(a);
        if (!k || (!k[2] && Number(k[1]) !== 0)) throw syntax();
        return k[2] ? Number(k[1]) * ANGLE[k[2].toLowerCase()] : 0;
      };

      const ratio = a => (a.endsWith('%') ? num(a.slice(0, -1)) / 100 : num(a));

      const count = (min, max) => {
        if (args.length < min || args.length > max) throw syntax();
      };

      let t;
      switch (name) {
        case 'matrix': {
          count(6, 6);
          const n = args.map(num);
          t = IDENTITY.slice();
          t[0] = n[0];
          t[1] = n[1];
          t[4] = n[2];
          t[5] = n[3];
          t[12] = n[4];
          t[13] = n[5];
          break;
        }
        case 'matrix3d':
          count(16, 16);
          t = args.map(num);
          flat = false;
          break;
        case 'translate':
          count(1, 2);
          t = translation(len(args[0]), args.length > 1 ? len(args[1]) : 0, 0);
          break;
        case 'translatex':
          count(1, 1);
          t = translation(len(args[0]), 0, 0);
          break;
        case 'translatey':
          count(1, 1);
          t = translation(0, len(args[0]), 0);
          break;
        case 'translatez':
          count(1, 1);
          t = translation(0, 0, len(args[0]));
          flat = false;
          break;
        case 'translate3d':
          count(3, 3);
          t = translation(len(args[0]), len(args[1]), len(args[2]));
          flat = false;
          break;
        case 'scale': {
          count(1, 2);
          const x = ratio(args[0]);
          t = scaling(x, args.length > 1 ? ratio(args[1]) : x, 1);
          break;
        }
        case 'scalex':
          count(1, 1);
          t = scaling(ratio(args[0]), 1, 1);
          break;
        case 'scaley':
          count(1, 1);
          t = scaling(1, ratio(args[0]), 1);
          break;
        case 'scalez':
          count(1, 1);
          t = scaling(1, 1, ratio(args[0]));
          flat = false;
          break;
        case 'scale3d':
          count(3, 3);
          t = scaling(ratio(args[0]), ratio(args[1]), ratio(args[2]));
          flat = false;
          break;
        case 'rotate':
          count(1, 1);
          t = rotation(0, 0, 1, ang(args[0]));
          break;
        case 'rotatez':
          count(1, 1);
          t = rotation(0, 0, 1, ang(args[0]));
          flat = false;
          break;
        case 'rotatex':
          count(1, 1);
          t = rotation(1, 0, 0, ang(args[0]));
          flat = false;
          break;
        case 'rotatey':
          count(1, 1);
          t = rotation(0, 1, 0, ang(args[0]));
          flat = false;
          break;
        case 'rotate3d':
          count(4, 4);
          t = rotation(num(args[0]), num(args[1]), num(args[2]), ang(args[3]));
          flat = false;
          break;
        case 'skew':
          count(1, 2);
          t = skewing(ang(args[0]), args.length > 1 ? ang(args[1]) : 0);
          break;
        case 'skewx':
          count(1, 1);
          t = skewing(ang(args[0]), 0);
          break;
        case 'skewy':
          count(1, 1);
          t = skewing(0, ang(args[0]));
          break;
        case 'perspective': {
          count(1, 1);
          const d = args[0].toLowerCase() === 'none' ? 0 : len(args[0]);
          t = IDENTITY.slice();
          if (d) t[11] = -1 / d;
          flat = false;
          break;
        }
        default:
          throw syntax();
      }

      v = mul(v, t);
    }

    return [v, flat];
  }

  // the sixteen numbers of a matrix or of a dictionary that describes one ({ a, b, ... } or { m11, m12, ... })
  function numbersOf(o, what) {
    if (o instanceof DOMMatrixReadOnly) return [o._v, o._2d];
    if (o === undefined || o === null) return [IDENTITY.slice(), true];
    if (typeof o !== 'object') {
      throw new TypeError(`Failed to execute '${what}': The provided value is not of type 'DOMMatrixInit'.`);
    }

    o = lh.dict(o, 'a,b,c,d,e,f,m11,m12,m21,m22,m41,m42,is2D,m13,m14,m23,m24,m31,m32,m33,m34,m43,m44');
    const v = IDENTITY.slice();
    for (let i = 0; i < 16; i++) {
      if (o[NAMES[i]] !== undefined) v[i] = Number(o[NAMES[i]]);
    }

    for (const k in ALIAS) {
      if (o[k] === undefined) continue;
      const n = Number(o[k]);
      const m = o[NAMES[ALIAS[k]]];

      if (m !== undefined && Number(m) !== n && !(Number.isNaN(n) && Number.isNaN(Number(m)))) {
        throw new TypeError(`Failed to execute '${what}': Property mismatch on matrix initialization.`);
      }

      v[ALIAS[k]] = n;
    }

    const flat = isFlat(v);
    if (o.is2D !== undefined && Boolean(o.is2D) && !flat) {
      throw new TypeError(
        `Failed to execute '${what}': The is2D member is set to true but the input matrix is a 3d matrix.`
      );
    }

    return [v, o.is2D !== undefined ? Boolean(o.is2D) : flat];
  }

  const arg = (v, def) => (v === undefined ? def : Number(v));

  function make(v, flat) {
    const m = Object.create(DOMMatrix.prototype);
    m._v = v;
    m._2d = flat;
    return m;
  }

  // each returns the new numbers and whether the result is still 2D
  const ops = {
    translate(m, tx, ty, tz) {
      tx = arg(tx, 0);
      ty = arg(ty, 0);
      tz = arg(tz, 0);
      return [mul(m._v, translation(tx, ty, tz)), m._2d && tz === 0];
    },
    scale(m, sx, sy, sz, ox, oy, oz) {
      sx = arg(sx, 1);
      sy = sy === undefined ? sx : Number(sy);
      sz = arg(sz, 1);
      ox = arg(ox, 0);
      oy = arg(oy, 0);
      oz = arg(oz, 0);

      let v = mul(m._v, translation(ox, oy, oz));
      v = mul(v, scaling(sx, sy, sz));
      return [mul(v, translation(-ox, -oy, -oz)), m._2d && sz === 1 && oz === 0];
    },
    rotate(m, rx, ry, rz) {
      rx = arg(rx, 0);
      if (ry === undefined && rz === undefined) {
        rz = rx;
        rx = 0;
        ry = 0;
      } else {
        ry = arg(ry, 0);
        rz = arg(rz, 0);
      }

      let v = m._v;
      if (rz) v = mul(v, rotation(0, 0, 1, rz * RAD));
      if (ry) v = mul(v, rotation(0, 1, 0, ry * RAD));
      if (rx) v = mul(v, rotation(1, 0, 0, rx * RAD));

      return [v === m._v ? v.slice() : v, m._2d && !rx && !ry];
    },
    rotateFromVector(m, x, y) {
      x = arg(x, 0);
      y = arg(y, 0);
      return [mul(m._v, rotation(0, 0, 1, x === 0 && y === 0 ? 0 : Math.atan2(y, x))), m._2d];
    },
    rotateAxisAngle(m, x, y, z, angle) {
      x = arg(x, 0);
      y = arg(y, 0);
      z = arg(z, 0);
      return [mul(m._v, rotation(x, y, z, arg(angle, 0) * RAD)), m._2d && x === 0 && y === 0];
    },
    skewX(m, a) { return [mul(m._v, skewing(arg(a, 0) * RAD, 0)), m._2d]; },
    skewY(m, a) { return [mul(m._v, skewing(0, arg(a, 0) * RAD)), m._2d]; },
    multiply(m, other) {
      const [v, flat] = numbersOf(other, 'multiply');
      return [mul(m._v, v), m._2d && flat];
    },
    invert(m) {
      const v = invert(m._v);
      return v ? [v, m._2d] : [new Array(16).fill(NaN), false];
    },
  };

  class DOMMatrixReadOnly {
    constructor(init) {
      let v;
      let flat = true;
      if (init === undefined) v = IDENTITY.slice();
      else if (init !== null && typeof init === 'object' && typeof init[Symbol.iterator] === 'function') {
        const n = Array.from(init, Number);

        if (n.length === 6) {
          v = IDENTITY.slice();
          v[0] = n[0];
          v[1] = n[1];
          v[4] = n[2];
          v[5] = n[3];
          v[12] = n[4];
          v[13] = n[5];
        } else if (n.length === 16) {
          v = n;
          flat = false;
        } else {
          throw new TypeError(
            `Failed to construct '${new.target.name}': The sequence must contain 6 elements for a 2D matrix or 16 elements for a 3D matrix.`
          );
        }
      } else [v, flat] = fromString(init);

      this._v = v;
      this._2d = flat;
    }

    static fromMatrix(other) {
      const [v, flat] = numbersOf(other, 'fromMatrix');
      const m = new this();
      m._v = v.slice();
      m._2d = flat;
      return m;
    }

    static fromFloat32Array(a) {
      if (!(a instanceof Float32Array)) {
        throw new TypeError("Failed to execute 'fromFloat32Array': parameter 1 is not of type 'Float32Array'.");
      }

      return new this(a);
    }

    static fromFloat64Array(a) {
      if (!(a instanceof Float64Array)) {
        throw new TypeError("Failed to execute 'fromFloat64Array': parameter 1 is not of type 'Float64Array'.");
      }

      return new this(a);
    }

    get is2D() { return this._2d; }
    get isIdentity() { return this._v.every((n, i) => n === IDENTITY[i]); }

    translate(tx, ty, tz) {
      return make(...ops.translate(this, tx, ty, tz));
    }

    scale(sx, sy, sz, ox, oy, oz) {
      return make(...ops.scale(this, sx, sy, sz, ox, oy, oz));
    }

    scaleNonUniform(sx, sy) {
      return make(...ops.scale(this, arg(sx, 1), arg(sy, 1), 1, 0, 0, 0));
    }

    scale3d(s, ox, oy, oz) {
      s = arg(s, 1);
      return make(...ops.scale(this, s, s, s, ox, oy, oz));
    }

    rotate(rx, ry, rz) {
      return make(...ops.rotate(this, rx, ry, rz));
    }

    rotateFromVector(x, y) {
      return make(...ops.rotateFromVector(this, x, y));
    }

    rotateAxisAngle(x, y, z, angle) {
      return make(...ops.rotateAxisAngle(this, x, y, z, angle));
    }

    skewX(a) {
      return make(...ops.skewX(this, a));
    }

    skewY(a) {
      return make(...ops.skewY(this, a));
    }

    multiply(other) {
      return make(...ops.multiply(this, other));
    }

    flipX() {
      return make(mul(this._v, scaling(-1, 1, 1)), this._2d);
    }

    flipY() {
      return make(mul(this._v, scaling(1, -1, 1)), this._2d);
    }

    inverse() {
      return make(...ops.invert(this));
    }

    transformPoint(point) {
      const p = point === undefined || point === null ? {} : point;
      const v = this._v;
      const x = arg(p.x, 0);
      const y = arg(p.y, 0);
      const z = arg(p.z, 0);
      const w = arg(p.w, 1);

      return new DOMPoint(
        v[0] * x + v[4] * y + v[8] * z + v[12] * w,
        v[1] * x + v[5] * y + v[9] * z + v[13] * w,
        v[2] * x + v[6] * y + v[10] * z + v[14] * w,
        v[3] * x + v[7] * y + v[11] * z + v[15] * w
      );
    }

    toFloat32Array() {
      return new Float32Array(this._v);
    }

    toFloat64Array() {
      return new Float64Array(this._v);
    }

    toJSON() {
      const o = {};

      for (const k in ALIAS)
        o[k] = this._v[ALIAS[k]];

      for (let i = 0; i < 16; i++)
        o[NAMES[i]] = this._v[i];

      o.is2D = this.is2D;
      o.isIdentity = this.isIdentity;
      return o;
    }

    toString() {
      const v = this._v;
      if (!v.every(Number.isFinite)) throw new global.DOMException('The matrix has non-finite values.', 'InvalidStateError');

      return this._2d ? 'matrix(' + [v[0], v[1], v[4], v[5], v[12], v[13]].join(', ') + ')' : 'matrix3d(' + v.join(', ') + ')';
    }
  }

  class DOMMatrix extends DOMMatrixReadOnly {
    _set(r) {
      this._v = r[0];
      this._2d = r[1];
      return this;
    }

    multiplySelf(other) {
      return this._set(ops.multiply(this, other));
    }

    preMultiplySelf(other) {
      const [v, flat] = numbersOf(other, 'preMultiplySelf');
      return this._set([mul(v, this._v), this._2d && flat]);
    }

    translateSelf(tx, ty, tz) {
      return this._set(ops.translate(this, tx, ty, tz));
    }

    scaleSelf(sx, sy, sz, ox, oy, oz) {
      return this._set(ops.scale(this, sx, sy, sz, ox, oy, oz));
    }

    scale3dSelf(s, ox, oy, oz) {
      s = arg(s, 1);
      return this._set(ops.scale(this, s, s, s, ox, oy, oz));
    }

    rotateSelf(rx, ry, rz) {
      return this._set(ops.rotate(this, rx, ry, rz));
    }

    rotateFromVectorSelf(x, y) {
      return this._set(ops.rotateFromVector(this, x, y));
    }

    rotateAxisAngleSelf(x, y, z, angle) {
      return this._set(ops.rotateAxisAngle(this, x, y, z, angle));
    }

    skewXSelf(a) {
      return this._set(ops.skewX(this, a));
    }

    skewYSelf(a) {
      return this._set(ops.skewY(this, a));
    }

    invertSelf() {
      return this._set(ops.invert(this));
    }

    setMatrixValue(text) {
      return this._set(fromString(text));
    }
  }

  for (let i = 0; i < 16; i++) {
    const get = function () { return this._v[i]; };
    Object.defineProperty(DOMMatrixReadOnly.prototype, NAMES[i], { get, configurable: true, enumerable: true });

    // a number written where a 2D matrix has none makes it a 3D one
    Object.defineProperty(DOMMatrix.prototype, NAMES[i], {
      get,
      set(n) {
        n = Number(n);
        this._v[i] = n;
        if (FLAT.includes(i) && n !== IDENTITY[i]) this._2d = false;
      },
      configurable: true, enumerable: true
    });
  }

  for (const k in ALIAS) {
    const i = ALIAS[k];
    const get = function () { return this._v[i]; };

    Object.defineProperty(DOMMatrixReadOnly.prototype, k, { get, configurable: true, enumerable: true });
    Object.defineProperty(DOMMatrix.prototype, k, { get, set(n) { this._v[i] = Number(n); }, configurable: true, enumerable: true });
  }

  class DOMPointReadOnly {
    constructor(x, y, z, w) {
      this._p = [arg(x, 0), arg(y, 0), arg(z, 0), arg(w, 1)];
    }

    static fromPoint(other) {
      const p = other === undefined || other === null ? {} : lh.dict(other, 'w,x,y,z');
      return new this(p.x, p.y, p.z, p.w);
    }

    matrixTransform(matrix) {
      const [v, flat] = numbersOf(matrix, 'matrixTransform');
      return make(v, flat).transformPoint(this);
    }

    toJSON() {
      return { x: this.x, y: this.y, z: this.z, w: this.w };
    }
  }

  class DOMPoint extends DOMPointReadOnly { }

  ['x', 'y', 'z', 'w'].forEach((k, i) => {
    const get = function () { return this._p[i]; };
    Object.defineProperty(DOMPointReadOnly.prototype, k, { get, configurable: true, enumerable: true });
    Object.defineProperty(DOMPoint.prototype, k, { get, set(n) { this._p[i] = Number(n); }, configurable: true, enumerable: true });
  });

  class DOMQuad {
    constructor(p1, p2, p3, p4) {
      this.p1 = DOMPoint.fromPoint(p1);
      this.p2 = DOMPoint.fromPoint(p2);
      this.p3 = DOMPoint.fromPoint(p3);
      this.p4 = DOMPoint.fromPoint(p4);
    }

    static fromRect(other) {
      const r = other === undefined || other === null ? {} : lh.dict(other, 'height,width,x,y');
      const x = arg(r.x, 0);
      const y = arg(r.y, 0);
      const w = arg(r.width, 0);
      const h = arg(r.height, 0);
      return new this({ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h });
    }

    // each point is converted as it is read
    static fromQuad(other) {
      const q = {};
      if (other !== undefined && other !== null) {
        for (const k of ['p1', 'p2', 'p3', 'p4'])
          q[k] = lh.dict(other[k], 'w,x,y,z');
      }

      return new this(q.p1, q.p2, q.p3, q.p4);
    }

    getBounds() {
      const xs = [this.p1.x, this.p2.x, this.p3.x, this.p4.x];
      const ys = [this.p1.y, this.p2.y, this.p3.y, this.p4.y];

      const left = Math.min(...xs);
      const top = Math.min(...ys);

      return new global.DOMRect(left, top, Math.max(...xs) - left, Math.max(...ys) - top);
    }

    toJSON() {
      return { p1: this.p1, p2: this.p2, p3: this.p3, p4: this.p4 };
    }
  }

  Object.assign(global, { DOMMatrixReadOnly, DOMMatrix, DOMPointReadOnly, DOMPoint, DOMQuad });
  global.WebKitCSSMatrix = DOMMatrix;
  global.SVGMatrix = DOMMatrix;
  global.SVGPoint = DOMPoint;

  // SVGRect is its own interface in Chrome: x, y, width, height and nothing else (no toJSON, not a DOMRect)
  {
    const rectToken = global.__yh.privateSymbol('svgRect');

    class SVGRect {
      constructor(t, x, y, w, h) {
        if (t !== rectToken) throw new TypeError('Illegal constructor');
        this[rectToken] = [+x || 0, +y || 0, +w || 0, +h || 0];
      }
    }

    for (const [i, k] of ['x', 'y', 'width', 'height'].entries()) {
      const d = Object.getOwnPropertyDescriptor({
        get [k]() {
          const s = this[rectToken];
          if (!s) throw new TypeError('Illegal invocation');
          return s[i];
        },
        set [k](v) {
          const s = this[rectToken];
          if (!s) throw new TypeError('Illegal invocation');
          s[i] = +v;
        }
      }, k);

      Object.defineProperty(SVGRect.prototype, k, { get: d.get, set: d.set, enumerable: true, configurable: true });
    }

    Object.defineProperty(SVGRect.prototype, 'constructor', { value: SVGRect, writable: true, enumerable: false, configurable: true });
    Object.defineProperty(SVGRect.prototype, Symbol.toStringTag, { value: 'SVGRect', configurable: true });

    global.__yh.svgRect = (x, y, w, h) => new SVGRect(rectToken, x, y, w, h);
    global.SVGRect = SVGRect;
  }
})(globalThis);
