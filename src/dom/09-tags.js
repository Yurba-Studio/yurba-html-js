// Missing interface globals and Symbol.toStringTag on web API prototypes.
(function (global) {
  'use strict';
  const illegal = () => { throw new TypeError('Illegal constructor'); };

  function iface(name, Base, init) {
    if (global[name] !== undefined) return;
    const C = Base
      ? class extends Base {
        constructor(...a) {
          if (!init) illegal();
          super(...a);
          init.apply(this, a);
        }
      }
      : class {
        constructor(...a) {
          if (init) init.apply(this, a);
          else if (new.target === C) illegal();
        }
      };

    Object.defineProperty(C, 'name', { value: name });
    Object.defineProperty(global, name, { value: C, writable: true, configurable: true });
  }

  function adopt(name, obj) {
    iface(name);
    try {
      if (obj && Object.getPrototypeOf(obj) === Object.prototype) Object.setPrototypeOf(obj, global[name].prototype);
    } catch (e) { }
  }

  if (global.document) {
    iface('CDATASection', global.Text, null);
    iface('ProcessingInstruction', global.CharacterData, null);
    Object.defineProperty(global.ProcessingInstruction.prototype, 'target', {
      get() { return this.nodeName; },
      enumerable: true,
      configurable: true
    });
    global.__yh.dataClasses = { 4: global.CDATASection, 7: global.ProcessingInstruction };

    iface('AbstractRange');

    iface('StaticRange', global.AbstractRange, function (init) {
      init = init || {};
      this.startContainer = init.startContainer;
      this.startOffset = init.startOffset | 0;
      this.endContainer = init.endContainer;
      this.endOffset = init.endOffset | 0;
      this.collapsed = this.startContainer === this.endContainer && this.startOffset === this.endOffset;
    });

    if (global.Range && Object.getPrototypeOf(global.Range.prototype) === Object.prototype) {
      Object.setPrototypeOf(global.Range.prototype, global.AbstractRange.prototype);
    }

    adopt('Location', global.location);
    adopt('Navigator', global.navigator);
    adopt('History', global.history);
    adopt('Screen', global.screen);
  }

  // typed arrays get their tag from %TypedArray%.prototype's getter; a plain value breaks type checks
  const ecma = new Set(['Object', 'Function', 'Array', 'Number', 'Boolean', 'String', 'Symbol', 'Date', 'RegExp', 'Iterator',
    'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float16Array',
    'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array']);

  for (const name of Object.getOwnPropertyNames(global)) {
    if (!/^[A-Z]/.test(name) || ecma.has(name) || /Error$/.test(name)) continue;
    const d = Object.getOwnPropertyDescriptor(global, name);
    const C = d && d.value;

    // skip aliases (HTMLCollection = NodeList) and factories (Image)
    if (typeof C !== 'function' || C.name !== name || !C.prototype || typeof C.prototype !== 'object') continue;
    if (Object.prototype.hasOwnProperty.call(C.prototype, Symbol.toStringTag)) continue;

    try {
      Object.defineProperty(C.prototype, Symbol.toStringTag, { value: name, configurable: true });
    } catch (e) { }
  }

  const tag = (o, name) => {
    try {
      if (o) Object.defineProperty(o, Symbol.toStringTag, { value: name, configurable: true });
    } catch (e) { }
  };

  if (global.document) {
    tag(global, 'Window');
    tag(Object.getPrototypeOf(global.document), 'HTMLDocument');
    if (global.location) {
      tag(
        Object.getPrototypeOf(global.location) === Object.prototype ? global.location : Object.getPrototypeOf(global.location),
        'Location'
      );
    }
    if (global.navigator) {
      tag(
        Object.getPrototypeOf(global.navigator) === Object.prototype ? global.navigator : Object.getPrototypeOf(global.navigator),
        'Navigator'
      );
    }
    if (global.history) {
      tag(
        Object.getPrototypeOf(global.history) === Object.prototype ? global.history : Object.getPrototypeOf(global.history),
        'History'
      );
    }
  }
})(globalThis);
