// Smaller DOM members: attribute reflection, newer event handlers and legacy APIs.
'use strict';
(function (global) {
  const lh = global.__yh;

  // the element's own attribute methods, not a page's replacements: Chrome's property setters run no page code
  const attrSet = (el, n, v) => (lh.ownAttr ? lh.ownAttr.set : el.setAttribute).call(el, n, v);
  const attrRemove = (el, n) => (lh.ownAttr ? lh.ownAttr.remove : el.removeAttribute).call(el, n);
  const attrGet = (el, n) => (lh.ownAttr ? lh.ownAttr.get : el.getAttribute).call(el, n);
  const attrHas = (el, n) => (lh.ownAttr ? lh.ownAttr.has : el.hasAttribute).call(el, n);

  const defProp = Object.defineProperty;
  const defGetter = (obj, name, get, set) => defProp(obj, name, { get, set, configurable: true, enumerable: true });
  const defMethod = (obj, name, fn) => defProp(obj, name, { value: fn, writable: true, configurable: true, enumerable: true });

  const { defineHandlers, handlerTypes, handlerSlot, resolveUrl, serializeHTML: serialize, serializeShadow } = lh;
  const inWorker = !!global.__yhWorker;

  const document = global.document;
  const DOMException = global.DOMException;
  const { Node, Element, Event, UIEvent, MouseEvent, KeyboardEvent, ShadowRoot, DOMTokenList } = global;
  const HTMLElementProto = global.HTMLElement.prototype;

  // HTML integer parsing: leading whitespace, sign, digits; the rest is ignored
  const intRe = /^[\t\n\f\r ]*([+-]?[0-9]+)/;

  function parseLong(v) {
    if (v === null) return null;
    const m = intRe.exec(v);
    if (!m) return null;

    const n = parseInt(m[1], 10);

    return n >= -2147483648 && n <= 2147483647 ? n : null;
  }

  function splitSpaces(v) {
    return v.split(/[\t\n\f\r ]+/).filter(Boolean);
  }

  // legacyNull: [LegacyNullToEmptyString], null is set as ''
  function str(proto, prop, attr, legacyNull) {
    attr = attr || prop.toLowerCase();

    defGetter(proto, prop, function () {
      const v = lh.getAttr(this, attr);
      return v === null ? '' : v;
    }, function (v) {
      attrSet(this, attr, legacyNull && v === null ? '' : String(v));
    });
  }

  function url(proto, prop, attr) {
    attr = attr || prop.toLowerCase();

    defGetter(proto, prop, function () {
      const v = lh.getAttr(this, attr);
      return v === null ? '' : resolveUrl(v);
    }, function (v) {
      attrSet(this, attr, String(v));
    });
  }

  function bool(proto, prop, attr) {
    attr = attr || prop.toLowerCase();

    defGetter(proto, prop, function () {
      return lh.getAttr(this, attr) !== null;
    }, function (v) {
      if (v) attrSet(this, attr, '');
      else attrRemove(this, attr);
    });
  }

  function long(proto, prop, attr, def) {
    attr = attr || prop.toLowerCase();

    defGetter(proto, prop, function () {
      const n = parseLong(lh.getAttr(this, attr));
      return n === null ? def : n;
    }, function (v) {
      attrSet(this, attr, String(Number(v) | 0));
    });
  }

  // out-of-range values become the default, on get and set
  function unsigned(proto, prop, attr, def) {
    attr = attr || prop.toLowerCase();

    defGetter(proto, prop, function () {
      const n = parseLong(lh.getAttr(this, attr));
      return n === null || n < 0 ? def : n;
    }, function (v) {
      let n = Number(v) >>> 0;
      if (n > 2147483647) n = def;

      attrSet(this, attr, String(n));
    });
  }

  function enumAttr(proto, prop, attr, keywords, missing, invalid) {
    attr = attr || prop.toLowerCase();

    defGetter(proto, prop, function () {
      const v = lh.getAttr(this, attr);
      if (v === null) return missing;

      const k = v.toLowerCase();
      return keywords.includes(k) ? k : invalid;
    }, function (v) {
      attrSet(this, attr, String(v));
    });
  }

  // DOMString?: null when missing, and setting null removes it
  function nullableStr(proto, prop, attr) {
    defGetter(proto, prop, function () {
      return lh.getAttr(this, attr);
    }, function (v) {
      if (v === null || v === undefined) attrRemove(this, attr);
      else attrSet(this, attr, String(v));
    });
  }

  // supported lists the tokens for supports(); omitted means all
  function tokenList(proto, prop, attr, supported) {
    // the element keeps its list under a private symbol (no own symbol a page could list, as Chrome's elements have none)
    const key = lh.privateSymbol(prop);

    defGetter(proto, prop, function () {
      let list = this[key];

      if (list === undefined) {
        list = new DOMTokenList(this, attr);
        if (supported) lh.tokenSupported(list, supported);
        defProp(this, key, { value: list, configurable: true });
      }

      return list;
    }, function (v) {
      attrSet(this, attr, String(v));
    });
  }

  // a script-set element is held weakly until the attribute changes; out-of-scope elements aren't returned
  const refsKey = lh.privateSymbol('elementRefs');

  function refsOf(el, attr) {
    if (!el[refsKey]) defProp(el, refsKey, { value: Object.create(null), configurable: true });

    const m = el[refsKey];
    return m[attr] || (m[attr] = { explicit: null, cached: null });
  }

  function rootOf(n) {
    return n.getRootNode();
  }

  function inScope(el, candidate) {
    const croot = rootOf(candidate);

    for (let r = rootOf(el); ;) {
      if (r === croot) return true;
      if (r instanceof ShadowRoot) r = rootOf(r.host);
      else return false;
    }
  }

  function byIdIn(root, id) {
    if (!id) return null;

    if (
      root === document ||
      root instanceof ShadowRoot ||
      (root.nodeType === 11 && typeof root.getElementById === 'function')
    ) return root.getElementById(id);

    if (root.nodeType !== 1) return null;

    if (root.id === id) return root;

    for (const el of root.querySelectorAll('*'))
      if (el.id === id) return el;

    return null;
  }

  function explicitOf(el, attr) {
    const st = el[refsKey] && el[refsKey][attr];

    if (!st || st.explicit === null) return null;

    if (lh.getAttr(el, attr) !== '') {
      st.explicit = null;
      return null;
    }

    return st;
  }

  // any change of the attribute drops the element a script set, so setters store it after writing the attribute
  lh.refChanged = (el, attr) => {
    const st = el[refsKey] && el[refsKey][attr];
    if (st) st.explicit = null;
  };

  function elementRef(proto, prop, attr, iface) {
    defGetter(proto, prop, function () {
      const st = explicitOf(this, attr);

      if (st !== null) {
        const e = st.explicit.deref();
        return e && inScope(this, e) ? e : null;
      }

      const v = lh.getAttr(this, attr);
      return v === null ? null : byIdIn(rootOf(this), v);
    }, function (v) {
      if (v === null || v === undefined) {
        refsOf(this, attr).explicit = null;
        attrRemove(this, attr);
        return;
      }

      if (!(v instanceof Element)) {
        throw new TypeError(`Failed to set the '${prop}' property on '${iface}': Failed to convert value to 'Element'.`);
      }

      attrSet(this, attr, '');
      refsOf(this, attr).explicit = new WeakRef(v);
    });
  }

  // the same frozen array while its elements don't change
  function elementsRef(proto, prop, attr, iface) {
    defGetter(proto, prop, function () {
      let elements = null;
      const st = explicitOf(this, attr);

      if (st !== null) {
        elements = [];

        for (const w of st.explicit) {
          const e = w.deref();
          if (e && inScope(this, e)) elements.push(e);
        }
      } else {
        const v = lh.getAttr(this, attr);
        if (v !== null) {
          const root = rootOf(this);
          elements = [];

          for (const id of splitSpaces(v)) {
            const e = byIdIn(root, id);
            if (e) elements.push(e);
          }
        }
      }

      const state = refsOf(this, attr);

      if (elements === null) {
        state.cached = null;
        return null;
      }

      const c = state.cached;
      if (c && c.length === elements.length && c.every((e, i) => e === elements[i])) return c;

      return (state.cached = Object.freeze(elements));
    }, function (v) {
      if (v === null || v === undefined) {
        refsOf(this, attr).explicit = null;
        attrRemove(this, attr);
        return;
      }

      if (typeof v !== 'object' || typeof v[Symbol.iterator] !== 'function') {
        throw new TypeError(
          `Failed to set the '${prop}' property on '${iface}': The provided value cannot be converted to a sequence.`
        );
      }

      const list = [];

      for (const e of v) {
        if (!(e instanceof Element)) {
          throw new TypeError(`Failed to set the '${prop}' property on '${iface}': Failed to convert value to 'Element'.`);
        }

        list.push(new WeakRef(e));
      }

      attrSet(this, attr, '');
      refsOf(this, attr).explicit = list;
    });
  }

  for (const [k, v] of Object.entries({
    ENTITY_REFERENCE_NODE: 5,
    ENTITY_NODE: 6,
    NOTATION_NODE: 12,
    DOCUMENT_POSITION_IMPLEMENTATION_SPECIFIC: 32
  })) {
    defProp(Node, k, { value: v, enumerable: true });
    defProp(Node.prototype, k, { value: v, enumerable: true });
  }

  const ariaStrings = ['Atomic', 'AutoComplete', 'BrailleLabel', 'BrailleRoleDescription', 'Busy', 'Checked', 'ColCount', 'ColIndex',
    'ColIndexText', 'ColSpan', 'Current', 'Description', 'Disabled', 'Expanded', 'HasPopup', 'Hidden', 'Invalid', 'KeyShortcuts', 'Label',
    'Level', 'Live', 'Modal', 'MultiLine', 'MultiSelectable', 'Orientation', 'Placeholder', 'PosInSet', 'Pressed', 'ReadOnly', 'Relevant',
    'Required', 'RoleDescription', 'RowCount', 'RowIndex', 'RowIndexText', 'RowSpan', 'Selected', 'SetSize', 'Sort', 'ValueMax',
    'ValueMin', 'ValueNow', 'ValueText'];

  for (const n of ariaStrings)
    nullableStr(Element.prototype, 'aria' + n, 'aria-' + n.toLowerCase());

  nullableStr(Element.prototype, 'role', 'role');

  elementRef(Element.prototype, 'ariaActiveDescendantElement', 'aria-activedescendant', 'Element');

  for (const n of ['Actions', 'Controls', 'DescribedBy', 'Details', 'ErrorMessage', 'FlowTo', 'LabelledBy'])
    elementsRef(Element.prototype, 'aria' + n + 'Elements', 'aria-' + n.toLowerCase(), 'Element');

  // no accessibility tree to announce to, so this only validates its arguments
  function ariaNotify(announcement) {
    if (arguments.length < 1) throw new TypeError("Failed to execute 'ariaNotify': 1 argument required, but only 0 present.");
  }

  defMethod(Element.prototype, 'ariaNotify', ariaNotify);
  tokenList(Element.prototype, 'part', 'part');

  defGetter(Element.prototype, 'currentCSSZoom', function () {
    if (!lh.connected(this) || lh.computedStyle(this, 'display') === 'none') return 1;

    let z = 1;

    for (let n = this; n && lh.nodeType(n) === 1; n = lh.parent(n)) {
      const v = parseFloat(lh.computedStyle(n, 'zoom'));
      if (v > 0) z *= v;
    }

    return z;
  });

  function shadowOptions(options) {
    const o = options && typeof options === 'object' ? options : {};
    return { serializable: !!o.serializableShadowRoots, roots: o.shadowRoots ? [...o.shadowRoots] : [] };
  }

  defMethod(Element.prototype, 'getHTML', function getHTML(options) {
    const shadows = shadowOptions(options);
    const out = [];

    if (this._shadow) serializeShadow(this._shadow, out, shadows);
    for (const c of lh.childrenNow(this))
      serialize(c, out, shadows);

    return out.join('');
  });

  defMethod(ShadowRoot.prototype, 'getHTML', function getHTML(options) {
    const shadows = shadowOptions(options);
    const out = [];

    for (const c of this.childNodes)
      serialize(c, out, shadows);

    return out.join('');
  });

  function shadowIncludingRoot(n) {
    let r = n.getRootNode();

    while (r instanceof ShadowRoot)
      r = r.host.getRootNode();

    return r;
  }

  // connectedMoveCallback replaces disconnectedCallback and connectedCallback
  function moveBefore(parent, node, child, iface) {
    const fail = (msg, name) => new DOMException(`Failed to execute 'moveBefore' on '${iface}': ${msg}`, name || 'HierarchyRequestError');

    if (!(node instanceof Node)) throw new TypeError(`Failed to execute 'moveBefore' on '${iface}': parameter 1 is not of type 'Node'.`);
    if (child !== null && child !== undefined && !(child instanceof Node)) {
      throw new TypeError(`Failed to execute 'moveBefore' on '${iface}': parameter 2 is not of type 'Node'.`);
    }

    child = child || null;

    if (shadowIncludingRoot(parent) !== shadowIncludingRoot(node)) {
      throw fail('State-preserving atomic move cannot be performed on nodes participating in an invalid hierarchy.');
    }

    for (let p = parent; p; p = p instanceof ShadowRoot ? p.host : p.parentNode)
      if (p === node) throw fail('The new child element contains the parent.');

    if (child !== null && child.parentNode !== parent) {
      throw fail('The node before which the new node is to be inserted is not a child of this node.', 'NotFoundError');
    }

    const t = node.nodeType;
    if (t !== 1 && t !== 3 && t !== 8) throw fail('May only move elements and character data');

    if (parent.nodeType === 9) throw fail('Only one element on document allowed.');

    if (child === node) child = node.nextSibling;

    // hidden during insertBefore, then called per element in tree order
    const movers = [];
    if (t === 1 && lh.customElementRegistry.size && lh.connected(node)) {
      for (const el of [node, ...node.querySelectorAll('*')])
        if (el._upgraded) movers.push(el);
    }

    const hidden = movers.map(el => [
      Object.getOwnPropertyDescriptor(el, 'connectedCallback'),
      Object.getOwnPropertyDescriptor(el, 'disconnectedCallback')
    ]);

    for (const el of movers) {
      defProp(el, 'connectedCallback', { value: undefined, configurable: true, writable: true });
      defProp(el, 'disconnectedCallback', { value: undefined, configurable: true, writable: true });
    }

    try {
      lh.movingKept(() => parent.insertBefore(node, child));
    } finally {
      movers.forEach((el, i) => {
        delete el.connectedCallback;
        delete el.disconnectedCallback;

        if (hidden[i][0]) defProp(el, 'connectedCallback', hidden[i][0]);
        if (hidden[i][1]) defProp(el, 'disconnectedCallback', hidden[i][1]);
      });
    }

    const call = (el, name) => {
      if (typeof el[name] === 'function') {
        try {
          el[name]();
        } catch (e) {
          lh.reportError(e);
        }
      }
    };

    for (const el of movers) {
      if (typeof el.connectedMoveCallback === 'function') call(el, 'connectedMoveCallback');
      else {
        call(el, 'disconnectedCallback');
        call(el, 'connectedCallback');
      }
    }
  }

  const needTwo = (iface, n) => {
    if (n < 2) throw new TypeError(`Failed to execute 'moveBefore' on '${iface}': 2 arguments required, but only ${n} present.`);
  };

  defMethod(Element.prototype, 'moveBefore', function moveBefore_(node, child) {
    needTwo('Element', arguments.length);
    moveBefore(this, node, child, 'Element');
  });

  defMethod(global.DocumentFragment.prototype, 'moveBefore', function moveBefore_(node, child) {
    needTwo('DocumentFragment', arguments.length);
    moveBefore(this, node, child, 'DocumentFragment');
  });

  defMethod(ShadowRoot.prototype, 'moveBefore', function moveBefore_(node, child) {
    needTwo('ShadowRoot', arguments.length);
    moveBefore(this, node, child, 'ShadowRoot');
  });

  for (const P of [Element.prototype, global.DocumentFragment.prototype, ShadowRoot.prototype])
    defProp(P.moveBefore, 'name', { value: 'moveBefore' });

  // matches Chrome: onbeforematch, onbeforexrselect, onsearch aren't markup attributes
  const newHandlers = ['animationcancel', 'beforetoggle', 'command', 'contentvisibilityautostatechange', 'contextlost', 'contextrestored',
    'pointerrawupdate', 'scrollsnapchange', 'scrollsnapchanging', 'webkitanimationend', 'webkitanimationiteration',
    'webkitanimationstart', 'webkittransitionend'];

  const noAttrHandlers = ['beforematch', 'beforexrselect'];

  // Element and Document only
  const elementHandlers = ['beforecopy', 'beforecut', 'beforepaste', 'webkitfullscreenchange', 'webkitfullscreenerror'];

  for (const proto of [HTMLElementProto, global.SVGElement.prototype]) {
    defineHandlers(proto, newHandlers, true);
    defineHandlers(proto, noAttrHandlers, false);
  }

  defineHandlers(Element.prototype, elementHandlers, true);
  defineHandlers(Element.prototype, ['search', 'fullscreenchange', 'fullscreenerror'], false);
  defineHandlers(global.HTMLInputElement.prototype, ['search'], true);

  const docProto = Object.getPrototypeOf(Object.getPrototypeOf(document));
  defineHandlers(docProto, [...newHandlers, ...noAttrHandlers, ...elementHandlers, 'search', 'freeze', 'resume', 'prerenderingchange',
    'pointerlockerror'], false);

  if (global.HTMLCanvasElement) defineHandlers(global.HTMLCanvasElement.prototype, ['paint', 'elementgeometryupdate'], false);
  if (global.HTMLVideoElement) defineHandlers(global.HTMLVideoElement.prototype, ['enterpictureinpicture', 'leavepictureinpicture'], true);

  // matches Chrome: <body>'s own, not the window's
  defineHandlers(global.HTMLBodyElement.prototype, ['gamepadconnected', 'gamepaddisconnected'], true);

  // window handlers take their place in listener order when set
  function windowHandlers(names) {
    for (const n of names) {
      if (Object.prototype.hasOwnProperty.call(global, 'on' + n)) continue;

      const type = handlerTypes[n] || n;
      let handler = null;

      const { get, set } = Object.getOwnPropertyDescriptor({
        get ['on' + n]() { return handler; },
        set ['on' + n](v) {
          handler = typeof v === 'function' ? v : null;
          handlerSlot(global, type, handler !== null);
        }
      }, 'on' + n);

      defProp(global, 'on' + n, { get, set, configurable: true, enumerable: true });
    }
  }

  if (!inWorker) {
    windowHandlers([...newHandlers, ...noAttrHandlers, 'auxclick', 'beforeinput', 'cancel', 'canplay', 'canplaythrough', 'close',
      'cuechange', 'deviceorientationabsolute', 'drag', 'dragend', 'dragenter', 'dragleave', 'dragover', 'dragstart', 'drop',
      'durationchange', 'emptied', 'ended', 'formdata', 'gamepaddisconnected', 'gotpointercapture', 'invalid', 'loadeddata',
      'loadedmetadata', 'loadstart', 'lostpointercapture', 'mouseenter', 'mouseleave', 'mousewheel', 'pause', 'play', 'playing',
      'pointercancel', 'pointerenter', 'pointerleave', 'pointerout', 'pointerover', 'progress', 'ratechange', 'reset', 'scrollend',
      'search', 'securitypolicyviolation', 'seeked', 'seeking', 'select', 'selectionchange', 'selectstart', 'slotchange', 'stalled',
      'suspend', 'timeupdate', 'toggle', 'transitioncancel', 'transitionrun', 'transitionstart', 'volumechange', 'waiting']);
  }

  const framesetP = global.HTMLFrameSetElement.prototype;

  for (const n of ['afterprint', 'beforeprint', 'beforeunload', 'blur', 'error', 'focus', 'hashchange', 'languagechange', 'load',
    'message', 'messageerror', 'offline', 'online', 'pagehide', 'pageshow', 'popstate', 'rejectionhandled', 'resize', 'scroll', 'storage',
    'unhandledrejection', 'unload']) {
    defGetter(framesetP, 'on' + n, function () { return global['on' + n]; }, function (v) { global['on' + n] = v; });
  }

  defineHandlers(framesetP, ['gamepadconnected', 'gamepaddisconnected'], true);
  str(framesetP, 'cols');
  str(framesetP, 'rows');

  for (const [k, v] of Object.entries({ NONE: 0, CAPTURING_PHASE: 1, AT_TARGET: 2, BUBBLING_PHASE: 3 }))
    defProp(Event.prototype, k, { value: v, enumerable: true });

  for (const [k, v] of Object.entries({
    DOM_KEY_LOCATION_STANDARD: 0,
    DOM_KEY_LOCATION_LEFT: 1,
    DOM_KEY_LOCATION_RIGHT: 2,
    DOM_KEY_LOCATION_NUMPAD: 3
  })) {
    defProp(KeyboardEvent, k, { value: v, enumerable: true });
    defProp(KeyboardEvent.prototype, k, { value: v, enumerable: true });
  }

  const needType = (iface, method, n) => {
    if (n < 1) throw new TypeError(`Failed to execute '${method}' on '${iface}': 1 argument required, but only 0 present.`);
  };

  // no-op during dispatch
  function initEvent(ev, type, bubbles, cancelable) {
    if (ev._path) return false;

    lh.ro(ev, 'type').type = String(type);
    lh.ro(ev, 'bubbles').bubbles = !!bubbles;
    lh.ro(ev, 'cancelable').cancelable = !!cancelable;

    ev._stop = ev._stopImmediate = false;
    lh.ro(ev, 'defaultPrevented').defaultPrevented = false;
    lh.ro(ev, 'target').target = null;

    return true;
  }

  defMethod(Event.prototype, 'initEvent', {
    initEvent(type) {
      needType('Event', 'initEvent', arguments.length);

      initEvent(this, type, arguments[1], arguments[2]);
    }
  }.initEvent);

  defMethod(UIEvent.prototype, 'initUIEvent', {
    initUIEvent(type) {
      needType('UIEvent', 'initUIEvent', arguments.length);

      if (!initEvent(this, type, arguments[1], arguments[2])) return;

      lh.ro(this, 'view').view = arguments[3] || null;
      lh.ro(this, 'detail').detail = arguments[4] | 0;
    }
  }.initUIEvent);

  defMethod(MouseEvent.prototype, 'initMouseEvent', {
    initMouseEvent(type) {
      needType('MouseEvent', 'initMouseEvent', arguments.length);
      const a = arguments;

      if (!initEvent(this, type, a[1], a[2])) return;

      lh.ro(this, 'view').view = a[3] || null;
      lh.ro(this, 'detail').detail = a[4] | 0;
      lh.ro(this, 'screenX').screenX = a[5] | 0;
      lh.ro(this, 'screenY').screenY = a[6] | 0;
      lh.ro(this, 'clientX').clientX = lh.ro(this, 'x').x = a[7] | 0;
      lh.ro(this, 'clientY').clientY = lh.ro(this, 'y').y = a[8] | 0;
      this._pageX = this._pageY = null;

      lh.ro(this, 'ctrlKey').ctrlKey = !!a[9];
      lh.ro(this, 'altKey').altKey = !!a[10];
      lh.ro(this, 'shiftKey').shiftKey = !!a[11];
      lh.ro(this, 'metaKey').metaKey = !!a[12];

      lh.ro(this, 'button').button = (a[13] << 16) >> 16;
      lh.ro(this, 'relatedTarget').relatedTarget = a[14] || null;
    }
  }.initMouseEvent);

  // matches Chrome: the 5th argument doesn't set key
  defMethod(KeyboardEvent.prototype, 'initKeyboardEvent', {
    initKeyboardEvent(type) {
      needType('KeyboardEvent', 'initKeyboardEvent', arguments.length);
      const a = arguments;

      if (!initEvent(this, type, a[1], a[2])) return;

      lh.ro(this, 'view').view = a[3] || null;
      lh.ro(this, 'location').location = a[5] >>> 0;

      lh.ro(this, 'ctrlKey').ctrlKey = !!a[6];
      lh.ro(this, 'altKey').altKey = !!a[7];
      lh.ro(this, 'shiftKey').shiftKey = !!a[8];
      lh.ro(this, 'metaKey').metaKey = !!a[9];
    }
  }.initKeyboardEvent);

  // layers: positioned, transformed, translucent or clipping boxes; null for the root
  // (its left and top in the viewport; read through nothing a page can see, like the event's fields)
  function layerBox(target) {
    let n = target && lh.nodeTypeOf(target) === 3 ? lh.parent(target) : target;

    for (; n && lh.nodeTypeOf(n) === 1 && n !== lh.root(); n = lh.parent(n)) {
      if (
        lh.computedStyle(n, 'position') !== 'static' ||
        lh.computedStyle(n, 'transform') !== 'none' ||
        parseFloat(lh.computedStyle(n, 'opacity')) < 1 ||
        lh.computedStyle(n, 'overflow-x') !== 'visible' ||
        lh.computedStyle(n, 'overflow-y') !== 'visible'
      ) {
        const r = lh.rect(n, true);
        const vp = lh.viewport();

        return [r[0] - vp[2], r[1] - vp[3]];
      }
    }

    return null;
  }

  function layerOf(ev, k) {
    const t = lh.mouseField(ev, 'target');
    const r = t && lh.nodeTypeOf(t) > 0 && lh.connected(t) ? layerBox(t) : null;

    return Math.floor(r
      ? lh.mouseField(ev, k === 'x' ? 'clientX' : 'clientY') - r[k === 'x' ? 0 : 1]
      : lh.mousePage(ev, k));
  }

  defGetter(MouseEvent.prototype, 'layerX', function () { return layerOf(this, 'x'); });
  defGetter(MouseEvent.prototype, 'layerY', function () { return layerOf(this, 'y'); });

  // fromElement is the target for mouseout/mouseleave and relatedTarget otherwise; toElement is the reverse
  const outTypes = new Set(['mouseout', 'mouseleave']);

  defGetter(MouseEvent.prototype, 'fromElement', function () {
    const n = outTypes.has(this.type) ? this.target : this.relatedTarget;

    return n && typeof n.nodeType === 'number' ? n : null;
  });

  defGetter(MouseEvent.prototype, 'toElement', function () {
    const n = outTypes.has(this.type) ? this.relatedTarget : this.target;

    return n && typeof n.nodeType === 'number' ? n : null;
  });

  const capsKey = lh.privateSymbol('caps');

  class InputDeviceCapabilities {
    constructor(init) {
      this[capsKey] = !!(init && init.firesTouchEvents);
    }

    get firesTouchEvents() { return this[capsKey]; }
  }

  defProp(InputDeviceCapabilities.prototype, Symbol.toStringTag, { value: 'InputDeviceCapabilities', configurable: true });

  let mouseCaps = null;
  let touchCaps = null;

  defGetter(UIEvent.prototype, 'sourceCapabilities', function () {
    if (this._caps !== undefined) return this._caps;
    if (!this.isTrusted) return null;

    if (global.TouchEvent && this instanceof global.TouchEvent) {
      return touchCaps || (touchCaps = new InputDeviceCapabilities({ firesTouchEvents: true }));
    }

    if (this instanceof MouseEvent || this instanceof KeyboardEvent) {
      return mouseCaps || (mouseCaps = new InputDeviceCapabilities({ firesTouchEvents: false }));
    }

    return null;
  });

  if (!inWorker) defProp(global, 'InputDeviceCapabilities', { value: InputDeviceCapabilities, writable: true, configurable: true });

  // these form controls inherit autocapitalize and autocorrect from their form owner
  const inheritingTags = new Set(['button', 'fieldset', 'input', 'output', 'select', 'textarea']);

  function formOwnerOf(el) {
    return inheritingTags.has(el.localName) ? el.form || null : null;
  }

  // matches Chrome: off and none are "none", unknown values "sentences"
  function autocapitalizeOf(v) {
    if (v === null || v === '') return '';

    v = v.toLowerCase();
    return v === 'off' || v === 'none' ? 'none' : v === 'characters' || v === 'words' ? v : 'sentences';
  }

  defGetter(HTMLElementProto, 'autocapitalize', function () {
    let v = lh.getAttr(this, 'autocapitalize');

    if (v === null) {
      const f = formOwnerOf(this);
      if (f) v = lh.getAttr(f, 'autocapitalize');
    }

    return autocapitalizeOf(v);
  }, function (v) {
    attrSet(this, 'autocapitalize', String(v));
  });

  defGetter(HTMLElementProto, 'autocorrect', function () {
    if (this.localName === 'input' && ['url', 'email', 'password'].includes(this.type)) return false;

    const state = el => {
      const v = lh.getAttr(el, 'autocorrect');
      if (v === null) return null;

      const k = v.toLowerCase();
      return k === 'off' ? false : k === 'on' || k === '' ? true : null;
    };

    let s = state(this);
    if (s === null) {
      const f = formOwnerOf(this);
      if (f) s = state(f);
    }

    return s !== false;
  }, function (v) {
    attrSet(this, 'autocorrect', v ? 'on' : 'off');
  });

  defGetter(HTMLElementProto, 'writingSuggestions', function () {
    for (let n = this; n && n.nodeType === 1; n = lh.lightParent(n)) {
      const v = lh.getAttr(n, 'writingsuggestions');
      if (v === null) continue;

      const k = v.toLowerCase();
      if (k === 'false') return 'false';
      if (k === 'true' || k === '') return 'true';
    }

    return 'true';
  }, function (v) {
    attrSet(this, 'writingsuggestions', String(v));
  });

  enumAttr(HTMLElementProto, 'virtualKeyboardPolicy', 'virtualkeyboardpolicy', ['auto', 'manual'], '', '');

  const P = name => global[name] && global[name].prototype;

  for (const n of ['HTMLDivElement', 'HTMLParagraphElement', 'HTMLHeadingElement', 'HTMLLegendElement', 'HTMLTableCaptionElement',
    'HTMLImageElement', 'HTMLInputElement', 'HTMLIFrameElement', 'HTMLEmbedElement', 'HTMLObjectElement', 'HTMLHRElement',
    'HTMLTableElement', 'HTMLTableCellElement', 'HTMLTableColElement', 'HTMLTableRowElement', 'HTMLTableSectionElement'])
    str(P(n), 'align');

  {
    const hr = P('HTMLHRElement');
    str(hr, 'color');
    str(hr, 'size');
    str(hr, 'width');
    bool(hr, 'noShade');

    str(P('HTMLBRElement'), 'clear');

    for (const n of ['HTMLDListElement', 'HTMLMenuElement', 'HTMLOListElement', 'HTMLUListElement'])
      bool(P(n), 'compact');

    for (const n of ['HTMLOListElement', 'HTMLUListElement', 'HTMLLIElement'])
      str(P(n), 'type');

    long(P('HTMLPreElement'), 'width', 'width', 0);

    url(P('HTMLQuoteElement'), 'cite');
    url(P('HTMLModElement'), 'cite');
    str(P('HTMLModElement'), 'dateTime');

    const font = P('HTMLFontElement');
    str(font, 'color', 'color', true);
    str(font, 'face');
    str(font, 'size');

    str(P('HTMLHtmlElement'), 'version');
    str(P('HTMLMetaElement'), 'scheme');

    const bodyP = global.HTMLBodyElement.prototype;
    str(bodyP, 'text', 'text', true);
    str(bodyP, 'link', 'link', true);
    str(bodyP, 'vLink', 'vlink', true);
    str(bodyP, 'aLink', 'alink', true);
    str(bodyP, 'bgColor', 'bgcolor', true);
    str(bodyP, 'background');

    const img = P('HTMLImageElement');
    str(img, 'border', 'border', true);
    unsigned(img, 'hspace', 'hspace', 0);
    unsigned(img, 'vspace', 'vspace', 0);
    url(img, 'longDesc');
    url(img, 'lowsrc');
    str(img, 'name');

    const priorities = ['high', 'low', 'auto'];

    for (const n of ['HTMLImageElement', 'HTMLLinkElement', 'HTMLScriptElement'])
      enumAttr(P(n), 'fetchPriority', 'fetchpriority', priorities, 'auto', 'auto');

    enumAttr(P('HTMLImageElement'), 'loading', 'loading', ['lazy', 'eager'], 'auto', 'auto');
    enumAttr(P('HTMLImageElement'), 'decoding', 'decoding', ['sync', 'async', 'auto'], 'auto', 'auto');

    // an empty preload means auto; without the attribute the browser loads the metadata
    defGetter(P('HTMLMediaElement'), 'preload', function () {
      const v = lh.getAttr(this, 'preload');
      if (v === null) return 'metadata';

      const k = v.toLowerCase();
      return k === '' ? 'auto' : k === 'none' || k === 'auto' ? k : 'metadata';
    }, function (v) {
      attrSet(this, 'preload', String(v));
    });

    const a = P('HTMLAnchorElement');
    for (const n of ['charset', 'coords', 'rev', 'shape'])
      str(a, n);

    str(a, 'hrefTranslate');
    defGetter(a, 'text', function () { return this.textContent; }, function (v) { this.textContent = v; });

    bool(P('HTMLAreaElement'), 'noHref');

    const link = P('HTMLLinkElement');
    str(link, 'charset');
    str(link, 'rev');
    str(link, 'target');

    const script = P('HTMLScriptElement');
    str(script, 'event');
    str(script, 'htmlFor', 'for');

    str(P('HTMLStyleElement'), 'type');

    const source = P('HTMLSourceElement');
    unsigned(source, 'width', 'width', 0);
    unsigned(source, 'height', 'height', 0);

    str(P('HTMLSlotElement'), 'name');

    const form = P('HTMLFormElement');
    str(form, 'rel');
    tokenList(form, 'relList', 'rel');

    const map = P('HTMLMapElement');
    str(map, 'name');

    defGetter(map, 'areas', function () { return lh.ownList(this, 'areas', () => [...this.querySelectorAll('area')]); });

    const tpl = P('HTMLTemplateElement');
    enumAttr(tpl, 'shadowRootMode', 'shadowrootmode', ['open', 'closed'], '', '');
    bool(tpl, 'shadowRootDelegatesFocus');
    bool(tpl, 'shadowRootClonable');
    bool(tpl, 'shadowRootSerializable');
  }

  {
    const t = P('HTMLTableElement');
    str(t, 'bgColor', 'bgcolor', true);
    str(t, 'border');
    str(t, 'cellPadding', 'cellpadding', true);
    str(t, 'cellSpacing', 'cellspacing', true);
    str(t, 'frame');
    str(t, 'rules');
    str(t, 'summary');
    str(t, 'width');

    const child = (el, tag) => {
      for (let c = el.firstElementChild; c; c = c.nextElementSibling)
        if (c.localName === tag) return c;
      return null;
    };

    defMethod(t, 'createTFoot', function createTFoot() {
      return child(this, 'tfoot') || this.appendChild(document.createElement('tfoot'));
    });

    defMethod(t, 'deleteTFoot', function deleteTFoot() {
      const f = child(this, 'tfoot');
      if (f) f.remove();
    });

    defMethod(t, 'deleteCaption', function deleteCaption() {
      const c = child(this, 'caption');
      if (c) c.remove();
    });

    const cell = P('HTMLTableCellElement');
    str(cell, 'axis');
    str(cell, 'bgColor', 'bgcolor', true);
    str(cell, 'height');
    bool(cell, 'noWrap');
    str(cell, 'width');

    for (const p of [cell, P('HTMLTableColElement'), P('HTMLTableRowElement'), P('HTMLTableSectionElement')]) {
      str(p, 'ch', 'char');
      str(p, 'chOff', 'charoff');
      str(p, 'vAlign', 'valign');
    }

    str(P('HTMLTableColElement'), 'width');
    str(P('HTMLTableRowElement'), 'bgColor', 'bgcolor', true);
  }

  {
    const f = P('HTMLIFrameElement');
    bool(f, 'allowFullscreen');
    str(f, 'frameBorder');
    url(f, 'longDesc');
    str(f, 'marginHeight', 'marginheight', true);
    str(f, 'marginWidth', 'marginwidth', true);
    str(f, 'scrolling');

    // src is a URL (absolute), sandbox a DOMTokenList: Google's sign-in calls sandbox.supports() before it sets the
    // src of its CheckConnection frame, and with a string there the frame never loaded
    url(f, 'src');
    tokenList(f, 'sandbox', 'sandbox', ['allow-downloads', 'allow-forms', 'allow-modals', 'allow-orientation-lock', 'allow-pointer-lock',
      'allow-popups', 'allow-popups-to-escape-sandbox', 'allow-presentation', 'allow-same-origin', 'allow-scripts',
      'allow-storage-access-by-user-activation', 'allow-top-navigation', 'allow-top-navigation-by-user-activation',
      'allow-top-navigation-to-custom-protocols']);

    bool(f, 'credentialless');
    str(f, 'csp');

    const e = P('HTMLEmbedElement');
    url(e, 'src');
    str(e, 'type');
    str(e, 'name');
    str(e, 'width');
    str(e, 'height');

    defMethod(e, 'getSVGDocument', function getSVGDocument() { return null; });

    const o = P('HTMLObjectElement');
    for (const n of ['archive', 'code', 'height', 'name', 'standby', 'type', 'width'])
      str(o, n);

    str(o, 'border', 'border', true);
    url(o, 'codeBase');
    str(o, 'codeType');
    url(o, 'data');
    bool(o, 'declare');
    str(o, 'useMap');
    unsigned(o, 'hspace', 'hspace', 0);
    unsigned(o, 'vspace', 'vspace', 0);

    defMethod(o, 'getSVGDocument', function getSVGDocument() { return null; });
    if (!('form' in o)) defGetter(o, 'form', function () { return this.closest('form'); });

    const m = P('HTMLMarqueeElement');
    str(m, 'behavior');
    str(m, 'bgColor');
    str(m, 'direction');
    str(m, 'height');
    str(m, 'width');
    bool(m, 'trueSpeed');

    unsigned(m, 'hspace', 'hspace', 0);
    unsigned(m, 'vspace', 'vspace', 0);

    long(m, 'loop', 'loop', -1);

    unsigned(m, 'scrollAmount', 'scrollamount', 6);
    unsigned(m, 'scrollDelay', 'scrolldelay', 85);

    if (global.HTMLMediaElement) {
      tokenList(global.HTMLMediaElement.prototype, 'controlsList', 'controlslist', [
        'nodownload',
        'nofullscreen',
        'noplaybackrate',
        'noremoteplayback'
      ]);
    }
  }

  {
    const m = P('HTMLMeterElement');

    const num = (el, attr) => {
      const v = lh.getAttr(el, attr);
      const n = v === null ? NaN : parseFloat(v);
      return isFinite(n) ? n : null;
    };

    const range = el => {
      const min = num(el, 'min') ?? 0;
      let max = num(el, 'max') ?? 1;

      if (max < min) max = min;

      return [min, max];
    };

    const low = el => {
      const [min, max] = range(el);
      const l = num(el, 'low') ?? min;

      return Math.min(Math.max(l, min), max);
    };

    // WebIDL double: a non-finite value throws
    const dbl = v => {
      v = +v;
      if (!isFinite(v)) throw new TypeError("The provided double value is non-finite.");

      return String(v);
    };

    defGetter(m, 'min', function () { return range(this)[0]; }, function (v) { attrSet(this, 'min', dbl(v)); });
    defGetter(m, 'max', function () { return range(this)[1]; }, function (v) { attrSet(this, 'max', dbl(v)); });

    defGetter(m, 'value', function () {
      const [min, max] = range(this);
      return Math.min(Math.max(num(this, 'value') ?? 0, min), max);
    }, function (v) {
      attrSet(this, 'value', dbl(v));
    });

    defGetter(m, 'low', function () { return low(this); }, function (v) { attrSet(this, 'low', dbl(v)); });

    defGetter(m, 'high', function () {
      const [, max] = range(this);

      const l = low(this);
      const h = num(this, 'high') ?? max;

      return Math.min(Math.max(h, l), max);
    }, function (v) {
      attrSet(this, 'high', dbl(v));
    });

    defGetter(m, 'optimum', function () {
      const [min, max] = range(this);
      const o = num(this, 'optimum') ?? (min + max) / 2;

      return Math.min(Math.max(o, min), max);
    }, function (v) {
      attrSet(this, 'optimum', dbl(v));
    });

    const p = P('HTMLProgressElement');

    const pmax = el => {
      const n = num(el, 'max');
      return n !== null && n > 0 ? n : 1;
    };

    // the value is clamped to [0, max]; a max that isn't positive is ignored
    defGetter(p, 'max', function () {
      return pmax(this);
    }, function (v) {
      v = dbl(v);

      if (+v > 0) attrSet(this, 'max', v);
    });

    defGetter(p, 'value', function () {
      const n = num(this, 'value');

      return n === null || n < 0 ? 0 : Math.min(n, pmax(this));
    }, function (v) {
      attrSet(this, 'value', dbl(v));
    });

    defGetter(p, 'position', function () { return lh.getAttr(this, 'value') === null ? -1 : this.value / this.max; });
  }

  for (const C of [P('HTMLInputElement'), P('HTMLButtonElement')]) {
    defGetter(C, 'formAction', function () {
      const v = lh.getAttr(this, 'formaction');
      return v === null || v === '' ? document.URL : resolveUrl(v);
    }, function (v) {
      attrSet(this, 'formaction', String(v));
    });

    enumAttr(
      C,
      'formEnctype',
      'formenctype',
      ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'],
      '',
      'application/x-www-form-urlencoded'
    );
    enumAttr(C, 'formMethod', 'formmethod', ['get', 'post', 'dialog'], '', 'get');
    bool(C, 'formNoValidate');
    str(C, 'formTarget');

    enumAttr(C, 'popoverTargetAction', 'popovertargetaction', ['toggle', 'show', 'hide'], 'toggle', 'toggle');
    elementRef(C, 'popoverTargetElement', 'popovertarget', C === P('HTMLInputElement') ? 'HTMLInputElement' : 'HTMLButtonElement');
  }

  {
    const input = P('HTMLInputElement');
    str(input, 'useMap');
    bool(input, 'incremental');

    for (const [prop, i] of [['width', 2], ['height', 3]]) {
      defGetter(input, prop, function () {
        if (this.type !== 'image') return 0;

        if (lh.connected(this) && lh.computedStyle(this, 'display') !== 'none') return Math.round(lh.rect(this)[i]);

        const n = parseLong(lh.getAttr(this, prop));
        return n === null || n < 0 ? 0 : n;
      }, function (v) {
        let n = Number(v) >>> 0;
        if (n > 2147483647) n = 0;

        attrSet(this, prop, String(n));
      });
    }

    const noEntries = Object.freeze([]);
    defGetter(input, 'webkitEntries', function () { return noEntries; });

    const button = P('HTMLButtonElement');
    elementRef(button, 'commandForElement', 'commandfor', 'HTMLButtonElement');

    const commands = ['toggle-popover', 'show-popover', 'hide-popover', 'close', 'request-close', 'show-modal'];

    defGetter(button, 'command', function () {
      const v = lh.getAttr(this, 'command');
      if (v === null) return '';
      if (v.startsWith('--')) return v;

      const k = v.toLowerCase();
      return commands.includes(k) ? k : '';
    }, function (v) {
      attrSet(this, 'command', String(v));
    });
  }

  {
    const S = global.SVGElement.prototype;

    defGetter(S, 'tabIndex', function () {
      const n = parseLong(lh.getAttr(this, 'tabindex'));
      return n !== null ? n : this.localName === 'a' ? 0 : -1;
    }, function (v) {
      attrSet(this, 'tabindex', String(Number(v) | 0));
    });

    bool(S, 'autofocus');

    defGetter(S, 'nonce', function () {
      return lh.getAttr(this, 'nonce') || '';
    }, function (v) {
      lh.setAttr(this, 'nonce', String(v));
    });
  }

  function bodyOf(doc) {
    const b = doc.body;
    return b && b.localName === 'body' ? b : null;
  }

  for (const [prop, attr] of [
    ['fgColor', 'text'],
    ['linkColor', 'link'],
    ['vlinkColor', 'vlink'],
    ['alinkColor', 'alink'],
    ['bgColor', 'bgcolor']
  ]) {
    defGetter(docProto, prop, function () {
      const b = bodyOf(this);
      return b ? lh.getAttr(b, attr) || '' : '';
    }, function (v) {
      const b = bodyOf(this);
      if (b) b.setAttribute(attr, v === null ? '' : String(v));
    });
  }

  let xmlStandalone = false;

  defGetter(docProto, 'applets', function () { return lh.ownList(document, 'applets', () => []); });
  defGetter(docProto, 'xmlVersion', function () { return null; }, function () { });
  defGetter(docProto, 'xmlEncoding', function () { return null; });
  defGetter(docProto, 'xmlStandalone', function () { return xmlStandalone; }, function (v) { xmlStandalone = !!v; });

  defGetter(docProto, 'rootElement', function () { return null; });

  defGetter(docProto, 'webkitHidden', function () { return this.hidden; });
  defGetter(docProto, 'webkitVisibilityState', function () { return this.visibilityState; });
  defGetter(docProto, 'wasDiscarded', function () { return false; });
  defGetter(docProto, 'prerendering', function () { return false; });

  for (const n of ['captureEvents', 'releaseEvents', 'clear'])
    defMethod(docProto, n, { [n]() { } }[n]);

  if (!('queryCommandIndeterm' in docProto)) defMethod(docProto, 'queryCommandIndeterm', function queryCommandIndeterm() { return false; });
  defMethod(docProto, 'ariaNotify', ariaNotify);

  defMethod(docProto, 'moveBefore', function moveBefore_(node, child) {
    needTwo('Document', arguments.length);
    moveBefore(this, node, child, 'Document');
  });

  defProp(docProto.moveBefore, 'name', { value: 'moveBefore' });

  // the engine's root can't be replaced, so only the current element and doctype are accepted
  defMethod(docProto, 'replaceChildren', function replaceChildren(...nodes) {
    if (lh.xmlReplaceChildren(this, nodes)) return;

    const fail = (msg, name) => new DOMException(
      "Failed to execute 'replaceChildren' on 'Document': " + msg,
      name || 'HierarchyRequestError'
    );

    let elements = 0;
    let doctypes = 0;
    let same = true;
    const flat = [];

    for (const n of nodes) {
      if (n instanceof Node && n.nodeType === 11) flat.push(...n.childNodes);
      else flat.push(n);
    }

    for (const n of flat) {
      if (typeof n === 'string' || (n instanceof Node && n.nodeType === 3)) {
        throw fail("Nodes of type '#text' may not be inserted inside nodes of type '#document'.");
      }

      if (n instanceof global.DocumentType) {
        if (++doctypes > 1) throw fail('Only one doctype on document allowed.');
        if (n !== this.doctype) same = false;
        continue;
      }

      if (!(n instanceof Node)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'replaceChildren' on 'Document': ",
          "parameter is not of type 'Node'."
        );
      }

      if (n.nodeType === 1) {
        if (++elements > 1) throw fail('Only one element on document allowed.');
        if (n !== this.documentElement) same = false;
        continue;
      }

      same = false;
    }

    if (!same || elements === 0) throw fail('The document element of this document cannot be replaced.', 'NotSupportedError');
  });

  if (global.Selection) {
    const S = global.Selection.prototype;
    for (const [old, now] of [
      ['baseNode', 'anchorNode'],
      ['baseOffset', 'anchorOffset'],
      ['extentNode', 'focusNode'],
      ['extentOffset', 'focusOffset']
    ]) {
      const d = Object.getOwnPropertyDescriptor(S, now);
      if (d && d.get) defGetter(S, old, d.get);
    }
  }

  const illegal = () => { throw new TypeError('Illegal constructor'); };

  function eventTargetIface(name, members) {
    // Chrome's message names the interface
    const C = {
      [name]: class extends global.EventTarget {
        constructor() {
          super();
          throw new TypeError("Failed to construct '" + name + "': Illegal constructor");
        }
      }
    }[name];

    if (members) {
      for (const d of Object.entries(Object.getOwnPropertyDescriptors(members)))
        defProp(C.prototype, d[0], Object.assign(d[1], { enumerable: true }));
    }

    defProp(C.prototype, Symbol.toStringTag, { value: name, configurable: true });

    return C;
  }

  function adoptTarget(obj, C) {
    if (!obj) return;

    Object.setPrototypeOf(obj, C.prototype);

    for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent'])
      if (Object.prototype.hasOwnProperty.call(obj, k)) delete obj[k];
  }

  if (!inWorker && global.Screen && global.screen) {
    Object.setPrototypeOf(global.Screen.prototype, global.EventTarget.prototype);
    Object.setPrototypeOf(global.Screen, global.EventTarget);

    defGetter(global.Screen.prototype, 'isExtended', function () { return false; });
    defineHandlers(global.Screen.prototype, ['change'], false);
  }

  if (!inWorker) {
    // no pinch zoom, so the visual viewport equals the layout viewport
    const VisualViewport = eventTargetIface('VisualViewport', {
      get width() { return lh.viewport(false)[0]; },
      get height() { return lh.viewport(false)[1]; },
      get offsetLeft() { return 0; },
      get offsetTop() { return 0; },
      get pageLeft() { return lh.viewport()[2]; },
      get pageTop() { return lh.viewport()[3]; },
      get scale() { return 1; },
    });
    defineHandlers(VisualViewport.prototype, ['resize', 'scroll', 'scrollend'], false);

    const viewport = Object.create(VisualViewport.prototype);

    defGetter(global, 'visualViewport', () => viewport);
    defProp(global, 'VisualViewport', { value: VisualViewport, writable: true, configurable: true });

    lh.viewportResized = () => { lh.dispatch(viewport, lh.trust(new Event('resize'))); };

    const clip = global.navigator && global.navigator.clipboard;
    if (clip) {
      const Clipboard = eventTargetIface('Clipboard');
      adoptTarget(clip, Clipboard);

      defProp(global, 'Clipboard', { value: Clipboard, writable: true, configurable: true });
    }
  }

  if (global.performance && Object.getPrototypeOf(global.performance) === Object.prototype) {
    const Performance = eventTargetIface('Performance');
    adoptTarget(global.performance, Performance);

    delete global.performance.onresourcetimingbufferfull;
    defineHandlers(Performance.prototype, ['resourcetimingbufferfull'], false);

    defProp(global, 'Performance', { value: Performance, writable: true, configurable: true });
  }

  // navigator's helper objects start as plain literals; Chrome's are interface instances with nothing of their own
  function moveToPrototype(obj, proto) {
    for (const k of Reflect.ownKeys(obj)) {
      const d = Object.getOwnPropertyDescriptor(obj, k);
      delete obj[k];

      if (Object.prototype.hasOwnProperty.call(proto, k)) continue;

      if (typeof d.value === 'function' || d.get || d.set) {
        defProp(proto, k, Object.assign(d, { enumerable: true, configurable: true }));
      } else {
        // these objects are one per realm, so the value can live in the accessor
        let v = d.value;
        const writable = d.writable;

        defProp(proto, k, {
          get() { return v; },
          set(x) {
            if (writable) v = x;
          },
          enumerable: true,
          configurable: true
        });
      }
    }
  }

  const navigatorParts = [
    ['geolocation', 'Geolocation', false, true],
    ['permissions', 'Permissions', false, true],
    ['connection', 'NetworkInformation', true, true],
    ['storage', 'StorageManager', false, true],
    ['userAgentData', 'NavigatorUAData', false, true],
    ['locks', 'LockManager', false, true],
    ['mediaSession', 'MediaSession', false, true],
    ['wakeLock', 'WakeLock', false, true],
    ['webkitTemporaryStorage', 'DeprecatedStorageQuota', false, false],
    ['webkitPersistentStorage', 'DeprecatedStorageQuota', false, false],
  ];
  const madeParts = {};
  for (const [key, name, target, exposed] of navigatorParts) {
    const obj = global.navigator && global.navigator[key];
    if (!obj || typeof obj !== 'object' || Object.getPrototypeOf(obj) !== Object.prototype) continue;

    // a shared class would share the first object's methods, and the two quota objects answer differently
    let C = exposed ? madeParts[name] : null;
    if (!C) {
      C = madeParts[name] = target ? eventTargetIface(name) : {
        [name]: class {
          constructor() {
            illegal();
          }
        }
      }[name];

      if (!target) defProp(C.prototype, Symbol.toStringTag, { value: name, configurable: true });
      if (exposed) defProp(global, name, { value: C, writable: true, configurable: true });
    }

    for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent'])
      if (target) delete obj[k];

    Object.setPrototypeOf(obj, C.prototype);
    moveToPrototype(obj, C.prototype);
  }

  const clipboard = global.navigator && global.navigator.clipboard;
  if (clipboard && global.Clipboard && Object.getPrototypeOf(clipboard) === global.Clipboard.prototype) {
    moveToPrototype(clipboard, global.Clipboard.prototype);
  }
})(globalThis);
