'use strict';
(function (global) {
  const lh = global.__yh;
  // the element's own attribute methods, not a page's replacements: Chrome's property setters run no page code
  const attrSet = (el, n, v) => (lh.ownAttr ? lh.ownAttr.set : el.setAttribute).call(el, n, v);
  const attrRemove = (el, n) => (lh.ownAttr ? lh.ownAttr.remove : el.removeAttribute).call(el, n);
  const attrGet = (el, n) => (lh.ownAttr ? lh.ownAttr.get : el.getAttribute).call(el, n);
  const attrHas = (el, n) => (lh.ownAttr ? lh.ownAttr.has : el.hasAttribute).call(el, n);

  if (!lh.chooseFiles) return;

  const defProp = Object.defineProperty;
  const { trust } = lh;
  const document = global.document;
  const DOMException = global.DOMException;
  const Event = global.Event;
  const Blob = global.Blob;
  const File = global.File;

  const MIME = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
    bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff',
    tiff: 'image/tiff',
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
    wmv: 'video/x-ms-wmv',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus',
    flac: 'audio/flac', weba: 'audio/webm',
    pdf: 'application/pdf', zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', gz: 'application/gzip',
    tar: 'application/x-tar',
    txt: 'text/plain', csv: 'text/csv', html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
    json: 'application/json', xml: 'text/xml', md: 'text/markdown',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    odt: 'application/vnd.oasis.opendocument.text', rtf: 'application/rtf', epub: 'application/epub+zip',
    exe: 'application/x-msdownload', msi: 'application/x-msdownload', apk: 'application/vnd.android.package-archive',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf'
  };

  function mimeOf(name) {
    const m = /\.([^.]+)$/.exec(name);
    return m ? MIME[m[1].toLowerCase()] || '' : '';
  }

  // the host gives a token; the bytes are read on first use
  function userFile(info) {
    const [token, name, size, lastModified, rel] = info;
    const f = new File([], name, { type: mimeOf(name), lastModified: Math.round(lastModified) || Date.now() });

    let bytes = null;
    defProp(f, '_bytes', {
      get() {
        if (bytes === null) {
          const b = lh.fileRead(token);
          bytes = b ? new Uint8Array(b) : new Uint8Array(0);
        }
        return bytes;
      },
      set(v) { bytes = v; },
      configurable: true,
    });

    defProp(f, 'size', { get() { return bytes === null ? size : bytes.length; }, configurable: true });
    if (rel) defProp(f, 'webkitRelativePath', { value: rel, writable: true, configurable: true });

    return f;
  }

  class FileList {
    constructor(files) {
      this._f = files || [];
      for (let i = 0; i < this._f.length; i++)
        defProp(this, i, { value: this._f[i], enumerable: true, configurable: true });
    }

    get length() { return this._f.length; }

    item(i) {
      return this._f[i] || null;
    }

    [Symbol.iterator]() {
      return this._f[Symbol.iterator]();
    }
  }

  defProp(FileList.prototype, Symbol.toStringTag, { value: 'FileList', configurable: true });
  global.FileList = FileList;

  const Input = global.HTMLInputElement.prototype;
  const isInput = (el, type) => el && el.localName === 'input' && (attrGet(el, 'type') || '').toLowerCase() === type;
  const isFileInput = (el) => isInput(el, 'file');

  const origFiles = Object.getOwnPropertyDescriptor(Input, 'files');
  defProp(Input, 'files', {
    get() {
      if (!isFileInput(this)) return origFiles && origFiles.get ? origFiles.get.call(this) : null;
      return this._files || (this._files = new FileList());
    },
    set(v) {
      if (isFileInput(this) && v instanceof FileList) {
        this._files = v;
        showChosen(this);
      }
    },
    configurable: true, enumerable: true,
  });

  const origValue = Object.getOwnPropertyDescriptor(Input, 'value');
  defProp(Input, 'value', {
    get() {
      if (isFileInput(this)) {
        const f = this._files && this._files.length ? this._files.item(0) : null;
        return f ? 'C:\\fakepath\\' + f.name : '';
      }

      return origValue.get.call(this);
    },
    set(v) {
      if (typeof v === 'string' && lh.setTextValue(this, v)) return;
      if (lh.tagName(this) !== 'input') throw new TypeError('Illegal invocation');

      if (isFileInput(this)) {
        if (v !== null && String(v) !== '') {
          throw new DOMException(
            "Failed to set the 'value' property on 'HTMLInputElement': This input element accepts a filename, which may only be programmatically set to the empty string.",
            'InvalidStateError'
          );
        }

        this._files = new FileList();
        showChosen(this);
        return;
      }

      origValue.set.call(this, v);
    },
    configurable: true, enumerable: true,
  });

  defProp(Input, 'webkitdirectory', {
    get() {
      return attrHas(this, 'webkitdirectory');
    },
    set(v) {
      if (v) attrSet(this, 'webkitdirectory', '');
      else attrRemove(this, 'webkitdirectory');
    },
    configurable: true, enumerable: true
  });

  function showChosen(el) {
    const n = el._files ? el._files.length : 0;
    lh.setFieldValue(el, n === 0 ? '' : n === 1 ? el._files.item(0).name : n + ' files');
  }

  let nextChoose = 1;
  const choosing = new Map();

  function chooseFor(el) {
    if (!isFileInput(el) || el.disabled || choosing.size) return false;

    if (!(lh.userActivation && lh.userActivation())) {
      lh.log(lh.LOG.warn, 'File chooser dialog can only be shown with a user activation.');
      return false;
    }

    const id = nextChoose++;
    choosing.set(id, el);

    if (!lh.chooseFiles(
      id,
      el.multiple || el.hasAttribute('webkitdirectory'),
      el.getAttribute('accept') || '',
      el.hasAttribute('webkitdirectory')
    )) {
      choosing.delete(id);
      return false;
    }

    return true;
  }

  lh.filesChosen = function (id, infos) {
    const el = choosing.get(id);
    choosing.delete(id);
    if (!el) return;

    if (!infos || !infos.length) {
      lh.dispatch(el, trust(new Event('cancel', { bubbles: true })));
      return;
    }

    el._files = new FileList(infos.map(userFile));
    showChosen(el);

    lh.dispatch(el, trust(new Event('input', { bubbles: true, composed: true })));
    lh.dispatch(el, trust(new Event('change', { bubbles: true })));
  };

  let colorField = null;

  function chooseColor(el) {
    if (el.disabled || colorField) return false;

    if (!(lh.userActivation && lh.userActivation())) {
      lh.log(lh.LOG.warn, 'A user gesture is required to show the color picker.');
      return false;
    }

    colorField = el;
    if (lh.chooseColor(0, origValue.get.call(el))) return true;

    colorField = null;
    return false;
  }

  // value: '' when the user closed the dialog without a choice
  lh.colorChosen = function (id, value) {
    const el = colorField;
    colorField = null;
    if (!el || !value || value === origValue.get.call(el)) return;

    origValue.set.call(el, value);
    lh.dispatch(el, trust(new Event('input', { bubbles: true, composed: true })));
    lh.dispatch(el, trust(new Event('change', { bubbles: true })));
  };

  const hasDialog = (el) => {
    if (!el || el.localName !== 'input') return false;
    const type = (attrGet(el, 'type') || '').toLowerCase();
    return type === 'file' || type === 'color';
  };
  const openDialog = (el) => isFileInput(el) ? chooseFor(el) : chooseColor(el);

  defProp(Input, 'showPicker', {
    value: function () {
      if (hasDialog(this)) {
        if (!openDialog(this)) {
          throw new DOMException(
            "Failed to execute 'showPicker' on 'HTMLInputElement': HTMLInputElement::showPicker() requires a user gesture.",
            'NotAllowedError'
          );
        }
      }
    },
    writable: true, configurable: true
  });

  function labelControl(label) {
    const id = label.getAttribute('for');
    if (id) return document.getElementById(id);
    return label.querySelector('input,select,textarea,button');
  }

  lh.fileClick = function (target) {
    for (let n = target; n && n.nodeType === 1; n = n.parentNode) {
      if (hasDialog(n)) return openDialog(n);
      if (n.localName === 'label') {
        const c = labelControl(n);
        return hasDialog(c) ? openDialog(c) : false;
      }
    }

    return false;
  };

  // click() from script runs the default action too
  const HTMLElement = global.HTMLElement;
  const origClick = HTMLElement.prototype.click;
  defProp(HTMLElement.prototype, 'click', {
    value: function () {
      if (!hasDialog(this)) return origClick.call(this);
      origClick.call(this);
      if (!this._clickCanceled) openDialog(this);
    },
    writable: true, configurable: true
  });

  // the engine's form data has no files; returns true if it sent the form
  lh.fileSubmit = function (form, submitter) {
    if (!form || form.localName !== 'form') return false;
    if (![...(form.elements || [])].some((el) => isFileInput(el) && el.name && !el.disabled && el._files && el._files.length)) return false;

    const attr = (a, b, d) => (submitter && submitter.getAttribute(a)) || form.getAttribute(b) || d;
    const method = attr('formmethod', 'method', 'get').toLowerCase();
    const enctype = attr('formenctype', 'enctype', '').toLowerCase();
    if (method !== 'post' || enctype !== 'multipart/form-data') return false;

    const body = lh.extractBody(new global.FormData(form, submitter));
    lh.navigateForm(form, attr('formaction', 'action', '').trim(), 'post', body.type, body.bytes, submitter);
    return true;
  };

  // release drops on the last element that canceled dragover, then fires dragend
  class DragEvent extends global.MouseEvent {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      this._dt = (init && init.dataTransfer) || null;
    }

    get dataTransfer() { return this._dt; }
  }

  global.DragEvent = DragEvent;

  const EFFECTS = ['none', 'copy', 'move', 'link'];
  const drag = {
    candidate: null, x: 0, y: 0, active: false, source: null, dt: null, over: null, accepted: false, effect: 'none', text: null
  };

  function draggableOf(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentNode) {
      const d = n.getAttribute('draggable');
      if (d === 'false') return null;
      if (d === 'true') return n;
      if ((n.localName === 'a' && n.hasAttribute('href')) || n.localName === 'img') return n;
    }

    return null;
  }

  function fireDrag(target, type, init, dt) {
    const ev = trust(new DragEvent(type, Object.assign(
      { bubbles: true, cancelable: !['dragleave', 'dragend'].includes(type), composed: true },
      init,
      { dataTransfer: dt }
    )));
    lh.dispatch(target, ev);
    return ev;
  }

  function allowed(effect, effectAllowed) {
    if (effect === 'none') return false;

    const a = effectAllowed || 'all';
    return a === 'all' || a === 'uninitialized' || a === effect ||
      (a === 'copyMove' && (effect === 'copy' || effect === 'move')) ||
      (a === 'copyLink' && (effect === 'copy' || effect === 'link')) ||
      (a === 'linkMove' && (effect === 'link' || effect === 'move'));
  }

  function dragOver(target, init, dt) {
    if (target !== drag.over) {
      if (target) fireDrag(target, 'dragenter', init, dt);
      if (drag.over && drag.over.isConnected) fireDrag(drag.over, 'dragleave', init, dt);
      drag.over = target;
    }

    if (!target) return false;

    // default dropEffect for effectAllowed, per the HTML standard
    const ea = dt.effectAllowed;
    dt.dropEffect = ea === 'link' || ea === 'linkMove' ? 'link' : ea === 'move' ? 'move' : 'copy';

    const ev = fireDrag(target, 'dragover', init, dt);
    // text fields and editing hosts accept text by themselves
    const editable = lh.editingHost(target) ||
      ((target.localName === 'input' || target.localName === 'textarea') && !target.readOnly && !target.disabled);

    if (ev.defaultPrevented) return allowed(dt.dropEffect, dt.effectAllowed);
    if (editable && dt.types.includes('text/plain')) {
      dt.dropEffect = 'copy';
      return true;
    }

    dt.dropEffect = 'none';
    return false;
  }

  // x, y in document coordinates
  function dropText(target, text, x, y) {
    if (!text) return;

    if (target.localName === 'input' || target.localName === 'textarea') {
      target.focus();

      // at the end, as before, and as an undo step of its own with beforeinput and input (insertFromDrop)
      const end = target.value.length;
      lh.setFieldSelection(target, end, end);
      lh.fieldInsert(target, text, 'insertFromDrop');
      return;
    }

    const host = lh.editingHost(target);
    if (!host) return;

    host.focus();
    const p = lh.caretFromPoint(x, y, host);
    if (p) getSelection().collapse(p[0], p[1]);

    document.execCommand('insertText', false, text);
  }

  lh.dragMouse = function (type, target, init) {
    if (type === 'mousedown') {
      drag.candidate = null;
      if ((init.button || 0) !== 0) return false;

      const sel = getSelection();
      const d = draggableOf(target);
      const onSelection = !sel.isCollapsed &&
        sel.containsNode(target.nodeType === 1 ? target : target.parentNode, true) &&
        !lh.editingHost(target);

      if (d || onSelection) {
        drag.candidate = d || target;
        drag.text = onSelection && !d ? sel.toString() : null;
        lh.ro(drag, 'x').x = init.clientX;
        lh.ro(drag, 'y').y = init.clientY;
      }

      return false;
    }

    if (type === 'mousemove' && !drag.active) {
      if (!drag.candidate || !init.buttons) {
        drag.candidate = null;
        return false;
      }
      if (Math.abs(init.clientX - drag.x) < 5 && Math.abs(init.clientY - drag.y) < 5) return false;

      const src = drag.candidate;
      drag.candidate = null;
      const dt = new global.DataTransfer();

      if (drag.text) dt.setData('text/plain', drag.text);
      else if (src.localName === 'a') {
        dt.setData('text/uri-list', src.href);
        dt.setData('text/plain', src.href);
        dt.setData('text/html', src.outerHTML);
      } else if (src.localName === 'img') {
        dt.setData('text/uri-list', src.src);
        dt.setData('text/html', src.outerHTML);
      }

      dt.effectAllowed = 'uninitialized';

      const ev = fireDrag(src, 'dragstart', init, dt);
      if (ev.defaultPrevented) return false;

      if (dt.effectAllowed === 'uninitialized') dt.effectAllowed = 'all';

      dt._mode = 'protected';
      drag.active = true;
      lh.ro(drag, 'source').source = src;
      drag.dt = dt;
      drag.over = null;
      drag.accepted = false;
      lh.dragBegin();
      return true;
    }

    if (!drag.active) {
      if (type === 'mouseup') drag.candidate = null;
      return false;
    }

    if (type === 'mousemove') {
      fireDrag(drag.source, 'drag', init, drag.dt);

      const over = document.elementFromPoint(init.clientX, init.clientY);
      drag.accepted = dragOver(over, init, drag.dt);
      return true;
    }

    if (type === 'mouseup') {
      const dt = drag.dt;
      const src = drag.source;

      drag.active = false;

      if (drag.accepted && drag.over) {
        dt._mode = 'read';
        const ev = fireDrag(drag.over, 'drop', init, dt);
        if (!ev.defaultPrevented) {
          const vp = lh.viewport();
          dropText(drag.over, dt.getData('text/plain'), init.clientX + vp[2], init.clientY + vp[3]);
        }
      } else {
        dt.dropEffect = 'none';
        if (drag.over && drag.over.isConnected) fireDrag(drag.over, 'dragleave', init, dt);
      }

      dt._mode = 'protected';
      fireDrag(src, 'dragend', init, dt);
      lh.ro(drag, 'source').source = drag.dt = drag.over = null;

      return true;
    }

    return false;
  };

  // a drag from another program; the returned effect sets the system cursor
  const os = { over: null, dt: null };

  lh.osDrag = function (type, x, y, cx, cy, types, files, text) {
    let dt = os.dt;
    if (type === 'dragenter' || !dt) {
      dt = os.dt = new global.DataTransfer();
      // types are known during the drag, the data only at the drop
      const frozen = Object.freeze([...types]);
      defProp(dt, 'types', { get() { return frozen; }, configurable: true });
      dt.effectAllowed = 'all';
    }

    const target = document.elementFromPoint(cx, cy);
    const init = { clientX: cx, clientY: cy, screenX: cx, screenY: cy, buttons: 1 };

    if (type === 'dragleave') {
      if (os.over && os.over.isConnected) fireDrag(os.over, 'dragleave', init, dt);
      os.over = null;
      os.dt = null;
      return 0;
    }

    dt._mode = 'protected';

    if (type !== 'drop') {
      const ok = dragOverOs(target, init, dt);
      return ok ? Math.max(1, EFFECTS.indexOf(dt.dropEffect)) : 0;
    }

    const accepted = dragOverOs(target, init, dt);
    const drop = new global.DataTransfer();

    if (text) drop.setData('text/plain', text);
    for (const info of files || [])
      drop.items.add(userFile(info));

    drop.dropEffect = dt.dropEffect;
    drop.effectAllowed = 'all';
    drop._mode = 'read';

    const over = os.over;
    os.over = null;
    os.dt = null;

    if (!accepted || !target) {
      dt.dropEffect = 'none';
      if (over && over.isConnected) fireDrag(over, 'dragleave', init, dt);
      return 0;
    }

    const ev = fireDrag(target, 'drop', init, drop);

    if (!ev.defaultPrevented) {
      if (isFileInput(target) && drop.files.length) {
        target._files = new FileList(target.multiple ? [...drop.files] : [drop.files[0]]);
        showChosen(target);
        lh.dispatch(target, trust(new Event('input', { bubbles: true })));
        lh.dispatch(target, trust(new Event('change', { bubbles: true })));
      } else dropText(target, text, x, y);
    }

    return Math.max(1, EFFECTS.indexOf(drop.dropEffect));
  };

  function dragOverOs(target, init, dt) {
    const prev = drag.over;

    drag.over = os.over;
    const ok = dragOver(target, init, dt);
    os.over = drag.over;
    drag.over = prev;

    if (!ok && isFileInput(target) && dt.types.includes('Files') && !target.disabled) {
      dt.dropEffect = 'copy';
      return true;
    }

    return ok;
  }
})(globalThis);
