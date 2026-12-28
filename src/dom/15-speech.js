'use strict';
(function (global) {
  const lh = global.__yh;

  // speech_call in js_codes.h
  const SPEECH_CALL = { cancel: 0, pause: 1, resume: 2 };

  if (!lh.speechSpeak) return;

  const defProp = Object.defineProperty;
  const { trust } = lh;
  const Event = global.Event;

  const KEY = lh.privateSymbol('voice');

  class SpeechSynthesisVoice {
    constructor(key, v) {
      if (key !== KEY) throw new TypeError('Illegal constructor');
      this._uri = v[0];
      this._name = v[1];
      this._lang = v[2];
      this._default = !!v[3];
      this._network = !!v[4];
    }

    get voiceURI() { return this._uri; }
    get name() { return this._name; }
    get lang() { return this._lang; }
    get localService() { return !this._network; }
    get default() { return this._default; }
  }

  // Chrome on Windows lists Google's network voices after the system's; sites tell Chrome from Edge by them. Here they
  // speak with a system voice of their language.
  const googleVoices = [
    ['Google Deutsch', 'de-DE'], ['Google US English', 'en-US'], ['Google UK English Female', 'en-GB'],
    ['Google UK English Male', 'en-GB'], ['Google español', 'es-ES'], ['Google español de Estados Unidos', 'es-US'],
    ['Google français', 'fr-FR'], ['Google हिन्दी', 'hi-IN'], ['Google Bahasa Indonesia', 'id-ID'], ['Google italiano', 'it-IT'],
    ['Google 日本語', 'ja-JP'], ['Google 한국의', 'ko-KR'], ['Google Nederlands', 'nl-NL'], ['Google polski', 'pl-PL'],
    ['Google português do Brasil', 'pt-BR'], ['Google русский', 'ru-RU'], ['Google 普通话（中国大陆）', 'zh-CN'],
    ['Google 粤語（香港）', 'zh-HK'], ['Google 國語（臺灣）', 'zh-TW']
  ];

  class SpeechSynthesisEvent extends Event {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      if (!init || !init.utterance) {
        throw lh.bindingError(TypeError, "Failed to construct 'SpeechSynthesisEvent': ", "required member utterance is undefined.");
      }

      this._u = init.utterance;
      this._ci = init.charIndex >>> 0;
      this._cl = init.charLength >>> 0;
      this._et = +init.elapsedTime || 0;
      this._name = init.name === undefined ? '' : String(init.name);
    }

    get utterance() { return this._u; }
    get charIndex() { return this._ci; }
    get charLength() { return this._cl; }
    get elapsedTime() { return this._et; }
    get name() { return this._name; }
  }

  class SpeechSynthesisErrorEvent extends SpeechSynthesisEvent {
    constructor(type, init) {
      super(type, init = lh.evDict(init, new.target));
      this._error = init.error;
    }

    get error() { return this._error; }
  }

  class SpeechSynthesisUtterance extends global.EventTarget {
    constructor(text) {
      super();
      this.text = text === undefined ? '' : String(text);
      this.lang = '';
      this.voice = null;
      this.volume = 1;
      this.rate = 1;
      this.pitch = 1;
    }
  }

  lh.defineHandlers(SpeechSynthesisUtterance.prototype, ['start', 'end', 'error', 'pause', 'resume', 'mark', 'boundary'], false);

  let nextId = 1;
  let speakingId = 0;
  let startedAt = 0;
  let voices = null;
  const queue = new Map();

  function fire(u, type, init) {
    const cls = type === 'error' ? SpeechSynthesisErrorEvent : SpeechSynthesisEvent;
    const ev = trust(new cls(type, Object.assign({ utterance: u, elapsedTime: startedAt ? (lh.now() - startedAt) : 0 }, init)));
    lh.dispatch(u, ev);
  }

  // the one instance's state: no own fields (Chrome's speechSynthesis has none to list)
  let onvc = null;
  let synthPaused = false;
  let vcFired = false;

  // voiceschanged fires once, after the first listener is added
  function voicesSoon(self) {
    if (vcFired) return;
    vcFired = true;
    lh.queueTask(() => lh.dispatch(self, trust(new Event('voiceschanged'))));
  }

  class SpeechSynthesis extends global.EventTarget {
    constructor(key) {
      if (key !== KEY) throw new TypeError('Illegal constructor');
      super();
    }

    get onvoiceschanged() { return onvc; }

    set onvoiceschanged(f) {
      onvc = typeof f === 'function' ? f : null;
      if (onvc) voicesSoon(this);
    }

    addEventListener(type, listener, ...rest) {
      super.addEventListener(type, listener, ...rest);
      if (type === 'voiceschanged') voicesSoon(this);
    }

    get pending() { return queue.size > (speakingId ? 1 : 0); }
    get speaking() { return queue.size > 0; }
    get paused() { return synthPaused; }

    // as Chrome: the first call starts loading the voices and finds none yet; voiceschanged follows
    getVoices() {
      if (!voices) {
        voices = lh.speechVoices().map((v) => new SpeechSynthesisVoice(KEY, v))
          .concat(googleVoices.map(([name, lang]) => new SpeechSynthesisVoice(KEY, [name, name, lang, false, true])));
        if (voices.length) {
          voicesSoon(this);
          return [];
        }
      }
      return voices.slice();
    }

    speak(u) {
      if (!(u instanceof SpeechSynthesisUtterance)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'speak' on 'SpeechSynthesis': ",
          "parameter 1 is not of type 'SpeechSynthesisUtterance'."
        );
      }

      const id = nextId++;
      queue.set(id, u);

      const v = u.voice instanceof SpeechSynthesisVoice ? u.voice : null;
      const lang = u.lang || (v ? v.lang : '') || global.document.documentElement.lang || '';

      // a page may set the string of a slider's value
      const n = (x, d) => {
        x = Number(x);
        return Number.isFinite(x) ? x : d;
      };

      if (!lh.speechSpeak(id, String(u.text), v && !v._network ? v.voiceURI : null, lang, n(u.rate, 1), n(u.pitch, 1), n(u.volume, 1))) {
        queue.delete(id);
        lh.queueTask(() => fire(u, 'error', { error: 'synthesis-unavailable' }));
      }
    }

    cancel() {
      if (queue.size) lh.speechControl(SPEECH_CALL.cancel);
      synthPaused = false;
    }

    pause() {
      if (!synthPaused) {
        synthPaused = true;
        lh.speechControl(SPEECH_CALL.pause);
      }
    }

    resume() {
      if (synthPaused) {
        synthPaused = false;
        lh.speechControl(SPEECH_CALL.resume);
      }
    }
  }

  const synth = new SpeechSynthesis(KEY);

  lh.speechEvent = function (id, type, ci, cl) {
    const u = queue.get(id);
    if (!u) return;

    switch (type) {
      case 'start':
        speakingId = id;
        startedAt = lh.now();
        fire(u, 'start', {});
        break;
      case 'boundary':
        fire(u, 'boundary', { charIndex: ci, charLength: cl, name: 'word' });
        break;
      case 'pause':
      case 'resume':
        fire(u, type, {});
        break;
      case 'end':
        queue.delete(id);
        if (speakingId === id) speakingId = 0;
        fire(u, 'end', {});
        break;
      default:
        queue.delete(id);
        if (speakingId === id) speakingId = 0;
        fire(u, 'error', { error: type === 'canceled' || type === 'interrupted' ? type : 'synthesis-failed' });
    }
  };

  defProp(global, 'speechSynthesis', { get() { return synth; }, configurable: true, enumerable: true });
  global.SpeechSynthesis = SpeechSynthesis;
  global.SpeechSynthesisUtterance = SpeechSynthesisUtterance;
  global.SpeechSynthesisVoice = SpeechSynthesisVoice;
  global.SpeechSynthesisEvent = SpeechSynthesisEvent;
  global.SpeechSynthesisErrorEvent = SpeechSynthesisErrorEvent;
})(globalThis);
