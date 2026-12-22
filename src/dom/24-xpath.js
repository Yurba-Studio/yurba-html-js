'use strict';
(function (global) {
  if (!global.document) return;
  const lh = global.__yh; // it is hidden from the page later
  const defProp = Object.defineProperty;

  const AXES = new Set(['ancestor', 'ancestor-or-self', 'attribute', 'child', 'descendant', 'descendant-or-self', 'following',
    'following-sibling', 'namespace', 'parent', 'preceding', 'preceding-sibling', 'self']);

  const NODE_TYPES = new Set(['node', 'text', 'comment', 'processing-instruction']);

  function xpathError(msg) {
    return new DOMException(
      "Failed to execute 'evaluate' on 'Document': The string '" + msg + "' is not a valid XPath expression.",
      'SyntaxError'
    );
  }

  function tokenize(src) {
    const out = [];

    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (/\s/.test(c)) {
        i++;
        continue;
      }

      const two = src.slice(i, i + 2);
      if (two === '//' || two === '::' || two === '..' || two === '!=' || two === '<=' || two === '>=') {
        out.push({ t: 'op', v: two });
        i += 2;
        continue;
      }

      if ('/()[]@,|+-=<>*.$'.includes(c)) {
        if (c === '.' && /[0-9]/.test(src[i + 1] || '')) {
          const m = /^\.[0-9]+/.exec(src.slice(i));
          out.push({ t: 'num', v: +m[0] });
          i += m[0].length;
          continue;
        }

        out.push({ t: 'op', v: c });
        i++;
        continue;
      }

      if (c === '"' || c === "'") {
        const e = src.indexOf(c, i + 1);
        if (e < 0) throw xpathError(src);

        out.push({ t: 'str', v: src.slice(i + 1, e) });
        i = e + 1;
        continue;
      }

      if (/[0-9]/.test(c)) {
        const m = /^[0-9]+(\.[0-9]*)?/.exec(src.slice(i));
        out.push({ t: 'num', v: +m[0] });
        i += m[0].length;
        continue;
      }

      const m = /^[A-Za-z_À-￿][\w.\-·À-￿]*(:[A-Za-z_À-￿][\w.\-À-￿]*|:\*)?/.exec(src.slice(i));
      if (!m) throw xpathError(src);

      out.push({ t: 'name', v: m[0] });
      i += m[0].length;
    }

    return out;
  }

  function parse(src) {
    const toks = tokenize(src);
    const prefixes = new Set();
    let p = 0;

    const peek = (k = 0) => toks[p + k];

    const isOp = (v, k = 0) => {
      const t = toks[p + k];
      return t && t.t === 'op' && t.v === v;
    };

    const take = (v) => {
      if (!isOp(v)) throw xpathError(src);
      p++;
    };

    const operatorName = (v) => {
      const t = peek();
      return t && t.t === 'name' && t.v === v;
    };

    function orExpr() {
      let l = andExpr();
      while (operatorName('or')) {
        p++;
        l = { k: 'or', l, r: andExpr() };
      }

      return l;
    }

    function andExpr() {
      let l = eqExpr();
      while (operatorName('and')) {
        p++;
        l = { k: 'and', l, r: eqExpr() };
      }

      return l;
    }

    function eqExpr() {
      let l = relExpr();
      while (isOp('=') || isOp('!=')) {
        const op = peek().v;

        p++;
        l = { k: 'cmp', op, l, r: relExpr() };
      }

      return l;
    }

    function relExpr() {
      let l = addExpr();
      while (isOp('<') || isOp('>') || isOp('<=') || isOp('>=')) {
        const op = peek().v;

        p++;
        l = { k: 'cmp', op, l, r: addExpr() };
      }

      return l;
    }

    function addExpr() {
      let l = mulExpr();
      while (isOp('+') || isOp('-')) {
        const op = peek().v;

        p++;
        l = { k: 'arith', op, l, r: mulExpr() };
      }

      return l;
    }

    function mulExpr() {
      let l = unaryExpr();
      for (; ;) {
        if (isOp('*')) {
          p++;
          l = { k: 'arith', op: '*', l, r: unaryExpr() };
        } else if (operatorName('div') || operatorName('mod')) {
          const op = peek().v;

          p++;
          l = { k: 'arith', op, l, r: unaryExpr() };
        } else {
          return l;
        }
      }
    }

    function unaryExpr() {
      if (isOp('-')) {
        p++;
        return { k: 'neg', e: unaryExpr() };
      }

      return unionExpr();
    }

    function unionExpr() {
      let l = pathExpr();
      while (isOp('|')) {
        p++;
        l = { k: 'union', l, r: pathExpr() };
      }

      return l;
    }

    function startsStep() {
      const t = peek();

      if (!t) return false;

      if (t.t === 'op') return t.v === '.' || t.v === '..' || t.v === '@' || t.v === '*';
      if (t.t !== 'name') return false;

      // name( is a function call, except node tests like node() and text()
      const n = toks[p + 1];
      if (n && n.t === 'op' && n.v === '(' && !NODE_TYPES.has(t.v)) return false;
      return true;
    }

    function pathExpr() {
      if (isOp('/') || isOp('//')) return locationPath(true);
      if (startsStep()) return locationPath(false);

      let e = primary();
      while (isOp('[')) {
        p++;
        const pr = orExpr();
        take(']');
        e = { k: 'filter', e, preds: [pr] };
      }

      if (isOp('/') || isOp('//')) {
        const rel = locationPath(false, true);
        return { k: 'pathFrom', e, path: rel };
      }

      return e;
    }

    function primary() {
      const t = peek();

      if (!t) throw xpathError(src);

      if (t.t === 'str') {
        p++;
        return { k: 'lit', v: t.v };
      }

      if (t.t === 'num') {
        p++;
        return { k: 'lit', v: t.v };
      }

      if (isOp('(')) {
        p++;
        const e = orExpr();

        take(')');
        return e;
      }

      if (isOp('$')) {
        p++;
        const n = peek();
        p++;

        return { k: 'var', name: n && n.v };
      }

      if (t.t === 'name') {
        p++;
        take('(');
        const args = [];
        if (!isOp(')')) {
          args.push(orExpr());
          while (isOp(',')) {
            p++;
            args.push(orExpr());
          }
        }

        take(')');
        return { k: 'call', name: t.v, args };
      }

      throw xpathError(src);
    }

    function locationPath(absolute, continuing) {
      const steps = [];

      let abs = false;

      if (!continuing && (isOp('/') || isOp('//'))) {
        abs = true;
        if (isOp('//')) {
          p++;
          steps.push({ axis: 'descendant-or-self', test: { type: 'node' }, preds: [] });
        } else {
          p++;
          if (!startsStep()) return { k: 'path', abs: true, steps };
        }
      } else if (continuing) {
        if (isOp('//')) {
          p++;
          steps.push({ axis: 'descendant-or-self', test: { type: 'node' }, preds: [] });
        } else {
          take('/');
        }
      }

      steps.push(step());

      while (isOp('/') || isOp('//')) {
        if (isOp('//')) steps.push({ axis: 'descendant-or-self', test: { type: 'node' }, preds: [] });
        p++;
        steps.push(step());
      }

      return { k: 'path', abs: abs || absolute, steps };
    }

    function step() {
      if (isOp('.')) {
        p++;
        return { axis: 'self', test: { type: 'node' }, preds: [] };
      }

      if (isOp('..')) {
        p++;
        return { axis: 'parent', test: { type: 'node' }, preds: [] };
      }

      let axis = 'child';
      if (isOp('@')) {
        p++;
        axis = 'attribute';
      } else {
        const t = peek();
        const n = toks[p + 1];
        if (t && t.t === 'name' && n && n.t === 'op' && n.v === '::') {
          if (!AXES.has(t.v)) throw xpathError(src);
          axis = t.v;
          p += 2;
        }
      }

      let test;
      const t = peek();

      if (isOp('*')) {
        p++;
        test = { type: 'name', name: '*' };
      } else if (t && t.t === 'name') {
        p++;
        if (NODE_TYPES.has(t.v) && isOp('(')) {
          p++;
          let arg = null;
          if (peek() && peek().t === 'str') {
            arg = peek().v;
            p++;
          }
          take(')');
          test = { type: t.v, arg };
        } else {
          test = { type: 'name', name: t.v };
        }

        if (test.type === 'name' && t.v.includes(':')) prefixes.add(t.v.slice(0, t.v.indexOf(':')));
      } else {
        throw xpathError(src);
      }

      const preds = [];

      while (isOp('[')) {
        p++;
        preds.push(orExpr());
        take(']');
      }

      return { axis, test, preds };
    }

    const tree = orExpr();

    if (p !== toks.length) throw xpathError(src);

    tree.prefixes = [...prefixes];
    return tree;
  }

  // reverse axes list nodes nearest first, so predicate positions count from the context node
  function children(n) {
    return n.childNodes ? [...n.childNodes].filter(c => c.nodeType !== 10) : [];
  }

  function parentOf(n) {
    if (n.nodeType === 2) return n.ownerElement || null;
    return n.parentNode || null;
  }

  function descendants(n, out) {
    for (const c of children(n)) {
      out.push(c);
      descendants(c, out);
    }

    return out;
  }

  function axisNodes(axis, n) {
    switch (axis) {
      case 'child': return n.nodeType === 2 ? [] : children(n);

      case 'self': return [n];

      case 'parent': {
        const p = parentOf(n);
        return p ? [p] : [];
      }

      case 'descendant': return n.nodeType === 2 ? [] : descendants(n, []);
      case 'descendant-or-self': return n.nodeType === 2 ? [n] : descendants(n, [n]);

      case 'ancestor': {
        const a = [];

        for (let p = parentOf(n); p; p = parentOf(p))
          a.push(p);

        return a;
      }

      case 'ancestor-or-self': {
        const a = [n];

        for (let p = parentOf(n); p; p = parentOf(p))
          a.push(p);

        return a;
      }

      case 'attribute': return n.nodeType === 1 ? [...n.attributes] : [];

      case 'following-sibling': {
        const a = [];

        if (n.nodeType === 2) return a;

        for (let s = n.nextSibling; s; s = s.nextSibling)
          a.push(s);

        return a;
      }

      case 'preceding-sibling': {
        const a = [];

        if (n.nodeType === 2) return a;

        for (let s = n.previousSibling; s; s = s.previousSibling)
          a.push(s);

        return a;
      }

      case 'following': {
        const a = [];

        for (let c = n.nodeType === 2 ? n.ownerElement : n; c; c = parentOf(c))
          for (let s = c.nextSibling; s; s = s.nextSibling) {
            a.push(s);
            descendants(s, a);
          }

        return a;
      }

      case 'preceding': {
        const a = [];
        const anc = new Set();

        for (let p = parentOf(n); p; p = parentOf(p))
          anc.add(p);

        // an attribute has the place of its element; the tree may be outside the document
        const from = n.nodeType === 2 ? n.ownerElement : n;
        let top = from;
        while (top && top.parentNode)
          top = top.parentNode;

        for (const x of top ? descendants(top, []) : []) {
          if (x === from) break;
          if (!anc.has(x)) a.push(x);
        }

        return a.reverse();
      }

      default: return [];
    }
  }

  // a text or a comment has no name
  function localName(n) {
    return n.nodeType === 1 || n.nodeType === 2 ? n.localName : n.nodeType === 7 ? n.target : '';
  }

  function qualifiedName(n) {
    return n.nodeType === 1 && n.prefix ? n.prefix + ':' + n.localName : n.nodeType === 2 ? n.name : localName(n);
  }

  const trimSpaces = s => s.replace(/^[\x20\t\r\n]+|[\x20\t\r\n]+$/g, ''); // not trim(): a no-break space is text

  const XMLNS = 'http://www.w3.org/2000/xmlns/';

  function resolvePrefix(resolver, prefix) {
    if (!resolver) return null;
    const ns = typeof resolver === 'function' ? resolver(prefix)
      : typeof resolver.lookupNamespaceURI === 'function' ? resolver.lookupNamespaceURI(prefix)
      : null;

    return ns === null || ns === undefined || ns === '' ? null : String(ns);
  }

  // namespaces: the prefixes of the expression's name tests
  function matchesAttr(name, n, namespaces) {
    // declarations are no attributes in XPath
    if (n.namespaceURI === XMLNS) return false;

    if (name === '*') return true;

    const i = name.indexOf(':');
    if (i < 0) return n.namespaceURI === null && (n.localName === name || n.localName === name.toLowerCase());
    return n.namespaceURI === namespaces.get(name.slice(0, i)) && (name.endsWith(':*') || n.localName === name.slice(i + 1));
  }

  function matchesTest(test, n, axis, namespaces) {
    switch (test.type) {
      case 'node': return true;
      case 'text': return n.nodeType === 3 || n.nodeType === 4;
      case 'comment': return n.nodeType === 8;
      case 'processing-instruction': return n.nodeType === 7 && (test.arg == null || n.target === test.arg);

      default: {
        const principal = axis === 'attribute' ? 2 : 1;

        if (n.nodeType !== principal) return false;

        if (principal === 2) return matchesAttr(test.name, n, namespaces);

        if (test.name === '*') return true;
        let name = test.name;

        const i = name.indexOf(':');
        // a name without a prefix is of no namespace, or HTML's
        if (i < 0 && n.namespaceURI !== null && n.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false;
        if (i >= 0) {
          if (n.namespaceURI !== namespaces.get(name.slice(0, i))) return false;
          if (name.endsWith(':*')) return true;
          name = name.slice(i + 1);
        }

        const ln = localName(n);
        return n.nodeType === 1 && n.namespaceURI === 'http://www.w3.org/1999/xhtml'
          ? ln.toLowerCase() === name.toLowerCase()
          : ln === name;
      }
    }
  }

  function docOrder(nodes) {
    const uniq = [...new Set(nodes)];

    if (uniq.length < 2) return uniq;

    return uniq.sort((a, b) => {
      if (a === b) return 0;

      const ea = a.nodeType === 2 ? a.ownerElement : a;
      const eb = b.nodeType === 2 ? b.ownerElement : b;

      if (ea === eb) return a.nodeType === 2 ? (b.nodeType === 2 ? 0 : 1) : -1;
      if (!ea || !eb || !ea.compareDocumentPosition) return 0;

      const pos = ea.compareDocumentPosition(eb);
      return pos & 4 ? -1 : pos & 2 ? 1 : 0;
    });
  }

  function stringValue(n) {
    if (n.nodeType === 2) return n.value;
    if (n.nodeType === 9) return n.documentElement ? n.documentElement.textContent : '';
    if (n.nodeType === 1 || n.nodeType === 11) return n.textContent || '';
    return n.nodeValue || n.data || '';
  }

  const toStr = (v) => Array.isArray(v) ? (v.length ? stringValue(docOrder(v)[0]) : '')
    : typeof v === 'boolean' ? String(v)
    : typeof v === 'number' ? numToStr(v)
    : String(v);

  function numToStr(n) {
    if (Number.isNaN(n)) return 'NaN';
    if (n === Infinity) return 'Infinity';
    if (n === -Infinity) return '-Infinity';
    if (Object.is(n, -0)) return '0';
    return String(n);
  }

  const toNum = (v) => {
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;

    const s = trimSpaces(toStr(v));
    return s === '' || !/^-?(\d+(\.\d*)?|\.\d+)$/.test(s) ? NaN : +s;
  };

  const toBool = (v) => Array.isArray(v) ? v.length > 0
    : typeof v === 'number' ? v !== 0 && !Number.isNaN(v)
    : typeof v === 'string' ? v.length > 0
    : !!v;

  function compare(op, a, b) {
    const test = (x, y) => {
      switch (op) {
        case '=': return x === y;
        case '!=': return x !== y;
        case '<': return +x < +y;
        case '>': return +x > +y;
        case '<=': return +x <= +y;
        case '>=': return +x >= +y;
      }
      return false;
    };

    const rel = op !== '=' && op !== '!=';
    if (Array.isArray(a) && Array.isArray(b)) {
      for (const x of a)
        for (const y of b)
          if (test(rel ? toNum(stringValue(x)) : stringValue(x), rel ? toNum(stringValue(y)) : stringValue(y))) return true;
      return false;
    }

    if (Array.isArray(a) || Array.isArray(b)) {
      const set = Array.isArray(a) ? a : b;
      const other = Array.isArray(a) ? b : a;
      const flip = !Array.isArray(a);

      // XPath 1.0 §3.4: the whole set becomes one boolean, even when empty
      if (typeof other === 'boolean') {
        const sb = toBool(set);
        return flip ? test(other, sb) : test(sb, other);
      }

      for (const n of set) {
        const sv = stringValue(n);

        let x;
        let y;

        if (typeof other === 'number' || rel) {
          x = toNum(sv);
          y = toNum(other);
        } else {
          x = sv;
          y = toStr(other);
        }

        if (flip ? test(y, x) : test(x, y)) return true;
      }
      return false;
    }

    if (!rel && (typeof a === 'boolean' || typeof b === 'boolean')) return test(toBool(a), toBool(b));
    if (rel || typeof a === 'number' || typeof b === 'number') return test(toNum(a), toNum(b));

    return test(toStr(a), toStr(b));
  }

  const FUNCS = {
    last: (c) => c.size,
    position: (c) => c.pos,

    count: (c, a) => ev(a[0], c).length,
    id: (c, a) => {
      const v = ev(a[0], c);
      const ids = (Array.isArray(v) ? v.map(stringValue).join(' ') : toStr(v)).split(/\s+/).filter(Boolean);
      const doc = c.node.ownerDocument || document;
      return docOrder(ids.map((i) => doc.getElementById(i)).filter(Boolean));
    },

    'local-name': (c, a) => {
      const s = a.length ? docOrder(ev(a[0], c)) : [c.node];
      return s.length ? localName(s[0]) : '';
    },

    name: (c, a) => {
      const s = a.length ? docOrder(ev(a[0], c)) : [c.node];
      return s.length ? qualifiedName(s[0]) : '';
    },

    'namespace-uri': (c, a) => {
      const s = a.length ? docOrder(ev(a[0], c)) : [c.node];
      return s.length && s[0].namespaceURI || '';
    },

    string: (c, a) => a.length ? toStr(ev(a[0], c)) : stringValue(c.node),
    concat: (c, a) => a.map((x) => toStr(ev(x, c))).join(''),
    'starts-with': (c, a) => toStr(ev(a[0], c)).startsWith(toStr(ev(a[1], c))),
    contains: (c, a) => toStr(ev(a[0], c)).includes(toStr(ev(a[1], c))),

    'substring-before': (c, a) => {
      const s = toStr(ev(a[0], c));
      const t = toStr(ev(a[1], c));
      const i = s.indexOf(t);
      return i < 0 ? '' : s.slice(0, i);
    },

    'substring-after': (c, a) => {
      const s = toStr(ev(a[0], c));
      const t = toStr(ev(a[1], c));
      const i = s.indexOf(t);
      return i < 0 ? '' : s.slice(i + t.length);
    },

    substring: (c, a) => {
      const s = [...toStr(ev(a[0], c))];
      const start = Math.round(toNum(ev(a[1], c)));
      const len = a.length > 2 ? Math.round(toNum(ev(a[2], c))) : Infinity;
      return s.filter((_, i) => i + 1 >= start && i + 1 < start + len).join('');
    },

    'string-length': (c, a) => [...(a.length ? toStr(ev(a[0], c)) : stringValue(c.node))].length,
    'normalize-space': (c, a) => trimSpaces((a.length ? toStr(ev(a[0], c)) : stringValue(c.node)).replace(/[\x20\t\r\n]+/g, ' ')),

    translate: (c, a) => {
      const s = toStr(ev(a[0], c));
      const from = [...toStr(ev(a[1], c))];
      const to = [...toStr(ev(a[2], c))];
      return [...s].map((ch) => {
        const i = from.indexOf(ch);
        return i < 0 ? ch : i < to.length ? to[i] : '';
      }).join('');
    },

    boolean: (c, a) => toBool(ev(a[0], c)),
    not: (c, a) => !toBool(ev(a[0], c)),
    true: () => true,
    false: () => false,

    lang: (c, a) => {
      const want = toStr(ev(a[0], c)).toLowerCase();
      for (let n = c.node; n; n = parentOf(n)) {
        if (n.nodeType === 1 && n.hasAttribute('lang')) {
          const l = n.getAttribute('lang').toLowerCase();
          return l === want || l.startsWith(want + '-');
        }
      }
      return false;
    },

    number: (c, a) => a.length ? toNum(ev(a[0], c)) : toNum(stringValue(c.node)),
    sum: (c, a) => ev(a[0], c).reduce((s, n) => s + toNum(stringValue(n)), 0),
    floor: (c, a) => Math.floor(toNum(ev(a[0], c))),
    ceiling: (c, a) => Math.ceil(toNum(ev(a[0], c))),

    round: (c, a) => {
      const n = toNum(ev(a[0], c));
      return Number.isNaN(n) || !isFinite(n) ? n : Math.floor(n + 0.5);
    },
  };

  function applyPreds(nodes, preds, ctx) {
    for (const pr of preds) {
      const size = nodes.length;

      nodes = nodes.filter((node, i) => {
        const v = ev(pr, { node, pos: i + 1, size, vars: ctx.vars, namespaces: ctx.namespaces });
        return typeof v === 'number' ? v === i + 1 : toBool(v);
      });
    }

    return nodes;
  }

  function evalSteps(start, steps, ctx) {
    let set = start;
    for (const s of steps) {
      const next = [];
      for (const n of set) {
        let nodes = axisNodes(s.axis, n).filter((x) => matchesTest(s.test, x, s.axis, ctx.namespaces));
        nodes = applyPreds(nodes, s.preds, ctx);

        for (const x of nodes)
          next.push(x);
      }

      set = s.axis === 'self' && set.length === next.length ? next : docOrder(next);
    }

    return set;
  }

  function ev(e, c) {
    switch (e.k) {
      case 'lit': return e.v;
      case 'or': return toBool(ev(e.l, c)) || toBool(ev(e.r, c));
      case 'and': return toBool(ev(e.l, c)) && toBool(ev(e.r, c));
      case 'cmp': return compare(e.op, ev(e.l, c), ev(e.r, c));

      case 'arith': {
        const a = toNum(ev(e.l, c));
        const b = toNum(ev(e.r, c));

        return e.op === '+' ? a + b
          : e.op === '-' ? a - b
          : e.op === '*' ? a * b
          : e.op === 'div' ? a / b
          : a % b;
      }
      case 'neg': return -toNum(ev(e.e, c));

      case 'union': {
        const a = ev(e.l, c);
        const b = ev(e.r, c);

        if (!Array.isArray(a) || !Array.isArray(b)) throw new TypeError('The union operands are not node-sets.');

        return docOrder([...a, ...b]);
      }

      case 'var': return c.vars && e.name in c.vars ? c.vars[e.name] : '';

      case 'call': {
        const f = FUNCS[e.name];

        if (!f) throw new DOMException("The function '" + e.name + "' is not supported.", 'SyntaxError');

        return f(c, e.args);
      }

      case 'filter': {
        let v = ev(e.e, c);

        if (!Array.isArray(v)) throw new TypeError('A predicate follows an expression that is not a node-set.');

        return applyPreds(docOrder(v), e.preds, c);
      }

      case 'pathFrom': {
        const v = ev(e.e, c);

        if (!Array.isArray(v)) throw new TypeError('A path follows an expression that is not a node-set.');

        return evalSteps(v, e.path.steps, c);
      }

      case 'path': {
        let start = [c.node];

        if (e.abs) {
          const n = c.node.nodeType === 2 ? c.node.ownerElement || c.node : c.node;

          const doc = n.nodeType === 9 ? n : n.ownerDocument || document;

          // a tree outside the document is searched from its own top
          const top = doc === document && n !== document && n.getRootNode ? n.getRootNode() : doc;
          start = [top];
        }

        return evalSteps(start, e.steps, c);
      }
    }

    return '';
  }

  const T = {
    ANY_TYPE: 0,
    NUMBER_TYPE: 1,
    STRING_TYPE: 2,
    BOOLEAN_TYPE: 3,
    UNORDERED_NODE_ITERATOR_TYPE: 4,
    ORDERED_NODE_ITERATOR_TYPE: 5,
    UNORDERED_NODE_SNAPSHOT_TYPE: 6,
    ORDERED_NODE_SNAPSHOT_TYPE: 7,
    ANY_UNORDERED_NODE_TYPE: 8,
    FIRST_ORDERED_NODE_TYPE: 9,
  };

  const KEY = lh.privateSymbol('XPathResult');
  const results = new WeakSet();

  function own(r) {
    if (!results.has(r)) throw new TypeError('Illegal invocation');
  }

  class XPathResult {
    constructor(key, type, value) {
      if (key !== KEY) throw new TypeError('Illegal constructor');

      if (type === T.ANY_TYPE)
        type = Array.isArray(value) ? T.UNORDERED_NODE_ITERATOR_TYPE
          : typeof value === 'number' ? T.NUMBER_TYPE
          : typeof value === 'boolean' ? T.BOOLEAN_TYPE
          : T.STRING_TYPE;

      results.add(this);
      this._type = type;

      if (type >= T.UNORDERED_NODE_ITERATOR_TYPE && !Array.isArray(value))
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'evaluate' on 'Document': ",
          "The result is not a node set, and therefore cannot be converted to the desired type."
        );

      if (type === T.NUMBER_TYPE) this._v = toNum(value);
      else if (type === T.STRING_TYPE) this._v = toStr(value);
      else if (type === T.BOOLEAN_TYPE) this._v = toBool(value);
      else this._nodes = value;

      this._i = 0;
      this._generation = lh.domGeneration();
    }

    get resultType() {
      own(this);

      return this._type;
    }

    get numberValue() {
      own(this);

      if (this._type !== T.NUMBER_TYPE) throw new TypeError('The result type is not a number.');

      return this._v;
    }

    get stringValue() {
      own(this);

      if (this._type !== T.STRING_TYPE) throw new TypeError('The result type is not a string.');

      return this._v;
    }

    get booleanValue() {
      own(this);

      if (this._type !== T.BOOLEAN_TYPE) throw new TypeError('The result type is not a boolean.');

      return this._v;
    }

    get singleNodeValue() {
      own(this);

      if (this._type !== T.ANY_UNORDERED_NODE_TYPE && this._type !== T.FIRST_ORDERED_NODE_TYPE)
        throw new TypeError('The result type is not a single node.');

      return this._nodes[0] || null;
    }

    get snapshotLength() {
      own(this);

      if (this._type !== T.UNORDERED_NODE_SNAPSHOT_TYPE && this._type !== T.ORDERED_NODE_SNAPSHOT_TYPE)
        throw new TypeError('The result type is not a snapshot.');

      return this._nodes.length;
    }

    get invalidIteratorState() {
      own(this);

      return (this._type === T.UNORDERED_NODE_ITERATOR_TYPE || this._type === T.ORDERED_NODE_ITERATOR_TYPE) &&
        this._generation !== lh.domGeneration();
    }

    iterateNext() {
      own(this);

      if (this._type !== T.UNORDERED_NODE_ITERATOR_TYPE && this._type !== T.ORDERED_NODE_ITERATOR_TYPE)
        throw new TypeError('The result type is not an iterator.');
      if (this.invalidIteratorState) {
        throw new DOMException(
          "Failed to execute 'iterateNext' on 'XPathResult': The document has mutated since the result was returned.",
          'InvalidStateError'
        );
      }

      return this._nodes[this._i++] || null;
    }

    snapshotItem(i) {
      own(this);

      if (this._type !== T.UNORDERED_NODE_SNAPSHOT_TYPE && this._type !== T.ORDERED_NODE_SNAPSHOT_TYPE)
        throw new TypeError('The result type is not a snapshot.');

      return this._nodes[i] || null;
    }
  }

  for (const [k, v] of Object.entries(T)) {
    defProp(XPathResult, k, { value: v, enumerable: true });
    defProp(XPathResult.prototype, k, { value: v, enumerable: true });
  }

  class XPathExpression {
    constructor(key, tree, namespaces) {
      if (key !== KEY) throw new TypeError('Illegal constructor');
      this._tree = tree;
      this._namespaces = namespaces;
    }

    evaluate(contextNode, type, result) {
      void result;

      const node = contextNode == null ? document : contextNode;

      if (typeof node !== 'object' || !('nodeType' in node))
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'evaluate' on 'XPathExpression': ",
          "parameter 1 is not of type 'Node'."
        );

      const v = ev(this._tree, { node, pos: 1, size: 1, namespaces: this._namespaces });

      return new XPathResult(KEY, type == null ? 0 : +type, Array.isArray(v) ? docOrder(v) : v);
    }
  }

  const cache = new Map();

  function compile(expr, resolver, method) {
    expr = String(expr);
    let tree = cache.get(expr);
    if (!tree) {
      tree = parse(expr);
      if (cache.size > 500) cache.clear();
      cache.set(expr, tree);
    }

    const namespaces = new Map();
    for (const prefix of tree.prefixes) {
      const ns = resolvePrefix(resolver, prefix);

      if (ns === null)
        throw new DOMException(
          "Failed to execute '" + method + "' on 'Document': The string '" + expr + "' contains unresolvable namespaces.",
          'NamespaceError'
        );

      namespaces.set(prefix, ns);
    }

    return new XPathExpression(KEY, tree, namespaces);
  }

  class XPathEvaluator {
    createExpression(expr, resolver) {
      return compile(expr, resolver, 'createExpression');
    }

    createNSResolver(node) {
      return node;
    }

    evaluate(expr, contextNode, resolver, type, result) {
      return compile(expr, resolver, 'evaluate').evaluate(contextNode, type, result);
    }
  }

  const docProto = global.Document ? global.Document.prototype : Object.getPrototypeOf(global.document);
  for (const name of ['evaluate', 'createExpression', 'createNSResolver']) {
    defProp(docProto, name, { value: XPathEvaluator.prototype[name], writable: true, configurable: true });
  }

  for (const [name, value] of Object.entries({ XPathResult, XPathExpression, XPathEvaluator }))
    defProp(global, name, { value, writable: true, configurable: true });
})(globalThis);
