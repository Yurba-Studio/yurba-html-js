// WebCodecs video: VideoFrame, EncodedVideoChunk, VideoEncoder, VideoDecoder, and MediaStreamTrackProcessor for
// camera and screen tracks. Pixels live natively (lh.vf*), so moving a frame to a worker passes only its id;
// codecs run on their own threads (lh.vc*) and reply through lh.vcodecEvent.
'use strict';
(function (global) {
  const lh = global.__yh;
  const { setTimeout, clearTimeout, setInterval, clearInterval } = lh.ownTimers;
  if (!lh.vcSupported) return;

  const KEY = lh.privateSymbol('WebCodecs');
  const defProp = Object.defineProperty;
  const illegal = (name) => new TypeError(`Failed to construct '${name}': Illegal constructor`);
  const fail = (iface, method, message) => `Failed to execute '${method}' on '${iface}': ${message}`;

  // a frame dropped without close(): its pixels, its cropped copy and its canvas if they were made
  const leaked = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry((held) => {
    for (const id of held.frames)
      lh.vfClose(id);
    if (held.canvas) lh.canvasFree(held.canvas);
  }) : null;

  const RGB_FORMATS = ['RGBA', 'RGBX', 'BGRA', 'BGRX'];
  const FORMATS = [...RGB_FORMATS, 'I420', 'NV12'];

  function planeLayouts(format, w, h) {
    if (RGB_FORMATS.includes(format)) return [{ offset: 0, stride: w * 4 }];

    const cw = (w + 1) >> 1;
    const ch = (h + 1) >> 1;

    if (format === 'NV12') return [{ offset: 0, stride: w }, { offset: w * h, stride: cw * 2 }];
    return [{ offset: 0, stride: w }, { offset: w * h, stride: cw }, { offset: w * h + cw * ch, stride: cw }];
  }

  function allocation(format, w, h) {
    if (RGB_FORMATS.includes(format)) return w * h * 4;

    const cw = (w + 1) >> 1;
    const ch = (h + 1) >> 1;

    return w * h + cw * ch * 2;
  }

  // each plane's bytes per row and rows
  function planeRows(format, w, h) {
    if (RGB_FORMATS.includes(format)) return [[w * 4, h]];

    const cw = (w + 1) >> 1;
    const ch = (h + 1) >> 1;

    return format === 'NV12' ? [[w, h], [cw * 2, ch]] : [[w, h], [cw, ch], [cw, ch]];
  }

  // options.layout of copyTo() and allocationSize(), checked: { planes: [{ offset, stride }], size }; packed without it
  function layoutOf(options, format, w, h, method) {
    const given = options ? options.layout : undefined;
    if (given === undefined) return { planes: planeLayouts(format, w, h), size: allocation(format, w, h), packed: true };

    const bad = (why) => new TypeError(fail('VideoFrame', method, why));

    if (given === null || typeof given !== 'object' || typeof given[Symbol.iterator] !== 'function') {
      throw bad('The provided layout is not a sequence.');
    }

    const rows = planeRows(format, w, h);
    const planes = [];

    for (const p of given) {
      if (!p || p.offset === undefined || p.stride === undefined) throw bad('A plane layout needs an offset and a stride.');
      planes.push({ offset: p.offset >>> 0, stride: p.stride >>> 0 });
    }

    if (planes.length !== rows.length) throw bad(`Invalid layout. Expected ${rows.length} planes, found ${planes.length}.`);

    let size = 0;
    for (let i = 0; i < planes.length; i++) {
      const { offset, stride } = planes[i];
      const end = offset + stride * rows[i][1];

      if (stride < rows[i][0]) throw bad(`Invalid layout. Expected plane ${i} to have stride at least ${rows[i][0]}, found ${stride}.`);
      if (end > 0xffffffff) throw bad(`Invalid layout. Plane ${i} is too large.`);

      for (let j = 0; j < i; j++) {
        if (offset < planes[j].offset + planes[j].stride * rows[j][1] && planes[j].offset < end) {
          throw bad(`Invalid layout. Plane ${i} overlaps with plane ${j}.`);
        }
      }

      size = Math.max(size, end);
    }

    return { planes, size, packed: false };
  }

  function bytesView(data) {
    if (data instanceof ArrayBuffer || (global.SharedArrayBuffer && data instanceof global.SharedArrayBuffer)) return new Uint8Array(data);

    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return null;
  }

  class VideoColorSpace {
    constructor(init) {
      const o = init || {};
      this._primaries = o.primaries ?? null;
      this._transfer = o.transfer ?? null;
      this._matrix = o.matrix ?? null;
      this._fullRange = o.fullRange ?? null;
    }

    get primaries() { return this._primaries; }
    get transfer() { return this._transfer; }
    get matrix() { return this._matrix; }
    get fullRange() { return this._fullRange; }

    toJSON() {
      return { primaries: this._primaries, transfer: this._transfer, matrix: this._matrix, fullRange: this._fullRange };
    }
  }

  const SRGB = { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'rgb', fullRange: true };
  const BT601 = { primaries: 'smpte170m', transfer: 'smpte170m', matrix: 'smpte170m', fullRange: false };

  function rotationOf(v) {
    const r = Math.round((+v || 0) / 90) * 90;
    return ((r % 360) + 360) % 360;
  }

  const turnedBy = (rotation) => rotation === 90 || rotation === 270;
  const ctorFail = (message) => `Failed to construct 'VideoFrame': ${message}`;

  // init.visibleRect as [x, y, width, height] in coded pixels; the checks and messages are Chrome's
  function visibleRectOf(r, w, h, format) {
    const bad = (why) => new TypeError(ctorFail('Invalid visibleRect. ' + why));
    const x = +r.x || 0;
    const y = +r.y || 0;
    const width = +r.width || 0;
    const height = +r.height || 0;

    if (x < 0) throw bad('x cannot be negative.');
    if (y < 0) throw bad('y cannot be negative.');
    if (width < 0) throw bad('width cannot be negative.');
    if (height < 0) throw bad('height cannot be negative.');

    const rect = [Math.trunc(x), Math.trunc(y), Math.trunc(width), Math.trunc(height)];
    if (!rect[2]) throw bad('width must be nonzero.');
    if (!rect[3]) throw bad('height must be nonzero.');
    if (rect[0] + rect[2] > w) throw bad(`right ${rect[0] + rect[2]} exceeds codedWidth ${w}.`);
    if (rect[1] + rect[3] > h) throw bad(`bottom ${rect[1] + rect[3]} exceeds codedHeight ${h}.`);

    // the chroma planes are subsampled by 2 both ways
    if (format === 'I420' || format === 'NV12') {
      if (rect[0] % 2) throw bad('x is not sample-aligned in plane 1.');
      if (rect[1] % 2) throw bad('y is not sample-aligned in plane 1.');
    }

    return rect;
  }

  class VideoFrame {
    constructor(image, init) {
      const o = init || {};

      let id = 0;
      let format = 'BGRA';
      let ts = o.timestamp;
      let duration = o.duration ?? null;
      let rotation = o.rotation;
      let flip = o.flip;
      let colorSpace = SRGB;
      let parent = null;
      let visible = null;

      const wantsRect = o.visibleRect !== undefined && o.visibleRect !== null;

      if (image === KEY) {
        // native: (KEY, {id, timestamp, format, ...})
        id = o.id;
        format = o.format || 'BGRX';
        colorSpace = o.colorSpace || BT601;
        if (o.visible) visible = o.visible;
      } else if (image instanceof VideoFrame) {
        if (!image._id) throw new DOMException(ctorFail('Image is closed.'), 'InvalidStateError');

        visible = wantsRect ? visibleRectOf(o.visibleRect, image._w, image._h, image._format) : image._visible;
        parent = image;

        id = lh.vfClone(image._id);
        format = image._format;
        colorSpace = image._colorSpace;

        if (ts === undefined) ts = image._timestamp;
        if (o.duration === undefined) duration = image._duration;
        if (rotation === undefined) rotation = image._rotation;
        else rotation = image._rotation + rotationOf(rotation);
        if (flip === undefined) flip = image._flip;
      } else if (bytesView(image)) {
        if (!FORMATS.includes(o.format)) throw new TypeError(ctorFail(`Unsupported format '${o.format}'.`));

        const w = o.codedWidth >>> 0;
        const h = o.codedHeight >>> 0;
        if (!w || !h) throw new TypeError(ctorFail('codedWidth and codedHeight must be nonzero.'));
        if (ts === undefined) throw new TypeError(ctorFail('timestamp is required.'));

        const bytes = bytesView(image);
        if (bytes.byteLength < allocation(o.format, w, h)) throw new TypeError(ctorFail('data is not large enough.'));

        const rect = wantsRect ? visibleRectOf(o.visibleRect, w, h, o.format) : null;
        id = lh.vfFromBytes(bytes, o.format, w, h);

        // Chrome keeps only the visible part of the bytes: that becomes the coded size
        if (id && rect && (rect[0] || rect[1] || rect[2] !== w || rect[3] !== h)) {
          const cropped = lh.vfCrop(id, rect[0], rect[1], rect[2], rect[3]);
          lh.vfClose(id);
          id = cropped;
        }

        if (rect) visible = [0, 0, rect[2], rect[3]];
        format = o.format;
        if (o.format === 'I420' || o.format === 'NV12') colorSpace = BT601;
      } else {
        id = frameFromImage(image, o);

        if (global.HTMLVideoElement && image instanceof global.HTMLVideoElement && ts === undefined) {
          ts = Math.round((image.currentTime || 0) * 1e6);
        }

        if (ts === undefined) {
          if (id) lh.vfClose(id);
          throw new TypeError(ctorFail('timestamp is required.'));
        }
      }

      if (!id) throw new DOMException(ctorFail('The image could not be read.'), 'InvalidStateError');

      const size = lh.vfInfo(id) || [0, 0];

      if (!visible && wantsRect && image !== KEY) {
        try {
          visible = visibleRectOf(o.visibleRect, size[0], size[1], format);
        } catch (e) {
          lh.vfClose(id);
          throw e;
        }
      }

      this._id = id;
      this._format = format;
      this._timestamp = Math.trunc(+ts || 0);
      this._duration = duration == null ? null : Math.trunc(+duration);
      this._w = size[0];
      this._h = size[1];
      this._rotation = rotationOf(rotation);
      this._flip = !!flip;
      this._visible = visible || [0, 0, this._w, this._h];
      this._colorSpace = colorSpace;

      this._canvas = 0;
      this._cropped = 0;

      const turned = turnedBy(this._rotation);
      if (o.displayWidth >>> 0 && o.displayHeight >>> 0) {
        this._dw = o.displayWidth >>> 0;
        this._dh = o.displayHeight >>> 0;
      } else {
        // the visible size, scaled as the parent's display was; rotation swaps the two
        let w = this._visible[2];
        let h = this._visible[3];

        if (parent) {
          const pturned = turnedBy(parent._rotation);
          w = Math.round(w * (pturned ? parent._dh : parent._dw) / parent._visible[2]) || w;
          h = Math.round(h * (pturned ? parent._dw : parent._dh) / parent._visible[3]) || h;
        }

        // the shape a decoder was told to show: the shorter side grows
        if (image === KEY && o.aspect > 0) {
          if (o.aspect > w / h) w = Math.round(h * o.aspect);
          else h = Math.round(w / o.aspect);
        }

        this._dw = turned ? h : w;
        this._dh = turned ? w : h;
      }

      this._held = { frames: [id], canvas: 0 };
      if (leaked) leaked.register(this, this._held, this);
    }

    get format() { return this._id ? this._format : null; }
    get codedWidth() { return this._id ? this._w : 0; }
    get codedHeight() { return this._id ? this._h : 0; }
    get codedRect() { return this._id ? new DOMRectReadOnly(0, 0, this._w, this._h) : null; }
    get visibleRect() { return this._id ? new DOMRectReadOnly(...this._visible) : null; }
    get displayWidth() { return this._id ? this._dw : 0; }
    get displayHeight() { return this._id ? this._dh : 0; }
    get timestamp() { return this._timestamp; }
    get duration() { return this._duration; }
    get rotation() { return this._rotation; }
    get flip() { return this._flip; }
    get colorSpace() { return new VideoColorSpace(this._colorSpace); }

    get _whole() {
      const v = this._visible;
      return !v[0] && !v[1] && v[2] === this._w && v[3] === this._h;
    }

    // the visible pixels as a frame of their own: what encoders take
    get _visibleId() {
      if (!this._id || this._whole) return this._id;

      if (!this._cropped) {
        this._cropped = lh.vfCrop(this._id, ...this._visible);
        if (this._cropped) this._held.frames.push(this._cropped);
      }

      return this._cropped;
    }

    // what drawImage and createImageBitmap draw: the visible rect at the display size (rotation not applied)
    get _canvasId() {
      if (!this._id) return 0;

      if (!this._canvas) {
        // cropped first, so scaling samples nothing outside the rect at its edges (as Chrome)
        const v = this._visible;

        const turned = turnedBy(this._rotation);
        const w = turned ? this._dh : this._dw;
        const h = turned ? this._dw : this._dh;

        const visible = lh.vfCanvas(this._visibleId);
        if (!visible || (w === v[2] && h === v[3])) this._canvas = visible;
        else {
          this._canvas = lh.canvasResized(visible, 0, 0, v[2], v[3], w, h);
          lh.canvasFree(visible);
        }

        this._held.canvas = this._canvas;
      }

      return this._canvas;
    }

    metadata() {
      if (!this._id) {
        throw new DOMException(fail('VideoFrame', 'metadata', 'VideoFrame is closed.'), 'InvalidStateError');
      }

      return {};
    }

    allocationSize(options) {
      if (!this._id) {
        throw new DOMException(fail('VideoFrame', 'allocationSize', 'VideoFrame is closed.'), 'InvalidStateError');
      }

      const [, , w, h, format] = this._region(options, 'allocationSize');
      return layoutOf(options, format, w, h, 'allocationSize').size;
    }

    _region(options, method) {
      const o = options || {};

      const format = o.format === undefined ? this._format : o.format;
      if (!FORMATS.includes(format)) {
        throw new DOMException(fail('VideoFrame', method, `Unsupported format '${format}'.`), 'NotSupportedError');
      }

      const v = this._visible;
      const r = o.rect || { x: v[0], y: v[1], width: v[2], height: v[3] };

      const x = r.x >>> 0;
      const y = r.y >>> 0;
      const w = r.width >>> 0;
      const h = r.height >>> 0;

      if (!w || !h || x + w > this._w || y + h > this._h) throw new TypeError(fail('VideoFrame', method, 'rect is outside the frame.'));

      return [x, y, w, h, format];
    }

    copyTo(destination, options) {
      try {
        if (!this._id) {
          throw new DOMException(fail('VideoFrame', 'copyTo', 'VideoFrame is closed.'), 'InvalidStateError');
        }

        const [x, y, w, h, format] = this._region(options, 'copyTo');

        const dest = bytesView(destination);

        if (!dest) {
          throw new TypeError(fail('VideoFrame', 'copyTo', "The provided value is not of type '(ArrayBuffer or ArrayBufferView)'."));
        }

        const layout = layoutOf(options, format, w, h, 'copyTo');
        if (dest.byteLength < layout.size) throw new TypeError(fail('VideoFrame', 'copyTo', 'destination is not large enough.'));

        const data = lh.vfRead(this._id, format, x, y, w, h);
        if (!data) throw new DOMException(fail('VideoFrame', 'copyTo', 'The frame could not be read.'), 'OperationError');

        const bytes = new Uint8Array(data);
        if (layout.packed) dest.set(bytes);
        else {
          const rows = planeRows(format, w, h);
          let from = 0;
          for (let i = 0; i < rows.length; i++) {
            let to = layout.planes[i].offset;
            for (let row = 0; row < rows[i][1]; row++, from += rows[i][0], to += layout.planes[i].stride)
              dest.set(bytes.subarray(from, from + rows[i][0]), to);
          }
        }

        return Promise.resolve(layout.planes);
      } catch (e) {
        return Promise.reject(e);
      }
    }

    clone() {
      if (!this._id) throw new DOMException(fail('VideoFrame', 'clone', 'VideoFrame is closed.'), 'InvalidStateError');

      return new VideoFrame(this);
    }

    close() {
      if (!this._id) return;

      if (leaked) leaked.unregister(this);
      lh.vfClose(this._id);
      if (this._cropped) lh.vfClose(this._cropped);
      if (this._canvas) lh.canvasFree(this._canvas);

      this._id = 0;
      this._canvas = 0;
      this._cropped = 0;
    }
  }

  function frameFromImage(image, o) {
    if (image instanceof global.ImageData) return lh.vfFromBytes(image.data, 'RGBA', image.width, image.height);

    let w = 0;
    let h = 0;
    let canvas = 0;
    if (global.HTMLVideoElement && image instanceof global.HTMLVideoElement) {
      w = image.videoWidth;
      h = image.videoHeight;
      if (!w || !h) throw new DOMException(ctorFail('The video has no frame.'), 'InvalidStateError');

      const scratch = new global.OffscreenCanvas(w, h);
      scratch.getContext('2d').drawImage(image, 0, 0);

      const id = lh.vfFromCanvas(scratch._canvasId, w, h);
      if (id === false) throw new DOMException(ctorFail('The video is not origin-clean.'), 'SecurityError');
      return id;
    }

    if (image instanceof VideoFrame) return 0;

    if (image && typeof image === 'object' && '_canvasId' in image) {
      w = image.width >>> 0;
      h = image.height >>> 0;
      canvas = image._canvasId;
      if (!w || !h) throw new DOMException(ctorFail('The image has no size.'), 'InvalidStateError');

      if (!canvas) return lh.vfFromBytes(new Uint8Array(w * h * 4), 'BGRA', w, h);

      const id = lh.vfFromCanvas(canvas, w, h);
      if (id === false) throw new DOMException(ctorFail('The image is not origin-clean.'), 'SecurityError');
      return id;
    }

    if (global.HTMLImageElement && image instanceof global.HTMLImageElement) {
      w = image.naturalWidth;
      h = image.naturalHeight;
      if (!w || !h) throw new DOMException(ctorFail('The image is not decoded.'), 'InvalidStateError');

      const scratch = new global.OffscreenCanvas(w, h);
      scratch.getContext('2d').drawImage(image, 0, 0);

      const id = lh.vfFromCanvas(scratch._canvasId, w, h);
      if (id === false) throw new DOMException(ctorFail('The image is not origin-clean.'), 'SecurityError');
      return id;
    }

    throw new TypeError(ctorFail("The provided value is not of type '(CSSImageValue or HTMLCanvasElement or HTMLImageElement or HTMLVideoElement or ImageBitmap or OffscreenCanvas or SVGImageElement or VideoFrame)'."));
  }

  // structured clone (02-window.js): the receiver gets its own reference to the same pixels
  lh.videoFrameState = (f) => {
    if (!f._id) throw new DOMException('A VideoFrame could not be cloned because it was closed.', 'DataCloneError');

    return {
      id: lh.vfClone(f._id),
      format: f._format,
      timestamp: f._timestamp,
      duration: f._duration,
      rotation: f._rotation,
      flip: f._flip,
      displayWidth: f._dw,
      displayHeight: f._dh,
      colorSpace: f._colorSpace,
      visible: f._visible
    };
  };

  lh.videoFrameFromState = (s) => new VideoFrame(KEY, s);
  lh.isVideoFrame = (v) => v instanceof VideoFrame;

  class EncodedVideoChunk {
    constructor(init) {
      const o = init || {};

      if (o.type !== 'key' && o.type !== 'delta') {
        throw new TypeError(fail(
          'EncodedVideoChunk',
          'constructor',
          `The provided value '${o.type}' is not a valid enum value of type EncodedVideoChunkType.`
        ));
      }

      if (o.timestamp === undefined) {
        throw new TypeError(fail('EncodedVideoChunk', 'constructor', "required member timestamp is undefined."));
      }

      const bytes = bytesView(o.data);
      if (!bytes) throw new TypeError(fail('EncodedVideoChunk', 'constructor', "required member data is undefined."));

      this._type = o.type;
      this._timestamp = Math.trunc(+o.timestamp || 0);
      this._duration = o.duration == null ? null : Math.trunc(+o.duration);
      this._data = bytes.slice();
    }

    get type() { return this._type; }
    get timestamp() { return this._timestamp; }
    get duration() { return this._duration; }
    get byteLength() { return this._data.byteLength; }

    copyTo(destination) {
      const dest = bytesView(destination);

      if (!dest) {
        throw new TypeError(fail('EncodedVideoChunk', 'copyTo', "The provided value is not of type '(ArrayBuffer or ArrayBufferView)'."));
      }
      if (dest.byteLength < this._data.byteLength) {
        throw new TypeError(fail('EncodedVideoChunk', 'copyTo', 'destination is not large enough.'));
      }

      dest.set(this._data);
    }
  }

  // vcodec_* in js_engine_impl.h
  const VCODEC = { chunk: 1, frame: 2, error: 3, flushed: 4, done: 5 };

  const codecs = new Map(); // native codec id -> its run (CodecBase._start)

  lh.vcodecEvent = function (id, code, payload, number, flag) {
    const run = codecs.get(id);
    if (!run) {
      if (code === VCODEC.frame) lh.vfClose(payload);
      return;
    }

    run.owner._event(run, code, payload, number, flag);
  };

  function cleanConfig(config, keys) {
    const out = {};

    for (const k of keys)
      if (config[k] !== undefined) out[k] = config[k];

    return out;
  }

  function checkCallbacks(init, iface) {
    if (!init || typeof init.output !== 'function') {
      throw new TypeError(`Failed to construct '${iface}': required member output is undefined.`);
    }

    if (typeof init.error !== 'function') throw new TypeError(`Failed to construct '${iface}': required member error is undefined.`);
  }

  // Shared configure, reset and close; subclasses add encode or decode. Each configure() is a run with a native codec of
  // its own. A run that was given work finishes it (flush token 0) before anything of the next one comes out: the events
  // of the later runs wait in their held.
  class CodecBase extends EventTarget {
    constructor(init, iface) {
      checkCallbacks(init, iface);
      super();

      this._output = init.output;
      this._error = init.error;
      this._iface = iface;
      this._state = 'unconfigured';
      this._queue = 0;
      this._runs = [];
      this._flushes = new Map();
      this._flushNext = 1;
      this.ondequeue = null;
    }

    get state() { return this._state; }
    get _run() { return this._runs[this._runs.length - 1]; }

    _end(run) {
      this._runs.splice(this._runs.indexOf(run), 1);
      codecs.delete(run.id);
      lh.vcClose(run.id);
      run.ended = true;

      for (const e of run.held.splice(0))
        if (e[0] === 2) lh.vfClose(e[1]);
    }

    _drop() {
      while (this._runs.length)
        this._end(this._run);

      this._queue = 0;
    }

    _abortFlushes(error) {
      const pending = [...this._flushes.values()];
      this._flushes.clear();

      for (const p of pending)
        p.reject(error);
    }

    _start(config, encoder, codec, width, height, bitrate, framerate, realtime) {
      const last = this._run;

      if (last) {
        if (last.used) lh.vcFlush(last.id, 0);
        else this._end(last);
      }

      const run = {
        id: lh.vcCreate(encoder, codec, width, height, bitrate, framerate, realtime),
        owner: this,
        config,
        described: false,
        used: false,
        held: [],
        ended: false
      };

      if (run.id) codecs.set(run.id, run);
      this._runs.push(run);
      this._state = 'configured';
    }

    _fatal(error) {
      if (this._state === 'closed') return;

      this._drop();
      this._state = 'closed';
      this._abortFlushes(error);

      try {
        this._error.call(undefined, error);
      } catch (e) {
        global.reportError ? global.reportError(e) : console.error(e);
      }
    }

    _checkConfigured(method) {
      if (this._state !== 'configured') {
        throw new DOMException(fail(this._iface, method, `Cannot call '${method}' on a ${this._state} codec.`), 'InvalidStateError');
      }
    }

    _dequeued() {
      if (this._queue > 0) this._queue--;
      lh.dispatch(this, new Event('dequeue'));
    }

    _event(run, code, payload, number, flag) {
      if (run !== this._runs[0]) {
        run.held.push([code, payload, number, flag]);
        return;
      }

      if (code === VCODEC.done) {
        this._dequeued();
        return;
      }

      if (code === VCODEC.flushed && payload === 0) {
        this._end(run);
        const next = this._runs[0];

        // an output callback may reset the codec: the rest is dropped as in _end()
        for (const e of next.held.splice(0)) {
          if (!next.ended) this._event(next, ...e);
          else if (e[0] === 2) lh.vfClose(e[1]);
        }

        return;
      }

      if (code === VCODEC.flushed) {
        const p = this._flushes.get(payload);
        this._flushes.delete(payload);
        if (p) p.resolve();
        return;
      }

      if (code === VCODEC.error) {
        this._fatal(new DOMException(String(payload || 'Codec error.'), 'EncodingError'));
        return;
      }

      this._produced(run, code, payload, number, flag);
    }

    flush() {
      if (this._state !== 'configured') {
        return Promise.reject(new DOMException(
          fail(this._iface, 'flush', `Cannot call 'flush' on a ${this._state} codec.`),
          'InvalidStateError'
        ));
      }

      const token = this._flushNext++;

      return new Promise((resolve, reject) => {
        this._flushes.set(token, { resolve, reject });

        if (this._run && lh.vcFlush(this._run.id, token)) this._run.used = true;
        else {
          this._flushes.delete(token);
          resolve();
        }

        this._afterFlush();
      });
    }

    _afterFlush() { }

    reset() {
      if (this._state === 'closed') {
        throw new DOMException(fail(this._iface, 'reset', 'Cannot call \'reset\' on a closed codec.'), 'InvalidStateError');
      }

      this._drop();
      this._state = 'unconfigured';
      this._abortFlushes(new DOMException('Aborted due to reset.', 'AbortError'));
    }

    close() {
      if (this._state === 'closed') return;

      this._drop();
      this._state = 'closed';
      this._abortFlushes(new DOMException('Aborted due to close.', 'AbortError'));
    }
  }

  const ENCODER_KEYS = [
    'codec', 'width', 'height', 'displayWidth', 'displayHeight', 'bitrate', 'framerate', 'hardwareAcceleration', 'alpha',
    'scalabilityMode', 'bitrateMode', 'latencyMode', 'contentHint', 'avc', 'hevc'
  ];

  function checkEncoderConfig(config, method) {
    if (!config || typeof config !== 'object') throw new TypeError(fail('VideoEncoder', method, 'config is not an object.'));
    if (typeof config.codec !== 'string' || !config.codec.trim()) {
      throw new TypeError(fail('VideoEncoder', method, 'Invalid codec; codec is required.'));
    }

    if (!(config.width > 0) || !(config.height > 0)) throw new TypeError(fail('VideoEncoder', method, 'Invalid width or height.'));
  }

  function encoderSupported(config) {
    if (config.hardwareAcceleration === 'prefer-hardware') return false; // only software encoders
    if (config.scalabilityMode !== undefined && config.scalabilityMode !== 'L1T1') return false;
    if (config.alpha === 'keep') return false;
    return !!lh.vcSupported(true, config.codec, config.width >>> 0, config.height >>> 0);
  }

  // the codecs carry a timestamp only: a frame's duration waits here for its result
  function keepDuration(run, timestamp, duration) {
    if (duration === null || duration === undefined) return;

    if (!run.durations) run.durations = new Map();
    run.durations.set(timestamp, duration);
  }

  function takeDuration(run, timestamp) {
    const duration = run.durations && run.durations.get(timestamp);
    if (duration === undefined) return undefined;

    run.durations.delete(timestamp);
    return duration;
  }

  // H.264 with start codes to H.264 with lengths; with parameter sets in it, their avcC record too
  function avcOf(payload) {
    const bytes = bytesView(payload) || new Uint8Array(payload);
    const units = [];

    let from = -1;
    for (let i = 0; i + 2 < bytes.length; i++) {
      if (bytes[i] !== 0 || bytes[i + 1] !== 0 || bytes[i + 2] !== 1) continue;

      if (from >= 0) units.push(bytes.subarray(from, bytes[i - 1] === 0 ? i - 1 : i));
      from = i + 3;
      i += 2;
    }
    if (from < 0) return null;
    units.push(bytes.subarray(from));

    const SPS = 7;
    const PPS = 8;
    const DELIMITER = 9;
    const kind = u => u[0] & 31;
    const sps = units.filter(u => kind(u) === SPS);
    const pps = units.filter(u => kind(u) === PPS);
    const rest = units.filter(u => u.length && ![SPS, PPS, DELIMITER].includes(kind(u)));

    const data = new Uint8Array(rest.reduce((n, u) => n + 4 + u.length, 0));
    const view = new DataView(data.buffer);
    let at = 0;
    for (const u of rest) {
      view.setUint32(at, u.length);
      data.set(u, at + 4);
      at += 4 + u.length;
    }

    if (!sps.length || !pps.length) return { data, description: null };

    // version 1, the profile's three bytes, 4-byte lengths, then both lists with 2-byte sizes
    const sized = u => [u.length >> 8, u.length & 255, ...u];
    const record = [
      1, sps[0][1], sps[0][2], sps[0][3], 0xff,
      0xe0 | sps.length, ...sps.flatMap(sized),
      pps.length, ...pps.flatMap(sized)
    ];

    return { data, description: new Uint8Array(record).buffer };
  }

  class VideoEncoder extends CodecBase {
    constructor(init) {
      super(init, 'VideoEncoder');
    }

    get encodeQueueSize() { return this._queue; }

    static isConfigSupported(config) {
      try {
        checkEncoderConfig(config, 'isConfigSupported');
      } catch (e) {
        return Promise.reject(e);
      }

      return Promise.resolve({ supported: encoderSupported(config), config: cleanConfig(config, ENCODER_KEYS) });
    }

    configure(config) {
      if (this._state === 'closed') {
        throw new DOMException(fail('VideoEncoder', 'configure', 'Cannot call \'configure\' on a closed codec.'), 'InvalidStateError');
      }

      checkEncoderConfig(config, 'configure');

      if (!encoderSupported(config)) {
        this._state = 'configured';
        lh.ownTimers.queueMicrotask(() => this._fatal(new DOMException('Unsupported configuration.', 'NotSupportedError')));
        return;
      }

      this._start(
        cleanConfig(config, ENCODER_KEYS),
        true,
        config.codec,
        config.width >>> 0,
        config.height >>> 0,
        +config.bitrate || 0,
        +config.framerate || 0,
        config.latencyMode === 'realtime'
      );
    }

    encode(frame, options) {
      this._checkConfigured('encode');

      if (!(frame instanceof VideoFrame)) throw new TypeError(fail('VideoEncoder', 'encode', "parameter 1 is not of type 'VideoFrame'."));
      if (!frame._id) throw new TypeError(fail('VideoEncoder', 'encode', 'The frame has been closed.'));

      const key = !!(options && options.keyFrame);

      if (this._run && lh.vcEncode(this._run.id, frame._visibleId, frame._timestamp, key)) {
        this._run.used = true;
        keepDuration(this._run, frame._timestamp, frame._duration);
        this._queue++;
      }
    }

    _produced(run, code, payload, number, flag) {
      if (code !== 1) return;

      // the encoder gives H.264 with start codes; without avc: { format: 'annexb' } the page gets lengths and avcC
      const avc = /^avc[13]\./.test(run.config.codec) && !(run.config.avc && run.config.avc.format === 'annexb')
        ? avcOf(payload)
        : null;

      const chunk = new EncodedVideoChunk({
        type: flag ? 'key' : 'delta',
        timestamp: number,
        duration: takeDuration(run, number),
        data: avc ? avc.data : payload
      });

      let metadata = {};

      if (!run.described && flag) {
        run.described = true;

        const c = run.config;

        metadata = {
          decoderConfig: {
            codec: c.codec,
            codedWidth: c.width & ~1,
            codedHeight: c.height & ~1,
            colorSpace: { primaries: 'smpte170m', transfer: 'smpte170m', matrix: 'smpte170m', fullRange: false }
          }
        };

        if (c.displayWidth && c.displayHeight) {
          metadata.decoderConfig.displayAspectWidth = c.displayWidth;
          metadata.decoderConfig.displayAspectHeight = c.displayHeight;
        }
        if (avc && avc.description) metadata.decoderConfig.description = avc.description;
      }

      try {
        this._output.call(undefined, chunk, metadata);
      } catch (e) {
        global.reportError ? global.reportError(e) : console.error(e);
      }
    }
  }

  const DECODER_KEYS = [
    'codec', 'description', 'codedWidth', 'codedHeight', 'displayAspectWidth', 'displayAspectHeight', 'colorSpace',
    'hardwareAcceleration', 'optimizeForLatency', 'rotation', 'flip'
  ];

  function checkDecoderConfig(config, method) {
    if (!config || typeof config !== 'object') throw new TypeError(fail('VideoDecoder', method, 'config is not an object.'));
    if (typeof config.codec !== 'string' || !config.codec.trim()) {
      throw new TypeError(fail('VideoDecoder', method, 'Invalid codec; codec is required.'));
    }
  }

  function decoderSupported(config) {
    if (config.hardwareAcceleration === 'prefer-hardware') return false;
    return !!lh.vcSupported(false, config.codec, config.codedWidth >>> 0, config.codedHeight >>> 0);
  }

  // avcC (ISO 14496-15) -> SPS and PPS as Annex B, plus the NAL length size
  function parseAvcc(desc) {
    const b = bytesView(desc);
    if (!b || b.length < 7 || b[0] !== 1) return null;

    const lengthSize = (b[4] & 3) + 1;
    const parts = [];
    let at = 5;

    for (const countMask of [0x1f, 0xff]) {
      if (at >= b.length) break;

      const count = b[at++] & countMask;

      for (let i = 0; i < count && at + 2 <= b.length; i++) {
        const len = (b[at] << 8) | b[at + 1];
        at += 2;
        parts.push(b.subarray(at, at + len));
        at += len;
      }
    }

    return { lengthSize, header: annexB(parts) };
  }

  function annexB(nals) {
    let size = 0;
    for (const n of nals)
      size += 4 + n.length;

    const out = new Uint8Array(size);
    let at = 0;

    for (const n of nals) {
      out[at + 3] = 1;
      out.set(n, at + 4);
      at += 4 + n.length;
    }

    return out;
  }

  function lengthPrefixedToAnnexB(data, lengthSize) {
    const nals = [];

    for (let at = 0; at + lengthSize <= data.length;) {
      let len = 0;

      for (let i = 0; i < lengthSize; i++)
        len = len * 256 + data[at + i];

      at += lengthSize;
      nals.push(data.subarray(at, at + len));
      at += len;
    }

    return annexB(nals);
  }

  class VideoDecoder extends CodecBase {
    constructor(init) {
      super(init, 'VideoDecoder');
      this._needKey = true;
      this._avcc = null;
    }

    get decodeQueueSize() { return this._queue; }

    static isConfigSupported(config) {
      try {
        checkDecoderConfig(config, 'isConfigSupported');
      } catch (e) {
        return Promise.reject(e);
      }

      return Promise.resolve({ supported: decoderSupported(config), config: cleanConfig(config, DECODER_KEYS) });
    }

    configure(config) {
      if (this._state === 'closed') {
        throw new DOMException(fail('VideoDecoder', 'configure', 'Cannot call \'configure\' on a closed codec.'), 'InvalidStateError');
      }

      checkDecoderConfig(config, 'configure');

      if (!decoderSupported(config)) {
        this._state = 'configured';
        lh.ownTimers.queueMicrotask(() => this._fatal(new DOMException('Unsupported configuration.', 'NotSupportedError')));
        return;
      }

      this._avcc = /^avc[13]\./.test(config.codec) && config.description ? parseAvcc(config.description) : null;
      this._needKey = true;

      this._start(
        cleanConfig(config, DECODER_KEYS),
        false,
        config.codec,
        config.codedWidth >>> 0,
        config.codedHeight >>> 0,
        0,
        0,
        !!config.optimizeForLatency
      );
    }

    decode(chunk) {
      this._checkConfigured('decode');

      if (!(chunk instanceof EncodedVideoChunk)) {
        throw new TypeError(fail('VideoDecoder', 'decode', "parameter 1 is not of type 'EncodedVideoChunk'."));
      }

      const key = chunk.type === 'key';

      if (this._needKey && !key) {
        throw new DOMException(fail('VideoDecoder', 'decode', 'A key frame is required after configure() or flush().'), 'DataError');
      }

      this._needKey = false;

      let data = chunk._data;

      if (this._avcc) {
        data = lengthPrefixedToAnnexB(data, this._avcc.lengthSize);

        if (key) {
          const joined = new Uint8Array(this._avcc.header.length + data.length);
          joined.set(this._avcc.header);
          joined.set(data, this._avcc.header.length);
          data = joined;
        }
      }

      if (this._run && lh.vcDecode(this._run.id, data, chunk.timestamp, key)) {
        this._run.used = true;
        keepDuration(this._run, chunk.timestamp, chunk.duration);
        this._queue++;
      }
    }

    _afterFlush() {
      this._needKey = true;
    }

    reset() {
      super.reset();
      this._needKey = true;
    }

    _produced(run, code, payload, number) {
      if (code !== 2) return;

      const c = run.config;
      const frame = new VideoFrame(KEY, {
        id: payload,
        timestamp: number,
        duration: takeDuration(run, number),
        rotation: c.rotation,
        flip: c.flip,
        colorSpace: c.colorSpace,
        aspect: c.displayAspectWidth / c.displayAspectHeight
      });

      try {
        this._output.call(undefined, frame);
      } catch (e) {
        global.reportError ? global.reportError(e) : console.error(e);
      }
    }
  }

  // camera and screen tracks from getUserMedia/getDisplayMedia as a stream of VideoFrames
  class MediaStreamTrackProcessor {
    constructor(init) {
      // the older form Chrome still takes: (track, bufferSize)
      if (global.MediaStreamTrack && init instanceof global.MediaStreamTrack) init = { track: init, maxBufferSize: arguments[1] };

      const track = init && init.track;

      if (!global.MediaStreamTrack || !(track instanceof global.MediaStreamTrack)) {
        throw lh.bindingError(TypeError, "Failed to construct 'MediaStreamTrackProcessor': ", "required member track is undefined.");
      }

      if (track.readyState === 'ended') {
        throw lh.bindingError(TypeError, "Failed to construct 'MediaStreamTrackProcessor': ", "The track is ended.");
      }

      if (track.kind === 'audio') {
        this._readable = audioFrames(track, init);
        return;
      }

      let seq = 0;
      let timer = 0;
      const id = track._id;

      const poll = (controller, resolve) => {
        if (track.readyState === 'ended') {
          try {
            controller.close();
          } catch (e) { }
          resolve();
          return;
        }

        const got = lh.vfFromTrack(id, seq);
        if (!got) {
          timer = setTimeout(() => poll(controller, resolve), 8);
          return;
        }

        seq = got[1];
        controller.enqueue(new VideoFrame(KEY, {
          id: got[0],
          timestamp: Math.round(performance.now() * 1000),
          format: 'BGRX',
          colorSpace: SRGB
        }));
        resolve();
      };

      this._readable = new global.ReadableStream({
        pull: (controller) => new Promise((resolve) => poll(controller, resolve)),
        cancel: () => clearTimeout(timer),
      }, { highWaterMark: Math.max(1, (init.maxBufferSize >>> 0) || 1) });
    }

    get readable() { return this._readable; }
  }

  // AudioData: samples held in script, in the format they came in (u8, s16, s32, f32, interleaved or planar)
  const SAMPLE = { u8: [1, Uint8Array], s16: [2, Int16Array], s32: [4, Int32Array], f32: [4, Float32Array] };
  const AUDIO_FORMATS = Object.keys(SAMPLE).flatMap((f) => [f, f + '-planar']);

  function sampleOf(format) {
    return SAMPLE[format.replace('-planar', '')];
  }

  function toFloat(v, base) {
    return base === 'u8' ? (v - 128) / 128
      : base === 's16' ? v / 32768
      : base === 's32' ? v / 2147483648
      : v;
  }

  function fromFloat(v, base) {
    if (base === 'f32') return v;

    const c = Math.max(-1, Math.min(1, v));

    return base === 'u8' ? Math.round(c * 127 + 128)
      : base === 's16' ? Math.round(c * 32767)
      : Math.round(c * 2147483647);
  }

  class AudioData {
    constructor(init) {
      const f = (m) => lh.bindingError(TypeError, "Failed to construct 'AudioData': ", m);

      if (!init || typeof init !== 'object') throw f("parameter 1 is not of type 'AudioDataInit'.");

      for (const k of ['data', 'format', 'numberOfChannels', 'numberOfFrames', 'sampleRate', 'timestamp']) {
        if (init[k] === undefined) throw f(`Failed to read the '${k}' property from 'AudioDataInit': Required member is undefined.`);
      }

      const format = String(init.format);

      if (!AUDIO_FORMATS.includes(format)) {
        throw f(
          `Failed to read the 'format' property from 'AudioDataInit': The provided value '${format}' is not a valid enum value of type AudioSampleFormat.`
        );
      }

      const channels = init.numberOfChannels >>> 0;
      const frames = init.numberOfFrames >>> 0;
      const rate = +init.sampleRate;
      if (!channels || !frames || !(rate > 0)) throw f('Invalid number of channels, frames or sample rate.');

      const bytes = bytesView(init.data);
      const need = channels * frames * sampleOf(format)[0];
      if (!bytes || bytes.byteLength < need) throw f('data is too small: needs ' + need + ' bytes.');

      this._format = format;
      this._rate = rate;
      this._frames = frames;
      this._channels = channels;
      this._timestamp = Math.trunc(+init.timestamp) || 0;
      this._bytes = bytes.slice(0, need);
    }

    get format() { return this._bytes ? this._format : null; }
    get sampleRate() { return this._bytes ? this._rate : 0; }
    get numberOfFrames() { return this._bytes ? this._frames : 0; }
    get numberOfChannels() { return this._bytes ? this._channels : 0; }
    get duration() { return this._bytes ? Math.trunc(this._frames * 1e6 / this._rate) : 0; }
    get timestamp() { return this._timestamp; }

    _closedCheck(method) {
      if (!this._bytes) throw new DOMException(fail('AudioData', method, 'AudioData is closed.'), 'InvalidStateError');
    }

    _plan(options, method) {
      this._closedCheck(method);

      const o = options || {};

      if (o.planeIndex === undefined) {
        throw lh.bindingError(
          TypeError,
          fail('AudioData', method, ''),
          "Failed to read the 'planeIndex' property from 'AudioDataCopyToOptions': Required member is undefined."
        );
      }

      const format = o.format === undefined ? this._format : String(o.format);
      const planar = format.endsWith('-planar');
      const plane = o.planeIndex >>> 0;
      if (plane >= (planar ? this._channels : 1)) throw new RangeError(fail('AudioData', method, 'Invalid planeIndex.'));

      const offset = (o.frameOffset >>> 0);
      if (offset >= this._frames) throw new RangeError(fail('AudioData', method, 'frameOffset is out of range.'));

      const count = o.frameCount === undefined ? this._frames - offset : o.frameCount >>> 0;
      if (offset + count > this._frames) throw new RangeError(fail('AudioData', method, 'frameCount is too large.'));

      return { format, planar, plane, offset, count, size: count * (planar ? 1 : this._channels) * sampleOf(format)[0] };
    }

    allocationSize(options) {
      return this._plan(options, 'allocationSize').size;
    }

    copyTo(destination, options) {
      const p = this._plan(options, 'copyTo');

      const out = bytesView(destination);

      if (!out) {
        throw lh.bindingError(TypeError, fail('AudioData', 'copyTo', ''), "parameter 1 is not of type '(ArrayBuffer or ArrayBufferView)'.");
      }

      if (out.byteLength < p.size) throw new RangeError(fail('AudioData', 'copyTo', 'destination is not large enough.'));

      const srcPlanar = this._format.endsWith('-planar');
      const sBase = this._format.replace('-planar', '');
      const dBase = p.format.replace('-planar', '');
      const [sSize, SArr] = SAMPLE[sBase];
      const [dSize, DArr] = SAMPLE[dBase];

      const src = new SArr(this._bytes.buffer, this._bytes.byteOffset, this._bytes.byteLength / sSize);
      // a typed array can't start at any byte
      const aligned = out.byteOffset % dSize === 0;
      const dst = aligned
        ? new DArr(out.buffer, out.byteOffset, Math.floor(out.byteLength / dSize))
        : new DArr(p.size / dSize);

      const ch = this._channels;
      const n = this._frames;

      const at = (c, i) => (srcPlanar ? c * n + i : i * ch + c);
      const same = sBase === dBase;

      let k = 0;
      for (let i = p.offset; i < p.offset + p.count; i++) {
        for (let c = p.planar ? p.plane : 0; c < (p.planar ? p.plane + 1 : ch); c++) {
          const v = src[at(c, i)];
          dst[k++] = same ? v : fromFloat(toFloat(v, sBase), dBase);
        }
      }

      if (!aligned) out.set(new Uint8Array(dst.buffer));
    }

    clone() {
      this._closedCheck('clone');

      return new AudioData({
        format: this._format,
        sampleRate: this._rate,
        numberOfFrames: this._frames,
        numberOfChannels: this._channels,
        timestamp: this._timestamp,
        data: this._bytes
      });
    }

    close() {
      this._bytes = null;
    }
  }

  // an audio track as AudioData of about 10 ms each (Chrome's size), f32-planar, through a Web Audio graph
  function audioFrames(track, init) {
    let actx = null;
    let node = null;

    const queue = [];
    const waiting = [];

    const stop = () => {
      if (!actx) return;

      node.onaudioprocess = null;
      actx.close().catch(() => { });
      actx = null;
    };

    const start = (controller) => {
      const settings = track.getSettings ? track.getSettings() : {};
      actx = new global.AudioContext({ sampleRate: settings.sampleRate || 48000 });

      const stream = new global.MediaStream([track]);
      const src = actx.createMediaStreamSource(stream);
      const chans = Math.max(1, Math.min(2, settings.channelCount || 1));

      node = actx.createScriptProcessor(512, chans, 1);
      const silent = actx.createGain();
      silent.gain.value = 0;

      src.connect(node);
      node.connect(silent);
      silent.connect(actx.destination);

      let frames = 0;

      node.onaudioprocess = (e) => {
        const b = e.inputBuffer;
        const n = b.length;
        const data = new Float32Array(n * chans);
        for (let c = 0; c < chans; c++)
          data.set(b.getChannelData(Math.min(c, b.numberOfChannels - 1)), c * n);

        const ts = Math.round(frames * 1e6 / actx.sampleRate);
        frames += n;

        const d = new AudioData({
          format: 'f32-planar',
          sampleRate: actx.sampleRate,
          numberOfFrames: n,
          numberOfChannels: chans,
          timestamp: ts,
          data
        });

        if (waiting.length) {
          controller.enqueue(d);
          waiting.shift()();
          return;
        }

        queue.push(d);
        // nobody reads: the oldest go (Chrome drops too)
        while (queue.length > Math.max(1, (init.maxBufferSize >>> 0) || 10))
          queue.shift().close();
      };

      actx.resume().catch(() => { });

      const finish = () => {
        if (!actx) return;

        stop();

        for (const d of queue.splice(0))
          controller.enqueue(d);
        controller.close();

        for (const w of waiting.splice(0))
          w();
      };

      track.addEventListener('ended', finish);
      // track.stop() fires no 'ended', but it leaves this stream without a live track
      stream.addEventListener('inactive', finish);
    };

    return new global.ReadableStream({
      start,
      pull: (controller) => {
        if (queue.length) {
          controller.enqueue(queue.shift());
          return;
        }

        if (!actx) return;
        return new Promise((resolve) => waiting.push(resolve));
      },
      cancel: stop,
    }, { highWaterMark: 0 });
  }

  // ImageCapture: photos and frames from a camera track. Photo sizes come from the camera (96 up to its largest photo or
  // video size); grabFrame is the newest frame, takePhoto that frame as a JPEG at the asked size.
  class ImageCapture {
    constructor(track) {
      if (!global.MediaStreamTrack || !(track instanceof global.MediaStreamTrack)) {
        throw lh.bindingError(TypeError, "Failed to construct 'ImageCapture': ", "parameter 1 is not of type 'MediaStreamTrack'.");
      }

      if (track.kind !== 'video') {
        throw new DOMException(
          "Failed to construct 'ImageCapture': Cannot construct an ImageCapture with a non-video MediaStreamTrack.",
          'NotSupportedError'
        );
      }

      this[KEY] = { track };
    }

    get track() { return this[KEY].track; }

    _live(method) {
      const t = this[KEY].track;

      if (t.readyState !== 'live' || !t.enabled || t.muted) {
        return Promise.reject(new DOMException(
          "Failed to execute '" + method + "' on 'ImageCapture': The associated Track is in an invalid state",
          'InvalidStateError'
        ));
      }

      return null;
    }

    _info() {
      return lh.captureInfo(this[KEY].track._id);
    }

    getPhotoCapabilities() {
      const bad = this._live('getPhotoCapabilities');
      if (bad) return bad;

      const i = this._info() || [];
      const w = i[24] || i[11] || i[2] || 640;
      const h = i[25] || i[13] || i[3] || 480;

      return Promise.resolve({
        imageHeight: { max: h, min: Math.min(96, h), step: 1 },
        imageWidth: { max: w, min: Math.min(96, w), step: 1 },
        redEyeReduction: 'never'
      });
    }

    getPhotoSettings() {
      const bad = this._live('getPhotoSettings');
      if (bad) return bad;

      const i = this._info() || [];
      return Promise.resolve({ imageHeight: i[3] || 0, imageWidth: i[2] || 0 });
    }

    // the newest frame as a VideoFrame, waiting up to a second for the first one
    _frame(method) {
      const t = this[KEY].track;
      const start = performance.now();

      return new Promise((resolve, reject) => {
        const poll = () => {
          if (t.readyState !== 'live') {
            reject(new DOMException(
              "Failed to execute '" + method + "' on 'ImageCapture': The associated Track is in an invalid state",
              'InvalidStateError'
            ));
            return;
          }

          const got = lh.vfFromTrack(t._id, 0);
          if (got) {
            resolve(new VideoFrame(KEY, {
              id: got[0],
              timestamp: Math.round(performance.now() * 1000),
              format: 'BGRX',
              colorSpace: SRGB
            }));
            return;
          }

          if (performance.now() - start > 1000) {
            reject(new DOMException("Failed to execute '" + method + "' on 'ImageCapture': Unknown error.", 'UnknownError'));
            return;
          }

          setTimeout(poll, 8);
        };

        poll();
      });
    }

    grabFrame() {
      const bad = this._live('grabFrame');
      if (bad) return bad;

      return this._frame('grabFrame').then((f) => global.createImageBitmap(f).finally(() => f.close()));
    }

    takePhoto(settings) {
      const bad = this._live('takePhoto');
      if (bad) return bad;

      return this._frame('takePhoto').then((f) => {
        const w = settings && settings.imageWidth > 0 ? Math.round(settings.imageWidth) : f.displayWidth;
        const h = settings && settings.imageHeight > 0 ? Math.round(settings.imageHeight) : f.displayHeight;

        const c = new global.OffscreenCanvas(w, h);

        try {
          c.getContext('2d').drawImage(f, 0, 0, w, h);
        } finally {
          f.close();
        }

        return c.convertToBlob({ type: 'image/jpeg' });
      });
    }
  }

  Object.assign(global, { VideoFrame, VideoColorSpace, EncodedVideoChunk, VideoEncoder, VideoDecoder });
  global.AudioData = AudioData;

  if (global.MediaStreamTrack) global.MediaStreamTrackProcessor = MediaStreamTrackProcessor;
  if (global.MediaStreamTrack && global.document) global.ImageCapture = ImageCapture;

  for (const C of [
    VideoFrame,
    VideoColorSpace,
    EncodedVideoChunk,
    VideoEncoder,
    VideoDecoder,
    MediaStreamTrackProcessor,
    AudioData,
    ImageCapture
  ]) {
    defProp(C.prototype, Symbol.toStringTag, { value: C.name, configurable: true });
  }
})(globalThis);
