'use strict';
(function (global) {
  const lh = global.__yh;
  if (!lh.waCreate) return;

  const defProp = Object.defineProperty;
  const { trust } = lh;
  const DOMException = global.DOMException;
  const Event = global.Event;
  const EventTarget = global.EventTarget;

  // must match the engine's enums
  const T = {
    destination: 0, gain: 1, oscillator: 2, bufferSource: 3, biquad: 4, delay: 5, stereoPanner: 6, panner: 7, analyser: 8, compressor: 9,
    waveShaper: 10, constantSource: 11, convolver: 12, splitter: 13, merger: 14, iir: 15, scriptProcessor: 16, mediaSource: 17,
    listener: 18, streamDestination: 20
  };

  // wa_call in js_codes.h
  const OP = {
    create: 0, param: 1, automate: 2, cancel: 3, paramValue: 4, prop: 5, connect: 6, connectParam: 7, disconnect: 8, start: 9, stop: 10,
    release: 11, time: 12, running: 13, close: 14, buffer: 15, curve: 16, wave: 17, iir: 18, analyser: 19, reduction: 20, scriptOutput: 21,
    render: 22, makeBuffer: 23, dropBuffer: 24
  };

  // wa_event in js_codes.h
  const WA_EVENT = { sourceEnded: 1, scriptInput: 2, offlineDone: 3, decoded: 4, audibleChanged: 5 };

  const PROP = {
    type: 0, loop: 1, loopStart: 2, loopEnd: 3, channelCount: 4, channelCountMode: 5, channelInterpretation: 6, maxDelayTime: 7, fftSize: 8,
    normalize: 9, distanceModel: 11, refDistance: 12, maxDistance: 13, rolloffFactor: 14, coneInnerAngle: 15, coneOuterAngle: 16,
    coneOuterGain: 17, bufferSize: 18, scriptIn: 19, scriptOut: 20
  };

  const contexts = new Map(); // id -> WeakRef(context), until it closes

  const contextOf = (id) => {
    const ref = contexts.get(id);
    return ref && ref.deref();
  };

  // a context plays on, and a resume() waits for its gesture, with no one holding the context
  const kept = new Set();

  function keep(c) {
    if (c._state === 'running' || c._resumes.length) kept.add(c);
    else kept.delete(c);
  }

  const droppedContexts = new FinalizationRegistry((id) => {
    if (contexts.delete(id)) lh.waCall(id, OP.close);
  });

  const decodes = new Map();

  // nodes the page dropped leave the graph; started sources still play to the end
  const released = new FinalizationRegistry((h) => {
    const c = contextOf(h.ctx);
    if (!c) return;

    lh.waCall(h.ctx, OP.release, h.id);
    if (c._worklet) c._worklet._nodes.delete(h.id);
  });

  const droppedBuffers = new FinalizationRegistry((h) => {
    if (contexts.has(h.ctx)) lh.waCall(h.ctx, OP.dropBuffer, h.id);
  });

  const notSupported = (what) => new DOMException(what, 'NotSupportedError');
  const range = (what) => new RangeError(what);

  function f32(a) {
    return a instanceof Float32Array ? a : new Float32Array(a);
  }

  function copyBuffer(a) {
    const v = f32(a);

    return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
  }

  function callBack(fn, arg) {
    if (typeof fn === 'function') {
      try {
        fn(arg);
      } catch (e) {
        lh.reportError(e);
      }
    }
  }

  function fire(target, type) {
    lh.dispatch(target, trust(new Event(type)));
  }

  class AudioBuffer {
    constructor(options) {
      if (!options || typeof options !== 'object') {
        throw lh.bindingError(TypeError, "Failed to construct 'AudioBuffer': ", "1 argument required, but only 0 present.");
      }

      const ch = options.numberOfChannels === undefined ? 1 : options.numberOfChannels >>> 0;
      const len = options.length >>> 0;
      const rate = Number(options.sampleRate);

      if (ch < 1 || ch > 32) {
        throw notSupported(`Failed to construct 'AudioBuffer': The number of channels provided (${ch}) is outside the range [1, 32].`);
      }
      if (len < 1) {
        throw notSupported(
          "Failed to construct 'AudioBuffer': The number of frames provided (0) is less than or equal to the minimum bound (0)."
        );
      }
      if (!(rate >= 3000 && rate <= 768000)) {
        throw notSupported(`Failed to construct 'AudioBuffer': The sample rate provided (${rate}) is outside the range [3000, 768000].`);
      }

      this._rate = rate;
      this._length = len;
      this._data = [];

      for (let i = 0; i < ch; i++)
        this._data.push(new Float32Array(len));

      this._version = 0;
      this._handles = new Map();
    }

    get sampleRate() { return this._rate; }
    get length() { return this._length; }
    get duration() { return this._length / this._rate; }
    get numberOfChannels() { return this._data.length; }

    getChannelData(c) {
      c = c >>> 0;
      if (c >= this._data.length) {
        throw new DOMException(
          `Failed to execute 'getChannelData' on 'AudioBuffer': channel index (${c}) exceeds number of channels (${this._data.length})`,
          'IndexSizeError'
        );
      }

      this._shared = true;
      return this._data[c];
    }

    copyFromChannel(dest, c, start = 0) {
      const src = this._data[c >>> 0];
      if (!src) throw new DOMException('The channel number is out of range', 'IndexSizeError');

      start = start >>> 0;
      if (start < src.length) dest.set(src.subarray(start, start + Math.min(dest.length, src.length - start)));
    }

    copyToChannel(source, c, start = 0) {
      const dst = this._data[c >>> 0];
      if (!dst) throw new DOMException('The channel number is out of range', 'IndexSizeError');

      start = start >>> 0;
      if (start < dst.length) dst.set(source.subarray(0, Math.min(source.length, dst.length - start)), start);

      this._version++;
    }

    _handle(ctx) {
      const h = this._handles.get(ctx._id);
      // the page writes into the arrays it holds without telling
      if (h && h.version === this._version && !this._shared) return h.id;

      const id = lh.waCall(ctx._id, OP.makeBuffer, this._rate, this._data.map(copyBuffer));

      if (h) {
        lh.waCall(ctx._id, OP.dropBuffer, h.id);
        h.id = id;
        h.version = this._version;
        return id;
      }

      const made = { ctx: ctx._id, id, version: this._version };
      this._handles.set(ctx._id, made);
      droppedBuffers.register(this, made);

      return id;
    }
  }

  function bufferFrom(arrays, rate) {
    const n = arrays.length ? arrays[0].byteLength / 4 : 0;
    const b = new AudioBuffer({ numberOfChannels: Math.max(1, arrays.length), length: Math.max(1, n), sampleRate: rate });

    arrays.forEach((ab, i) => { b._data[i] = new Float32Array(ab); });

    return b;
  }

  class AudioParam {
    constructor(node, index, def, min, max, rate) {
      this._node = node;
      this._index = index;
      this._value = def;
      this._def = def;
      this._min = min;
      this._max = max;
      this._rate = rate;
      this._automated = false;
    }

    get value() {
      const n = this._node;

      if (this._automated && !n.context._closed) return lh.waCall(n.context._id, OP.paramValue, n._id, this._index);
      return this._value;
    }

    set value(v) {
      v = Number(v);
      if (!isFinite(v)) {
        throw lh.bindingError(TypeError, "Failed to set the 'value' property on 'AudioParam': ", "The provided float value is non-finite.");
      }

      this._value = Math.fround(v);
      this._call(OP.param, v);
    }

    get defaultValue() { return this._def; }
    get minValue() { return this._min; }
    get maxValue() { return this._max; }
    get automationRate() { return this._rate; }

    set automationRate(v) {
      if (v === 'a-rate' || v === 'k-rate') this._rate = v;
    }

    _call(op, ...args) {
      const n = this._node;
      if (!n.context._closed) lh.waCall(n.context._id, op, n._id, this._index, ...args);
    }

    _event(kind, time, value, tc, duration, curve) {
      time = Number(time);
      if (!(time >= 0)) throw range(`The start time provided (${time}) is less than the minimum bound (0).`);

      this._automated = true;
      this._call(OP.automate, kind, time, value, tc || 0, duration || 0, curve);
      return this;
    }

    setValueAtTime(v, t) {
      this._value = Number(v);
      return this._event(0, t, Number(v));
    }

    linearRampToValueAtTime(v, t) {
      return this._event(1, t, Number(v));
    }

    exponentialRampToValueAtTime(v, t) {
      if (Number(v) === 0) {
        throw range("Failed to execute 'exponentialRampToValueAtTime' on 'AudioParam': The float target value provided (0) should not be in the range (-1.40130e-45, 1.40130e-45).");
      }

      return this._event(2, t, Number(v));
    }

    setTargetAtTime(v, t, tc) {
      return this._event(3, t, Number(v), Math.max(0, Number(tc)));
    }

    setValueCurveAtTime(values, t, duration) {
      if (!(values && values.length >= 2)) {
        throw new DOMException(
          "Failed to execute 'setValueCurveAtTime' on 'AudioParam': The curve length provided (" + (values ? values.length : 0) + ") is less than the minimum bound (2).",
          'InvalidStateError'
        );
      }
      if (!(Number(duration) > 0)) {
        throw range(
          "Failed to execute 'setValueCurveAtTime' on 'AudioParam': The duration provided is less than or equal to the minimum bound (0)."
        );
      }

      return this._event(4, t, 0, 0, Number(duration), copyBuffer(values));
    }

    cancelScheduledValues(t) {
      this._call(OP.cancel, Number(t), 0);
      return this;
    }

    cancelAndHoldAtTime(t) {
      this._call(OP.cancel, Number(t), 1);
      return this;
    }
  }

  const MODES = ['max', 'clamped-max', 'explicit'];
  const INTERPS = ['speakers', 'discrete'];

  class AudioNode extends EventTarget {
    _init(ctx, type, inputs, outputs, channels, mode, options) {
      if (!(ctx instanceof BaseAudioContext)) {
        throw lh.bindingError(TypeError, "Failed to construct 'AudioNode': ", "parameter 1 is not of type 'BaseAudioContext'.");
      }

      this._ctx = ctx;
      this._inputs = inputs;
      this._outputs = outputs;
      this._channelCount = channels;
      this._mode = mode || 'max';
      this._interp = 'speakers';

      this._id = type === T.destination ? 1
        : type === T.listener ? 2
        : lh.waCall(ctx._id, OP.create, type, inputs, outputs, channels);

      if (type !== T.destination && type !== T.listener) released.register(this, { ctx: ctx._id, id: this._id });

      if (this._mode !== 'max') this._prop(PROP.channelCountMode, MODES.indexOf(this._mode));

      this._params = [];

      if (options) {
        if (options.channelCount !== undefined) this.channelCount = options.channelCount;
        if (options.channelCountMode !== undefined) this.channelCountMode = options.channelCountMode;
        if (options.channelInterpretation !== undefined) this.channelInterpretation = options.channelInterpretation;
      }
    }

    _param(index, def, min, max, rate, options, name) {
      const p = new AudioParam(this, index, def, min, max, rate || 'a-rate');
      if (options && options[name] !== undefined) p.value = options[name];

      return p;
    }

    _prop(prop, value) {
      if (!this._ctx._closed) lh.waCall(this._ctx._id, OP.prop, this._id, prop, Number(value));
    }

    get context() { return this._ctx; }
    get numberOfInputs() { return this._inputs; }
    get numberOfOutputs() { return this._outputs; }
    get channelCount() { return this._channelCount; }

    set channelCount(v) {
      v = v >>> 0;
      if (v < 1 || v > 32) {
        throw notSupported(
          `Failed to set the 'channelCount' property on 'AudioNode': The channel count provided (${v}) is outside the range [1, 32].`
        );
      }

      this._channelCount = v;
      this._prop(PROP.channelCount, v);
    }

    get channelCountMode() { return this._mode; }

    set channelCountMode(v) {
      if (MODES.includes(v)) {
        this._mode = v;
        this._prop(PROP.channelCountMode, MODES.indexOf(v));
      }
    }

    get channelInterpretation() { return this._interp; }

    set channelInterpretation(v) {
      if (INTERPS.includes(v)) {
        this._interp = v;
        this._prop(PROP.channelInterpretation, INTERPS.indexOf(v));
      }
    }

    connect(dest, output = 0, input = 0) {
      output = output >>> 0;
      input = input >>> 0;

      if (output >= this._outputs) {
        throw new DOMException(
          `Failed to execute 'connect' on 'AudioNode': output index (${output}) exceeds number of outputs (${this._outputs}).`,
          'IndexSizeError'
        );
      }

      if (dest instanceof AudioParam) {
        if (dest._node.context !== this._ctx) {
          throw new DOMException(
            "Failed to execute 'connect' on 'AudioNode': cannot connect to an AudioParam belonging to a different audio context.",
            'InvalidAccessError'
          );
        }

        if (!this._ctx._closed) lh.waCall(this._ctx._id, OP.connectParam, this._id, output, dest._node._id, dest._index);
        return undefined;
      }

      if (!(dest instanceof AudioNode)) {
        throw lh.bindingError(TypeError, "Failed to execute 'connect' on 'AudioNode': ", "Overload resolution failed.");
      }
      if (dest._ctx !== this._ctx) {
        throw new DOMException(
          "Failed to execute 'connect' on 'AudioNode': cannot connect to an AudioNode belonging to a different audio context.",
          'InvalidAccessError'
        );
      }
      if (input >= dest._inputs) {
        throw new DOMException(
          `Failed to execute 'connect' on 'AudioNode': input index (${input}) exceeds number of inputs (${dest._inputs}).`,
          'IndexSizeError'
        );
      }

      if (!this._ctx._closed) lh.waCall(this._ctx._id, OP.connect, this._id, output, dest._id, input);
      if (this instanceof ScriptProcessorNode) this._ctx._scripts.set(this._id, this);

      return dest;
    }

    disconnect(a, b, c) {
      if (this._ctx._closed) return;

      const id = this._ctx._id;

      if (a === undefined) {
        this._ctx._scripts.delete(this._id);
        lh.waCall(id, OP.disconnect, this._id, -1, 0, -1, -1);
        return;
      }

      if (typeof a === 'number') {
        lh.waCall(id, OP.disconnect, this._id, a >>> 0, 0, -1, -1);
        return;
      }

      if (a instanceof AudioParam) {
        lh.waCall(id, OP.disconnect, this._id, b === undefined ? -1 : b >>> 0, a._node._id, -1, a._index);
        return;
      }

      if (a instanceof AudioNode) {
        lh.waCall(id, OP.disconnect, this._id, b === undefined ? -1 : b >>> 0, a._id, c === undefined ? -1 : c >>> 0, -1);
      }
    }
  }

  class AudioScheduledSourceNode extends AudioNode {
    start(when = 0, offset, duration) {
      if (this._started) {
        throw new DOMException(
          "Failed to execute 'start' on 'AudioScheduledSourceNode': cannot call start more than once.",
          'InvalidStateError'
        );
      }

      when = Number(when);
      if (!(when >= 0)) {
        throw range(
          `Failed to execute 'start' on 'AudioScheduledSourceNode': The start time provided (${when}) is less than the minimum bound (0).`
        );
      }

      for (const [name, v] of [['offset', offset], ['duration', duration]]) {
        if (v !== undefined && !(Number(v) >= 0)) {
          throw range(
            `Failed to execute 'start' on 'AudioBufferSourceNode': The ${name} provided (${Number(v)}) is less than the minimum bound (0).`
          );
        }
      }

      this._started = true;
      this._ctx._playing.set(this._id, this); // keeps it alive until 'ended'

      if (this._ctx._closed) return;

      if (this instanceof AudioBufferSourceNode && this._buffer) {
        lh.waCall(this._ctx._id, OP.buffer, this._id, this._buffer._handle(this._ctx));
      }

      lh.waCall(
        this._ctx._id,
        OP.start,
        this._id,
        when,
        offset === undefined ? 0 : Number(offset),
        duration === undefined ? -1 : Number(duration)
      );

      this._ctx._sourceStarted();
    }

    stop(when = 0) {
      if (!this._started) {
        throw new DOMException(
          "Failed to execute 'stop' on 'AudioScheduledSourceNode': cannot call stop without calling start first.",
          'InvalidStateError'
        );
      }

      when = Number(when);
      if (!(when >= 0)) {
        throw range(
          `Failed to execute 'stop' on 'AudioScheduledSourceNode': The stop time provided (${when}) is less than the minimum bound (0).`
        );
      }

      if (!this._ctx._closed) lh.waCall(this._ctx._id, OP.stop, this._id, when);
    }
  }

  const big = 3.4028234663852886e38;

  class GainNode extends AudioNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.gain, 1, 1, 2, 'max', options);
      lh.ro(this, 'gain').gain = this._param(0, 1, -big, big, 'a-rate', options, 'gain');
    }
  }

  const OSC_TYPES = ['sine', 'square', 'sawtooth', 'triangle', 'custom'];

  class OscillatorNode extends AudioScheduledSourceNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.oscillator, 0, 1, 2, 'max', options);

      const ny = ctx.sampleRate / 2;
      lh.ro(this, 'frequency').frequency = this._param(0, 440, -ny, ny, 'a-rate', options, 'frequency');
      lh.ro(this, 'detune').detune = this._param(1, 0, -153600, 153600, 'a-rate', options, 'detune');

      this._type = 'sine';
      this.onended = null;

      if (options && options.periodicWave) this.setPeriodicWave(options.periodicWave);
      else if (options && options.type) lh.ro(this, 'type').type = options.type;
    }

    get type() { return this._type; }

    set type(v) {
      if (v === 'custom') {
        throw new DOMException(
          "Failed to set the 'type' property on 'OscillatorNode': 'type' cannot be set directly to 'custom'.  Use setPeriodicWave() to create a custom Oscillator type.",
          'InvalidStateError'
        );
      }

      const i = OSC_TYPES.indexOf(v);
      if (i < 0) return;

      this._type = v;
      this._prop(PROP.type, i);
    }

    setPeriodicWave(w) {
      if (!(w instanceof PeriodicWave)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'setPeriodicWave' on 'OscillatorNode': ",
          "parameter 1 is not of type 'PeriodicWave'."
        );
      }

      this._type = 'custom';
      if (!this._ctx._closed) lh.waCall(this._ctx._id, OP.wave, this._id, copyBuffer(w._real), copyBuffer(w._imag), w._normalize ? 1 : 0);
    }
  }

  class AudioBufferSourceNode extends AudioScheduledSourceNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.bufferSource, 0, 1, 2, 'max', options);
      lh.ro(this, 'playbackRate').playbackRate = this._param(0, 1, -big, big, 'k-rate', options, 'playbackRate');
      lh.ro(this, 'detune').detune = this._param(1, 0, -big, big, 'k-rate', options, 'detune');

      this._buffer = null;
      this._loop = false;
      this._loopStart = 0;
      this._loopEnd = 0;
      this.onended = null;

      if (options) {
        if (options.buffer) this.buffer = options.buffer;
        if (options.loop !== undefined) this.loop = options.loop;
        if (options.loopStart !== undefined) this.loopStart = options.loopStart;
        if (options.loopEnd !== undefined) this.loopEnd = options.loopEnd;
      }
    }

    get buffer() { return this._buffer; }

    set buffer(b) {
      if (b !== null && !(b instanceof AudioBuffer)) {
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'buffer' property on 'AudioBufferSourceNode': ",
          "The provided value is not of type 'AudioBuffer'."
        );
      }
      if (this._buffer && b) {
        throw new DOMException(
          "Failed to set the 'buffer' property on 'AudioBufferSourceNode': Cannot set buffer to non-null after it has been already been set to a non-null buffer.",
          'InvalidStateError'
        );
      }

      this._buffer = b;
      if (!this._ctx._closed) lh.waCall(this._ctx._id, OP.buffer, this._id, b ? b._handle(this._ctx) : 0);
    }

    get loop() { return this._loop; }

    set loop(v) {
      this._loop = !!v;
      this._prop(PROP.loop, this._loop ? 1 : 0);
    }

    get loopStart() {
      return this._loopStart;
    }

    set loopStart(v) {
      this._loopStart = Number(v) || 0;
      this._prop(PROP.loopStart, this._loopStart);
    }

    get loopEnd() { return this._loopEnd; }

    set loopEnd(v) {
      this._loopEnd = Number(v) || 0;
      this._prop(PROP.loopEnd, this._loopEnd);
    }
  }

  class ConstantSourceNode extends AudioScheduledSourceNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.constantSource, 0, 1, 2, 'max', options);
      lh.ro(this, 'offset').offset = this._param(0, 1, -big, big, 'a-rate', options, 'offset');
      this.onended = null;
    }
  }

  const BIQUAD_TYPES = ['lowpass', 'highpass', 'bandpass', 'lowshelf', 'highshelf', 'peaking', 'notch', 'allpass'];

  function checkResponse(node, freq, mag, phase) {
    if (!(freq instanceof Float32Array) || !(mag instanceof Float32Array) || !(phase instanceof Float32Array)) {
      throw lh.bindingError(
        TypeError,
        "Failed to execute 'getFrequencyResponse' on '" + node + "': ",
        "parameter 1 is not of type 'Float32Array'."
      );
    }
    if (mag.length < freq.length || phase.length < freq.length) {
      throw new DOMException(
        "Failed to execute 'getFrequencyResponse' on '" + node + "': The length of the magnitude and phase arrays must be at least the length of the frequency array.",
        'InvalidAccessError'
      );
    }
  }

  class BiquadFilterNode extends AudioNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.biquad, 1, 1, 2, 'max', options);

      const ny = ctx.sampleRate / 2;
      lh.ro(this, 'frequency').frequency = this._param(0, 350, 0, ny, 'a-rate', options, 'frequency');
      lh.ro(this, 'detune').detune = this._param(1, 0, -153600, 153600, 'a-rate', options, 'detune');
      lh.ro(this, 'Q').Q = this._param(2, 1, -big, big, 'a-rate', options, 'Q');
      lh.ro(this, 'gain').gain = this._param(3, 0, -big, 1541, 'a-rate', options, 'gain');

      this._type = 'lowpass';
      if (options && options.type) lh.ro(this, 'type').type = options.type;
    }

    get type() { return this._type; }

    set type(v) {
      const i = BIQUAD_TYPES.indexOf(v);
      if (i >= 0) {
        this._type = v;
        this._prop(PROP.type, i);
      }
    }

    getFrequencyResponse(freq, mag, phase) {
      checkResponse('BiquadFilterNode', freq, mag, phase);

      const f = copyBuffer(freq);
      const m = new ArrayBuffer(freq.length * 4);
      const p = new ArrayBuffer(freq.length * 4);

      lh.waBiquadResponse(
        this._ctx.sampleRate,
        BIQUAD_TYPES.indexOf(this._type),
        this.frequency.value,
        this.detune.value,
        this.Q.value,
        this.gain.value,
        f,
        m,
        p
      );

      mag.set(new Float32Array(m));
      phase.set(new Float32Array(p));
    }
  }

  class IIRFilterNode extends AudioNode {
    constructor(ctx, options) {
      super();
      const ff = options && options.feedforward;
      const fb = options && options.feedback;

      if (!ff || !fb || !ff.length || !fb.length || ff.length > 20 || fb.length > 20) {
        throw notSupported("Failed to construct 'IIRFilterNode': the coefficients must have between 1 and 20 values.");
      }
      if (fb[0] === 0) {
        throw new DOMException("Failed to construct 'IIRFilterNode': First feedback coefficient cannot be zero.", 'InvalidStateError');
      }

      this._init(ctx, T.iir, 1, 1, 2, 'max', options);
      this._ff = Array.from(ff, Number);
      this._fb = Array.from(fb, Number);

      lh.waCall(ctx._id, OP.iir, this._id, copyBuffer(this._ff), copyBuffer(this._fb));
    }

    getFrequencyResponse(freq, mag, phase) {
      checkResponse('IIRFilterNode', freq, mag, phase);

      const ny = this._ctx.sampleRate / 2;

      for (let i = 0; i < freq.length; i++) {
        const f = freq[i];
        if (!(f >= 0 && f <= ny)) {
          mag[i] = NaN;
          phase[i] = NaN;
          continue;
        }

        const w = Math.PI * f / ny;

        let nr = 0;
        let ni = 0;
        let dr = 0;
        let di = 0;

        this._ff.forEach((c, k) => {
          nr += c * Math.cos(-w * k);
          ni += c * Math.sin(-w * k);
        });

        this._fb.forEach((c, k) => {
          dr += c * Math.cos(-w * k);
          di += c * Math.sin(-w * k);
        });

        const d2 = dr * dr + di * di;
        const hr = (nr * dr + ni * di) / d2;
        const hi = (ni * dr - nr * di) / d2;

        mag[i] = Math.hypot(hr, hi);
        phase[i] = Math.atan2(hi, hr);
      }
    }
  }

  class DelayNode extends AudioNode {
    constructor(ctx, options) {
      super();
      const max = options && options.maxDelayTime !== undefined ? Number(options.maxDelayTime) : 1;
      if (!(max > 0 && max < 180)) {
        throw notSupported(`Failed to construct 'DelayNode': The max delay time provided (${max}) is outside the range (0, 180).`);
      }

      this._init(ctx, T.delay, 1, 1, 2, 'max', options);
      this._prop(PROP.maxDelayTime, max);
      lh.ro(this, 'delayTime').delayTime = this._param(0, 0, 0, max, 'a-rate', options, 'delayTime');
    }
  }

  class StereoPannerNode extends AudioNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.stereoPanner, 1, 1, 2, 'clamped-max', options);
      lh.ro(this, 'pan').pan = this._param(0, 0, -1, 1, 'a-rate', options, 'pan');
    }
  }

  const DISTANCE = ['linear', 'inverse', 'exponential'];

  class PannerNode extends AudioNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.panner, 1, 1, 2, 'clamped-max', options);

      const o = options || {};

      lh.ro(this, 'positionX').positionX = this._param(0, 0, -big, big, 'a-rate', o, 'positionX');
      lh.ro(this, 'positionY').positionY = this._param(1, 0, -big, big, 'a-rate', o, 'positionY');
      lh.ro(this, 'positionZ').positionZ = this._param(2, 0, -big, big, 'a-rate', o, 'positionZ');
      lh.ro(this, 'orientationX').orientationX = this._param(3, 1, -big, big, 'a-rate', o, 'orientationX');
      lh.ro(this, 'orientationY').orientationY = this._param(4, 0, -big, big, 'a-rate', o, 'orientationY');
      lh.ro(this, 'orientationZ').orientationZ = this._param(5, 0, -big, big, 'a-rate', o, 'orientationZ');

      this._panning = 'equalpower';
      this._distance = 'inverse';
      this._ref = 1;
      this._max = 10000;
      this._rolloff = 1;
      this._coneIn = 360;
      this._coneOut = 360;
      this._coneGain = 0;

      for (const k of [
        'panningModel',
        'distanceModel',
        'refDistance',
        'maxDistance',
        'rolloffFactor',
        'coneInnerAngle',
        'coneOuterAngle',
        'coneOuterGain'
      ])
        if (o[k] !== undefined) this[k] = o[k];
    }

    get panningModel() { return this._panning; }

    set panningModel(v) {
      if (v === 'equalpower' || v === 'HRTF') this._panning = v;
    }

    get distanceModel() {
      return this._distance;
    }

    set distanceModel(v) {
      const i = DISTANCE.indexOf(v);
      if (i >= 0) {
        this._distance = v;
        this._prop(PROP.distanceModel, i);
      }
    }

    get refDistance() {
      return this._ref;
    }

    set refDistance(v) {
      v = Number(v);
      if (v < 0) {
        throw range(
          "Failed to set the 'refDistance' property on 'PannerNode': The refDistance provided is less than the minimum bound (0)."
        );
      }

      this._ref = v;
      this._prop(PROP.refDistance, v);
    }

    get maxDistance() {
      return this._max;
    }

    set maxDistance(v) {
      v = Number(v);
      if (!(v > 0)) {
        throw range("Failed to set the 'maxDistance' property on 'PannerNode': The maxDistance provided is less than or equal to the minimum bound (0).");
      }

      this._max = v;
      this._prop(PROP.maxDistance, v);
    }

    get rolloffFactor() {
      return this._rolloff;
    }

    set rolloffFactor(v) {
      v = Number(v);
      if (v < 0) {
        throw range(
          "Failed to set the 'rolloffFactor' property on 'PannerNode': The rolloffFactor provided is less than the minimum bound (0)."
        );
      }

      this._rolloff = v;
      this._prop(PROP.rolloffFactor, v);
    }

    get coneInnerAngle() {
      return this._coneIn;
    }

    set coneInnerAngle(v) {
      this._coneIn = Number(v);
      this._prop(PROP.coneInnerAngle, this._coneIn);
    }

    get coneOuterAngle() {
      return this._coneOut;
    }

    set coneOuterAngle(v) {
      this._coneOut = Number(v);
      this._prop(PROP.coneOuterAngle, this._coneOut);
    }

    get coneOuterGain() {
      return this._coneGain;
    }

    set coneOuterGain(v) {
      this._coneGain = Number(v);
      this._prop(PROP.coneOuterGain, this._coneGain);
    }

    setPosition(x, y, z) {
      this.positionX.value = x;
      this.positionY.value = y;
      this.positionZ.value = z;
    }

    setOrientation(x, y, z) {
      this.orientationX.value = x;
      this.orientationY.value = y;
      this.orientationZ.value = z;
    }
  }

  class AudioListener {
    constructor(ctx) {
      const node = { context: ctx, get _id() { return 2; } };
      const p = (i, d) => new AudioParam(node, i, d, -big, big, 'a-rate');
      lh.ro(this, 'positionX').positionX = p(0, 0);
      lh.ro(this, 'positionY').positionY = p(1, 0);
      lh.ro(this, 'positionZ').positionZ = p(2, 0);
      this.forwardX = p(3, 0);
      this.forwardY = p(4, 0);
      this.forwardZ = p(5, -1);
      this.upX = p(6, 0);
      this.upY = p(7, 1);
      this.upZ = p(8, 0);
    }

    setPosition(x, y, z) {
      this.positionX.value = x;
      this.positionY.value = y;
      this.positionZ.value = z;
    }

    setOrientation(x, y, z, ux, uy, uz) {
      this.forwardX.value = x;
      this.forwardY.value = y;
      this.forwardZ.value = z;
      this.upX.value = ux;
      this.upY.value = uy;
      this.upZ.value = uz;
    }
  }

  class AnalyserNode extends AudioNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.analyser, 1, 1, 2, 'max', options);
      this._fft = 2048;
      this._minDb = -100;
      this._maxDb = -30;
      this._smoothing = 0.8;

      const o = options || {};

      if (o.fftSize !== undefined) this.fftSize = o.fftSize;

      const min = o.minDecibels === undefined ? this._minDb : Number(o.minDecibels);
      const max = o.maxDecibels === undefined ? this._maxDb : Number(o.maxDecibels);
      if (!(min < max)) {
        throw new DOMException(
          `Failed to construct 'AnalyserNode': The maxDecibels value provided (${max}) must be greater than the minDecibels value (${min}).`,
          'IndexSizeError'
        );
      }

      // the one that leaves the other's old value on the right side first
      if (max > this._minDb) {
        this.maxDecibels = max;
        this.minDecibels = min;
      } else {
        this.minDecibels = min;
        this.maxDecibels = max;
      }

      if (o.smoothingTimeConstant !== undefined) this.smoothingTimeConstant = o.smoothingTimeConstant;
    }

    get fftSize() { return this._fft; }

    set fftSize(v) {
      v = v >>> 0;
      if (v < 32 || v > 32768 || (v & (v - 1))) {
        throw new DOMException(
          `Failed to set the 'fftSize' property on 'AnalyserNode': The value provided (${v}) is not a power of two in the range [32, 32768].`,
          'IndexSizeError'
        );
      }

      this._fft = v;
      this._prop(PROP.fftSize, v);
    }

    get frequencyBinCount() { return this._fft / 2; }
    get minDecibels() { return this._minDb; }

    set minDecibels(v) {
      v = Number(v);
      if (v >= this._maxDb) {
        throw new DOMException(
          `Failed to set the 'minDecibels' property on 'AnalyserNode': The minDecibels provided (${v}) is greater than or equal to the maxDecibels (${this._maxDb}).`,
          'IndexSizeError'
        );
      }

      this._minDb = v;
    }

    get maxDecibels() { return this._maxDb; }

    set maxDecibels(v) {
      v = Number(v);
      if (v <= this._minDb) {
        throw new DOMException(
          `Failed to set the 'maxDecibels' property on 'AnalyserNode': The maxDecibels provided (${v}) is less than or equal to the minDecibels (${this._minDb}).`,
          'IndexSizeError'
        );
      }

      this._maxDb = v;
    }

    get smoothingTimeConstant() { return this._smoothing; }

    set smoothingTimeConstant(v) {
      v = Number(v);
      if (!(v >= 0 && v <= 1)) {
        throw new DOMException(
          `Failed to set the 'smoothingTimeConstant' property on 'AnalyserNode': The smoothing value provided (${v}) is outside the range [0, 1].`,
          'IndexSizeError'
        );
      }

      this._smoothing = v;
    }

    _read(kind, n) {
      const ab = new ArrayBuffer(n * 4);
      if (!this._ctx._closed) lh.waCall(this._ctx._id, OP.analyser, this._id, kind, ab, this._fft, this._smoothing);

      return new Float32Array(ab);
    }

    getFloatTimeDomainData(a) {
      a.set(this._read(0, this._fft).subarray(0, a.length));
    }

    getByteTimeDomainData(a) {
      const d = this._read(0, this._fft);
      const n = Math.min(a.length, d.length);

      for (let i = 0; i < n; i++)
        a[i] = Math.max(0, Math.min(255, Math.floor(128 * (1 + d[i]))));
    }

    getFloatFrequencyData(a) {
      a.set(this._read(1, this._fft / 2).subarray(0, a.length));
    }

    getByteFrequencyData(a) {
      const d = this._read(1, this._fft / 2);
      const k = 255 / (this._maxDb - this._minDb);
      const n = Math.min(a.length, d.length);

      for (let i = 0; i < n; i++)
        a[i] = Math.max(0, Math.min(255, Math.floor(k * (d[i] - this._minDb))));
    }
  }

  class DynamicsCompressorNode extends AudioNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.compressor, 1, 1, 2, 'clamped-max', options);
      lh.ro(this, 'threshold').threshold = this._param(0, -24, -100, 0, 'k-rate', options, 'threshold');
      lh.ro(this, 'knee').knee = this._param(1, 30, 0, 40, 'k-rate', options, 'knee');
      lh.ro(this, 'ratio').ratio = this._param(2, 12, 1, 20, 'k-rate', options, 'ratio');
      lh.ro(this, 'attack').attack = this._param(3, 0.003, 0, 1, 'k-rate', options, 'attack');
      lh.ro(this, 'release').release = this._param(4, 0.25, 0, 1, 'k-rate', options, 'release');
    }

    get reduction() { return this._ctx._closed ? 0 : lh.waCall(this._ctx._id, OP.reduction, this._id); }
  }

  class WaveShaperNode extends AudioNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.waveShaper, 1, 1, 2, 'max', options);

      this._curve = null;
      this._oversample = 'none';

      if (options && options.curve) this.curve = options.curve;
      if (options && options.oversample) this.oversample = options.oversample;
    }

    get curve() { return this._curve; }

    set curve(c) {
      if (c !== null && c.length < 2) {
        throw new DOMException(
          "Failed to set the 'curve' property on 'WaveShaperNode': The curve length provided (" + c.length + ") is less than the minimum bound (2).",
          'InvalidStateError'
        );
      }

      this._curve = c ? f32(c) : null;
      if (!this._ctx._closed) lh.waCall(this._ctx._id, OP.curve, this._id, c ? copyBuffer(c) : new ArrayBuffer(0));
    }

    get oversample() { return this._oversample; }

    set oversample(v) {
      if (['none', '2x', '4x'].includes(v)) this._oversample = v;
    }
  }

  class ConvolverNode extends AudioNode {
    constructor(ctx, options) {
      super();
      this._init(ctx, T.convolver, 1, 1, 2, 'clamped-max', options);

      this._buffer = null;
      this._normalize = !(options && options.disableNormalization);
      if (!this._normalize) this._prop(PROP.normalize, 0);
      if (options && options.buffer) this.buffer = options.buffer;
    }

    get buffer() { return this._buffer; }

    set buffer(b) {
      if (b !== null && !(b instanceof AudioBuffer)) {
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'buffer' property on 'ConvolverNode': ",
          "The provided value is not of type 'AudioBuffer'."
        );
      }
      if (b && b.sampleRate !== this._ctx.sampleRate) {
        throw notSupported(`Failed to set the 'buffer' property on 'ConvolverNode': The buffer sample rate (${b.sampleRate}) does not match the context rate (${this._ctx.sampleRate}).`);
      }

      this._buffer = b;
      if (!this._ctx._closed) lh.waCall(this._ctx._id, OP.buffer, this._id, b ? b._handle(this._ctx) : 0);
    }

    get normalize() {
      return this._normalize;
    }

    set normalize(v) {
      this._normalize = !!v;
      this._prop(PROP.normalize, this._normalize ? 1 : 0);
    }
  }

  class ChannelSplitterNode extends AudioNode {
    constructor(ctx, options) {
      super();
      const n = options && options.numberOfOutputs !== undefined ? options.numberOfOutputs >>> 0 : 6;
      if (n < 1 || n > 32) {
        throw new DOMException(
          `Failed to construct 'ChannelSplitterNode': The number of outputs provided (${n}) is outside the range [1, 32].`,
          'IndexSizeError'
        );
      }

      this._init(ctx, T.splitter, 1, n, n, 'explicit', options);
      this._prop(PROP.channelInterpretation, 1);
      this._interp = 'discrete';
    }
  }

  class ChannelMergerNode extends AudioNode {
    constructor(ctx, options) {
      super();
      const n = options && options.numberOfInputs !== undefined ? options.numberOfInputs >>> 0 : 6;
      if (n < 1 || n > 32) {
        throw new DOMException(
          `Failed to construct 'ChannelMergerNode': The number of inputs provided (${n}) is outside the range [1, 32].`,
          'IndexSizeError'
        );
      }

      this._init(ctx, T.merger, n, 1, 1, 'explicit', options);
    }
  }

  class AudioProcessingEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      lh.ro(this, 'playbackTime').playbackTime = init.playbackTime;
      lh.ro(this, 'inputBuffer').inputBuffer = init.inputBuffer;
      lh.ro(this, 'outputBuffer').outputBuffer = init.outputBuffer;
    }
  }

  class ScriptProcessorNode extends AudioNode {
    constructor(ctx, size, inputs, outputs) {
      super();
      this._init(ctx, T.scriptProcessor, 1, 1, Math.max(1, inputs), 'explicit');

      this._size = size;
      this._in = inputs;
      this._out = outputs;

      this._prop(PROP.bufferSize, size);
      this._prop(PROP.scriptIn, Math.max(1, inputs));
      this._prop(PROP.scriptOut, Math.max(1, outputs));

      this.onaudioprocess = null;
    }

    get bufferSize() { return this._size; }

    _process(inputs) {
      const ctx = this._ctx;
      const input = bufferFrom(inputs.length ? inputs : [new ArrayBuffer(this._size * 4)], ctx.sampleRate);
      const output = new AudioBuffer({ numberOfChannels: Math.max(1, this._out), length: this._size, sampleRate: ctx.sampleRate });

      const ev = trust(new AudioProcessingEvent('audioprocess', {
        playbackTime: ctx.currentTime + this._size / ctx.sampleRate,
        inputBuffer: input,
        outputBuffer: output
      }));

      lh.dispatch(this, ev);

      if (!ctx._closed) lh.waCall(ctx._id, OP.scriptOutput, this._id, output._data.map((d) => d.buffer.slice(0)));
    }
  }

  T.worklet = 19;

  class AudioWorklet {
    constructor(ctx) {
      this._ctx = ctx;
      this._op = 0;
      this._procs = new Map();
      this._loads = new Map();
      this._nodes = new Map();
      this._next = 1;
    }

    _start() {
      if (this._op) return this._op;

      this._op = lh.waWorklet(this._ctx._id);
      if (!this._op) return 0;

      lh.netHandlers.set(this._op, {
        wmessage: (bytes) => {
          let m;
          try {
            m = lh.deserialize(bytes);
          } catch (e) {
            return;
          }

          if (m.t === 'registered') this._procs.set(m.name, m.descriptors);
          else if (m.t === 'loaded') {
            const l = this._loads.get(m.id);
            this._loads.delete(m.id);

            if (l) {
              if (m.error) l.reject(new DOMException('Unable to load a worklet\'s module.', 'AbortError'));
              else l.resolve();
            }
          } else if (m.t === 'port') {
            const node = this._nodes.get(m.node);
            const n = node && node.deref();
            if (n) lh.dispatch(n.port, new global.MessageEvent('message', { data: m.data }));
          } else if (m.t === 'procerror') {
            const node = this._nodes.get(m.node);
            const n = node && node.deref();
            if (n) lh.dispatch(n, trust(new global.ErrorEvent('processorerror', { message: m.message })));
          }
        },
        werror: (message) => {
          for (const l of this._loads.values())
            l.reject(new DOMException('Unable to load a worklet\'s module.', 'AbortError'));

          this._loads.clear();
          lh.log(lh.LOG.error, 'AudioWorklet: ' + message);
        },
      });

      return this._op;
    }

    _shut() {
      if (!this._op) return;

      lh.netHandlers.delete(this._op);

      for (const l of this._loads.values())
        l.reject(new DOMException('Unable to load a worklet\'s module.', 'AbortError'));

      this._loads.clear();
    }

    _send(m) {
      lh.workerPost(this._op, lh.serialize(m));
    }

    addModule(url) {
      if (arguments.length < 1) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'addModule' on 'Worklet': ",
          "1 argument required, but only 0 present."
        ));
      }

      let abs;
      try {
        abs = new URL(String(url), global.location.href).href;
      } catch (e) {
        return Promise.reject(new DOMException(
          "Failed to execute 'addModule' on 'Worklet': The URL '" + url + "' is invalid.",
          'SyntaxError'
        ));
      }

      if (!this._start()) return Promise.reject(new DOMException('AudioWorklet is not available.', 'AbortError'));

      return global.fetch(abs).then((r) => {
        if (!r.ok) throw new DOMException('Unable to load a worklet\'s module.', 'AbortError');

        return r.text();
      }).then((source) => new Promise((resolve, reject) => {
        const id = this._next++;
        this._loads.set(id, { resolve, reject });
        this._send({ t: 'module', id, url: abs, source });
      }), (e) => {
        throw e instanceof DOMException ? e : new DOMException('Unable to load a worklet\'s module.', 'AbortError');
      });
    }
  }

  class AudioParamMap {
    constructor(entries) {
      this._m = new Map(entries);
    }

    get size() { return this._m.size; }

    get(k) {
      return this._m.get(k);
    }

    has(k) {
      return this._m.has(k);
    }

    keys() {
      return this._m.keys();
    }

    values() {
      return this._m.values();
    }

    entries() {
      return this._m.entries();
    }

    forEach(f, t) {
      this._m.forEach((v, k) => f.call(t, v, k, this));
    }

    [Symbol.iterator]() {
      return this._m.entries();
    }
  }

  class AudioWorkletPort extends EventTarget {
    constructor(w, node) {
      super();
      this._w = w;
      this._node = node;
      this.onmessage = null;
      this.onmessageerror = null;
    }

    postMessage(data) {
      this._w._send({ t: 'port', node: this._node, data });
    }

    start() { }
    close() { }
  }

  class AudioWorkletNode extends AudioNode {
    constructor(ctx, name, options) {
      if (!(ctx instanceof BaseAudioContext)) {
        throw lh.bindingError(TypeError, "Failed to construct 'AudioWorkletNode': ", "parameter 1 is not of type 'BaseAudioContext'.");
      }

      name = String(name);
      const w = ctx.audioWorklet;
      const descriptors = w._procs.get(name);
      if (!descriptors) {
        throw new DOMException(
          `Failed to construct 'AudioWorkletNode': AudioWorkletNode cannot be created: The node name '${name}' is not defined in AudioWorkletGlobalScope.`,
          'InvalidStateError'
        );
      }

      const o = options || {};
      const inputs = o.numberOfInputs === undefined ? 1 : o.numberOfInputs >>> 0;
      const outputs = o.numberOfOutputs === undefined ? 1 : o.numberOfOutputs >>> 0;
      if (!inputs && !outputs) {
        throw new DOMException(
          "Failed to construct 'AudioWorkletNode': AudioWorkletNode cannot be created: Number of inputs and outputs cannot be both zero.",
          'NotSupportedError'
        );
      }

      let counts = o.outputChannelCount;
      if (counts !== undefined) {
        counts = Array.from(counts, (v) => v >>> 0);
        if (counts.length !== outputs) {
          throw new DOMException(
            "Failed to construct 'AudioWorkletNode': AudioWorkletNode cannot be created: Length of specified 'outputChannelCount' (" + counts.length + ') does not match the given number of outputs (' + outputs + ').',
            'IndexSizeError'
          );
        }
        if (counts.some((v) => v < 1 || v > 32)) {
          throw new DOMException(
            "Failed to construct 'AudioWorkletNode': AudioWorkletNode cannot be created: Invalid output channel count.",
            'NotSupportedError'
          );
        }
      }

      super();
      this._init(ctx, T.worklet, inputs, outputs, o.channelCount === undefined ? 2 : o.channelCount >>> 0, o.channelCountMode || 'max');

      // with 1 input, 1 output and no count, the output takes the input's channel count
      if (counts) lh.waOutputs(ctx._id, this._id, counts);
      else if (!(inputs === 1 && outputs === 1)) lh.waOutputs(ctx._id, this._id, new Array(outputs).fill(1));

      const data = o.parameterData || {};
      const params = [];

      descriptors.forEach((d, i) => {
        lh.waParam(ctx._id, this._id, d.defaultValue, d.minValue, d.maxValue, d.automationRate === 'a-rate');
        const p = new AudioParam(this, i, d.defaultValue, d.minValue, d.maxValue, d.automationRate);
        if (data[d.name] !== undefined) p.value = data[d.name];
        params.push([d.name, p]);
      });

      this._params = new AudioParamMap(params);
      this._port = new AudioWorkletPort(w, this._id);
      this.onprocessorerror = null;
      w._nodes.set(this._id, new WeakRef(this));

      let processorOptions;
      try {
        processorOptions = o.processorOptions === undefined ? undefined : lh.deserialize(lh.serialize(o.processorOptions));
      } catch (e) {
        throw new DOMException("Failed to construct 'AudioWorkletNode': processorOptions could not be cloned.", 'DataCloneError');
      }

      w._send({
        t: 'create',
        node: this._id,
        name,
        options: {
          numberOfInputs: inputs,
          numberOfOutputs: outputs,
          outputChannelCount: counts,
          parameterData: data,
          processorOptions
        }
      });
    }

    get parameters() { return this._params; }
    get port() { return this._port; }
  }

  // with a MediaSource the element keeps its own sound and the node outputs silence
  class MediaElementAudioSourceNode extends AudioNode {
    constructor(ctx, options) {
      const el = options && options.mediaElement;

      if (!(el instanceof global.HTMLMediaElement)) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'MediaElementAudioSourceNode': ",
          "Failed to read the 'mediaElement' property from 'MediaElementAudioSourceNodeOptions': Required member is undefined."
        );
      }
      if (el._waSource) {
        throw new DOMException(
          "Failed to execute 'createMediaElementSource' on 'AudioContext': HTMLMediaElement already connected previously to a different MediaElementSourceNode.",
          'InvalidStateError'
        );
      }

      super();
      this._init(ctx, T.mediaSource, 0, 1, 2, 'max');

      this._el = el;
      el._waSource = this;

      const s = el._media;
      // an element without a player yet is hooked up later by lh.mediaTap
      if (s && s.id && !ctx._closed) lh.waMedia(ctx._id, this._id, s.id);
    }

    get mediaElement() { return this._el; }
  }

  lh.mediaTap = function (el, id) {
    const node = el._waSource;
    if (node && !node._ctx._closed) lh.waMedia(node._ctx._id, node._id, id);
  };

  class MediaStreamAudioSourceNode extends AudioNode {
    constructor(ctx, options) {
      const stream = options && options.mediaStream;

      if (!stream || typeof stream.getAudioTracks !== 'function') {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'MediaStreamAudioSourceNode': ",
          "Failed to read the 'mediaStream' property from 'MediaStreamAudioSourceNodeOptions': Required member is undefined."
        );
      }

      const track = stream.getAudioTracks()[0];
      if (!track) {
        throw new DOMException("Failed to construct 'MediaStreamAudioSourceNode': MediaStream has no audio track", 'InvalidStateError');
      }

      super();
      this._init(ctx, T.mediaSource, 0, 1, 2, 'max');

      this._stream = stream;

      const id = lh.trackOf ? lh.trackOf(track) : 0;
      if (id && !ctx._closed) lh.waStream(ctx._id, this._id, id);
    }

    get mediaStream() { return this._stream; }
  }

  class MediaStreamTrackAudioSourceNode extends AudioNode {
    constructor(ctx, options) {
      const track = options && options.mediaStreamTrack;

      if (!track || track.kind !== 'audio') {
        throw new DOMException(
          "Failed to construct 'MediaStreamTrackAudioSourceNode': MediaStreamTrack must be an audio track",
          'InvalidStateError'
        );
      }

      super();
      this._init(ctx, T.mediaSource, 0, 1, 2, 'max');

      const id = lh.trackOf ? lh.trackOf(track) : 0;
      if (id && !ctx._closed) lh.waStream(ctx._id, this._id, id);
    }
  }

  class MediaStreamAudioDestinationNode extends AudioNode {
    constructor(ctx, options) {
      if (!(ctx instanceof AudioContext)) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'MediaStreamAudioDestinationNode': ",
          "parameter 1 is not of type 'AudioContext'."
        );
      }

      super();
      this._init(ctx, T.streamDestination, 1, 0, 2, 'explicit', options);

      const track = ctx._closed ? 0 : lh.waStreamDest(ctx._id, this._id, 'MediaStreamAudioDestinationNode');
      // the track keeps the node, and so its place in the graph, alive
      this._stream = lh.fedAudioStream(track, this);
    }

    get stream() { return this._stream; }
  }

  class AudioDestinationNode extends AudioNode {
    constructor(ctx, channels) {
      super();
      this._init(ctx, T.destination, 1, 0, channels, 'explicit');
      this._max = channels;
    }

    get maxChannelCount() { return this._max; }
  }

  class PeriodicWave {
    constructor(ctx, options) {
      const o = options || {};

      const real = o.real ? Array.from(o.real, Number) : null;
      const imag = o.imag ? Array.from(o.imag, Number) : null;
      const n = Math.max(real ? real.length : 0, imag ? imag.length : 0, 2);

      if (real && imag && real.length !== imag.length) {
        throw new DOMException(
          "Failed to construct 'PeriodicWave': The length of the real array and the imag array must be equal.",
          'IndexSizeError'
        );
      }

      this._real = real || new Array(n).fill(0);
      this._imag = imag || (real ? new Array(n).fill(0) : [0, 1]);
      this._normalize = !o.disableNormalization;
    }
  }

  class BaseAudioContext extends EventTarget {
    _setup(offline, channels, length, rate) {
      const r = lh.waCreate(offline, channels, length, rate);
      this._id = r[0];
      this._rate = r[1];
      this._latency = r[2];

      this._closed = false;
      this._playing = new Map();
      this._scripts = new Map();
      this._state = 'suspended';
      this.onstatechange = null;
      this._resumes = []; // the resume() promises that wait for a gesture

      contexts.set(this._id, new WeakRef(this));
      droppedContexts.register(this, this._id);

      this._destination = new AudioDestinationNode(this, channels);
      this._listener = new AudioListener(this);
    }

    get sampleRate() { return this._rate; }

    get audioWorklet() {
      if (!this._worklet) this._worklet = new AudioWorklet(this);
      return this._worklet;
    }

    get currentTime() { return this._closed ? this._closedTime : lh.waCall(this._id, OP.time); }
    get state() { return this._state; }
    get destination() { return this._destination; }
    get listener() { return this._listener; }

    _setState(s) {
      if (this._state === s) return;

      this._state = s;
      keep(this);
      lh.queueTask(() => fire(this, 'statechange'));
    }

    _sourceStarted() { }

    createGain() {
      return new GainNode(this);
    }

    createOscillator() {
      return new OscillatorNode(this);
    }

    createBufferSource() {
      return new AudioBufferSourceNode(this);
    }

    createConstantSource() {
      return new ConstantSourceNode(this);
    }

    createBiquadFilter() {
      return new BiquadFilterNode(this);
    }

    createIIRFilter(feedforward, feedback) {
      return new IIRFilterNode(this, { feedforward, feedback });
    }

    createDelay(maxDelayTime) {
      return new DelayNode(this, maxDelayTime === undefined ? {} : { maxDelayTime });
    }

    createStereoPanner() {
      return new StereoPannerNode(this);
    }

    createPanner() {
      return new PannerNode(this);
    }

    createAnalyser() {
      return new AnalyserNode(this);
    }

    createDynamicsCompressor() {
      return new DynamicsCompressorNode(this);
    }

    createWaveShaper() {
      return new WaveShaperNode(this);
    }

    createConvolver() {
      return new ConvolverNode(this);
    }

    createChannelSplitter(n) {
      return new ChannelSplitterNode(this, n === undefined ? {} : { numberOfOutputs: n });
    }

    createChannelMerger(n) {
      return new ChannelMergerNode(this, n === undefined ? {} : { numberOfInputs: n });
    }

    createScriptProcessor(size = 0, inputs = 2, outputs = 2) {
      size = size >>> 0 || 4096;

      if (![256, 512, 1024, 2048, 4096, 8192, 16384].includes(size)) {
        throw new DOMException(
          `Failed to execute 'createScriptProcessor' on 'BaseAudioContext': buffer size (${size}) must be 0 or a power of two between 256 and 16384.`,
          'IndexSizeError'
        );
      }
      if (!inputs && !outputs) {
        throw new DOMException(
          "Failed to execute 'createScriptProcessor' on 'BaseAudioContext': number of input channels and output channels cannot both be zero.",
          'IndexSizeError'
        );
      }

      return new ScriptProcessorNode(this, size, inputs >>> 0, outputs >>> 0);
    }

    createPeriodicWave(real, imag, options) {
      return new PeriodicWave(this, Object.assign({ real, imag }, options));
    }

    createBuffer(channels, length, sampleRate) {
      return new AudioBuffer({ numberOfChannels: channels, length, sampleRate });
    }

    decodeAudioData(data, success, error) {
      return new Promise((resolve, reject) => {
        if (!(data instanceof ArrayBuffer)) {
          const e = lh.bindingError(
            TypeError,
            "Failed to execute 'decodeAudioData' on 'BaseAudioContext': ",
            "parameter 1 is not of type 'ArrayBuffer'."
          );

          reject(e);
          callBack(error, e);
          return;
        }

        // detaches the page's buffer
        const bytes = data.slice(0);
        try {
          if (global.structuredClone) global.structuredClone(data, { transfer: [data] });
        } catch (e) { }

        const job = lh.waDecode(bytes, this._rate);

        if (!job) {
          const e = new DOMException('Unable to decode audio data', 'EncodingError');
          reject(e);
          callBack(error, e);
          return;
        }

        decodes.set(job, {
          resolve: (b) => {
            resolve(b);
            callBack(success, b);
          },
          reject: (e) => {
            reject(e);
            callBack(error, e);
          },
          rate: this._rate
        });
      });
    }
  }

  const mayRun = () => (lh.stickyActivation && lh.stickyActivation()) || (lh.capturing && lh.capturing());

  class AudioContext extends BaseAudioContext {
    constructor(options) {
      super();
      const o = lh.dict(
        options,
        'latencyHint,renderSizeHint,sampleRate,sinkId',
        "Failed to construct 'AudioContext': ",
        'AudioContextOptions'
      ) || {};

      if (o.sampleRate !== undefined && !(o.sampleRate >= 3000 && o.sampleRate <= 768000)) {
        throw notSupported(
          `Failed to construct 'AudioContext': The hardware sample rate provided (${o.sampleRate}) is outside the range [3000, 768000].`
        );
      }

      this._setup(false, 2, 0, o.sampleRate || 0);
      this._suspendedByUser = false;

      if (mayRun()) {
        lh.waCall(this._id, OP.running, 1);
        this._state = 'running';
        keep(this);
        lh.queueTask(() => fire(this, 'statechange'));
      } else {
        lh.waCall(this._id, OP.running, 0);
        lh.log(lh.LOG.warn, 'The AudioContext was not allowed to start. It must be resumed (or created) after a user gesture on the page. https://goo.gl/7K7WLu');
      }
    }

    // Chrome on Windows: a 10 ms callback buffer (WASAPI), and no output latency until it runs
    get baseLatency() { return 0.01; }
    get outputLatency() { return this._state === 'running' ? this._latency : 0; }
    get sinkId() { return ''; }

    setSinkId() {
      return Promise.resolve();
    }

    getOutputTimestamp() {
      return { contextTime: this.currentTime, performanceTime: global.performance.now() };
    }

    resume() {
      if (this._closed) return Promise.reject(new DOMException('Cannot resume a closed AudioContext.', 'InvalidStateError'));

      this._suspendedByUser = false;

      if (!mayRun()) {
        return new Promise((resolve, reject) => {
          this._resumes.push({ resolve, reject });
          keep(this);
        });
      }

      lh.waCall(this._id, OP.running, 1);
      this._setState('running');

      for (const p of this._resumes.splice(0))
        p.resolve();

      return Promise.resolve();
    }

    // a source started after the gesture starts a context made before it
    _sourceStarted() {
      if (this._state === 'suspended' && !this._suspendedByUser && mayRun()) this.resume();
    }

    suspend() {
      if (this._closed) return Promise.reject(new DOMException('Cannot suspend a closed AudioContext.', 'InvalidStateError'));

      this._suspendedByUser = true;
      lh.waCall(this._id, OP.running, 0);
      this._setState('suspended');

      return Promise.resolve();
    }

    close() {
      if (this._closed) return Promise.reject(new DOMException('Cannot close a closed AudioContext.', 'InvalidStateError'));

      this._closedTime = this.currentTime;
      lh.waCall(this._id, OP.close);
      this._closed = true;

      contexts.delete(this._id);
      this._playing.clear();
      this._scripts.clear();
      if (this._worklet) this._worklet._shut();

      for (const p of this._resumes.splice(0))
        p.reject(new DOMException('Cannot resume a closed AudioContext.', 'InvalidStateError'));

      this._setState('closed');
      kept.delete(this);

      return Promise.resolve();
    }

    createMediaElementSource(el) {
      return new MediaElementAudioSourceNode(this, { mediaElement: el });
    }

    createMediaStreamSource(stream) {
      return new MediaStreamAudioSourceNode(this, { mediaStream: stream });
    }

    createMediaStreamTrackSource(track) {
      return new MediaStreamTrackAudioSourceNode(this, { mediaStreamTrack: track });
    }

    createMediaStreamDestination(options) {
      return new MediaStreamAudioDestinationNode(this, options);
    }
  }

  // a pending resume() starts on the user's first click or key press
  lh.audioActivation = () => {
    for (const c of [...kept])
      if (c._resumes.length && !c._suspendedByUser) c.resume();
  };

  class OfflineAudioCompletionEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      lh.ro(this, 'renderedBuffer').renderedBuffer = init && init.renderedBuffer;
    }
  }

  class OfflineAudioContext extends BaseAudioContext {
    constructor(a, b, c) {
      super();
      const o = typeof a === 'object' && a
        ? lh.dict(
          a,
          'length!,numberOfChannels,renderSizeHint,sampleRate!',
          "Failed to construct 'OfflineAudioContext': ",
          'OfflineAudioContextOptions'
        )
        : { numberOfChannels: a, length: b, sampleRate: c };

      const ch = o.numberOfChannels === undefined ? 1 : o.numberOfChannels >>> 0;
      const len = o.length >>> 0;
      const rate = Number(o.sampleRate);

      if (ch < 1 || ch > 32) {
        throw notSupported(
          `Failed to construct 'OfflineAudioContext': The number of channels provided (${ch}) is outside the range [1, 32].`
        );
      }
      if (len < 1) {
        throw notSupported(
          "Failed to construct 'OfflineAudioContext': The number of frames provided (0) is less than or equal to the minimum bound (0)."
        );
      }
      if (!(rate >= 3000 && rate <= 768000)) {
        throw notSupported(
          `Failed to construct 'OfflineAudioContext': The sample rate provided (${rate}) is outside the range [3000, 768000].`
        );
      }

      this._setup(true, ch, len, rate);
      this._length = len;
      this._rendered = 0;
      this._stops = new Map(); // the frames suspend() asked for
      this._parts = [];
      this._paused = false;
      this.oncomplete = null;
    }

    get length() { return this._length; }

    startRendering() {
      if (this._rendering) return Promise.reject(new DOMException('cannot call startRendering more than once', 'InvalidStateError'));

      this._rendering = true;

      return new Promise((resolve) => {
        this._done = resolve;
        this._renderOn();
      });
    }

    // up to the next suspend() or the end
    _renderOn() {
      this._setState('running');

      let end = this._length;
      for (const at of this._stops.keys())
        end = Math.min(end, at);

      const count = end - this._rendered;
      this._rendered = end;
      lh.waCall(this._id, OP.render, count);
    }

    // a part is done: true when it was the last one
    _partDone(buffer) {
      if (this._rendered === this._length && !this._parts.length) return buffer;

      this._parts.push(buffer);

      if (this._rendered < this._length) {
        this._paused = true;
        this._setState('suspended');

        const stop = this._stops.get(this._rendered);
        this._stops.delete(this._rendered);
        stop();
        return null;
      }

      const whole = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length: this._length, sampleRate: this._rate });
      let at = 0;
      for (const part of this._parts) {
        part._data.forEach((samples, c) => whole._data[c].set(samples, at));
        at += part.length;
      }

      return whole;
    }

    resume() {
      if (!this._rendering || this._closed) {
        return Promise.reject(new DOMException(
          "Failed to execute 'resume' on 'OfflineAudioContext': cannot resume an offline context that has not started",
          'InvalidStateError'
        ));
      }

      if (this._paused) {
        this._paused = false;
        this._renderOn();
      }

      return Promise.resolve();
    }

    suspend(when) {
      const QUANTUM = 128;
      const refuse = why => Promise.reject(new DOMException(
        "Failed to execute 'suspend' on 'OfflineAudioContext': " + why,
        'InvalidStateError'
      ));

      when = Number(when);
      if (!(when >= 0)) return refuse(`negative suspend time (${when}) is not allowed`);

      const frame = Math.ceil(when * this._rate / QUANTUM) * QUANTUM;
      if (frame >= this._length) return refuse(`cannot schedule a suspend at frame ${frame} because it is not within the render length`);
      if (this._rendering && frame <= this._rendered) return refuse(`cannot schedule a suspend at frame ${frame} because it is in the past`);
      if (this._stops.has(frame)) return refuse(`cannot schedule more than one suspend at frame ${frame}`);

      return new Promise((resolve) => { this._stops.set(frame, resolve); });
    }
  }

  // code: of WA_EVENT; for a decoded file the id is the job
  lh.audioEvent = function (id, code, node, data) {
    if (code === WA_EVENT.decoded) {
      const job = decodes.get(id);
      if (!job) return;

      decodes.delete(id);

      if (typeof data === 'string') job.reject(new DOMException(data, 'EncodingError'));
      else job.resolve(bufferFrom(data, job.rate));

      return;
    }

    const ctx = contextOf(id);
    if (!ctx) return;

    if (code === WA_EVENT.sourceEnded) {
      const n = ctx._playing.get(node);
      if (!n) return;

      ctx._playing.delete(node);
      fire(n, 'ended');
    } else if (code === WA_EVENT.scriptInput) {
      const n = ctx._scripts.get(node);
      if (n) n._process(data);
    } else if (code === WA_EVENT.offlineDone) {
      const buffer = ctx._partDone(bufferFrom(data, ctx._rate));
      if (!buffer) return;

      ctx._closedTime = ctx._length / ctx._rate;
      ctx._setState('closed');

      const ev = trust(new OfflineAudioCompletionEvent('complete', { renderedBuffer: buffer }));
      lh.queueTask(() => lh.dispatch(ctx, ev));
      if (ctx._done) ctx._done(buffer);

      lh.waCall(ctx._id, OP.close);
      ctx._closed = true;
      contexts.delete(ctx._id);
      ctx._playing.clear();
      ctx._scripts.clear();
      if (ctx._worklet) ctx._worklet._shut();
    }
  };

  for (const [name, value] of Object.entries({
    BaseAudioContext, AudioContext, OfflineAudioContext, AudioNode, AudioScheduledSourceNode, AudioParam, AudioBuffer,
    GainNode, OscillatorNode, AudioBufferSourceNode, ConstantSourceNode, BiquadFilterNode, IIRFilterNode, DelayNode,
    StereoPannerNode, PannerNode, AudioListener, AnalyserNode, DynamicsCompressorNode, WaveShaperNode, ConvolverNode,
    ChannelSplitterNode, ChannelMergerNode, ScriptProcessorNode, AudioProcessingEvent, MediaElementAudioSourceNode,
    AudioWorklet, AudioWorkletNode, AudioParamMap, MediaStreamAudioSourceNode, MediaStreamAudioDestinationNode,
    AudioDestinationNode, PeriodicWave, OfflineAudioCompletionEvent
  })) {
    defProp(global, name, { value, writable: true, configurable: true });
  }
})(globalThis);
