// The specified value of a declaration as Chrome writes it back: style.<prop>, style.cssText, getPropertyValue() and
// the style attribute that a script's write leaves. Chrome parses a value and serializes what it parsed, so numbers,
// units, colors, calc() and the order of some shorthands come back in one form however they were written:
//   width: 0 -> 0px          opacity: .50 -> 0.5            color: #FFF -> rgb(255, 255, 255)
//   calc(1px + 2px) -> calc(3px)    box-shadow: 0 0 2px red -> red 0px 0px 2px    url(a.png) -> url("a.png")
// The engine is given the same text (it is what the attribute holds), so every form here means what was written. Only a
// large number that the rounding would move goes to the engine whole (lh.cssExactText).
// lh.cssValueText(name, value) takes a value that already passed validation, one longhand or a shorthand that is
// kept whole (background, font, transition, animation, transform, ...).
'use strict';
(function (global) {
  const lh = global.__yh;

  // A value is a list of nodes: { t: 'num', n, raw, unit } (a number, a percentage or a dimension; unit is lower case),
  // { t: 'ident', v }, { t: 'hash', v }, { t: 'str', v } (unescaped), { t: 'url', v }, { t: 'fn', name, args }
  // (name '' is a bare parenthesis), { t: 'ws' }, { t: ',' }, { t: '/' } and { t: 'delim', v }.
  const WS = { t: 'ws' };
  const numberAt = /[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?/iy;
  const nameChar = /[\w\-\u0080-￿]/;
  const nameStart = /[a-zA-Z_\u0080-￿]/;

  function tokenize(s) {
    let i = 0;

    const escapeAt = () => {
      // s[i] is a backslash
      const hex = /^[0-9a-fA-F]{1,6}/.exec(s.slice(i + 1, i + 7));
      if (hex) {
        i += 1 + hex[0].length;
        if (/\s/.test(s[i] || '')) i++;
        const c = parseInt(hex[0], 16);
        return c === 0 || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff) ? '�' : String.fromCodePoint(c);
      }

      i += 2;
      return s[i - 1] || '';
    };

    const name = () => {
      const start = i;
      while (i < s.length && (nameChar.test(s[i]) || (s[i] === '\\' && s[i + 1] !== '\n')))
        i += s[i] === '\\' ? 2 : 1;

      return s.slice(start, i);
    };

    const identStarts = (k) => {
      const c = s[k];

      if (c === undefined) return false;
      if (nameStart.test(c) || (c === '\\' && s[k + 1] !== '\n' && s[k + 1] !== undefined)) return true;

      return c === '-' && (s[k + 1] === '-' || (s[k + 1] !== undefined && (nameStart.test(s[k + 1]) || s[k + 1] === '\\')));
    };

    const string = (q) => {
      i++;
      let v = '';

      while (i < s.length && s[i] !== q) {
        if (s[i] === '\\') {
          if (s[i + 1] === '\n') {
            i += 2;
            continue;
          }

          v += escapeAt();
          continue;
        }

        v += s[i++];
      }

      i++;
      return v;
    };

    const list = (inner) => {
      const out = [];

      while (i < s.length) {
        const c = s[i];

        if (c === ')') {
          if (inner) {
            i++;
            return out;
          }
          return null;
        }

        if (/\s/.test(c)) {
          i++;
          if (out.length && out[out.length - 1] !== WS) out.push(WS);
          continue;
        }

        if (c === '/' && s[i + 1] === '*') {
          const end = s.indexOf('*/', i + 2);
          i = end < 0 ? s.length : end + 2;
          continue;
        }

        if (c === '"' || c === "'") {
          out.push({ t: 'str', v: string(c) });
          continue;
        }

        numberAt.lastIndex = i;
        const m = /[\d.+-]/.test(c) ? numberAt.exec(s) : null;

        if (m) {
          i += m[0].length;
          let unit = '';
          if (s[i] === '%') {
            unit = '%';
            i++;
          } else if (identStarts(i)) unit = name().toLowerCase();

          out.push({ t: 'num', n: Number(m[0]), raw: m[0], unit });
          continue;
        }

        if (identStarts(i)) {
          const v = name();
          if (s[i] !== '(') {
            out.push({ t: 'ident', v });
            continue;
          }

          i++;

          if (v.toLowerCase() === 'url') {
            while (/\s/.test(s[i] || ''))
              i++;

            if (s[i] !== '"' && s[i] !== "'") {
              const end = s.indexOf(')', i);
              if (end < 0) return null;
              out.push({ t: 'url', v: s.slice(i, end).trim() });
              i = end + 1;
              continue;
            }

            const v2 = string(s[i]);
            while (/\s/.test(s[i] || ''))
              i++;
            if (s[i] !== ')') return null;
            i++;

            out.push({ t: 'url', v: v2 });
            continue;
          }

          const args = list(true);
          if (args === null) return null;
          out.push({ t: 'fn', name: v, args: trim(args) });
          continue;
        }

        i++;
        if (c === '#' && i < s.length && nameChar.test(s[i])) {
          out.push({ t: 'hash', v: name() });
          continue;
        }

        if (c === '(') {
          const args = list(true);
          if (args === null) return null;
          out.push({ t: 'fn', name: '', args: trim(args) });
          continue;
        }

        out.push(c === ',' ? { t: ',' } : c === '/' ? { t: '/' } : { t: 'delim', v: c });
      }

      // an unclosed function closes at the end of the value
      return out;
    };

    const nodes = list(false);
    return nodes && trim(nodes);
  }

  function trim(nodes) {
    let a = 0;
    let b = nodes.length;

    while (a < b && nodes[a] === WS)
      a++;
    while (b > a && nodes[b - 1] === WS)
      b--;

    return a === 0 && b === nodes.length ? nodes : nodes.slice(a, b);
  }

  // nodes split at commas, without the white space (or with it, trimmed, when spaced)
  function groups(nodes, spaced) {
    const out = [[]];

    for (const n of nodes) {
      if (n.t === ',') out.push([]);
      else if (spaced || n !== WS) out[out.length - 1].push(n);
    }

    return spaced ? out.map(trim) : out;
  }

  // Chrome keeps 6 significant digits, as printf's %g (1.23457e+06px). A length is first cut after its 7th decimal:
  // 0.0012345678px is 0.0012345px.
  const lengthUnits = new Set(('px em rem ex rex ch rch cap rcap ic ric lh rlh vw vh vi vb vmin vmax svw svh svi svb svmin svmax ' +
    'lvw lvh lvi lvb lvmin lvmax dvw dvh dvi dvb dvmin dvmax cqw cqh cqi cqb cqmin cqmax cm mm q in pt pc').split(' '));

  // The rounding moves a large number by more than the engine's 1/64 px (a row of a long list, 1234567px, by 3 px), so
  // the engine gets the text with such numbers whole. cut: numText rounded one; whole: it writes them whole.
  let cut = false;
  let whole = false;

  function numText(n, unit) {
    // the common case at once (a map writes hundreds of transforms per frame): an integer, or a number of at most 6
    // significant digits, nothing cut at the 7th decimal, is already as %g writes it
    const a = Math.abs(n);

    if (a < 1e6 && (Number.isInteger(n) || a >= 0.1)) {
      if (n === 0) return '0';
      const s = String(n);
      if (Number.isInteger(n) || s.replace(/^-?0*|\./g, '').length <= 6) return s;
    }

    if (whole && a >= 1e4) return String(n);

    if (lengthUnits.has(unit) && Math.abs(n) < 1e21) n = Number(n.toFixed(9).replace(/(\.\d{7})\d+$/, '$1'));

    if (n === 0) return '0';
    if (!Number.isFinite(n)) return String(n);

    // a tie at the 7th digit goes to the even one, as printf does: 100000.5 is 100000
    const [full, fe] = Math.abs(n).toExponential(30).split('e');
    const digits = full.replace('.', '');

    if (digits[6] === '5' && /^0*$/.test(digits.slice(7)) && Number(digits[5]) % 2 === 0) {
      n = Math.sign(n) * Number(digits[0] + '.' + digits.slice(1, 6) + 'e' + fe);
    }

    const [m, e] = n.toExponential(5).split('e');

    if (a >= 1e4 && Math.abs(Math.abs(Number(m + 'e' + e)) - a) > 1 / 128) cut = true;

    const x = Number(e);

    if (x < -4 || x >= 6) return m.replace(/\.?0+$/, '') + 'e' + (x < 0 ? '-' : '+') + String(Math.abs(x)).padStart(2, '0');

    const t = n.toFixed(5 - x);
    return t.includes('.') ? t.replace(/\.?0+$/, '') : t;
  }

  // #hex, rgb(), hsl() and hwb() become rgb(r, g, b) or rgba(r, g, b, a); the alpha as few digits as give the same byte.
  function alphaText(a) {
    const byte = Math.round(a * 255);

    let t = Math.round(byte / 255 * 100) / 100;
    if (Math.round(t * 255) !== byte) t = Math.round(byte / 255 * 1000) / 1000;

    return numText(t, '');
  }

  function rgbaText(r, g, b, a) {
    const c = (x) => Math.round(Math.min(255, Math.max(0, x)));

    a = Math.min(1, Math.max(0, a));

    return a === 1 ? `rgb(${c(r)}, ${c(g)}, ${c(b)})` : `rgba(${c(r)}, ${c(g)}, ${c(b)}, ${alphaText(a)})`;
  }

  function hashColor(v) {
    if (!/^([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) return null;

    const d = v.length <= 4 ? [...v].map((c) => parseInt(c + c, 16)) : v.match(/../g).map((h) => parseInt(h, 16));

    return rgbaText(d[0], d[1], d[2], d.length === 4 ? d[3] / 255 : 1);
  }

  const angleDeg = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360, '': 1 };

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 60;

    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs((h % 2) - 1));
    const m = l - c / 2;

    const [r, g, b] = h < 1 ? [c, x, 0]
      : h < 2 ? [x, c, 0]
        : h < 3 ? [0, c, x]
          : h < 4 ? [0, x, c]
            : h < 5 ? [x, 0, c]
              : [c, 0, x];

    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
  }

  function colorFunction(fn) {
    const name = fn.name.toLowerCase();
    if (!/^(rgba?|hsla?|hwb)$/.test(name)) return null;

    // the components: "a, b, c[, d]" or "a b c[ / d]"
    const parts = fn.args.filter((n) => n !== WS);

    let comps;
    let alpha = null;

    if (parts.some((n) => n.t === ',')) {
      comps = parts.filter((_, k) => k % 2 === 0);
      if (parts.some((n, k) => (k % 2 === 1) !== (n.t === ','))) return null;
      if (comps.length === 4) alpha = comps.pop();
    } else {
      const slash = parts.findIndex((n) => n.t === '/');
      comps = slash < 0 ? parts : parts.slice(0, slash);
      if (slash >= 0) {
        if (parts.length !== slash + 2) return null;
        alpha = parts[slash + 1];
      }
    }

    if (comps.length !== 3 || comps.some((n) => n.t !== 'num' && !(n.t === 'ident' && /^none$/i.test(n.v)))) return null;
    if (alpha && alpha.t !== 'num' && !(alpha.t === 'ident' && /^none$/i.test(alpha.v))) return null;

    const val = (n) => (n.t === 'ident' ? 0 : n.n);
    let a = 1;
    if (alpha) {
      if (alpha.unit && alpha.unit !== '%') return null;
      a = alpha.unit === '%' ? val(alpha) / 100 : val(alpha);
    }

    if (name.startsWith('rgb')) {
      if (comps.some((n) => n.t === 'num' && n.unit && n.unit !== '%')) return null;
      const [r, g, b] = comps.map((n) => (n.unit === '%' ? val(n) * 2.55 : val(n)));

      return rgbaText(r, g, b, a);
    }

    const hue = comps[0];
    if (hue.t === 'num' && angleDeg[hue.unit] === undefined) return null;
    const h = hue.t === 'num' ? hue.n * angleDeg[hue.unit] : 0;

    const pct = (n) => (n.t === 'ident' ? 0 : n.unit === '%' ? n.n / 100 : n.unit === '' ? n.n / 100 : NaN);
    const p = pct(comps[1]);
    const q = pct(comps[2]);

    if (Number.isNaN(p) || Number.isNaN(q)) return null;

    // Chrome keeps an hsl() or hwb() with a none component as it is, in the modern form
    if (comps.some((n) => n.t === 'ident') || (alpha && alpha.t === 'ident')) {
      const none = (n, text) => (n.t === 'ident' ? 'none' : text);
      const body = [
        none(hue, numText(h, '')),
        none(comps[1], numText(p * 100, '') + '%'),
        none(comps[2], numText(q * 100, '') + '%')
      ].join(' ');

      const tail = alpha && alpha.t === 'ident' ? ' / none' : a !== 1 ? ' / ' + numText(Math.min(1, Math.max(0, a)), '') : '';

      return (name.startsWith('hsl') ? 'hsl(' : 'hwb(') + body + tail + ')';
    }

    if (name.startsWith('hsl')) {
      const [r, g, b] = hslToRgb(h, Math.min(1, Math.max(0, p)), Math.min(1, Math.max(0, q)));
      return rgbaText(r, g, b, a);
    }

    // hwb: white and black mixed into the pure hue
    let w = Math.max(0, p);
    let k = Math.max(0, q);

    if (w + k >= 1) {
      const gray = w / (w + k) * 255;
      return rgbaText(gray, gray, gray, a);
    }

    return rgbaText(...hslToRgb(h, 1, 0.5).map((x) => x * (1 - w - k) + w * 255), a);
  }

  // calc()
  // A sum is a Map from a unit ('' for a number) to its factor. Absolute lengths, angles and times are in px, deg and s.
  const toCanonical = {
    in: ['px', 96], cm: ['px', 96 / 2.54], mm: ['px', 96 / 25.4], q: ['px', 96 / 101.6], pt: ['px', 4 / 3],
    pc: ['px', 16], grad: ['deg', 0.9], rad: ['deg', 180 / Math.PI], turn: ['deg', 360], ms: ['s', 0.001]
  };

  function sumOf(nodes) {
    // nodes: one argument of a math function; terms between + and - (which have spaces around them)
    const items = nodes.filter((n) => n !== WS);
    let sum = new Map();
    let sign = 1;
    let product = [];

    const flush = () => {
      const p = productOf(product);
      if (!p) return false;

      // 1px - 1px stays a term (0px), and "- 0px" stays a subtraction (-0)
      for (const [u, k] of p)
        sum.set(u, sum.has(u) ? sum.get(u) + sign * k : sign * k);

      product = [];
      return true;
    };

    for (const n of items) {
      if (n.t === 'delim' && (n.v === '+' || n.v === '-')) {
        if (!product.length || !flush()) return null;

        sign = n.v === '-' ? -1 : 1;
        continue;
      }

      product.push(n);
    }

    return product.length && flush() ? sum : null;
  }

  function productOf(items) {
    let acc = null;
    let op = '*';

    for (const n of items) {
      if ((n.t === 'delim' && n.v === '*') || n.t === '/') {
        if (!acc || op !== null) return null;
        op = n.t === '/' ? '/' : '*';
        continue;
      }

      if (acc && op === null) return null;

      const v = valueOf(n);
      if (!v) return null;

      if (!acc) acc = v;
      else {
        const number = (s) => (s.size === 1 && s.has('') ? s.get('') : null);

        if (op === '/') {
          const d = number(v);
          if (d === null || d === 0) return null;
          acc = scale(acc, 1 / d);
        } else if (number(v) !== null) acc = scale(acc, number(v));
        else if (number(acc) !== null) acc = scale(v, number(acc));
        else return null;
      }

      op = null;
    }

    return op === null ? acc : null;
  }

  const scale = (s, k) => new Map([...s].map(([u, v]) => [u, v * k]));

  function valueOf(n) {
    if (n.t === 'num') {
      const c = toCanonical[n.unit];
      return new Map([[c ? c[0] : n.unit, c ? n.n * c[1] : n.n]]);
    }

    if (n.t === 'ident') {
      const v = n.v.toLowerCase();
      return v === 'e' ? new Map([['', Math.E]]) : v === 'pi' ? new Map([['', Math.PI]]) : null;
    }

    if (n.t !== 'fn') return null;

    const name = n.name.toLowerCase();

    if (name === '' || name === 'calc') return sumOf(n.args);

    if (name === 'min' || name === 'max' || name === 'clamp') {
      const r = mathResult(n);
      return r && r.single ? r.sum : null;
    }

    return null;
  }

  // min(), max() and clamp() of one unit are worked out: max(1px, 2px) is calc(2px)
  function mathResult(fn) {
    const name = fn.name.toLowerCase();
    const args = groups(fn.args).map((g) => (g.length ? sumOf(g) : null));

    if (args.some((a) => !a) || (name === 'clamp' && args.length !== 3)) return null;

    const units = args.map((a) => (a.size === 1 ? [...a.keys()][0] : null));

    // only absolute units compare when parsed: max(1em, 2em) stays
    if (units.every((u) => u !== null && u === units[0]) && /^(|px|deg|s|hz|dppx)$/.test(units[0])) {
      const vals = args.map((a) => a.get(units[0]));
      const v = name === 'min' ? Math.min(...vals)
        : name === 'max' ? Math.max(...vals)
          : Math.max(vals[0], Math.min(vals[1], vals[2]));

      return { single: true, sum: new Map([[units[0], v]]) };
    }

    return { single: false, text: name + '(' + args.map(sumText).join(', ') + ')' };
  }

  function unitOrder(a, b) {
    const rank = (u) => (u === '' ? 0 : u === '%' ? 1 : 2);
    return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
  }

  function sumText(sum) {
    const units = [...sum.keys()].sort(unitOrder);
    let out = '';

    for (const u of units) {
      const k = sum.get(u);
      const negative = k < 0 || Object.is(k, -0);

      if (!out) out = (Object.is(k, -0) ? '-0' : numText(k, u)) + u;
      else out += (negative ? ' - ' : ' + ') + numText(Math.abs(k), u) + u;
    }

    return out;
  }

  // calc(), min(), max() or clamp() as Chrome gives it back, or null when it is not worked out here (var(), size, ...)
  function mathText(fn) {
    const name = fn.name.toLowerCase();
    if (name === 'calc') {
      const s = sumOf(fn.args);
      return s ? 'calc(' + sumText(s) + ')' : null;
    }

    const r = mathResult(fn);

    if (!r) return null;

    return r.single ? 'calc(' + sumText(r.sum) + ')' : r.text;
  }

  function quote(v) {
    return '"' + v.replace(
      /[\\"]|[\x00-\x1f\x7f]/g,
      (c) => (c === '\\' || c === '"' ? '\\' + c : '\\' + c.charCodeAt(0).toString(16) + ' ')
    ) + '"';
  }

  // ctx: { zero: 'px' or 'deg' for a unitless 0, int: integers kept whole, keepCase: identifiers are names of the page }
  const transformNames = new Map(['translateX', 'translateY', 'translateZ', 'translate3d', 'scaleX', 'scaleY', 'scaleZ', 'scale3d',
    'rotateX', 'rotateY', 'rotateZ', 'rotate3d', 'skewX', 'skewY', 'matrix3d'].map((n) => [n.toLowerCase(), n]));

  const lengthFunctions = /^(translate|translatex|translatey|translatez|translate3d|perspective|inset|circle|ellipse|polygon|rect|xywh|blur|minmax|fit-content|drop-shadow)$/;
  const angleFunctions = /^(rotate[xyz]?|skew[xy]?|hue-rotate)$/;
  const nameFunctions = /^(var|env|attr|counter|counters|local|format|anchor|anchor-size|tech|image-set|-webkit-image-set)$/;
  const gradients = /^(repeating-)?(linear|radial)-gradient$/;

  function nodeText(n, ctx) {
    switch (n.t) {
      case 'num':
        if (n.unit === '' && n.n === 0 && ctx.zero) return '0' + ctx.zero;

        if (n.unit === '' && ctx.int && /^[+-]?\d+$/.test(n.raw)) return String(Number(n.raw) || 0);
        return numText(n.n, n.unit) + n.unit;
      case 'ident': return ctx.keepCase || n.v.startsWith('--') ? n.v : n.v.toLowerCase();
      case 'hash': return hashColor(n.v) || '#' + n.v;
      case 'str': return quote(n.v);
      case 'url': return 'url(' + quote(n.v) + ')';
      case 'delim': return n.v;
      case 'fn': return fnText(n, ctx);
    }

    return '';
  }

  function listText(nodes, ctx) {
    let out = '';
    let space = false;

    for (const n of nodes) {
      if (n === WS) {
        space = true;
        continue;
      }

      if (n.t === ',') {
        out += ', ';
        space = false;
        continue;
      }

      if (n.t === '/') {
        out += out ? ' / ' : '/ ';
        space = false;
        continue;
      }

      const s = nodeText(n, ctx);
      if (space && out && !out.endsWith(' ')) out += ' ';
      out += s;
      space = false;
    }

    return out.trim();
  }

  function fnText(fn, ctx) {
    const low = fn.name.toLowerCase();
    if (/^(rgba?|hsla?|hwb)$/.test(low)) {
      const c = colorFunction(fn);
      if (c) return c;
    }

    if (/^(calc|min|max|clamp)$/.test(low)) {
      const m = mathText(fn);
      if (m) return m;
    }

    // the lightness of lab() and lch() is a number: lab(50% 0 0) -> lab(50 0 0)
    if ((low === 'lab' || low === 'lch') && fn.args[0] && fn.args[0].t === 'num' && fn.args[0].unit === '%') {
      return low + '(' + listText([{ t: 'num', n: fn.args[0].n, raw: '', unit: '' }, ...fn.args.slice(1)], ctx) + ')';
    }

    const name = transformNames.get(low) || low;
    const inner = { zero: null, int: ctx.int, keepCase: ctx.keepCase || nameFunctions.test(low) };

    if (lengthFunctions.test(low)) inner.zero = 'px';
    else if (angleFunctions.test(low)) inner.zero = 'deg';

    if (low === 'drop-shadow') return name + '(' + shadowText(fn.args, inner) + ')';

    if (low === 'rotate3d') {
      const g = groups(fn.args, true);

      return g.length === 4
        ? name + '(' + g.map((x, k) => listText(x, k === 3 ? { ...inner, zero: 'deg' } : inner)).join(', ') + ')'
        : name + '(' + listText(fn.args, inner) + ')';
    }

    if (low === 'inset') return name + '(' + insetText(fn.args, inner) + ')';

    if (low === 'rect') {
      const g = groups(fn.args);
      const parts = g.length === 4 ? g.map((x) => listText(x, inner))
        : g.length === 1 && g[0].length === 4 ? g[0].map((x) => nodeText(x, inner))
          : null;

      if (parts) return name + '(' + parts.join(', ') + ')';
    }

    if (gradients.test(low)) {
      // a 0 is a length at a color stop and in the place of a radial gradient, an angle as the direction of a linear one
      const g = groups(fn.args, true);
      const radial = /radial/.test(low);

      return name + '(' + g
        .map((x, k) => listText(x, { ...inner, zero: radial || k > 0 || x.some(isColor) ? 'px' : null }))
        .join(', ') + ')';
    }

    return name + '(' + listText(fn.args, inner) + ')';
  }

  function isColor(n) {
    if (n.t === 'hash') return true;
    if (n.t === 'fn') return /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark|contrast-color)$/i.test(n.name);

    return n.t === 'ident' && namedColor(n.v);
  }

  const colorWords = new Map();

  function namedColor(v) {
    const low = v.toLowerCase();
    if (/^(inset|none|auto|to|at|circle|ellipse|closest-side|closest-corner|farthest-side|farthest-corner|left|right|top|bottom|center|in)$/.test(low)) return false;

    let ok = colorWords.get(low);
    if (ok === undefined) colorWords.set(low, ok = /^[a-z-]+$/.test(low) && lh.supports('(color: ' + low + ')'));

    return ok;
  }

  // values that Chrome puts in an order of its own

  // shadows: the color first, then the lengths, then inset
  function shadowText(nodes, ctx) {
    return groups(nodes).map((g) => {
      if (g.length === 1 && g[0].t === 'ident' && /^none$/i.test(g[0].v)) return 'none';

      const colors = [];
      const lengths = [];
      let inset = false;

      for (const n of g) {
        if (n.t === 'ident' && /^inset$/i.test(n.v)) inset = true;
        else if (n.t === 'num' || (n.t === 'fn' && /^(calc|min|max|clamp)$/i.test(n.name))) lengths.push(nodeText(n, { ...ctx, zero: 'px' }));
        else colors.push(nodeText(n, ctx));
      }

      return [...colors, ...lengths, ...(inset ? ['inset'] : [])].join(' ');
    }).join(', ');
  }

  // [t, r, b, l] as the fewest values that give the same
  function boxText(v) {
    const [t, r = t, b = t, l = r] = v;

    if (l !== r) return [t, r, b, l].join(' ');
    if (b !== t) return t + ' ' + r + ' ' + b;
    return r !== t ? t + ' ' + r : t;
  }

  // inset(0 0 0 0 round 4px) -> inset(0px round 4px); a round of zeros is left out
  function insetText(nodes, ctx) {
    const items = nodes.filter((n) => n !== WS);
    const at = items.findIndex((n) => n.t === 'ident' && /^round$/i.test(n.v));
    const offsets = (at < 0 ? items : items.slice(0, at)).map((n) => nodeText(n, ctx));

    if (offsets.length < 1 || offsets.length > 4 || items.some((n) => n.t === ',')) return listText(nodes, ctx);

    let out = boxText(offsets);

    if (at >= 0) {
      const radii = items.slice(at + 1).map((n) => nodeText(n, ctx));
      if (!radii.every((r) => r === '0px' || r === '/')) out += ' round ' + radii.join(' ');
    }

    return out;
  }

  const vKeys = new Set(['top', 'bottom']);
  const hKeys = new Set(['left', 'right']);
  const posKeys = new Set(['top', 'bottom', 'left', 'right', 'center']);

  // background-position: center -> center center, top -> center top, top left -> left top
  function positionText(strs) {
    if (strs.length === 1) return vKeys.has(strs[0]) ? 'center ' + strs[0] : strs[0] + ' center';
    if (
      strs.length === 2 &&
      posKeys.has(strs[0]) &&
      posKeys.has(strs[1]) &&
      (vKeys.has(strs[0]) || hKeys.has(strs[1]))
    ) return strs[1] + ' ' + strs[0];

    return strs.join(' ');
  }

  const sizeKeys = new Set(['cover', 'contain', 'auto']);

  function bgSizeText(strs) {
    if (strs.length === 1 && !sizeKeys.has(strs[0])) return strs[0] + ' auto';

    if (strs.length === 2 && strs[0] === 'auto' && strs[1] === 'auto') return 'auto';

    return strs.join(' ');
  }

  const borderStyles = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset', 'auto']);
  const widthKeys = new Set(['thin', 'medium', 'thick']);

  // outline: the color, the style, then the width
  function outlineText(g, ctx) {
    const color = [];
    const style = [];
    const width = [];

    for (const n of g) {
      const s = nodeText(n, ctx);

      if (n.t === 'ident' && borderStyles.has(s)) style.push(s);
      else if (n.t === 'num' || (n.t === 'ident' && widthKeys.has(s)) || n.t === 'fn' && /^(calc|min|max|clamp)$/i.test(n.name)) width.push(s);
      else color.push(s);
    }

    return [...color, ...style, ...width].join(' ');
  }

  const genericFamilies = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|math|emoji|fangsong|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|-webkit-body|-webkit-pictograph|inherit|initial|unset|revert|revert-layer|default)$/i;

  // "Arial" -> Arial, Times New Roman -> "Times New Roman"
  function familyText(nodes) {
    return groups(nodes).map((g) => {
      if (g.length === 1 && g[0].t === 'str') {
        const v = g[0].v;
        return /^-?[a-zA-Z_\u0080-￿][\w\-\u0080-￿]*$/.test(v) && !v.startsWith('--') && !genericFamilies.test(v) ? v : quote(v);
      }

      if (g.every((n) => n.t === 'ident')) return g.length === 1 ? g[0].v : quote(g.map((n) => n.v).join(' '));

      return listText(g, { zero: null, keepCase: true });
    }).join(', ');
  }

  const fontSizes = /^(xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|larger|smaller|math)$/i;

  // font: 12PX/1.50 Arial -> 12px / 1.5 Arial; a line height of normal is left out
  function fontText(nodes) {
    const items = nodes.filter((n) => n !== WS);

    // an angle belongs to "oblique", before the size
    const at = items.findIndex((n) => n.t === ',' ? false
      : (n.t === 'num' && n.unit && !/^(deg|grad|rad|turn)$/i.test(n.unit)) ||
        (n.t === 'ident' && fontSizes.test(n.v)) ||
        (n.t === 'fn' && /^(calc|min|max|clamp)$/i.test(n.name)));

    if (at < 0 || items.slice(0, at).some((n) => n.t === ',' || n.t === '/')) return null;

    const ctx = { zero: null };

    let out = items.slice(0, at + 1).map((n) => nodeText(n, ctx)).join(' ');
    let rest = at + 1;

    if (items[rest] && items[rest].t === '/') {
      if (!items[rest + 1]) return null;

      const lh = nodeText(items[rest + 1], ctx);
      if (lh !== 'normal') out += ' / ' + lh;
      rest += 2;
    }

    if (rest >= items.length) return null;

    return out + ' ' + familyText(nodes.slice(nodes.indexOf(items[rest])));
  }

  const easings = /^(ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)$/;
  const zeroTime = (s) => /^0m?s$/.test(s);

  // transition: the parts that are not the initial ones (all 0s ease 0s is "all")
  function transitionText(nodes) {
    const out = [];

    for (const g of groups(nodes)) {
      const ctx = { zero: null };
      let property = null;
      let duration = null;
      let delay = null;
      let timing = null;
      let behavior = null;

      for (const n of g) {
        const s = nodeText(n, ctx);

        if (n.t === 'num' && (n.unit === 's' || n.unit === 'ms')) {
          if (duration === null) duration = s;
          else if (delay === null) delay = s;
          else return null;
        } else if ((n.t === 'ident' && easings.test(s)) || (n.t === 'fn' && /^(cubic-bezier|steps|linear)$/i.test(n.name))) {
          if (timing !== null) return null;
          timing = s;
        } else if (n.t === 'ident' && (s === 'allow-discrete' || s === 'normal')) {
          if (behavior !== null) return null;
          behavior = s;
        } else if (n.t === 'ident' && property === null) property = n.v.startsWith('--') ? n.v : s;
        else return null;
      }

      const parts = [];
      if (property !== null && property !== 'all') parts.push(property);

      // a delay without its duration would be read back as the duration
      if (duration !== null && (!zeroTime(duration) || (delay !== null && !zeroTime(delay)))) parts.push(duration);

      if (timing !== null && timing !== 'ease') parts.push(timing);
      if (delay !== null && !zeroTime(delay)) parts.push(delay);
      if (behavior !== null && behavior !== 'normal') parts.push(behavior);

      out.push(parts.length ? parts.join(' ') : 'all');
    }

    return out.join(', ');
  }

  const repeats = /^(repeat-x|repeat-y|repeat|space|round|no-repeat)$/;
  const attachments = /^(scroll|fixed|local)$/;
  const boxes = /^(border-box|padding-box|content-box|text)$/;
  const images = /^(url|image|image-set|-webkit-image-set|cross-fade|element|paint|(repeating-)?(linear|radial|conic)-gradient|-webkit-(repeating-)?(linear|radial)-gradient)$/i;

  // background: image, position / size, repeat, attachment, boxes, color; the ones that were left out stay out
  function backgroundText(nodes) {
    const layers = groups(nodes);
    const out = [];

    for (let k = 0; k < layers.length; k++) {
      let image = null;
      let color = null;
      let size = null;
      let sizing = false;
      const position = [];
      const repeat = [];
      const attach = [];
      const box = [];

      for (const n of layers[k]) {
        if (n.t === '/') {
          if (sizing || !position.length) return null;
          sizing = true;
          size = [];
          continue;
        }

        const length = n.t === 'num' ? nodeText(n, { zero: 'px' }) : null;
        const s = length || nodeText(n, { zero: 'px' });

        if (
          sizing &&
          size.length < 2 &&
          (
            length ||
            (n.t === 'ident' && (sizeKeys.has(s) || false)) ||
            (n.t === 'fn' && /^(calc|min|max|clamp)$/i.test(n.name))
          )
        ) {
          size.push(s);
          continue;
        }

        sizing = false;

        if (n.t === 'url' || (n.t === 'fn' && images.test(n.name)) || (n.t === 'ident' && s === 'none')) {
          if (image !== null) return null;
          image = s;
        } else if (
          length ||
          (n.t === 'ident' && posKeys.has(s)) ||
          (n.t === 'fn' && /^(calc|min|max|clamp)$/i.test(n.name))
        ) position.push(s);
        else if (n.t === 'ident' && repeats.test(s)) repeat.push(s);
        else if (n.t === 'ident' && attachments.test(s)) attach.push(s);
        else if (n.t === 'ident' && boxes.test(s)) box.push(s);
        else if (isColor(n) || (n.t === 'ident' && /^(currentcolor|transparent)$/.test(s))) {
          if (color !== null || k < layers.length - 1) return null;
          color = s;
        } else return null;
      }

      const parts = [];
      if (image !== null && image !== 'none') parts.push(image);
      if (position.length) parts.push(positionText(position) + (size && size.length ? ' / ' + size.join(' ') : ''));
      parts.push(...repeat, ...attach, ...box);
      if (color !== null) parts.push(color);

      out.push(parts.length ? parts.join(' ') : 'none');
    }

    return out.join(', ');
  }

  const directions = /^(normal|reverse|alternate|alternate-reverse)$/;
  const fills = /^(none|forwards|backwards|both)$/;
  const plays = /^(running|paused)$/;

  // animation: every part, in the order duration, timing, delay, count, direction, fill, play state, name
  function animationText(nodes) {
    const out = [];

    for (const g of groups(nodes)) {
      const got = {};
      const put = (k, v) => (got[k] === undefined ? (got[k] = v, true) : false);

      for (const n of g) {
        const s = nodeText(n, { zero: null });

        if (n.t === 'num' && (n.unit === 's' || n.unit === 'ms')) {
          if (!put('duration', s) && !put('delay', s)) return null;
          continue;
        }

        if ((n.t === 'ident' && easings.test(s)) || (n.t === 'fn' && /^(cubic-bezier|steps|linear)$/i.test(n.name))) {
          if (!put('timing', s)) return null;
          continue;
        }

        if (((n.t === 'num' && n.unit === '') || (n.t === 'ident' && s === 'infinite')) && put('count', s)) continue;
        if (n.t === 'ident' && directions.test(s) && put('direction', s)) continue;
        if (n.t === 'ident' && fills.test(s) && put('fill', s)) continue;
        if (n.t === 'ident' && plays.test(s) && put('play', s)) continue;
        if ((n.t === 'ident' || n.t === 'str') && put('name', n.t === 'str' ? s : n.v)) continue;

        return null;
      }

      out.push([
        got.duration || 'auto',
        got.timing || 'ease',
        got.delay || '0s',
        got.count || '1',
        got.direction || 'normal',
        got.fill || 'none',
        got.play || 'running',
        got.name || 'none'
      ].join(' '));
    }

    return out.join(', ');
  }

  // a unitless 0 is 0px
  const lengthProps = new RegExp('^(width|height|(min|max)-(width|height|block-size|inline-size)|block-size|inline-size|top|right|bottom|left|' +
    'inset(-.+)?|(margin|padding|scroll-margin|scroll-padding)(-.+)?|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-width)?|' +
    'border-.*radius|border-spacing|font-size|gap|row-gap|column-gap|grid(-row|-column)?-gap|flex-basis|outline(-width|-offset)?|' +
    'letter-spacing|word-spacing|text-indent|vertical-align|perspective|translate|background(-position(-[xy])?|-size)?|' +
    '(-webkit-)?mask-(position|size)|transform-origin|perspective-origin|object-position|box-shadow|text-shadow|column-width|' +
    'column-rule(-width)?|text-decoration-thickness|text-underline-offset|offset-distance|shape-margin|r|rx|ry|cx|cy|x|y|' +
    '-webkit-text-stroke(-width)?|-webkit-border-(horizontal|vertical)-spacing)$');

  // integers are kept whole: z-index: 2147483647
  const intProps = /^(z-index|order|column-count|orphans|widows|-webkit-line-clamp|grid-(row|column)(-start|-end)?|grid-area|counter-(reset|increment|set)|-webkit-box-ordinal-group|math-depth)$/;

  // identifiers that are names of the page, not keywords
  const nameProps = /^(font|font-family|font-feature-settings|font-variation-settings|font-palette|font-language-override|animation|animation-name|will-change|grid-.*|counter-.*|content|quotes|view-transition-.*|container|container-name|anchor-name|anchor-scope|position-anchor|position-try.*|.*-timeline.*|timeline-scope|page|src|-webkit-locale|font-variant-alternates|string-set)$/;

  const radiusLonghand = /^border-(top|bottom|start|end)-(left|right|start|end)-radius$/;
  const positionProps = /^(background-position|(-webkit-)?mask-position|object-position|perspective-origin|transform-origin)$/;

  function propertyText(name, nodes) {
    const ctx = { zero: lengthProps.test(name) ? 'px' : null, int: intProps.test(name), keepCase: nameProps.test(name) };

    switch (name) {
      case 'box-shadow':
      case 'text-shadow': return shadowText(nodes, ctx);
      case 'font-family': return familyText(nodes);
      case 'font': return fontText(nodes);
      case 'transition': return transitionText(nodes);
      case 'animation': return animationText(nodes);
      case 'background': return backgroundText(nodes);
      case 'outline': return groups(nodes).length === 1 ? outlineText(groups(nodes)[0], ctx) : null;
    }

    const g = groups(nodes);
    const strs = () => g.map((x) => x.map((n) => nodeText(n, ctx)));

    if (positionProps.test(name)) return strs().map(positionText).join(', ');
    if (name === 'background-size' || name === '-webkit-mask-size' || name === 'mask-size') return strs().map(bgSizeText).join(', ');

    if (g.length === 1) {
      const s = g[0].map((n) => nodeText(n, ctx));

      // opacity: 50% -> 0.5
      if (/opacity$/.test(name) && g[0].length === 1 && g[0][0].t === 'num' && g[0][0].unit === '%') return numText(g[0][0].n / 100, '');

      if (radiusLonghand.test(name) && s.length === 2 && s[0] === s[1]) return s[0];

      if (name === 'aspect-ratio') {
        // 1.5 -> 1.5 / 1
        const only = g[0].every((n) => n.t === 'num') ? s
          : s[0] === 'auto' && g[0].slice(1).every((n) => n.t === 'num') ? s.slice(1)
            : null;

        if (only && only.length === 1) return (s[0] === 'auto' ? 'auto ' : '') + only[0] + ' / 1';
      }

      if (name === 'scale' && g[0].every((n) => n.t === 'num')) {
        if (s.length === 3 && s[2] === '1') s.pop();
        if (s.length === 2 && s[0] === s[1]) s.pop();

        return s.join(' ');
      }

      if (name === 'translate' && s.length >= 2) {
        if (s.length === 3 && s[2] === '0px') s.pop();
        if (s.length === 2 && s[1] === '0px') s.pop();

        return s.join(' ');
      }

      if (name === 'rotate') {
        if (s.length === 2 && s[0] === 'z') return s[1];
        if (s.length === 4) {
          const axis = s.slice(0, 3).join(' ');

          if (axis === '0 0 1') return s[3];
          if (axis === '1 0 0') return 'x ' + s[3];
          if (axis === '0 1 0') return 'y ' + s[3];
        }
      }
    }

    return listText(nodes, ctx);
  }

  // for 22-computed.js
  lh.cssNodes = { WS, tokenize, groups, nodeText, listText, numText, sumOf, sumText, quote, boxText, isColor };

  const cache = new Map();
  const exactTexts = new Map();

  // the same value with its large numbers whole, when cssValueText() rounded one
  lh.cssExactText = (name, value) => (exactTexts.size === 0 ? undefined : exactTexts.get(name + ':' + value));

  lh.cssValueText = function cssValueText(name, value) {
    if (
      name.startsWith('--') ||
      /\b(var|env|inherit|calc-size)\(/i.test(value) ||
      /^(initial|inherit|unset|revert|revert-layer)$/i.test(value)
    ) return value;

    const key = name + ':' + value;
    let out = cache.get(key);

    if (out !== undefined) return out;

    if (cache.size > 4000) {
      cache.clear();
      exactTexts.clear();
    }

    out = value;
    cut = false;

    try {
      const nodes = tokenize(value);
      if (nodes && nodes.length) out = propertyText(name, nodes) || value;

      if (cut) {
        whole = true;
        exactTexts.set(key, propertyText(name, tokenize(value)) || value);
      }
    } catch (e) {
      // a value this can't read is kept as written
    } finally {
      whole = false;
    }

    cache.set(key, out);
    return out;
  };
})(globalThis);
