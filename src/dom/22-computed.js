// Computed values in the form Chrome gives them back. The engine hands over a longhand it keeps as tokens with the
// lengths in px, the colors as rgb() and the addresses absolute; lh.computedText(name, text) puts the parts of a
// gradient, an easing, a track list or a path in their canonical order and leaves out the initial ones.
// lh.computedShorthand(style, name) puts a shorthand together from its computed longhands.
'use strict';
(function (global) {
  const lh = global.__yh;
  const { WS, tokenize, groups, nodeText, listText, numText, sumOf, sumText, quote, boxText, isColor } = lh.cssNodes;

  const TO_DEG = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };
  const PX = { zero: 'px' };
  const PLAIN = { zero: null };
  const NAMES = { zero: null, keepCase: true };

  const word = (n) => (n && n.t === 'ident' ? n.v.toLowerCase() : '');
  const fnName = (n) => (n && n.t === 'fn' ? n.name.toLowerCase() : '');
  const isAngle = (n) => n.t === 'num' && TO_DEG[n.unit] !== undefined;
  const isMath = (n) => /^(calc|min|max|clamp)$/.test(fnName(n));
  const bare = (nodes) => nodes.filter((n) => n !== WS);

  // a number or math as one node of its canonical unit (deg, s, px), or null
  function folded(n) {
    if (n.t === 'num' && TO_DEG[n.unit] !== undefined) return { t: 'num', n: n.n * TO_DEG[n.unit], raw: '', unit: 'deg' };
    if (n.t === 'num' && n.unit === 'ms') return { t: 'num', n: n.n / 1000, raw: '', unit: 's' };
    if (!isMath(n)) return n;

    const sum = sumOf([n]);

    if (sum && sum.has('ms')) {
      sum.set('s', (sum.get('s') || 0) + sum.get('ms') / 1000);
      sum.delete('ms');
    }

    return sum && sum.size === 1 ? { t: 'num', n: [...sum.values()][0], raw: '', unit: [...sum.keys()][0] } : n;
  }

  const degText = (n) => {
    const f = folded(n);
    return f.t === 'num' ? numText(f.n, 'deg') + 'deg' : nodeText(f, PLAIN);
  };

  const lengthText = (n) => nodeText(folded(n), PX);

  // <position>
  const SIDES = { left: ['x', 0], right: ['x', 100], top: ['y', 0], bottom: ['y', 100], center: ['', 50] };

  // n from the far edge: right 10px is calc(100% - 10px)
  function fromFarEdge(n) {
    const sum = sumOf([n]);
    if (!sum) return 'calc(100% - ' + nodeText(n, PX) + ')';

    const out = new Map([['%', 100 - (sum.get('%') || 0)]]);

    for (const [u, k] of sum)
      if (u !== '%' && k !== 0) out.set(u || 'px', -k);

    return out.size === 1 ? numText(out.get('%'), '%') + '%' : 'calc(' + sumText(out) + ')';
  }

  // the nodes of a position as "x y"
  function positionText(nodes) {
    const v = { x: '50%', y: '50%' };

    if (nodes.length <= 2) {
      const sides = nodes.map((n) => SIDES[word(n)]);
      const swapped = (sides[0] && sides[0][0] === 'y') || (sides[1] && sides[1][0] === 'x');

      nodes.forEach((n, k) => { v[(k === 1) !== !!swapped ? 'y' : 'x'] = sides[k] ? sides[k][1] + '%' : lengthText(n); });

      return v.x + ' ' + v.y;
    }

    const parts = [];

    for (const n of nodes) {
      if (SIDES[word(n)]) parts.push({ side: SIDES[word(n)], offset: null });
      else if (parts.length) parts[parts.length - 1].offset = n;
    }

    const swapped = parts[0].side[0] === 'y' || (parts[1] && parts[1].side[0] === 'x');

    parts.slice(0, 2).forEach((p, k) => {
      v[(k === 1) !== !!swapped ? 'y' : 'x'] = !p.offset ? p.side[1] + '%'
        : p.side[1] === 100 ? fromFarEdge(p.offset)
          : lengthText(p.offset);
    });

    return v.x + ' ' + v.y;
  }

  const isLegacy = (n) => (n.t === 'fn' ? /^rgba?$/i.test(n.name) : n.t === 'hash' || n.t === 'ident');
  const positionOf = (n, conic) => (conic
    ? (n.t === 'num' && n.unit === '' && n.n === 0 ? '0deg'
      : n.unit === '%' ? nodeText(n, PLAIN)
        : degText(n))
    : lengthText(n));

  // the color stops; one with two positions is two stops
  function stopsText(list, conic) {
    return list.map((g) => {
      const color = g.find(isColor);
      const at = g.filter((n) => n !== color).map((n) => positionOf(n, conic));

      if (!color) return at.join(' ');

      const c = nodeText(color, PLAIN);
      return at.length === 2 ? c + ' ' + at[0] + ', ' + c + ' ' + at[1] : [c, ...at].join(' ');
    });
  }

  function interpolationText(nodes, stops) {
    if (!nodes.length) return '';

    const space = word(nodes[1]);
    const hue = word(nodes[2]);

    const legacy = stops.every((g) => g.every((n) => !isColor(n) || isLegacy(n)));

    if (!hue && space === (legacy ? 'srgb' : 'oklab')) return '';

    return 'in ' + space + (hue && hue !== 'shorter' ? ' ' + hue + ' hue' : '');
  }

  function gradientText(fn) {
    const name = fnName(fn);
    const list = groups(fn.args);
    const conic = name.endsWith('conic-gradient');

    let config = list[0].some(isColor) ? [] : list.shift();

    const at = config.findIndex((n) => word(n) === 'in');
    let space = [];

    if (at >= 0) {
      let end = at + 2;
      if (/^(shorter|longer|increasing|decreasing)$/.test(word(config[end]))) end += 2;
      space = config.slice(at, end);
      config = config.slice(0, at).concat(config.slice(end));
    }

    const head = [];

    if (name.endsWith('linear-gradient')) {
      if (word(config[0]) === 'to') {
        const sides = config.slice(1).map(word)
          .sort((a, b) => (/left|right/.test(a) ? 0 : 1) - (/left|right/.test(b) ? 0 : 1))
          .join(' ');

        if (sides !== 'bottom') head.push('to ' + sides);
      } else if (config.length) {
        const angle = positionOf(config[0], true);
        if (angle !== '180deg') head.push(angle);
      }
    } else {
      const p = config.findIndex((n) => word(n) === 'at');
      const before = p < 0 ? config : config.slice(0, p);

      if (conic) {
        if (word(before[0]) === 'from' && before[1]) {
          const a = positionOf(before[1], true);
          if (a !== '0deg') head.push('from ' + a);
        }
      } else {
        const sizes = before.filter((n) => n.t !== 'ident').map(lengthText);
        const words = before.map(word);
        if (words.includes('circle') && !sizes.length) head.push('circle');

        const extent = words.find((w) => /-(side|corner)$/.test(w));
        if (extent && extent !== 'farthest-corner') head.push(extent);
        head.push(...sizes);
      }

      if (p >= 0) {
        const v = positionText(config.slice(p + 1));
        if (v !== '50% 50%') head.push('at ' + v);
      }
    }

    const s = interpolationText(space, list);
    if (s) head.push(s);

    return name + '(' + [...(head.length ? [head.join(' ')] : []), ...stopsText(list, conic)].join(', ') + ')';
  }

  // -webkit-linear-gradient() and -webkit-radial-gradient(): where it starts is always there
  function prefixedGradientText(fn) {
    const name = fnName(fn);
    const list = groups(fn.args);
    const head = [];

    while (list.length && !list[0].some(isColor))
      head.push(list.shift());

    let out;
    if (name.endsWith('linear-gradient')) {
      out = [head.length ? head[0].map((n) => (n.t === 'ident' ? word(n) : positionOf(n, true))).join(' ') : 'top'];
    } else {
      const shape = (g) => g.some((n) => /^(circle|ellipse|contain|cover|(closest|farthest)-(side|corner))$/.test(word(n)));
      const first = head.length && !shape(head[0]) ? head.shift() : null;

      out = [
        first ? positionText(first) : 'center',
        ...head.map((g) => g.map((n) => (n.t === 'ident' ? word(n) : lengthText(n))).join(' '))
      ];
    }

    return name + '(' + out.concat(stopsText(list, false)).join(', ') + ')';
  }

  // -webkit-gradient(linear | radial, point, [radius,] point, [radius,] from() | to() | color-stop() ...)
  function oldGradientText(fn) {
    const list = groups(fn.args);
    const point = (n) => (SIDES[word(n)] ? SIDES[word(n)][1] + '%' : nodeText(n, PLAIN));

    const out = list.map((g, k) => {
      if (k === 0) return word(g[0]);
      if (fnName(g[0]) !== 'color-stop') return fnName(g[0]) ? nodeText(g[0], PLAIN) : g.map(point).join(' ');

      const [where, color] = groups(g[0].args);

      const n = where[0].unit === '%' ? where[0].n / 100 : where[0].n;
      const c = listText(color, PLAIN);

      return n === 0 ? 'from(' + c + ')' : n === 1 ? 'to(' + c + ')' : 'color-stop(' + numText(n, '') + ', ' + c + ')';
    });

    return '-webkit-gradient(' + out.join(', ') + ')';
  }

  const DPPX = { x: 1, dppx: 1, dpi: 1 / 96, dpcm: 2.54 / 96 };

  function imageSetText(fn) {
    return 'image-set(' + groups(fn.args).map((g) => {
      const size = g.find((n) => n.t === 'num' && DPPX[n.unit]);
      const type = g.find((n) => fnName(n) === 'type');

      return [
        imageText(g[0]),
        numText(size ? size.n * DPPX[size.unit] : 1, '') + 'dppx',
        ...(type ? [nodeText(type, NAMES)] : [])
      ].join(' ');
    }).join(', ') + ')';
  }

  // an address as Chrome writes it: escaped, with a lower-case host and the path of a bare origin
  function urlText(v) {
    if (v && v[0] !== '#') try {
      v = new lh.URLClass(v).href;
    } catch (e) {
      // as written
    }

    return 'url(' + quote(v) + ')';
  }

  function imageText(n) {
    if (n.t === 'url') return urlText(n.v);

    const name = fnName(n);

    if (/^(repeating-)?(linear|radial|conic)-gradient$/.test(name)) return gradientText(n);
    if (/^-webkit-(repeating-)?(linear|radial)-gradient$/.test(name)) return prefixedGradientText(n);
    if (name === '-webkit-gradient') return oldGradientText(n);
    if (name === 'image-set' || name === '-webkit-image-set') return imageSetText(n);

    return nodeText(n, PLAIN);
  }

  function easingText(n) {
    const name = fnName(n);

    if (word(n) === 'step-start') return 'steps(1, start)';
    if (word(n) === 'step-end') return 'steps(1)';

    if (name === 'steps') {
      const [count, where] = groups(n.args);
      const at = where ? word(where[0]) : 'end';

      return 'steps(' + listText(count, PLAIN) + (at === 'end' || at === 'jump-end' ? '' : ', ' + at) + ')';
    }

    if (name !== 'linear') return nodeText(n, PLAIN);

    const points = [];

    for (const g of groups(n.args)) {
      const value = g.find((x) => x.t === 'num' && x.unit !== '%');
      const at = g.filter((x) => x.unit === '%').map((x) => x.n);

      if (!value) return nodeText(n, PLAIN);

      if (!at.length) points.push({ v: value.n, at: null });
      else for (const p of at)
        points.push({ v: value.n, at: p });
    }

    // a point without a place: the ends are 0% and 100%, the others are spread between their neighbours
    if (points[0].at === null) points[0].at = 0;

    let last = -Infinity;
    for (const p of points)
      if (p.at !== null) last = p.at = Math.max(last, p.at);

    const end = points[points.length - 1];
    if (end.at === null) end.at = Math.max(100, last);

    for (let i = 1; i < points.length; i++) {
      if (points[i].at !== null) continue;

      let j = i;
      while (points[j].at === null)
        j++;

      const from = points[i - 1].at;
      const step = (points[j].at - from) / (j - i + 1);

      for (let k = i; k < j; k++)
        points[k].at = from + step * (k - i + 1);
    }

    return 'linear(' + points.map((p) => numText(p.v, '') + ' ' + numText(p.at, '%') + '%').join(', ') + ')';
  }

  // a name written as a string: an identifier unless it would be read as a keyword
  function escapedName(v) {
    if (v === '' || /^(none|initial|inherit|unset|revert|revert-layer|default)$/i.test(v)) return quote(v);

    return v
      .replace(/^(-?)(\d)/, (m, dash, d) => dash + '\\' + d.charCodeAt(0).toString(16) + ' ')
      .replace(/[^\w\-\u0080-￿\\ ]|(?<!\\[0-9a-f]+) /g, (c) => '\\' + c);
  }

  // the tracks and line names of a track list: { names: [...] } or { size: text }
  function trackItems(nodes) {
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n === WS) continue;

      if (n.t === 'delim' && n.v === '[') {
        const names = [];
        for (i++; i < nodes.length && !(nodes[i].t === 'delim' && nodes[i].v === ']'); i++)
          if (nodes[i] !== WS) names.push(nodeText(nodes[i], NAMES));

        out.push({ names });
      } else {
        out.push({
          size: fnName(n) === 'repeat' ? repeatText(n)
            : n.t === 'ident' ? word(n)
              : fnName(n) === 'minmax' || fnName(n) === 'fit-content'
                ? fnName(n) + '(' + groups(n.args)
                  .map((g) => g.map((x) => (x.t === 'ident' ? word(x) : lengthText(x))).join(' '))
                  .join(', ') + ')'
                : lengthText(n)
        });
      }
    }

    return out;
  }

  function trackText(nodes) {
    const items = trackItems(nodes);
    const subgrid = items.length > 0 && items[0].size === 'subgrid';
    const out = [];
    let open = null;

    for (const it of items) {
      if (it.size !== undefined) {
        out.push(it.size);
        open = null;
        continue;
      }

      if (open && !subgrid) {
        open.push(...it.names);
        continue;
      }

      out.push(open = [...it.names]);
    }

    return out.map((x) => (typeof x === 'string' ? x : '[' + x.join(' ') + ']')).join(' ');
  }

  function repeatText(fn) {
    const k = fn.args.findIndex((n) => n.t === ',');
    if (k < 0) return nodeText(fn, PLAIN);

    return 'repeat(' + listText(fn.args.slice(0, k), { zero: null, int: true }) + ', ' + trackText(fn.args.slice(k + 1)) + ')';
  }

  // "span", the number, then the name
  function lineText(nodes) {
    const items = bare(nodes);
    const span = items.some((n) => word(n) === 'span');

    if (items.length === 1) return word(items[0]) === 'auto' ? 'auto' : nodeText(items[0], { int: true, keepCase: true });

    const rest = items.filter((n) => word(n) !== 'span');

    return [
      ...(span ? ['span'] : []),
      ...rest.filter((n) => n.t === 'num'),
      ...rest.filter((n) => n.t !== 'num')
    ].map((n) => (typeof n === 'string' ? n : nodeText(n, { int: true, keepCase: true }))).join(' ');
  }

  const areaText = (nodes) => bare(nodes)
    .map((n) => (n.t === 'str' ? quote(n.v.trim().replace(/\.+/g, '.').replace(/\s+/g, ' ')) : word(n)))
    .join(' ');

  const PATH_ARGS = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

  // SVG path data with every command absolute and written out: m10 10 5 5 -> M 10 10 L 15 15
  function pathText(data) {
    const out = [];
    const number = /[\s,]*([+-]?(?:\d*\.\d+|\d+\.?)(?:e[+-]?\d+)?)/iy;
    const flag = /[\s,]*([01])/y;
    const command = /[\s,]*([mlhvcsqtaz])/iy;

    let i = 0;
    let cmd = '';
    let x = 0;
    let y = 0;
    let sx = 0;
    let sy = 0;

    const read = (re) => {
      re.lastIndex = i;

      const m = re.exec(data);
      if (!m) return null;

      i = re.lastIndex;
      return m[1];
    };

    for (; ;) {
      const c = read(command);
      if (c) cmd = c;
      else if (!cmd || /z/i.test(cmd) || /^[\s,]*$/.test(data.slice(i))) break;

      const low = cmd.toLowerCase();
      const relative = cmd === low;
      const v = [];

      for (let k = 0; k < PATH_ARGS[low]; k++) {
        const s = read(low === 'a' && (k === 3 || k === 4) ? flag : number);
        if (s === null) return out.join(' ');
        v.push(Number(s));
      }

      if (low === 'z') {
        x = sx;
        y = sy;
        out.push('Z');
        continue;
      }

      if (relative) {
        if (low === 'h') v[0] += x;
        else if (low === 'v') v[0] += y;
        else if (low === 'a') {
          v[5] += x;
          v[6] += y;
        } else for (let k = 0; k < v.length; k++)
          v[k] += k % 2 ? y : x;
      }

      if (low === 'h') x = v[0];
      else if (low === 'v') y = v[0];
      else [x, y] = v.slice(-2);

      if (low === 'm') {
        sx = x;
        sy = y;
      }

      out.push(cmd.toUpperCase(), ...v.map((n) => numText(n, '')));

      // points after the first one of a move are lines
      if (low === 'm') cmd = relative ? 'l' : 'L';
    }

    return out.join(' ');
  }

  function radiiText(radii) {
    const slash = radii.indexOf('/');
    const side = (v) => boxText(v);

    if (slash < 0) return side(radii);

    const a = side(radii.slice(0, slash));
    const b = side(radii.slice(slash + 1));

    return a === b ? a : a + ' / ' + b;
  }

  function shapeText(n) {
    const name = fnName(n);
    if (n.t === 'url') return nodeText(n, PLAIN);

    if (name === 'shape') {
      return name + '(' + groups(n.args)
        .map((g) => g.map((x) => (x.t === 'num' && !x.unit && x.n === 0 ? '0px' : nodeText(x, PX))).join(' '))
        .join(', ') + ')';
    }

    if (name === 'path') {
      const items = bare(n.args);
      const text = items.find((x) => x.t === 'str');

      return 'path(' + (word(items[0]) === 'evenodd' ? 'evenodd, ' : '') + '"' + pathText(text ? text.v : '') + '")';
    }

    if (name === 'ray') {
      const items = bare(n.args);

      const at = items.findIndex((x) => word(x) === 'at');
      const own = at < 0 ? items : items.slice(0, at);

      const size = own.map(word).find((w) => /-(side|corner)$|^sides$/.test(w));

      return 'ray(' + [
        degText(own.find((x) => isAngle(x) || isMath(x))),
        ...(size && size !== 'closest-side' ? [size] : []),
        ...(own.some((x) => word(x) === 'contain') ? ['contain'] : []),
        ...(at < 0 ? [] : ['at ' + positionText(items.slice(at + 1))])
      ].join(' ') + ')';
    }

    if (name === 'circle' || name === 'ellipse') {
      const items = bare(n.args);

      const at = items.findIndex((x) => word(x) === 'at');
      const own = at < 0 ? items : items.slice(0, at);

      const radii = own.map((x) => (x.t === 'ident' ? word(x) : lengthText(x)));

      return name + '(' + [
        ...(radii.every((r) => r === 'closest-side') ? [] : radii),
        ...(at < 0 ? [] : ['at ' + positionText(items.slice(at + 1))])
      ].join(' ') + ')';
    }

    if (name === 'inset' || name === 'rect' || name === 'xywh') {
      const items = bare(n.args).filter((x) => x.t !== ',');

      const round = items.findIndex((x) => word(x) === 'round');

      let v = round < 0 ? items : items.slice(0, round);

      if (name === 'inset') v = v.map(lengthText);
      else if (name === 'rect') v = v.map((x, k) => (word(x) === 'auto' ? '0%' : k === 0 || k === 3 ? lengthText(x) : fromFarEdge(x)));
      else {
        // x y width height
        const far = (a, b) => {
          const s = sumOf([a]);
          const t = sumOf([b]);

          for (const [u, k] of t)
            s.set(u, (s.get(u) || 0) + k);

          return fromFarEdge({ t: 'fn', name: 'calc', args: sumNodes(s) });
        };

        v = [lengthText(v[1]), far(v[0], v[2]), far(v[1], v[3]), lengthText(v[0])];
      }

      const radii = round < 0 ? '' : radiiText(items.slice(round + 1).map((x) => (x.t === '/' ? '/' : lengthText(x))));

      return 'inset(' + boxText(v) + (radii && !/^0px( \/ 0px)?$/.test(radii) ? ' round ' + radii : '') + ')';
    }

    if (name === 'polygon') {
      const g = groups(n.args);

      const rule = word(g[0][0]);
      if (rule) g.shift();

      return 'polygon(' + (rule === 'evenodd' ? ['evenodd'] : []).concat(g.map((p) => p.map(lengthText).join(' '))).join(', ') + ')';
    }

    return nodeText(n, PX);
  }

  // a sum as the nodes of a calc()
  function sumNodes(sum) {
    const out = [];
    for (const [unit, n] of sum) {
      if (out.length) out.push(WS, { t: 'delim', v: '+' }, WS);
      out.push({ t: 'num', n, raw: '', unit: unit || 'px' });
    }

    return out;
  }

  // a shape and the box it is in, which is left out when it is the border box
  function shapeAndBox(nodes) {
    const items = bare(nodes);
    const shape = items.find((n) => n.t !== 'ident');
    const box = word(items.find((n) => n.t === 'ident'));

    return [...(shape ? [shapeText(shape)] : []), ...(box && !(shape && box === 'border-box') ? [box] : [])].join(' ');
  }

  const boxOf = (nodes, one) => boxText(bare(nodes).map(one));

  function longhandText(name, nodes) {
    switch (name) {
      case 'background-image':
      case 'mask-image':
      case 'border-image-source':
      case 'list-style-image': return groups(nodes).map((g) => g.map(imageText).join(' ')).join(', ');
      case 'transition-timing-function':
      case 'animation-timing-function': return groups(nodes).map((g) => easingText(g[0])).join(', ');
      // a string is written as a name, a name as it is (none in lower case)
      case 'animation-name':
        return groups(nodes)
          .map((g) => (g[0].t === 'str' ? escapedName(g[0].v) : word(g[0]) === 'none' ? 'none' : nodeText(g[0], NAMES)))
          .join(', ');
      case 'transition-duration':
      case 'transition-delay':
      case 'animation-duration':
      case 'animation-delay':
      case 'animation-iteration-count':
        return groups(nodes).map((g) => nodeText(folded(g[0]), PLAIN)).join(', ');
      case 'list-style-type': return listText(nodes, NAMES);
      case 'grid-template-columns':
      case 'grid-template-rows':
      case 'grid-auto-columns':
      case 'grid-auto-rows': return trackText(nodes);
      case 'grid-template-areas': return areaText(nodes);
      case 'grid-row-start':
      case 'grid-row-end':
      case 'grid-column-start':
      case 'grid-column-end': return lineText(nodes);
      case 'border-image-slice': {
        const items = bare(nodes);
        const fill = items.some((n) => word(n) === 'fill');

        return boxText(items.filter((n) => n.t !== 'ident').map((n) => {
          const f = folded(n);
          return f.t === 'num' && !f.unit ? String(Math.round(f.n)) : nodeText(f, PLAIN);
        })) + (fill ? ' fill' : '');
      }
      case 'border-image-width':
      case 'border-image-outset': return boxOf(nodes, (n) => nodeText(folded(n), PLAIN));
      case 'border-image-repeat': {
        const v = bare(nodes).map(word);

        return v.length === 2 && v[0] === v[1] ? v[0] : v.join(' ');
      }
      case 'clip-path':
      case 'offset-path': return shapeAndBox(nodes);
      case 'offset-position':
      case 'offset-anchor': {
        const v = bare(nodes);

        return v.length === 1 && /^(normal|auto)$/.test(word(v[0])) ? word(v[0]) : positionText(v);
      }
      case 'offset-rotate': {
        const items = bare(nodes);
        const turn = items.find((n) => n.t !== 'ident');
        const keyword = word(items.find((n) => n.t === 'ident'));

        const deg = turn ? folded(turn).n : 0;

        return (keyword ? 'auto ' : '') + numText(deg + (keyword === 'reverse' ? 180 : 0), 'deg') + 'deg';
      }
    }

    return listText(nodes, PLAIN);
  }

  const cache = new Map();

  lh.computedText = function computedText(name, text) {
    const key = name + ':' + text;
    let out = cache.get(key);
    if (out !== undefined) return out;

    if (cache.size > 2000) cache.clear();

    out = text;
    try {
      const nodes = tokenize(text);
      if (nodes && nodes.length) out = longhandText(name, nodes) || text;
    } catch (e) {
      // a value this can't read stays as the engine gave it
    }

    cache.set(key, out);
    return out;
  };

  const split = lh.commaItems;

  // the items of every list, each as long as the first one's
  function layers(cs, names) {
    const lists = names.map((n) => split(cs.getPropertyValue(n)));
    return lists[0].map((_, i) => lists.map((l) => l[i % l.length]));
  }

  // a grid line that is a name is the default of the lines after it, auto is every other one's
  const isLineName = (v) => /^-?[a-z_\u0080-￿\\]/i.test(v) && v !== 'auto' && !v.includes(' ');
  const defaultLine = (start) => (isLineName(start) ? start : 'auto');

  function gridLines(values) {
    // [start, end] or grid-area's [row-start, column-start, row-end, column-end]
    const out = [...values];

    if (out.length === 4 && out[3] === defaultLine(out[1])) {
      out.pop();
      if (out[2] === defaultLine(out[0])) {
        out.pop();
        if (out[1] === defaultLine(out[0])) out.pop();
      }
    } else if (out.length === 2 && out[1] === defaultLine(out[0])) out.pop();

    return out.join(' / ');
  }

  function gridTemplate(cs) {
    const declared = (p) => {
      const v = lh.computedStyle(cs._el, p, cs._pseudo, true);
      if (v === undefined || v === '\x02') return 'none';

      const text = v.charCodeAt(0) === 1 ? lh.computedText(p, v.slice(1)) : v;
      // subgrid where there is no parent grid is none
      return text.startsWith('subgrid') && cs.getPropertyValue(p) === 'none' ? 'none' : text;
    };

    const areas = cs.getPropertyValue('grid-template-areas');
    const columns = declared('grid-template-columns');
    let rows = declared('grid-template-rows');

    if (areas === 'none') return rows === 'none' && columns === 'none' ? 'none' : rows + ' / ' + columns;

    if (rows === 'none') rows = cs.getPropertyValue('grid-template-rows');

    const strings = bare(tokenize(areas));
    const items = trackItems(tokenize(rows));
    const out = [];
    if (
      rows === 'none' ||
      /^subgrid|repeat\(/.test(rows) ||
      /repeat\(/.test(columns) ||
      items.filter((x) => x.size !== undefined).length !== strings.length
    ) return '';

    let k = 0;
    for (const it of items) {
      if (it.names) out.push('[' + it.names.join(' ') + ']');
      else out.push(quote(strings[k++].v), ...(it.size === 'auto' ? [] : [it.size]));
    }

    return out.join(' ') + (columns === 'none' ? '' : ' / ' + columns);
  }

  const pageBreak = { auto: 'auto', avoid: 'avoid', left: 'left', right: 'right', page: 'always' };

  lh.computedShorthand = function computedShorthand(cs, name) {
    const get = (p) => cs.getPropertyValue(p);
    const unless = (v, initial) => (v === initial ? [] : [v]);

    switch (name) {
      case 'background': {
        const list = layers(cs, [
          'background-image',
          'background-repeat',
          'background-attachment',
          'background-position',
          'background-size',
          'background-origin',
          'background-clip'
        ]);

        return list.map(
          ([image, repeat, attachment, position, size, origin, clip], i) => (i === list.length - 1 ? get('background-color') + ' ' : '') +
            `${image} ${repeat} ${attachment} ${position} / ${size} ${origin} ${clip}`
        ).join(', ');
      }
      case 'mask':
        return layers(cs, [
          'mask-image',
          'mask-position',
          'mask-size',
          'mask-repeat',
          'mask-origin',
          'mask-clip',
          'mask-composite',
          'mask-mode'
        ])
          .map(([image, position, size, repeat, origin, clip, composite, mode]) => {
            const boxes = origin === clip ? unless(origin, 'border-box')
              : clip === 'no-clip' && origin === 'border-box' ? [clip]
                : [origin, clip];

            return [
              ...unless(image, 'none'),
              ...(size !== 'auto' ? [position + ' / ' + size] : unless(position, '0% 0%')),
              ...unless(repeat, 'repeat'),
              ...boxes,
              ...unless(composite, 'add'),
              ...unless(mode, 'match-source')
            ].join(' ') || 'none';
          }).join(', ');
      case 'transition':
        return layers(cs, [
          'transition-property',
          'transition-duration',
          'transition-timing-function',
          'transition-delay',
          'transition-behavior'
        ])
          .map(([property, duration, timing, delay, behavior]) => [
            ...unless(property, 'all'),
            ...(duration !== '0s' || delay !== '0s' ? [duration] : []),
            ...unless(timing, 'ease'),
            ...unless(delay, '0s'),
            ...unless(behavior, 'normal')
          ].join(' ') || 'all')
          .join(', ');
      case 'outline': return [get('outline-color'), get('outline-style'), get('outline-width')].join(' ');
      case 'column-rule':
        return [
          get('column-rule-width'),
          ...unless(get('column-rule-style'), 'none'),
          get('column-rule-color')
        ].join(' ');
      case 'columns': return [...unless(get('column-width'), 'auto'), ...unless(get('column-count'), 'auto')].join(' ') || 'auto';
      case 'list-style': return [get('list-style-position'), get('list-style-image'), get('list-style-type')].join(' ');
      case 'grid-row': return gridLines([get('grid-row-start'), get('grid-row-end')]);
      case 'grid-column': return gridLines([get('grid-column-start'), get('grid-column-end')]);
      case 'grid-area': return gridLines([get('grid-row-start'), get('grid-column-start'), get('grid-row-end'), get('grid-column-end')]);
      case 'grid-template': return gridTemplate(cs);
      case 'grid':
        return [
          'grid-template-rows',
          'grid-template-columns',
          'grid-template-areas',
          'grid-auto-flow',
          'grid-auto-rows',
          'grid-auto-columns'
        ].map(get).join(' / ');
      case 'container': return [get('container-name'), ...unless(get('container-type'), 'normal')].join(' / ');
      case 'border-image': {
        const source = get('border-image-source');

        return source === 'none' ? 'none' : [
          source,
          get('border-image-slice'),
          '/',
          get('border-image-width'),
          '/',
          get('border-image-outset'),
          get('border-image-repeat')
        ].join(' ');
      }
      case 'offset': {
        const anchor = get('offset-anchor');

        return [
          ...unless(get('offset-position'), 'normal'),
          get('offset-path'),
          get('offset-distance'),
          get('offset-rotate'),
          ...(anchor === 'auto' ? [] : ['/', anchor])
        ].join(' ');
      }
      case 'page-break-before':
      case 'page-break-after': return pageBreak[get(name.slice(5))] || '';
      case 'page-break-inside': {
        const v = get('break-inside');

        return v === 'avoid-page' ? 'avoid' : v === 'auto' || v === 'avoid' ? v : '';
      }
    }

    return undefined;
  };
})(globalThis);
