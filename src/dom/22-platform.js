// Runs while the V8 snapshot is built, so natives may only be called inside functions.
(function (global) {
  'use strict';
  const lh = global.__yh;
  const defProp = Object.defineProperty;
  const isWorker = !!global.__yhWorker;
  const hasDocument = !isWorker && !!global.document;
  const token = lh.privateSymbol('platform');

  const illegal = name => new TypeError(`Failed to construct '${name}': Illegal constructor`);
  const argsError = (what, iface, need, got) => new TypeError(
    `Failed to ${what} '${iface}': ${need} argument${need > 1 ? 's' : ''} required, but only ${got} present.`
  );

  function expose(name, C) {
    defProp(global, name, { value: C, writable: true, configurable: true, enumerable: false });
    if (C.prototype && !Object.prototype.hasOwnProperty.call(C.prototype, Symbol.toStringTag)) {
      defProp(C.prototype, Symbol.toStringTag, { value: name, configurable: true });
    }
  }

  // on<type> properties; lh.handlerSlot keeps the handler's place in listener order
  const handlerStore = lh.privateSymbol('handlers');

  function handlers(proto, names) {
    for (const n of names) {
      defProp(proto, 'on' + n, {
        configurable: true,
        enumerable: true,
        get() { return (this[handlerStore] && this[handlerStore][n]) || null; },

        set(v) {
          const fn = typeof v === 'function' ? v : null;
          (this[handlerStore] || (this[handlerStore] = Object.create(null)))[n] = fn;
          lh.handlerSlot(this, n, fn !== null);
        },
      });
    }
  }

  function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((a, b) => {
      resolve = a;
      reject = b;
    });
    return { promise, resolve, reject };
  }

  const fire = (target, ev) => lh.dispatch(target, lh.trust(ev));
  const later = fn => Promise.resolve().then(fn);
  const isBuffer = v => v instanceof ArrayBuffer || ArrayBuffer.isView(v);

  // a FinalizationRegistry frees the zlib stream when the page drops the stream
  const zFormats = ['gzip', 'deflate', 'deflate-raw'];
  let zRegistry = null;

  function zTransform(iface, format, decompress) {
    const f = zFormats.indexOf(String(format));
    if (f < 0) throw new TypeError(`Failed to construct '${iface}': Unsupported compression format: '${format}'`);

    // only the transformer references the holder, so it's collected with the streams
    const h = { id: 0 };

    const open = () => {
      if (h.id === 0) {
        h.id = lh.zCreate(f, decompress);
        if (!h.id) throw new TypeError(`${iface}: the zlib stream could not be made`);

        if (!zRegistry) {
          zRegistry = new FinalizationRegistry(id => {
            try {
              lh.zFree(id);
            } catch (e) { }
          });
        }

        zRegistry.register(h, h.id, h);
      }

      return h.id;
    };

    const close = () => {
      if (h.id > 0) {
        zRegistry.unregister(h);
        lh.zFree(h.id);
      }

      h.id = -1;
    };

    const push = (chunk, finish, c) => {
      let out;
      try {
        out = lh.zPush(open(), chunk, finish);
      } catch (e) {
        close();
        c.error(e);
        throw e;
      }

      if (out.byteLength) c.enqueue(new Uint8Array(out));
    };

    return new global.TransformStream({
      transform(chunk, c) {
        if (!isBuffer(chunk)) {
          const e = new TypeError("The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.");
          close();
          c.error(e);
          throw e;
        }

        push(chunk, false, c);
      },

      flush(c) {
        push(undefined, true, c);
        close();
      },

      cancel() {
        close();
      },
    });
  }

  const zSlot = new WeakMap();

  const zGet = (o, iface) => {
    const t = zSlot.get(o);
    if (!t) throw new TypeError(`Illegal invocation: not a ${iface}`);
    return t;
  };

  class CompressionStream {
    constructor(format) {
      if (arguments.length < 1) throw argsError('construct', 'CompressionStream', 1, 0);
      zSlot.set(this, zTransform('CompressionStream', format, false));
    }

    get readable() { return zGet(this, 'CompressionStream').readable; }
    get writable() { return zGet(this, 'CompressionStream').writable; }
  }

  class DecompressionStream {
    constructor(format) {
      if (arguments.length < 1) throw argsError('construct', 'DecompressionStream', 1, 0);
      zSlot.set(this, zTransform('DecompressionStream', format, true));
    }

    get readable() { return zGet(this, 'DecompressionStream').readable; }
    get writable() { return zGet(this, 'DecompressionStream').writable; }
  }

  expose('CompressionStream', CompressionStream);
  expose('DecompressionStream', DecompressionStream);

  const Intl = global.Intl;
  let icuKnown;

  const hasIcu = () => {
    if (icuKnown === undefined) {
      try {
        icuKnown = lh.icuSupported('en') !== null;
      } catch (e) {
        icuKnown = false;
      }
    }

    return icuKnown;
  };

  const intlDefault = () => {
    try {
      return new Intl.NumberFormat().resolvedOptions().locale || 'en-US';
    } catch (e) {
      return 'en-US';
    }
  };

  const alpha = (s, a, b) => s.length >= a && s.length <= b && /^[a-z]+$/.test(s);
  const alnum = (s, a, b) => s.length >= a && s.length <= b && /^[a-z0-9]+$/.test(s);
  const languageAliases = {
    iw: 'he', in: 'id', ji: 'yi', jw: 'jv', mo: 'ro', tl: 'fil', aju: 'jrb', sh: 'sr-Latn', cmn: 'zh', zsm: 'ms', swh: 'sw'
  };
  const regionAliases = {
    DD: 'DE', FX: 'FR', YD: 'YE', ZR: 'CD', BU: 'MM', TP: 'TL', SU: 'RU', YU: 'RS', CS: 'RS', NT: 'SA', ZAR: 'CD'
  };

  function parseTag(tag) {
    if (typeof tag !== 'string' || !tag) return null;

    const parts = tag.toLowerCase().split('-');
    let i = 0;
    const r = { language: '', script: '', region: '', variants: [], u: null, ext: [], priv: '' };

    if (parts[0] === 'root') {
      r.language = 'und';
      i = 1;
    } else if (alpha(parts[0], 2, 3) || alpha(parts[0], 5, 8)) {
      r.language = parts[0];
      i = 1;
    } else return null;

    if (i < parts.length && alpha(parts[i], 4, 4)) r.script = parts[i++];
    if (i < parts.length && (alpha(parts[i], 2, 2) || /^\d{3}$/.test(parts[i]))) r.region = parts[i++];

    while (i < parts.length && (alnum(parts[i], 5, 8) || /^\d[a-z0-9]{3}$/.test(parts[i]))) {
      if (r.variants.includes(parts[i])) return null;
      r.variants.push(parts[i++]);
    }

    const seen = new Set();
    while (i < parts.length) {
      const s = parts[i++];

      if (s === 'x') {
        const rest = parts.slice(i);
        if (!rest.length || !rest.every(p => alnum(p, 1, 8))) return null;
        r.priv = 'x-' + rest.join('-');
        break;
      }

      if (s.length !== 1 || !/[0-9a-wyz]/.test(s) || seen.has(s)) return null;

      seen.add(s);

      const sub = [];
      while (i < parts.length && parts[i].length > 1) {
        if (!alnum(parts[i], 2, 8)) return null;
        sub.push(parts[i++]);
      }

      if (!sub.length) return null;

      if (s === 'u') {
        const u = { attributes: [], keywords: [] };
        let k = 0;
        while (k < sub.length && sub[k].length >= 3)
          u.attributes.push(sub[k++]);

        while (k < sub.length) {
          const key = sub[k++];
          if (key.length !== 2 || !/^[a-z0-9][a-z]$/.test(key)) return null;

          const type = [];
          while (k < sub.length && sub[k].length >= 3)
            type.push(sub[k++]);

          // first occurrence of a key wins; "true" is the empty type
          if (!u.keywords.some(kw => kw[0] === key)) u.keywords.push([key, type.join('-') === 'true' ? '' : type.join('-')]);
        }

        r.u = u;
      } else r.ext.push([s, sub.join('-')]);
    }

    const alias = languageAliases[r.language];
    if (alias) {
      const [l, sc] = alias.split('-');
      r.language = l;
      if (sc && !r.script) r.script = sc.toLowerCase();
    }

    if (r.region && regionAliases[r.region.toUpperCase()]) r.region = regionAliases[r.region.toUpperCase()].toLowerCase();

    if (r.variants.includes('posix')) {
      r.variants = r.variants.filter(v => v !== 'posix');
      if (!r.u) r.u = { attributes: [], keywords: [] };
      if (!r.u.keywords.some(kw => kw[0] === 'va')) r.u.keywords.push(['va', 'posix']);
    }

    r.variants.sort();
    r.ext.sort((a, b) => (a[0] < b[0] ? -1 : 1));

    if (r.u) {
      r.u.attributes = [...new Set(r.u.attributes)].sort();
      r.u.keywords.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    }

    return r;
  }

  function baseNameOf(p) {
    let s = p.language;
    if (p.script) s += '-' + p.script[0].toUpperCase() + p.script.slice(1);
    if (p.region) s += '-' + p.region.toUpperCase();
    for (const v of p.variants)
      s += '-' + v;
    return s;
  }

  function tagOf(p) {
    let s = baseNameOf(p);
    const ext = p.ext.slice();

    if (p.u && (p.u.attributes.length || p.u.keywords.length)) {
      const u = ['u', ...p.u.attributes];
      for (const [k, v] of p.u.keywords) {
        u.push(k);
        if (v) u.push(v);
      }

      ext.push(['u', u.slice(1).join('-')]);
      ext.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    }

    for (const [k, v] of ext)
      s += '-' + k + '-' + v;

    if (p.priv) s += '-' + p.priv;
    return s;
  }

  const localeError = () => new RangeError('Incorrect locale information provided');

  // matches Chrome: in lists the message is "Invalid language tag: en_US"
  function canonicalTag(tag, inList) {
    if (tag && typeof tag === 'object' && tag[localeSlot]) return tagOf(tag[localeSlot]);
    if (typeof tag !== 'string' && (typeof tag !== 'object' || tag === null)) {
      throw new TypeError('Language ID should be string or object.');
    }

    const p = parseTag(String(tag));
    if (!p) throw inList ? new RangeError('Invalid language tag: ' + String(tag)) : localeError();
    return tagOf(p);
  }

  function canonicalList(locales) {
    if (locales === undefined) return [];

    const list = typeof locales === 'string' || (locales && locales[localeSlot]) ? [locales] : Array.from(locales);
    const out = [];
    for (const l of list) {
      const c = canonicalTag(l, true);
      if (!out.includes(c)) out.push(c);
    }

    return out;
  }

  // the other Intl constructors resolve their locales through this
  lh.intlCanonical = canonicalList;

  const supportedTag = tag => {
    const s = hasIcu() ? lh.icuSupported(tag) : null;
    return s === null ? true : s;
  };

  function resolveLocale(locales, keep) {
    for (const tag of canonicalList(locales)) {
      const p = parseTag(tag);
      if (!supportedTag(baseNameOf(p))) continue;

      if (p.u) p.u.keywords = p.u.keywords.filter(kw => keep && keep.includes(kw[0]));
      if (p.u && !p.u.keywords.length) p.u = null;
      p.u = p.u && { attributes: [], keywords: p.u.keywords };
      p.ext = [];
      p.priv = '';

      return tagOf(p);
    }

    return intlDefault();
  }

  const supportedLocalesOf = locales => canonicalList(locales).filter(t => supportedTag(baseNameOf(parseTag(t))));

  function getOption(o, name, values, def, iface) {
    const v = o[name];
    if (v === undefined) return def;

    const s = String(v);
    if (values && !values.includes(s)) throw new RangeError(`Value ${s} out of range for ${iface} options property ${name}`);
    return s;
  }

  const localeSlot = lh.privateSymbol('locale');
  const likelyFallback = {
    en: 'en-Latn-US', ru: 'ru-Cyrl-RU', uk: 'uk-Cyrl-UA', be: 'be-Cyrl-BY', de: 'de-Latn-DE', fr: 'fr-Latn-FR', es: 'es-Latn-ES',
    it: 'it-Latn-IT', pt: 'pt-Latn-BR', pl: 'pl-Latn-PL', nl: 'nl-Latn-NL', tr: 'tr-Latn-TR', ja: 'ja-Jpan-JP', zh: 'zh-Hans-CN',
    ko: 'ko-Kore-KR', ar: 'ar-Arab-EG', he: 'he-Hebr-IL', hi: 'hi-Deva-IN', kk: 'kk-Cyrl-KZ', sr: 'sr-Cyrl-RS', und: 'en-Latn-US'
  };

  function likely(op, p) {
    let r = hasIcu() ? lh.icuLikely(op, baseNameOf(p)) : '';
    if (!r) {
      const full = likelyFallback[p.language === 'und' ? 'und' : p.language];
      if (!full) return p;

      const f = parseTag(full);

      if (op === 0) {
        r = baseNameOf({
          language: p.language === 'und' ? f.language : p.language,
          script: p.script || f.script,
          region: p.region || f.region,
          variants: p.variants
        });
      } else {
        r = baseNameOf({
          language: f.language,
          script: p.script && p.script !== f.script ? p.script : '',
          region: p.region && p.region !== f.region ? p.region : '',
          variants: p.variants
        });
      }
    }

    const q = parseTag(r);
    if (!q) return p;

    return Object.assign({}, p, { language: q.language, script: q.script, region: q.region, variants: p.variants });
  }

  const typeRe = /^[a-z0-9]{3,8}(-[a-z0-9]{3,8})*$/i;

  const keyword = (p, k) => {
    const kw = p.u && p.u.keywords.find(x => x[0] === k);
    return kw ? kw[1] : undefined;
  };

  class Locale {
    constructor(tag, options) {
      if (!new.target) throw new TypeError("Constructor Intl.Locale requires 'new'");
      if (typeof tag !== 'string' && !(tag && typeof tag === 'object')) {
        throw new TypeError('First argument to Intl.Locale constructor can\'t be empty or missing');
      }

      const p = parseTag(canonicalTag(tag));
      const o = options === undefined ? {} : Object(options);

      const sub = (name, re) => {
        if (o[name] === undefined) return undefined;

        const v = String(o[name]);
        if (!re.test(v)) throw localeError();
        return v.toLowerCase();
      };

      const lang = sub('language', /^([a-z]{2,3}|[a-z]{5,8})$/i);
      const script = sub('script', /^[a-z]{4}$/i);
      const region = sub('region', /^([a-z]{2}|\d{3})$/i);

      if (lang !== undefined) p.language = lang;
      if (script !== undefined) p.script = script;
      if (region !== undefined) p.region = region;

      const setKey = (k, v) => {
        if (v === undefined) return;

        if (!p.u) p.u = { attributes: [], keywords: [] };

        const kw = p.u.keywords.find(x => x[0] === k);
        if (kw) kw[1] = v;
        else p.u.keywords.push([k, v]);

        p.u.keywords.sort((a, b) => (a[0] < b[0] ? -1 : 1));
      };

      const typed = name => {
        if (o[name] === undefined) return undefined;
        const v = String(o[name]);
        if (!typeRe.test(v)) throw new RangeError(`Incorrect locale information provided`);
        return v.toLowerCase();
      };

      setKey('ca', typed('calendar'));
      setKey('co', typed('collation'));

      const fw = o.firstDayOfWeek === undefined ? undefined : String(o.firstDayOfWeek);
      if (fw !== undefined) {
        const days = { 0: 'sun', 1: 'mon', 2: 'tue', 3: 'wed', 4: 'thu', 5: 'fri', 6: 'sat', 7: 'sun' };
        const v = days[fw] || fw.toLowerCase();
        if (!typeRe.test(v)) throw localeError();
        setKey('fw', v);
      }

      setKey('hc', getOption(o, 'hourCycle', ['h11', 'h12', 'h23', 'h24'], undefined, 'Intl.Locale'));
      setKey('kf', getOption(o, 'caseFirst', ['upper', 'lower', 'false'], undefined, 'Intl.Locale'));
      if (o.numeric !== undefined) setKey('kn', o.numeric ? '' : 'false');
      setKey('nu', typed('numberingSystem'));

      this[localeSlot] = p;
    }

    get baseName() { return baseNameOf(this[localeSlot]); }
    get calendar() { return keyword(this[localeSlot], 'ca'); }
    get caseFirst() { return keyword(this[localeSlot], 'kf'); }
    get collation() { return keyword(this[localeSlot], 'co'); }
    get firstDayOfWeek() { return keyword(this[localeSlot], 'fw'); }
    get hourCycle() { return keyword(this[localeSlot], 'hc'); }

    get numeric() {
      const v = keyword(this[localeSlot], 'kn');
      return v !== undefined && v !== 'false';
    }

    get numberingSystem() { return keyword(this[localeSlot], 'nu'); }
    get language() { return this[localeSlot].language; }

    get script() {
      const s = this[localeSlot].script;
      return s ? s[0].toUpperCase() + s.slice(1) : undefined;
    }

    get region() {
      const r = this[localeSlot].region;
      return r ? r.toUpperCase() : undefined;
    }

    get variants() {
      const v = this[localeSlot].variants;
      return v.length ? v.join('-') : undefined;
    }

    maximize() {
      return new Locale(tagOf(likely(0, this[localeSlot])));
    }

    minimize() {
      return new Locale(tagOf(likely(1, this[localeSlot])));
    }

    toString() {
      return tagOf(this[localeSlot]);
    }

    getCalendars() {
      const v = this.calendar;
      return v
        ? [v]
        : hasIcu() ? lh.icuValues(lh.ICU_VALUES.calendars, this.baseName) : ['gregory'];
    }

    getCollations() {
      const v = this.collation;
      return v
        ? [v]
        : hasIcu() ? lh.icuValues(lh.ICU_VALUES.collations, this.baseName) : [];
    }

    getHourCycles() {
      const v = this.hourCycle;
      return v
        ? [v]
        : hasIcu() ? lh.icuValues(lh.ICU_VALUES.hourCycle, this.baseName) : [];
    }

    getNumberingSystems() {
      const v = this.numberingSystem;
      return v
        ? [v]
        : hasIcu() ? lh.icuValues(lh.ICU_VALUES.numbering, this.baseName) : ['latn'];
    }

    getTimeZones() {
      return this.region === undefined
        ? undefined
        : hasIcu() ? lh.icuValues(lh.ICU_VALUES.zones, this.baseName) : [];
    }

    getTextInfo() {
      const rtl = hasIcu() ? lh.icuRtl(this.baseName) : /^(ar|he|fa|ur|ps|yi|dv|ug|ckb|sd)$/.test(this.language);
      return { direction: rtl ? 'rtl' : 'ltr' };
    }

    getWeekInfo() {
      const w = hasIcu() ? lh.icuWeek(this.baseName) : null;
      const info = w ? { firstDay: w[0], weekend: w.slice(2) } : { firstDay: this.region === 'US' ? 7 : 1, weekend: [6, 7] };

      const fw = this.firstDayOfWeek;
      if (fw) {
        const d = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].indexOf(fw);
        if (d >= 0) info.firstDay = d + 1;
      }

      return info;
    }
  }

  defProp(Locale.prototype, Symbol.toStringTag, { value: 'Intl.Locale', configurable: true });

  const dnSlot = lh.privateSymbol('displayNames');
  const dateTimeFields = {
    era: 0, year: 1, quarter: 2, month: 3, weekOfYear: 4, weekday: 6, day: 9, dayPeriod: 10, hour: 11, minute: 12, second: 13,
    timeZoneName: 15
  };
  const dnTypes = ['language', 'region', 'script', 'currency', 'calendar', 'dateTimeField'];

  // CLDR names Windows ICU lacks
  const dialectNames = {
    'en-US': 'American English', 'en-GB': 'British English', 'en-AU': 'Australian English', 'en-CA': 'Canadian English',
    'es-419': 'Latin American Spanish', 'es-ES': 'European Spanish', 'es-MX': 'Mexican Spanish', 'fr-CA': 'Canadian French',
    'fr-CH': 'Swiss French', 'pt-BR': 'Brazilian Portuguese', 'pt-PT': 'European Portuguese', 'de-AT': 'Austrian German',
    'de-CH': 'Swiss High German', 'nl-BE': 'Flemish', 'zh-Hans': 'Simplified Chinese', 'zh-Hant': 'Traditional Chinese',
    'ar-001': 'Modern Standard Arabic', 'ro-MD': 'Moldavian', 'sw-CD': 'Congo Swahili', 'fa-AF': 'Dari', 'nds-NL': 'Low Saxon'
  };

  const shortRegions = {
    GB: 'UK', US: 'US', HK: 'Hong Kong', MO: 'Macao', PS: 'Palestine', BA: 'Bosnia', MM: 'Myanmar', CD: 'Congo (DRC)',
    CG: 'Congo (Republic)', CI: 'Ivory Coast', FK: 'Falkland Islands', TL: 'East Timor', UN: 'UN', VA: 'Vatican City'
  };

  function englishDialect(tag, s) {
    if (dialectNames[tag]) return dialectNames[tag];

    const p = parseTag(tag);
    if (!p || !p.script || !p.region || p.variants.length) return null;

    const base = dialectNames[baseNameOf({ language: p.language, script: p.script, region: '', variants: [] })];
    if (!base) return null;

    const region = hasIcu() ? lh.icuName(s.locale, 1, p.region.toUpperCase(), 0, false) : null;
    return base + ' (' + (region || p.region.toUpperCase()) + ')';
  }

  class DisplayNames {
    constructor(locales, options) {
      if (!new.target) throw new TypeError("Constructor Intl.DisplayNames requires 'new'");
      if (options === undefined) throw new TypeError('invalid_argument');

      const o = Object(options);
      getOption(o, 'localeMatcher', ['lookup', 'best fit'], 'best fit', 'Intl.DisplayNames');
      const style = getOption(o, 'style', ['narrow', 'short', 'long'], 'long', 'Intl.DisplayNames');
      const type = getOption(o, 'type', dnTypes, undefined, 'Intl.DisplayNames');
      if (type === undefined) throw new TypeError('invalid_argument');

      const fallback = getOption(o, 'fallback', ['code', 'none'], 'code', 'Intl.DisplayNames');
      const languageDisplay = getOption(o, 'languageDisplay', ['dialect', 'standard'], 'dialect', 'Intl.DisplayNames');

      this[dnSlot] = { locale: resolveLocale(locales), style, type, fallback, languageDisplay };
    }

    of(code) {
      const s = this[dnSlot];
      if (!s) throw new TypeError('Method Intl.DisplayNames.prototype.of called on incompatible receiver');
      if (arguments.length < 1 || code === undefined) throw new TypeError('invalid_argument');

      code = String(code);
      const bad = () => new RangeError('invalid_argument');

      let arg = code;
      let fallback = code;
      let kind = dnTypes.indexOf(s.type);

      switch (s.type) {
        case 'language': {
          const p = parseTag(code);
          if (!p || p.u || p.ext.length || p.priv || /[_]/.test(code)) throw bad();
          arg = fallback = baseNameOf(p);
          break;
        }
        case 'region':
          if (!/^([a-zA-Z]{2}|\d{3})$/.test(code)) throw bad();
          break;
        case 'script':
          if (!/^[a-zA-Z]{4}$/.test(code)) throw bad();
          break;
        case 'currency':
          if (!/^[a-zA-Z]{3}$/.test(code)) throw bad();
          arg = fallback = code.toUpperCase();
          break;
        case 'calendar':
          if (!typeRe.test(code) || code.includes('_')) throw bad();
          arg = fallback = code.toLowerCase();
          break;
        case 'dateTimeField':
          if (!(code in dateTimeFields)) throw bad();
          arg = String(dateTimeFields[code]);
          break;
      }

      if (s.type === 'language' && s.languageDisplay === 'dialect' && /^en\b/.test(s.locale)) {
        const d = englishDialect(arg, s);
        if (d) return d;
      }

      if (s.type === 'region' && s.style !== 'long' && /^en\b/.test(s.locale) && shortRegions[arg]) {
        return shortRegions[arg];
      }

      const name = hasIcu()
        ? lh.icuName(s.locale, kind, arg, ['long', 'short', 'narrow'].indexOf(s.style), s.languageDisplay === 'dialect')
        : null;

      if (typeof name === 'string' && name) return name;
      return s.fallback === 'code' ? fallback : undefined;
    }

    resolvedOptions() {
      const s = this[dnSlot];
      const r = { locale: s.locale, style: s.style, type: s.type, fallback: s.fallback };
      if (s.type === 'language') r.languageDisplay = s.languageDisplay;
      return r;
    }

    static supportedLocalesOf(locales) {
      return supportedLocalesOf(locales);
    }
  }

  defProp(DisplayNames.prototype, Symbol.toStringTag, { value: 'Intl.DisplayNames', configurable: true });

  // numeric units form a clock (h:mm:ss)
  const durationUnits = [
    'years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds', 'milliseconds', 'microseconds', 'nanoseconds'
  ];
  const singular = {
    years: 'year', months: 'month', weeks: 'week', days: 'day', hours: 'hour', minutes: 'minute', seconds: 'second',
    milliseconds: 'millisecond', microseconds: 'microsecond', nanoseconds: 'nanosecond'
  };

  // [long singular, long plural, short, narrow]
  const englishUnits = {
    year: ['year', 'years', 'yr', 'y'], month: ['month', 'months', 'mth', 'm'], week: ['week', 'weeks', 'wk', 'w'],
    day: ['day', 'days', 'day', 'd'], hour: ['hour', 'hours', 'hr', 'h'], minute: ['minute', 'minutes', 'min', 'm'],
    second: ['second', 'seconds', 'sec', 's'], millisecond: ['millisecond', 'milliseconds', 'ms', 'ms'],
    microsecond: ['microsecond', 'microseconds', 'μs', 'μs'], nanosecond: ['nanosecond', 'nanoseconds', 'ns', 'ns']
  };

  const dfSlot = lh.privateSymbol('durationFormat');

  function formatNum(locale, v, skeleton) {
    const r = hasIcu() ? lh.icuNumber(locale, v, skeleton) : null;
    if (typeof r === 'string') return r;

    const m = /integer-width\/\*(0+)/.exec(skeleton);
    const frac = /\.(0*)(#*)/.exec(skeleton);

    let s = Math.abs(v).toFixed(frac ? frac[1].length + frac[2].length : 0);
    if (frac && frac[2].length) s = s.replace(/\.?0+$/, m => (m.length > frac[2].length ? m.slice(frac[2].length) : '')).replace(/\.$/, '');

    if (m) {
      const [i, f] = s.split('.');
      s = i.padStart(m[1].length, '0') + (f !== undefined ? '.' + f : '');
    }

    if (!m && !/group-off/.test(skeleton)) s = s.replace(/^\d+/, i => i.replace(/\B(?=(\d{3})+$)/g, ','));

    return (v < 0 && !/sign-never/.test(skeleton) ? '-' : '') + s;
  }

  function formatUnit(locale, value, unit, style, signed, fraction) {
    const width = style === 'long'
      ? 'unit-width-full-name'
      : style === 'short' ? 'unit-width-short' : 'unit-width-narrow';
    const prec = fraction ? ' ' + fraction + ' rounding-mode-down' : '';
    const sk = `measure-unit/duration-${unit} ${width}${signed ? '' : ' sign-never'}${prec}`;

    const r = hasIcu() ? lh.icuNumber(locale, value, sk) : null;
    if (typeof r === 'string') return r;

    const names = englishUnits[unit];
    const n = formatNum(locale, value, (signed ? '' : 'sign-never') + (fraction ? ' ' + fraction : ''));

    return style === 'long'
      ? n + ' ' + names[Math.abs(value) === 1 ? 0 : 1]
      : style === 'short' ? n + ' ' + names[2] : n + names[3];
  }

  function listOf(locale, items, style) {
    const r = hasIcu() ? lh.icuList(locale, items, 2, style === 'long' ? 0 : style === 'narrow' ? 2 : 1) : null;
    if (typeof r === 'string') return r;
    return items.join(style === 'narrow' ? ' ' : ', ');
  }

  function toDuration(d) {
    if (d === null || (typeof d !== 'object' && typeof d !== 'string')) throw new TypeError('Invalid duration');
    if (typeof d === 'string') throw new RangeError('Invalid duration string');

    const out = {};
    let any = false;
    let sign = 0;

    for (const u of durationUnits) {
      const v = d[u];
      if (v === undefined) {
        out[u] = 0;
        continue;
      }

      any = true;
      const n = Number(v);
      if (!Number.isFinite(n) || Math.trunc(n) !== n) throw new RangeError('Temporal error: Expected finite integer.');

      if (n !== 0) {
        const s = Math.sign(n);
        if (sign && s !== sign) throw new RangeError('Temporal error: Mixed-sign values not allowed as duration fields.');
        sign = s;
      }

      out[u] = n;
    }

    if (!any) throw new TypeError('Invalid duration');
    return out;
  }

  class DurationFormat {
    constructor(locales, options) {
      if (!new.target) throw new TypeError("Constructor Intl.DurationFormat requires 'new'");

      const o = options === undefined ? {} : Object(options);
      getOption(o, 'localeMatcher', ['lookup', 'best fit'], 'best fit', 'Intl.DurationFormat');

      const nu = o.numberingSystem === undefined ? undefined : String(o.numberingSystem);
      if (nu !== undefined && !typeRe.test(nu)) throw new RangeError('Invalid numberingSystem : ' + nu);

      const locale = resolveLocale(locales, ['nu']);
      const style = getOption(o, 'style', ['long', 'short', 'narrow', 'digital'], 'short', 'Intl.DurationFormat');

      const s = {
        locale,
        style,
        numberingSystem: nu || (hasIcu() ? (lh.icuValues(lh.ICU_VALUES.numbering, locale)[0] || 'latn') : 'latn'),
        units: {}
      };

      let prev = '';
      for (const u of durationUnits) {
        const clock = u === 'hours' || u === 'minutes' || u === 'seconds';
        const sub = u === 'milliseconds' || u === 'microseconds' || u === 'nanoseconds';
        const styles = clock
          ? ['long', 'short', 'narrow', 'numeric', '2-digit']
          : sub ? ['long', 'short', 'narrow', 'numeric'] : ['long', 'short', 'narrow'];
        const digitalBase = clock || sub ? 'numeric' : 'short';

        let st = getOption(o, u, styles, undefined, 'Intl.DurationFormat');
        let displayDefault = 'always';
        if (st === undefined) {
          if (style === 'digital') {
            if (!clock) displayDefault = 'auto';
            st = digitalBase;
          } else if (prev === 'fractional' || prev === 'numeric' || prev === '2-digit') {
            if (u !== 'minutes' && u !== 'seconds') displayDefault = 'auto';
            st = 'numeric';
          } else {
            displayDefault = 'auto';
            st = style;
          }
        }

        if (st === 'numeric' && sub) {
          st = 'fractional';
          displayDefault = 'auto';
        }

        const display = getOption(o, u + 'Display', ['auto', 'always'], displayDefault, 'Intl.DurationFormat');
        if (display === 'always' && st === 'fractional') {
          throw new RangeError(`${u}Display "always" is not allowed with ${u} style "numeric"`);
        }
        if (prev === 'fractional' && st !== 'fractional') throw new RangeError(`Invalid style for ${u}`);

        if (prev === 'numeric' || prev === '2-digit') {
          if (st !== 'fractional' && st !== 'numeric' && st !== '2-digit') throw new RangeError(`Invalid style for ${u}`);
          if (u === 'minutes' || u === 'seconds') st = '2-digit';
        }

        s.units[u] = { style: st, display };
        prev = st;
      }

      const fd = o.fractionalDigits;
      if (fd !== undefined) {
        const n = Number(fd);
        if (!Number.isFinite(n) || n < 0 || n > 9) throw new RangeError('fractionalDigits value is out of range.');
        s.fractionalDigits = Math.floor(n);
      }

      this[dfSlot] = s;
    }

    format(duration) {
      const { s, elements } = durationElements(this, duration);
      const items = elements.map(e => (e.clock ? e.clock.map(p => p.text).join(':') : e.text));
      return listOf(s.locale, items, s.style === 'digital' ? 'short' : s.style);
    }

    formatToParts(duration) {
      const { s, elements } = durationElements(this, duration);
      const items = elements.map(e => (e.clock ? e.clock.map(p => p.text).join(':') : e.text));
      const text = listOf(s.locale, items, s.style === 'digital' ? 'short' : s.style);

      const out = [];
      let pos = 0;

      elements.forEach((e, k) => {
        const at = text.indexOf(items[k], pos);
        if (at < 0) return;

        if (at > pos) out.push({ type: 'literal', value: text.slice(pos, at) });
        if (e.clock) {
          e.clock.forEach((p, j) => {
            if (j) out.push({ type: 'literal', value: ':' });
            out.push(...numberParts(p.text, p.unit));
          });
        } else out.push(...unitParts(e.text, e.unit));

        pos = at + items[k].length;
      });

      if (pos < text.length) out.push({ type: 'literal', value: text.slice(pos) });
      return out;
    }

    resolvedOptions() {
      const s = this[dfSlot];
      const r = { locale: s.locale, numberingSystem: s.numberingSystem, style: s.style };

      for (const u of durationUnits) {
        r[u] = s.units[u].style === 'fractional' ? 'numeric' : s.units[u].style;
        r[u + 'Display'] = s.units[u].display;
      }

      if (s.fractionalDigits !== undefined) r.fractionalDigits = s.fractionalDigits;
      return r;
    }

    static supportedLocalesOf(locales) {
      return supportedLocalesOf(locales);
    }
  }

  // [{unit, text}]; a clock group is one {clock: [{unit, text}]} element
  function durationElements(df, duration) {
    const s = df[dfSlot];
    if (!s) throw new TypeError('Method Intl.DurationFormat.prototype.format called on incompatible receiver');

    const d = toDuration(duration);
    const negative = durationUnits.some(u => d[u] < 0);
    let signShown = false;
    const elements = [];
    const fractionSkeleton = () => s.fractionalDigits !== undefined ? '.' + '0'.repeat(s.fractionalDigits) : '.#########';

    const withFraction = idx => {
      let v = Math.abs(d[durationUnits[idx]]);
      let scale = 1;
      for (let k = idx + 1; k < durationUnits.length && s.units[durationUnits[k]].style === 'fractional'; k++) {
        scale *= 1000;
        v += Math.abs(d[durationUnits[k]]) / scale;
      }

      return { v, fractional: scale > 1 };
    };

    for (let i = 0; i < durationUnits.length; i++) {
      const u = durationUnits[i];
      const { style, display } = s.units[u];
      if (style === 'fractional') continue;

      if (style === 'numeric' || style === '2-digit') {
        // clock runs from this unit to seconds (h:mm:ss, mm:ss); sub-second units become the fraction
        const clock = durationUnits.slice(i, 7);
        const parts = [];
        const val = u2 => Math.abs(d[u2]);

        const hasH = clock.includes('hours');
        const hasM = clock.includes('minutes');
        const secIdx = 6;
        const sec = clock.includes('seconds') ? withFraction(secIdx) : { v: 0, fractional: false };

        const showH = hasH && (val('hours') !== 0 || s.units.hours.display === 'always');
        const showS = clock.includes('seconds') && (sec.v !== 0 || s.units.seconds.display === 'always');
        const showM = hasM && (val('minutes') !== 0 || s.units.minutes.display === 'always' || (showH && showS));
        const sign = negative && !signShown ? '-' : '';

        for (const [cu, show] of [['hours', showH], ['minutes', showM], ['seconds', showS]]) {
          if (!show || !clock.includes(cu)) continue;

          const st = s.units[cu].style;
          let sk = 'group-off sign-never' + (st === '2-digit' ? ' integer-width/*00' : '');
          let v = val(cu);

          if (cu === 'seconds' && sec.fractional) {
            v = sec.v;
            sk += ' ' + fractionSkeleton() + ' rounding-mode-down';
          } else if (cu === 'seconds' && s.fractionalDigits !== undefined) sk += ' ' + fractionSkeleton();

          parts.push({ unit: singular[cu], text: formatNum(s.locale, v, sk) });
        }

        if (parts.length) {
          if (sign) {
            parts[0].text = sign + parts[0].text;
            signShown = true;
          }

          elements.push({ clock: parts });
        }

        break;
      }

      let value = d[u];
      let fraction = '';
      if (
        (u === 'seconds' || u === 'milliseconds' || u === 'microseconds') &&
        i + 1 < durationUnits.length &&
        s.units[durationUnits[i + 1]].style === 'fractional'
      ) {
        const w = withFraction(i);
        value = (negative ? -1 : 1) * w.v;
        fraction = fractionSkeleton();
      }

      if (value === 0 && display !== 'always') continue;

      const signed = negative && !signShown;
      const text = formatUnit(s.locale, signed && value === 0 ? -0 : value, singular[u], style, signed, fraction);

      if (signed) signShown = true;
      elements.push({ unit: singular[u], text });
    }
    return { s, elements };
  }

  function numberParts(text, unit) {
    const out = [];
    const m = /^([-−]?)(.*)$/.exec(text);
    if (m[1]) out.push({ type: 'minusSign', value: m[1], unit });

    const body = m[2];
    const dec = /^(.*\d)([.,٫])(\d+)$/.exec(body);
    const int = dec ? dec[1] : body;
    const groups = int.split(/([^\d٠-٩۰-۹०-९])/);

    for (const g of groups)
      if (g) out.push({ type: /^[^\d٠-٩۰-۹०-९]$/.test(g) ? 'group' : 'integer', value: g, unit });

    if (dec) {
      out.push({ type: 'decimal', value: dec[2], unit });
      out.push({ type: 'fraction', value: dec[3], unit });
    }

    return out;
  }

  function unitParts(text, unit) {
    const m = /[-−]?[\d٠-٩۰-۹०-९]([\d٠-٩۰-۹०-९.,  ٫٬’' ]*[\d٠-٩۰-۹०-९])?/.exec(text);
    if (!m) return [{ type: 'unit', value: text, unit }];

    const out = [];

    const around = (s, before) => {
      if (!s) return;

      const ws = before ? /^(.*?)(\s*)$/.exec(s) : /^(\s*)(.*)$/.exec(s);
      const [a, b] = [ws[1], ws[2]];

      if (before) {
        if (a) out.push({ type: 'unit', value: a, unit });
        if (b) out.push({ type: 'literal', value: b, unit });
      } else {
        if (a) out.push({ type: 'literal', value: a, unit });
        if (b) out.push({ type: 'unit', value: b, unit });
      }
    };

    around(text.slice(0, m.index), true);
    out.push(...numberParts(m[0].trim(), unit));
    around(text.slice(m.index + m[0].trim().length), false);
    return out;
  }

  defProp(DurationFormat.prototype, Symbol.toStringTag, { value: 'Intl.DurationFormat', configurable: true });

  // matches Chrome: methods are accessors returning bound functions
  const biSlot = lh.privateSymbol('breakIterator');
  const biTypes = ['character', 'word', 'line', 'sentence'];

  function breaksOf(s, text) {
    const r = hasIcu() ? lh.icuBreaks(biTypes.indexOf(s.type), s.locale, text) : null;
    if (r) {
      const pos = [];
      const status = [];

      for (let i = 0; i + 1 < r.length; i += 2) {
        pos.push(r[i]);
        status.push(r[i + 1]);
      }

      return { pos, status };
    }

    // without ICU, use Intl.Segmenter; lines can break after spaces
    const pos = [0];
    const status = [0];

    if (s.type === 'line') {
      const re = /\s+/g;
      let m;
      while ((m = re.exec(text))) {
        if (m.index + m[0].length < text.length) {
          pos.push(m.index + m[0].length);
          status.push(0);
        }
      }
    } else {
      const g = s.type === 'character' ? 'grapheme' : s.type;
      for (const seg of new Intl.Segmenter(s.locale, { granularity: g }).segment(text)) {
        const end = seg.index + seg.segment.length;
        pos.push(end);
        status.push(g === 'word' && seg.isWordLike ? (/^\d/.test(seg.segment) ? 100 : 200) : 0);
      }
    }

    if (pos[pos.length - 1] !== text.length) {
      pos.push(text.length);
      status.push(0);
    }

    return { pos, status };
  }

  function V8BreakIterator(locales, options) {
    if (!new.target) return new V8BreakIterator(locales, options);

    const o = options === undefined ? {} : Object(options);
    getOption(o, 'localeMatcher', ['lookup', 'best fit'], 'best fit', 'Intl.v8BreakIterator');
    const type = getOption(o, 'type', biTypes, 'word', 'Intl.v8BreakIterator');

    this[biSlot] = { locale: resolveLocale(locales), type, text: '', pos: [0], status: [0], at: 0 };
  }

  defProp(V8BreakIterator, 'name', { value: 'v8BreakIterator' });

  const biMethod = (name, fn) => defProp(V8BreakIterator.prototype, name, {
    configurable: true,
    enumerable: false,
    get() {
      const s = this[biSlot];
      if (!s) throw new TypeError(`Method Intl.v8BreakIterator.prototype.${name} called on incompatible receiver`);
      return fn.bind(null, s);
    },
  });

  biMethod('adoptText', (s, text) => {
    s.text = String(text);
    const b = breaksOf(s, s.text);
    s.pos = b.pos;
    lh.ro(s, 'status').status = b.status;
    s.at = 0;
  });

  biMethod('first', s => {
    s.at = 0;
    return s.pos[0];
  });

  biMethod('next', s => {
    if (s.at + 1 >= s.pos.length) return -1;
    s.at++;
    return s.pos[s.at];
  });

  biMethod('current', s => s.pos[s.at]);

  biMethod('breakType', s => {
    const st = s.status[s.at];
    return st < 100 ? 'none'
      : st < 200 ? 'number'
      : st < 300 ? 'letter'
      : st < 400 ? 'kana'
      : st < 500 ? 'ideo'
      : 'unknown';
  });

  defProp(V8BreakIterator.prototype, 'resolvedOptions', {
    value: function resolvedOptions() {
      const s = this[biSlot];
      return { locale: s.locale, type: s.type };
    },
    writable: true,
    configurable: true
  });

  defProp(V8BreakIterator, 'supportedLocalesOf', {
    value: function supportedLocalesOfFn(l) {
      return supportedLocalesOf(l);
    },
    writable: true,
    configurable: true
  });

  defProp(V8BreakIterator.prototype, Symbol.toStringTag, { value: 'Intl.v8BreakIterator', configurable: true });

  for (const [name, C, length] of [
    ['Locale', Locale, 1],
    ['DisplayNames', DisplayNames, 2],
    ['DurationFormat', DurationFormat, 0],
    ['v8BreakIterator', V8BreakIterator, 0]
  ]) {
    defProp(C, 'length', { value: length, configurable: true });
    defProp(Intl, name, { value: C, writable: true, configurable: true, enumerable: false });
  }

  // Temporal.Duration's toLocaleString: V8 without ICU gives the ISO string, Chrome's goes through Intl.DurationFormat.
  // Per context: V8 adds Temporal after the snapshot.
  lh.docInit(() => {
    const proto = global.Temporal && global.Temporal.Duration && global.Temporal.Duration.prototype;
    const brand = proto && Object.getOwnPropertyDescriptor(proto, 'sign');
    if (!brand || !brand.get) return;

    const fn = {
      toLocaleString(locales, options) {
        try {
          brand.get.call(this);
        } catch (e) {
          throw lh.incompatibleReceiver(this, 'Temporal.Duration.prototype.toLocaleString');
        }
        return new DurationFormat(locales, options).format(this);
      },
    }.toLocaleString;

    defProp(fn, 'length', { value: 0, configurable: true });
    defProp(proto, 'toLocaleString', { value: fn, writable: true, configurable: true });
  });

  defProp(Intl, 'getCanonicalLocales', {
    value: function getCanonicalLocales(locales) {
      return canonicalList(locales);
    },
    writable: true,
    configurable: true
  });

  const unitValues = [
    'acre', 'bit', 'byte', 'celsius', 'centimeter', 'day', 'degree', 'fahrenheit', 'fluid-ounce', 'foot', 'gallon', 'gigabit',
    'gigabyte', 'gram', 'hectare', 'hour', 'inch', 'kilobit', 'kilobyte', 'kilogram', 'kilometer', 'liter', 'megabit', 'megabyte',
    'meter', 'microsecond', 'mile', 'mile-scandinavian', 'milliliter', 'millimeter', 'millisecond', 'minute', 'month',
    'nanosecond', 'ounce', 'percent', 'petabyte', 'pound', 'second', 'stone', 'terabit', 'terabyte', 'week', 'yard', 'year'
  ];
  const tzLinked = [
    'America/Montreal', 'America/Nipigon', 'America/Pangnirtung', 'America/Rainy_River', 'America/Santa_Isabel',
    'America/Thunder_Bay', 'America/Yellowknife', 'Asia/Choibalsan', 'Australia/Currie', 'Europe/Uzhgorod', 'Europe/Zaporozhye',
    'Pacific/Johnston'
  ];
  const tzNewer = ['America/Coyhaique', 'Antarctica/Vostok', 'Asia/Urumqi'];

  defProp(Intl, 'supportedValuesOf', {
    value: function supportedValuesOf(key) {
      const k = String(key);
      const what = {
        calendar: lh.ICU_VALUES.calendars,
        collation: lh.ICU_VALUES.collations,
        numberingSystem: lh.ICU_VALUES.numbering,
        timeZone: lh.ICU_VALUES.zones,
        currency: lh.ICU_VALUES.currencies
      };

      if (k === 'unit') return unitValues.slice();
      if (!(k in what)) throw new RangeError(`Invalid key : ${k}`);
      if (!hasIcu()) return [];

      const list = new Set(lh.icuValues(what[k], ''));

      // Windows' ICU has older time zone data than Chrome 158's: zones since made links, and none of the newer ones
      if (k === 'timeZone') {
        for (const z of tzLinked)
          list.delete(z);
        for (const z of tzNewer)
          list.add(z);
      }

      return [...list].sort();
    },
    writable: true,
    configurable: true,
  });

  // a script FontFace in document.fonts becomes an @font-face rule in its own engine sheet
  const ffSlot = lh.privateSymbol('fontFace');
  const ffDescriptors = {
    style: ['normal', s => /^(normal|italic|oblique(\s+-?[\d.]+deg){0,2})$/i.test(s)],
    weight: [
      'normal',
      s => /^(normal|bold|(\d*\.?\d+)(\s+\d*\.?\d+)?)$/i.test(s) &&
        (s.split(/\s+/).every(w => !/\d/.test(w) || (+w >= 1 && +w <= 1000)))
    ],
    stretch: ['normal', s => /^(normal|ultra-condensed|extra-condensed|condensed|semi-condensed|semi-expanded|expanded|extra-expanded|ultra-expanded|\d*\.?\d+%(\s+\d*\.?\d+%)?)$/i.test(s)],
    width: ['normal', s => /^(normal|ultra-condensed|extra-condensed|condensed|semi-condensed|semi-expanded|expanded|extra-expanded|ultra-expanded|\d*\.?\d+%(\s+\d*\.?\d+%)?)$/i.test(s)],
    unicodeRange: ['U+0-10FFFF', s => s.split(',').every(r => /^\s*u\+[0-9a-f?]{1,6}(-[0-9a-f]{1,6})?\s*$/i.test(r))],
    variant: ['normal', s => s.trim() !== ''],
    featureSettings: ['normal', s => /^(normal|("[\x20-\x7e]{4}"|'[\x20-\x7e]{4}')(\s+(\d+|on|off))?(\s*,\s*("[\x20-\x7e]{4}"|'[\x20-\x7e]{4}')(\s+(\d+|on|off))?)*)$/.test(s.trim())],
    variationSettings: ['normal', s => /^(normal|("[\x20-\x7e]{4}"|'[\x20-\x7e]{4}')\s+-?\d*\.?\d+(\s*,\s*("[\x20-\x7e]{4}"|'[\x20-\x7e]{4}')\s+-?\d*\.?\d+)*)$/.test(s.trim())],
    display: ['auto', s => /^(auto|block|swap|fallback|optional)$/i.test(s)],
    ascentOverride: ['normal', s => /^(normal|\d*\.?\d+%)$/i.test(s)],
    descentOverride: ['normal', s => /^(normal|\d*\.?\d+%)$/i.test(s)],
    lineGapOverride: ['normal', s => /^(normal|\d*\.?\d+%)$/i.test(s)],
    sizeAdjust: ['100%', s => /^\d*\.?\d+%$/.test(s)],
  };
  const cssDescriptorNames = {
    style: 'font-style', weight: 'font-weight', stretch: 'font-stretch', unicodeRange: 'unicode-range', display: 'font-display'
  };
  const fontFormats = [
    'woff2', 'woff', 'truetype', 'opentype', 'woff2-variations', 'woff-variations', 'truetype-variations', 'opentype-variations',
    'collection'
  ];

  function isFontData(b) {
    if (b.length < 12) return false;

    const tag = String.fromCharCode(b[0], b[1], b[2], b[3]);
    return (b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0) ||
      tag === 'OTTO' ||
      tag === 'true' ||
      tag === 'ttcf' ||
      tag === 'wOFF' ||
      tag === 'wOF2';
  }

  function parseFontSrc(text) {
    const out = [];
    const re = /\s*(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)(?:\s*format\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\))?(?:\s*tech\([^)]*\))?|local\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\))\s*(,|$)/gy;
    let m;
    let pos = 0;
    const t = String(text).trim();
    while (pos < t.length && (m = re.exec(t))) {
      pos = re.lastIndex;

      const url = m[1] !== undefined
        ? m[1]
        : m[2] !== undefined ? m[2] : m[3];
      const local = m[7] !== undefined
        ? m[7]
        : m[8] !== undefined ? m[8] : m[9];

      if (url !== undefined) out.push({ url, format: (m[4] || m[5] || m[6] || '').toLowerCase() });
      else if (local !== undefined) out.push({ local: local.trim() });

      if (!m[10]) break;
    }

    return pos >= t.length && out.length ? out : null;
  }

  function normalizeDescriptor(k, v) {
    if (k === 'unicodeRange') {
      return v.split(',').map(r => {
        const m = /u\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(r);
        const lo = parseInt(m[1].replace(/\?/g, '0'), 16);
        const hi = m[2] ? parseInt(m[2], 16) : parseInt(m[1].replace(/\?/g, 'f'), 16);

        return 'U+' + lo.toString(16).toUpperCase() + (hi !== lo ? '-' + hi.toString(16).toUpperCase() : '');
      }).join(', ');
    }

    if ((k === 'featureSettings' || k === 'variationSettings') && v !== 'normal') {
      return v.split(',').map(item => {
        const m = /^\s*(["'])(.{4})\1\s*(\S*)\s*$/.exec(item);
        if (!m) return item.trim();

        let val = m[3];
        if (k === 'featureSettings') {
          val = val === '' || val === 'on' || val === '1'
            ? ''
            : val === 'off' ? '0' : val;
        }

        return '"' + m[2] + '"' + (val ? ' ' + val : '');
      }).join(', ');
    }

    return v;
  }

  const cssString = s => '"' + String(s).replace(/["\\\n]/g, c => (c === '\n' ? '\\a ' : '\\' + c)) + '"';

  function bytesToDataUrl(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return 'data:font/sfnt;base64,' + lh.btoa(bin);
  }

  let fontSet = null;

  function faceRule(s) {
    let src;
    if (s.dataUrl) src = 'url(' + cssString(s.dataUrl) + ')';
    else if (s.sources) {
      const list = s.sources.filter(x => x.local !== undefined || !x.format || fontFormats.includes(x.format));

      // the engine loads http(s) itself; other sources only work via their bytes
      const usable = list.filter(x => x.local !== undefined || /^https?:/i.test(x.resolved || ''));

      if (!usable.length) return null;

      src = usable
        .map(x => (x.local !== undefined
          ? 'local(' + cssString(x.local) + ')'
          : 'url(' + cssString(x.resolved) + ')' + (x.format ? ' format(' + cssString(x.format) + ')' : '')))
        .join(', ');
    } else return null;

    let text = '@font-face{font-family:' + cssString(s.family) + ';src:' + src + ';';
    for (const k in cssDescriptorNames)
      if (s[k] !== ffDescriptors[k][0]) text += cssDescriptorNames[k] + ':' + s[k] + ';';

    return text + '}';
  }

  function syncRule(face) {
    const s = face[ffSlot];
    const want = hasDocument && fontSet && fontSet[fsSlot].faces.has(face) && s.status !== 'error' ? faceRule(s) : null;
    if (want === s.ruleText) return;

    if (s.sheet) {
      lh.removeStyleSheet(s.sheet);
      fontSet[fsSlot].sheets.delete(s.sheet);
      s.sheet = 0;
    }

    s.ruleText = want;
    if (want) {
      s.sheet = lh.newStyleSheet();
      fontSet[fsSlot].sheets.add(s.sheet);
      lh.addStyleSheet(want, undefined, 0, s.sheet);
    }
  }

  function resolveFontUrl(url, base) {
    try {
      return new URL(url, base || (hasDocument ? global.document.baseURI : global.location.href)).href;
    } catch (e) {
      return '';
    }
  }

  class FontFace {
    constructor(family, source, descriptors) {
      if (arguments.length < 2) throw argsError('construct', 'FontFace', 2, arguments.length);

      const s = {
        family: String(family),
        status: 'unloaded',
        css: false,
        sources: null,
        dataUrl: null,
        sheet: 0,
        ruleText: null,
        error: null
      };

      for (const k in ffDescriptors)
        s[k] = ffDescriptors[k][0];

      s.done = deferred();
      s.done.promise.catch(() => { });
      this[ffSlot] = s;

      const fail = (e) => {
        lh.ro(s, 'status').status = 'error';
        lh.ro(s, 'error').error = e;
        s.done.reject(e);
      };

      const d = descriptors === undefined || descriptors === null ? {} : lh.dict(
        Object(descriptors),
        'ascentOverride,descentOverride,display,featureSettings,lineGapOverride,sizeAdjust,stretch,style,unicodeRange,variant,variationSettings,weight,width',
        "Failed to construct 'FontFace': ",
        'FontFaceDescriptors'
      );

      for (const k in ffDescriptors) {
        if (d[k] === undefined) continue;

        const v = String(d[k]).trim();

        if (!ffDescriptors[k][1](v)) {
          fail(new DOMException(`Failed to set '${d[k]}' as a property value.`, 'SyntaxError'));
          return;
        }

        s[k] = normalizeDescriptor(k, v);
      }

      if (isBuffer(source)) {
        const b = source instanceof ArrayBuffer
          ? new Uint8Array(source.slice(0))
          : new Uint8Array(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength));

        // matches Chrome: bytes are parsed at once, so the face is loaded or failed
        if (!isFontData(b)) {
          fail(new DOMException('Invalid font data in ArrayBuffer.', 'SyntaxError'));
          return;
        }

        s.dataUrl = bytesToDataUrl(b);
        lh.ro(s, 'status').status = 'loaded';
        s.done.resolve(this);

        return;
      }

      const src = parseFontSrc(String(source));
      if (!src) {
        fail(new DOMException(`Failed to set '${source}' as a property value.`, 'SyntaxError'));
        return;
      }

      for (const x of src)
        if (x.url !== undefined) x.resolved = resolveFontUrl(x.url);

      s.sources = src;
    }

    get family() { return this[ffSlot].family; }

    set family(v) {
      this[ffSlot].family = String(v);
      syncRule(this);
    }

    get status() {
      refreshCssState(this);
      return this[ffSlot].status;
    }

    // matches Chrome: awaiting a face in use triggers its load
    get loaded() {
      const s = this[ffSlot];
      if (s.status === 'unloaded' && (s.css || (fontSet && fontSet[fsSlot].faces.has(this)))) this.load();
      return s.done.promise;
    }

    load() {
      const s = this[ffSlot];
      refreshCssState(this);

      if (s.status === 'loading' && s.engine && !s.fetching) {
        // the engine's download has no event here; the fetch shares its network cache entry
        s.fetching = true;

        loadSources(s).then(() => {
          if (s.status !== 'loading') return;

          lh.ro(s, 'status').status = 'loaded';
          s.engine = false;
          s.done.resolve(this);
        }, () => {
          if (s.status !== 'loading') return;

          lh.ro(s, 'status').status = 'error';
          s.engine = false;
          s.done.reject(new DOMException('A network error occurred.', 'NetworkError'));
        });
      }

      if (s.status !== 'unloaded') return s.done.promise;

      lh.ro(s, 'status').status = 'loading';

      // a face that isn't in document.fonts loads without its events
      const inSet = fontSet && (s.css || fontSet[fsSlot].faces.has(this));
      if (inSet) fontSet[fsSlot].started(this);

      loadSources(s).then(() => {
        lh.ro(s, 'status').status = 'loaded';
        syncRule(this);
        s.done.resolve(this);
        if (inSet) fontSet[fsSlot].finished(this, true);
      }, () => {
        lh.ro(s, 'status').status = 'error';
        lh.ro(s, 'error').error = new DOMException('A network error occurred.', 'NetworkError');
        s.done.reject(s.error);
        if (inSet) fontSet[fsSlot].finished(this, false);
      });

      return s.done.promise;
    }
  }

  for (const k in ffDescriptors) {
    defProp(FontFace.prototype, k, {
      configurable: true,
      enumerable: true,
      get() { return this[ffSlot][k]; },
      set(v) {
        const t = String(v).trim();
        if (!ffDescriptors[k][1](t)) throw new DOMException(`Failed to set '${v}' as a property value.`, 'SyntaxError');
        if (this[ffSlot].css) return;

        this[ffSlot][k] = normalizeDescriptor(k, t);
        syncRule(this);
      },
    });
  }

  async function loadSources(s) {
    if (s.dataUrl) return;

    for (const x of s.sources || []) {
      if (x.local !== undefined) {
        if (!hasDocument || lh.fontInstalled(x.local) !== 0) return;
        continue;
      }

      if (x.format && !fontFormats.includes(x.format)) continue;
      if (!x.resolved) continue;

      try {
        const r = await global.fetch(x.resolved, { credentials: 'same-origin' });
        if (!r.ok) continue;

        const b = new Uint8Array(await r.arrayBuffer());
        if (!isFontData(b)) continue;

        // text measured once load() resolves uses it, not the engine's own download still on its way
        if (hasDocument) lh.fontData(x.resolved, b);
        if (!/^https?:/i.test(x.resolved)) s.dataUrl = bytesToDataUrl(b);

        return;
      } catch (e) {
        // try the next source
      }
    }

    throw new Error('no source');
  }

  // a face the engine is still loading is asked again, so it doesn't stay 'loading' for good
  function refreshCssState(face) {
    const s = face[ffSlot];
    if (!(s.css || (s.sheet && s.status === 'unloaded')) || (s.status === 'loading' && !s.engine)) return;

    const x = (s.sources || []).find(x => x.url !== undefined && (!x.format || fontFormats.includes(x.format)) && x.resolved);
    const st = x && hasDocument ? lh.fontState(x.resolved) : 0;

    const prev = s.status;
    s.engine = st === 1;

    if (st === 2) lh.ro(s, 'status').status = 'loaded';
    else if (st === 1) lh.ro(s, 'status').status = 'loading';
    else if (st === 3 && prev !== 'loaded') lh.ro(s, 'status').status = 'error';

    if (s.status !== prev) {
      if (s.status === 'loaded') s.done.resolve(face);
      else if (s.status === 'error') s.done.reject(new DOMException('A network error occurred.', 'NetworkError'));
    }
  }

  class FontFaceSetLoadEvent extends global.Event {
    constructor(type, init) {
      if (arguments.length < 1) throw argsError('construct', 'FontFaceSetLoadEvent', 1, 0);
      super(type, init = lh.evDict(init, new.target));
      this[ffSlot] = Object.freeze(init && init.fontfaces ? Array.from(init.fontfaces) : []);
    }

    get fontfaces() { return this[ffSlot]; }
  }

  const fsSlot = lh.privateSymbol('fontFaceSet');

  class FontFaceSet extends global.EventTarget {
    constructor(t) {
      if (t !== token) throw illegal('FontFaceSet');
      super();

      const set = this;
      const st = {
        faces: new Set(),
        sheets: new Set(),
        css: new Map(),
        loading: new Set(),
        loaded: [],
        failed: [],
        ready: deferred(),

        started(face) {
          if (!st.loading.size) {
            if (st.readyDone) {
              st.ready = deferred();
              st.readyDone = false;
            }
            later(() => fire(set, new FontFaceSetLoadEvent('loading')));
          }

          st.loading.add(face);
        },

        finished(face, ok) {
          if (!st.loading.delete(face)) return;

          (ok ? st.loaded : st.failed).push(face);
          if (st.loading.size) return;

          const loaded = st.loaded.splice(0);
          const failed = st.failed.splice(0);

          later(() => {
            fire(set, new FontFaceSetLoadEvent('loadingdone', { fontfaces: loaded }));
            if (failed.length) fire(set, new FontFaceSetLoadEvent('loadingerror', { fontfaces: failed }));

            if (!st.loading.size) {
              st.readyDone = true;
              st.ready.resolve(set);
            }
          });
        },

        readyDone: true,
      };

      st.ready.resolve(this);
      this[fsSlot] = st;
    }

    _cssFaces() {
      const st = this[fsSlot];
      if (!hasDocument) return [];

      const out = [];
      const seen = new Set();
      for (const r of lh.fontFaces()) {
        if (st.sheets.has(r[7])) continue;

        const key = JSON.stringify(r);
        seen.add(key);

        let face = st.css.get(key);
        if (!face) {
          face = Object.create(FontFace.prototype);
          const s = {
            family: r[0],
            status: 'unloaded',
            css: true,
            sources: null,
            dataUrl: null,
            sheet: 0,
            ruleText: null,
            done: deferred()
          };

          for (const k in ffDescriptors)
            s[k] = ffDescriptors[k][0];

          s.done.promise.catch(() => { });

          lh.ro(s, 'style').style = r[4] ? 'italic' : 'normal';
          s.weight = r[2] === r[3] ? String(r[2]) : r[2] + ' ' + r[3];

          if (r[5].length) {
            const ranges = [];
              for (let i = 0; i + 1 < r[5].length; i += 2) {
                ranges.push(
                  'U+' + r[5][i].toString(16).toUpperCase() +
                  (r[5][i + 1] !== r[5][i] ? '-' + r[5][i + 1].toString(16).toUpperCase() : '')
                );
              }

            s.unicodeRange = ranges.join(', ');
          }

          s.sources = r[1].map(x => (x[2] ? { local: x[0] } : { url: x[0], format: x[1], resolved: resolveFontUrl(x[0], r[6]) }));

          face[ffSlot] = s;
          st.css.set(key, face);
        }

        out.push(face);
      }

      for (const k of [...st.css.keys()])
        if (!seen.has(k)) st.css.delete(k);

      return out;
    }

    _all() {
      return [...this._cssFaces(), ...this[fsSlot].faces];
    }

    get size() { return this._all().length; }

    get status() {
      const st = this[fsSlot];
      if (st.loading.size) return 'loading';
      return this._cssFaces().some(f => f.status === 'loading') ? 'loading' : 'loaded';
    }

    get ready() { return this[fsSlot].ready.promise; }

    add(face) {
      if (!(face instanceof FontFace)) {
        throw lh.bindingError(TypeError, "Failed to execute 'add' on 'FontFaceSet': ", "parameter 1 is not of type 'FontFace'.");
      }
      if (face[ffSlot].css) {
        throw new DOMException(
          "Failed to execute 'add' on 'FontFaceSet': Cannot add a CSS-connected FontFace.",
          'InvalidModificationError'
        );
      }

      const st = this[fsSlot];
      if (!st.faces.has(face)) {
        st.faces.add(face);
        syncRule(face);
        if (face[ffSlot].status === 'loading') st.started(face);
      }

      return this;
    }

    delete(face) {
      if (!(face instanceof FontFace) || face[ffSlot].css) return false;

      const st = this[fsSlot];
      if (!st.faces.delete(face)) return false;

      syncRule(face);
      st.finished(face, true);
      return true;
    }

    clear() {
      for (const f of [...this[fsSlot].faces])
        this.delete(f);
    }

    has(face) {
      return face instanceof FontFace && (this[fsSlot].faces.has(face) || this._cssFaces().includes(face));
    }

    forEach(cb, thisArg) {
      for (const f of this._all())
        cb.call(thisArg, f, f, this);
    }

    values() {
      return this._all()[Symbol.iterator]();
    }

    keys() {
      return this.values();
    }

    entries() {
      return this._all().map(f => [f, f])[Symbol.iterator]();
    }

    [Symbol.iterator]() {
      return this.values();
    }

    _matching(font, text, method) {
      const f = String(font);
      const m = /^\s*(?:(?:normal|italic|oblique|small-caps|bold|bolder|lighter|\d{3}|[a-z-]*condensed|[a-z-]*expanded)\s+)*((?:\d*\.?\d+)(?:px|pt|pc|em|rem|ex|ch|%|vw|vh|vmin|vmax|cm|mm|in|q|lh)|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|larger|smaller)(?:\s*\/\s*\S+)?\s+(.+)$/i.exec(f);
      if (!m) throw new DOMException(`Failed to execute '${method}' on 'FontFaceSet': Could not resolve '${f}' as a font.`, 'SyntaxError');

      // "" is a valid family name that matches nothing
      const families = m[2].split(',').map(x => x.trim().replace(/^(["'])(.*)\1$/, '$2').toLowerCase());
      if (!m[2].trim()) {
        throw new DOMException(`Failed to execute '${method}' on 'FontFaceSet': Could not resolve '${f}' as a font.`, 'SyntaxError');
      }

      const chars = text === undefined ? null : [...String(text)].map(c => c.codePointAt(0));

      return this._all().filter(face => {
        const s = face[ffSlot];
        if (!families.includes(s.family.toLowerCase().replace(/^(["'])(.*)\1$/, '$2'))) return false;
        if (!chars || !chars.length) return true;

        const ranges = s.unicodeRange.split(',').map(r => {
          const mm = /u\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(r);
          if (!mm) return [0, 0x10ffff];

          const lo = parseInt(mm[1].replace(/\?/g, '0'), 16);
          const hi = mm[2] ? parseInt(mm[2], 16) : parseInt(mm[1].replace(/\?/g, 'f'), 16);
          return [lo, hi];
        });

        return chars.some(c => ranges.some(([lo, hi]) => c >= lo && c <= hi));
      });
    }

    check(font, text) {
      if (arguments.length < 1) throw argsError('execute', 'FontFaceSet', 1, 0);

      // no faces means system fonts, nothing to wait for
      return this._matching(font, text, 'check').every(face => {
        const st = face.status;
        return st === 'loaded' || st === 'error';
      });
    }

    load(font, text) {
      let faces;
      try {
        faces = this._matching(font, text, 'load');
      } catch (e) {
        return Promise.reject(e);
      }

      return Promise.all(faces.map(f => f.load())).then(() => faces);
    }
  }

  handlers(FontFaceSet.prototype, ['loading', 'loadingdone', 'loadingerror']);
  lh.fontFaceSet = () => fontSet || (fontSet = new FontFaceSet(token));

  expose('FontFace', FontFace);
  expose('FontFaceSet', FontFaceSet);
  expose('FontFaceSetLoadEvent', FontFaceSetLoadEvent);
  if (isWorker) defProp(global, 'fonts', { get: () => lh.fontFaceSet(), configurable: true, enumerable: true });

  const internalsOf = new WeakMap();
  const ariaProps = [
    'ariaActionsElements', 'ariaActiveDescendantElement', 'ariaAtomic', 'ariaAutoComplete', 'ariaBrailleLabel',
    'ariaBrailleRoleDescription', 'ariaBusy', 'ariaChecked', 'ariaColCount', 'ariaColIndex', 'ariaColIndexText', 'ariaColSpan',
    'ariaControlsElements', 'ariaCurrent', 'ariaDescribedByElements', 'ariaDescription', 'ariaDetailsElements', 'ariaDisabled',
    'ariaErrorMessageElements', 'ariaExpanded', 'ariaFlowToElements', 'ariaHasPopup', 'ariaHidden', 'ariaInvalid',
    'ariaKeyShortcuts', 'ariaLabel', 'ariaLabelledByElements', 'ariaLevel', 'ariaLive', 'ariaModal', 'ariaMultiLine',
    'ariaMultiSelectable', 'ariaOrientation', 'ariaPlaceholder', 'ariaPosInSet', 'ariaPressed', 'ariaReadOnly', 'ariaRelevant',
    'ariaRequired', 'ariaRoleDescription', 'ariaRowCount', 'ariaRowIndex', 'ariaRowIndexText', 'ariaRowSpan', 'ariaSelected',
    'ariaSetSize', 'ariaSort', 'ariaValueMax', 'ariaValueMin', 'ariaValueNow', 'ariaValueText'
  ];

  const csSlot = lh.privateSymbol('states');

  class CustomStateSet {
    constructor(t, el) {
      if (t !== token) throw illegal('CustomStateSet');
      this[csSlot] = { el, set: new Set() };
    }

    _set(name, on) {
      const s = this[csSlot];
      if (hasDocument) lh.setPseudoClass(s.el, 'state(' + name + ')', on);
    }

    add(v) {
      const s = this[csSlot];
      const n = String(v);

      if (!s.set.has(n)) {
        s.set.add(n);
        this._set(n, true);
      }

      return this;
    }

    delete(v) {
      const s = this[csSlot];
      const n = String(v);
      if (!s.set.delete(n)) return false;

      this._set(n, false);
      return true;
    }

    has(v) {
      return this[csSlot].set.has(String(v));
    }

    clear() {
      for (const n of [...this[csSlot].set])
        this.delete(n);
    }

    get size() { return this[csSlot].set.size; }

    forEach(cb, thisArg) {
      for (const n of [...this[csSlot].set])
        cb.call(thisArg, n, n, this);
    }

    values() {
      return this[csSlot].set.values();
    }

    keys() {
      return this[csSlot].set.values();
    }

    entries() {
      return this[csSlot].set.entries();
    }

    [Symbol.iterator]() {
      return this[csSlot].set.values();
    }
  }

  const eiSlot = lh.privateSymbol('internals');
  const validityKeys = [
    'valueMissing', 'typeMismatch', 'patternMismatch', 'tooLong', 'tooShort', 'rangeUnderflow', 'rangeOverflow', 'stepMismatch',
    'badInput', 'customError'
  ];

  const faceOf = el => {
    const i = el && internalsOf.get(el);
    return i && i[eiSlot].face ? i : null;
  };

  const isFaceElement = el => !!el && el.nodeType === 1 && el._upgraded && lh.formAssociatedNames.has(lh.tagName(el));

  function formOwner(el) {
    const id = el.getAttribute('form');
    if (id !== null) {
      const f = lh.connected(el) ? global.document.getElementById(id) : null;
      return f && f.localName === 'form' ? f : null;
    }

    return el.closest('form');
  }

  function faceDisabled(el) {
    if (el.hasAttribute('disabled')) return true;
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (p.localName === 'fieldset' && p.hasAttribute('disabled')) {
        const legend = p.querySelector(':scope > legend');
        if (!legend || !legend.contains(el)) return true;
      }
    }

    return false;
  }

  class ElementInternals {
    constructor(t, el) {
      if (t !== token) throw illegal('ElementInternals');
      this[eiSlot] = {
        el,
        face: isFaceElement(el),
        value: null,
        state: null,
        flags: {},
        message: '',
        anchor: null,
        states: new CustomStateSet(token, el),
        aria: Object.create(null)
      };
    }

    _face(what, prop) {
      const s = this[eiSlot];
      if (!s.face) {
        throw new DOMException(
          `Failed to ${prop ? 'read the' : 'execute'} '${what}' ${prop ? 'property from' : 'on'} 'ElementInternals': The target element is not a form-associated custom element.`,
          'NotSupportedError'
        );
      }

      return s;
    }

    get shadowRoot() { return this[eiSlot].el._shadow || null; }

    get form() {
      const s = this._face('form', true);
      return formOwner(s.el);
    }

    get labels() {
      const s = this._face('labels', true);
      const el = s.el;
      const list = [];

      if (lh.connected(el)) {
        for (const l of global.document.querySelectorAll('label')) {
          const f = l.getAttribute('for');
          if (f !== null ? f !== '' && f === el.id : l.contains(el) && l !== el) list.push(l);
        }
      }

      return lh.makeNodeList(list);
    }

    get states() { return this[eiSlot].states; }

    setFormValue(value, state) {
      const s = this._face('setFormValue');
      if (arguments.length < 1) throw argsError('execute', 'ElementInternals', 1, 0);

      const keep = v => (v === null || v === undefined
        ? null
        : v instanceof global.File || v instanceof global.FormData ? v : String(v));

      s.value = keep(value);
      lh.ro(s, 'state').state = arguments.length > 1 ? keep(state) : s.value;
    }

    setValidity(flags, message, anchor) {
      const s = this._face('setValidity');
      const f = {};
      let any = false;

      for (const k of validityKeys) {
        f[k] = !!(flags && flags[k]);
        if (f[k]) any = true;
      }

      if (any && (message === undefined || String(message) === '')) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'setValidity' on 'ElementInternals': ",
          "The second argument should not be empty if one or more flags in the first argument are true."
        );
      }

      s.flags = f;
      lh.ro(s, 'message').message = any ? String(message) : '';
      s.anchor = anchor || null;
    }

    get willValidate() {
      const s = this._face('willValidate', true);
      return !faceDisabled(s.el) && !s.el.hasAttribute('readonly') && !s.el.closest('datalist');
    }

    get validity() {
      const s = this._face('validity', true);
      const v = { valid: true };
      for (const k of validityKeys) {
        v[k] = !!s.flags[k];
        if (v[k]) v.valid = false;
      }

      if (global.ValidityState) Object.setPrototypeOf(v, global.ValidityState.prototype);
      return Object.freeze(v);
    }

    get validationMessage() {
      const s = this._face('validationMessage', true);
      return this.willValidate && !this.validity.valid ? s.message : '';
    }

    checkValidity() {
      const s = this._face('checkValidity');
      if (!this.willValidate || this.validity.valid) return true;

      lh.dispatch(s.el, new global.Event('invalid', { cancelable: true }));
      return false;
    }

    reportValidity() {
      this._face('reportValidity');
      return this.checkValidity();
    }
  }

  defProp(ElementInternals.prototype, 'role', {
    configurable: true,
    enumerable: true,
    get() {
      const a = this[eiSlot].aria;
      return 'role' in a ? a.role : null;
    },
    set(v) {
      this[eiSlot].aria.role = v === null ? null : String(v);
    }
  });

  for (const p of ariaProps) {
    const ref = /Elements?$/.test(p);

    defProp(ElementInternals.prototype, p, {
      configurable: true,
      enumerable: true,
      get() {
        const a = this[eiSlot].aria;
        return p in a ? a[p] : null;
      },
      set(v) {
        this[eiSlot].aria[p] = v === null || v === undefined
          ? null
          : ref ? (Array.isArray(v) ? Object.freeze(v.slice()) : v) : String(v);
      },
    });
  }

  if (hasDocument) {
    global.HTMLElement.prototype.attachInternals = function attachInternals() {
      const fail = m => new DOMException("Failed to execute 'attachInternals' on 'HTMLElement': " + m, 'NotSupportedError');

      const name = lh.tagName(this);
      const ctor = lh.getAttr(this, 'is') === null ? global.customElements.get(name) : undefined;
      if (!ctor || !this._upgraded) throw fail('Unable to attach ElementInternals to non-custom elements.');

      let disabled = [];
      try {
        disabled = ctor.disabledFeatures ? Array.from(ctor.disabledFeatures, String) : [];
      } catch (e) {
        disabled = [];
      }

      if (disabled.includes('internals')) throw fail('ElementInternals is disabled by disabledFeature static field.');
      if (internalsOf.has(this)) throw fail('ElementInternals for the specified element was already attached.');

      const internals = new ElementInternals(token, this);
      internalsOf.set(this, internals);
      return internals;
    };

    lh.faceEntries = (el, list) => {
      if (!isFaceElement(el)) return false;

      const i = faceOf(el);
      if (!i || faceDisabled(el)) return true;

      const v = i[eiSlot].value;
      const name = el.getAttribute('name');

      if (v instanceof global.FormData) {
        for (const [k, x] of v)
          list.push([k, x]);
        return true;
      }

      if (v === null || !name) return true;

      list.push([name, v]);
      return true;
    };

    // constructing FormData for a form inside its own formdata listener throws InvalidStateError
    const buildingForms = new WeakSet();
    lh.formDataBusy = form => buildingForms.has(form);

    lh.fireFormData = (form, fd) => {
      if (!form || form.localName !== 'form') return;

      buildingForms.add(form);
      try {
        fire(form, new FormDataEvent('formdata', { bubbles: true, formData: fd }));
      } finally {
        buildingForms.delete(form);
      }
    };

    for (const m of ['checkValidity', 'reportValidity']) {
      const orig = global.HTMLFormElement.prototype[m];

      global.HTMLFormElement.prototype[m] = function () {
        let ok = orig.call(this);
        for (const el of this.elements) {
          const i = faceOf(el);
          if (i && !i[m]()) ok = false;
        }

        return ok;
      };
    }

    global.HTMLFormElement.prototype.reset = function reset() {
      if (!lh.dispatch(this, new global.Event('reset', { bubbles: true, cancelable: true }))) return;

      lh.resetForm(this);
      for (const el of this.elements) {
        if (isFaceElement(el) && typeof el.formResetCallback === 'function') {
          try {
            el.formResetCallback();
          } catch (e) {
            global.reportError(e);
          }
        }
      }
    };

    // fires on upgrade, insert, remove and form attribute changes
    const owners = new WeakMap();

    lh.faceNotify = el => {
      if (!isFaceElement(el)) return;

      const f = lh.connected(el) ? formOwner(el) : null;
      if ((owners.get(el) || null) === f) return;

      owners.set(el, f);
      if (typeof el.formAssociatedCallback === 'function') {
        try {
          el.formAssociatedCallback(f);
        } catch (e) {
          global.reportError(e);
        }
      }
    };

    const disabledState = new WeakMap();

    lh.faceAttr = (el, name) => {
      if (!isFaceElement(el)) return;

      if (name === 'form') {
        lh.faceNotify(el);
        return;
      }

      const d = faceDisabled(el);
      if ((disabledState.get(el) || false) === d) return;

      disabledState.set(el, d);
      if (typeof el.formDisabledCallback === 'function') {
        try {
          el.formDisabledCallback(d);
        } catch (e) {
          global.reportError(e);
        }
      }
    };

    // encoded here instead of by the engine when custom elements or formdata listeners add entries
    const prevSubmit = lh.fileSubmit;

    const formdataListened = form => {
      for (let n = form; n; n = n.parentNode)
        if (lh.hasListeners(n, 'formdata') || typeof n.onformdata === 'function') return true;

      return lh.hasListeners(global, 'formdata') || typeof global.onformdata === 'function';
    };

    lh.fileSubmit = function (form, submitter) {
      if (prevSubmit && prevSubmit(form, submitter)) return true;
      if (!form || form.localName !== 'form') return false;

      const hasFace = lh.formAssociatedNames.size && [...form.elements].some(isFaceElement);
      if (!hasFace && !formdataListened(form)) return false;

      const attr = (a, b, d) => (submitter && submitter.getAttribute(a)) || form.getAttribute(b) || d;
      const method = attr('formmethod', 'method', 'get').toLowerCase();
      if (method === 'dialog') return false;

      const enctype = attr('formenctype', 'enctype', '').toLowerCase();
      const fd = new global.FormData(form, submitter);
      const action = attr('formaction', 'action', '').trim();
      const pairs = fd._list.map(([k, v]) => [k, v instanceof global.File ? v.name : v]);

      if (method === 'post' && enctype === 'multipart/form-data') {
        const body = lh.extractBody(fd);
        lh.navigateForm(form, action, 'post', body.type, body.bytes, submitter);
        return true;
      }

      if (method === 'post' && enctype === 'text/plain') {
        lh.navigateForm(form, action, 'post', 'text/plain', pairs.map(([k, v]) => k + '=' + v + '\r\n').join(''), submitter);
        return true;
      }

      const query = new global.URLSearchParams(pairs).toString();
      if (method === 'post') lh.navigateForm(form, action, 'post', 'application/x-www-form-urlencoded', query, submitter);
      else lh.navigateForm(form, action, 'get', '', query, submitter);

      return true;
    };
  }

  expose('ElementInternals', ElementInternals);
  expose('CustomStateSet', CustomStateSet);

  class FormDataEvent extends global.Event {
    constructor(type, init) {
      if (arguments.length < 2) throw argsError('construct', 'FormDataEvent', 2, arguments.length);

      init = lh.evDict(init, new.target);
      if (!init || !(init.formData instanceof global.FormData)) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'FormDataEvent': ",
          "Failed to read the 'formData' property from 'FormDataEventInit': Required member is undefined."
        );
      }

      super(type, init = lh.evDict(init, new.target));
      this[token] = init.formData;
    }

    get formData() { return this[token]; }
  }

  class CompositionEvent extends global.UIEvent {
    constructor(type, init) {
      if (arguments.length < 1) throw argsError('construct', 'CompositionEvent', 1, 0);
      super(type, init = lh.evDict(init, new.target));
      if (this.detail === undefined) lh.ro(this, 'detail').detail = (init && init.detail) | 0;
      this[token] = init && init.data !== undefined ? String(init.data) : '';
    }

    get data() { return this[token]; }

    initCompositionEvent(type, bubbles, cancelable, view, data) {
      this.initEvent(type, bubbles, cancelable);
      this[token] = data === undefined ? '' : String(data);
    }
  }

  class BeforeUnloadEvent extends global.Event {
    constructor(t, type) {
      if (t !== token) throw illegal('BeforeUnloadEvent');
      super(type || '');
      this[token] = '';
    }

    get returnValue() { return this[token]; }

    set returnValue(v) {
      this[token] = String(v);
      if (this[token]) this.preventDefault();
    }
  }

  expose('FormDataEvent', FormDataEvent);
  expose('CompositionEvent', CompositionEvent);
  expose('BeforeUnloadEvent', BeforeUnloadEvent);

  class DOMRectList {
    constructor(t, list) {
      if (t !== token) throw illegal('DOMRectList');
      defProp(this, token, { value: list });
      list.forEach((r, i) => defProp(this, i, { value: r, enumerable: true, configurable: true }));
    }

    get length() { return this[token].length; }

    item(i) {
      return this[token][i >>> 0] || null;
    }

    [Symbol.iterator]() {
      return this[token][Symbol.iterator]();
    }
  }

  expose('DOMRectList', DOMRectList);

  function rectsOf(proto) {
    if (!proto || typeof proto.getClientRects !== 'function') return;

    const orig = proto.getClientRects;

    proto.getClientRects = function getClientRects() {
      const r = orig.call(this);
      return r instanceof DOMRectList ? r : new DOMRectList(token, Array.from(r));
    };
  }

  rectsOf(global.Element && global.Element.prototype);
  rectsOf(global.Range && global.Range.prototype);

  class DOMError {
    constructor(name, message) {
      this[token] = [name === undefined ? '' : String(name), message === undefined ? '' : String(message)];
    }

    get name() { return this[token][0]; }
    get message() { return this[token][1]; }
  }

  expose('DOMError', DOMError);

  if (hasDocument) {
    class DOMImplementation {
      constructor() {
        throw illegal('DOMImplementation');
      }

      createDocumentType(name, publicId, systemId) {
        if (arguments.length < 3) throw argsError('execute', 'DOMImplementation', 3, arguments.length);

        return new global.DocumentType(String(name), String(publicId), String(systemId));
      }
    }

    const impl = global.document.implementation;
    for (const k of ['createHTMLDocument', 'createDocument', 'hasFeature']) {
      const fn = impl[k];
      defProp(DOMImplementation.prototype, k, {
        value: {
          [k](...a) {
            return fn.apply(this, a);
          }
        }[k],
        writable: true,
        configurable: true,
        enumerable: true
      });

      delete impl[k];
    }

    delete impl.createDocumentType;
    Object.setPrototypeOf(impl, DOMImplementation.prototype);
    expose('DOMImplementation', DOMImplementation);

    class BarProp {
      constructor(t) {
        if (t !== token) throw illegal('BarProp');
      }

      get visible() { return true; }
    }

    class External {
      constructor(t) {
        if (t !== token) throw illegal('External');
      }

      AddSearchProvider() { }
      IsSearchProviderInstalled() { }
    }

    expose('BarProp', BarProp);
    expose('External', External);

    for (const k of ['locationbar', 'menubar', 'personalbar', 'scrollbars', 'statusbar', 'toolbar'])
      defProp(global, k, { value: new BarProp(token), writable: true, configurable: true, enumerable: true });
    defProp(global, 'external', { value: new External(token), writable: true, configurable: true, enumerable: true });

    const createEvent = global.Document.prototype.createEvent;
    defProp(global.Document.prototype, 'createEvent', {
      value: {
        createEvent(type) {
          const t = String(type).toLowerCase();
          if (t === 'beforeunloadevent') return new BeforeUnloadEvent(token, '');
          if (t === 'compositionevent') return new CompositionEvent('');
          if (t === 'textevent') return lh.makeTextEvent('');

          // the names the standard keeps, each with its class; "touchevent" is for devices with a touch screen
          const name = {
            customevent: 'CustomEvent', devicemotionevent: 'DeviceMotionEvent', deviceorientationevent: 'DeviceOrientationEvent',
            dragevent: 'DragEvent', event: 'Event', events: 'Event', focusevent: 'FocusEvent', hashchangeevent: 'HashChangeEvent',
            htmlevents: 'Event', keyboardevent: 'KeyboardEvent', messageevent: 'MessageEvent', mouseevent: 'MouseEvent',
            mouseevents: 'MouseEvent', storageevent: 'StorageEvent', svgevents: 'Event', textevent: 'TextEvent',
            uievent: 'UIEvent', uievents: 'UIEvent'
          }[t];

          if (name === undefined) {
            throw new DOMException(
              "Failed to execute 'createEvent' on 'Document': The provided event type ('" + type + "') is invalid.",
              'NotSupportedError'
            );
          }

          return typeof global[name] === 'function' ? new global[name]('') : createEvent.call(this, type);
        }
      }.createEvent,
      writable: true,
      enumerable: true,
      configurable: true
    });

    // '*' for all frames, 'self' for same origin
    const policyFeatures = {
      autoplay: '*', camera: 'self', 'clipboard-read': 'self', 'clipboard-write': 'self', 'cross-origin-isolated': 'self',
      'display-capture': 'self', 'encrypted-media': 'self', fullscreen: 'self', gamepad: 'self', geolocation: 'self',
      'keyboard-map': 'self', microphone: 'self', 'picture-in-picture': '*', 'screen-wake-lock': 'self', 'storage-access': '*',
      'sync-xhr': '*', 'web-share': 'self', 'ch-ua': '*', 'ch-ua-mobile': '*', 'ch-ua-platform': '*', 'ch-ua-arch': 'self',
      'ch-ua-bitness': 'self', 'ch-ua-full-version-list': 'self', 'ch-ua-model': 'self', 'ch-ua-platform-version': 'self',
      'ch-ua-wow64': 'self', 'ch-ua-form-factors': 'self'
    };

    class FeaturePolicy {
      constructor(t) {
        if (t !== token) throw illegal('FeaturePolicy');
      }

      allowsFeature(feature, origin) {
        const f = String(feature);
        const def = policyFeatures[f];
        if (!def) return false;

        let o;
        if (origin !== undefined) {
          try {
            o = new URL(String(origin)).origin;
          } catch (e) {
            return false;
          }
        }

        // the document's Permissions-Policy header decides for the features it names
        const header = lh.policyAllows(f, o);
        if (header !== undefined) return header;

        if (o !== undefined && def === 'self' && o !== global.location.origin) return false;
        if (f === 'fullscreen') return lh.fullscreenAllowed();
        if (!lh.isFrame() || def === '*') return true;
        return !!lh.frameParent();
      }

      features() {
        return Object.keys(policyFeatures);
      }

      allowedFeatures() {
        return Object.keys(policyFeatures).filter(f => this.allowsFeature(f));
      }

      getAllowlistForFeature(feature) {
        const f = String(feature);
        return this.allowsFeature(f) ? [policyFeatures[f] === '*' ? '*' : global.location.origin] : [];
      }
    }

    expose('FeaturePolicy', FeaturePolicy);

    let featurePolicy = null;
    const docProto = Object.getPrototypeOf(global.document);
    defProp(docProto, 'featurePolicy', {
      configurable: true,
      enumerable: true,
      get() {
        return featurePolicy || (featurePolicy = new FeaturePolicy(token));
      }
    });

    // Escape closes the newest CloseWatcher before popovers and modal dialogs
    const watchers = [];

    class CloseWatcher extends global.EventTarget {
      constructor(options) {
        super();
        this[token] = { active: true };

        const signal = options && options.signal;
        if (signal) {
          if (signal.aborted) {
            this[token].active = false;
            return;
          }

          const onAbort = () => this.destroy();
          lh.listen(signal, 'abort', onAbort, { once: true });
          this[token].unlisten = () => lh.unlisten(signal, 'abort', onAbort);
        }

        watchers.push(this);
      }

      requestClose() {
        if (!this[token].active) return;

        const ev = new global.Event('cancel', { cancelable: !!(lh.userActivation && lh.userActivation()) });
        fire(this, ev);
        if (ev.defaultPrevented || !this[token].active) return;

        this.close();
      }

      close() {
        if (!this[token].active) return;

        this.destroy();
        fire(this, new global.Event('close'));
      }

      destroy() {
        const st = this[token];
        st.active = false;

        if (st.unlisten) {
          st.unlisten();
          st.unlisten = null;
        }

        const i = watchers.indexOf(this);
        if (i >= 0) watchers.splice(i, 1);
      }
    }

    handlers(CloseWatcher.prototype, ['cancel', 'close']);
    expose('CloseWatcher', CloseWatcher);

    lh.closeWatcherEscape = () => {
      if (!watchers.length) return false;

      watchers[watchers.length - 1].requestClose();
      return true;
    };

    // over document.cookie, so HttpOnly cookies are invisible and only the page's own changes fire events
    const parseCookies = () => {
      const out = [];
      for (const part of String(lh.cookies() || '').split(';')) {
        const p = part.trim();
        if (!p) continue;

        const eq = p.indexOf('=');
        out.push(eq < 0 ? { name: '', value: p } : { name: p.slice(0, eq), value: p.slice(eq + 1) });
      }

      return out;
    };

    let cookieStore = null;

    const cookieChanged = before => {
      if (!cookieStore) return;

      const after = parseCookies();
      const changed = after.filter(c => !before.some(b => b.name === c.name && b.value === c.value));
      const deleted = before.filter(b => !after.some(c => c.name === b.name)).map(b => ({ name: b.name }));

      if (changed.length || deleted.length) later(() => fire(cookieStore, new CookieChangeEvent('change', { changed, deleted })));
    };

    class CookieChangeEvent extends global.Event {
      constructor(type, init) {
        if (arguments.length < 1) throw argsError('construct', 'CookieChangeEvent', 1, 0);
        super(type, init = lh.evDict(init, new.target));
        this[token] = [
          Object.freeze(init && init.changed ? Array.from(init.changed) : []),
          Object.freeze(init && init.deleted ? Array.from(init.deleted) : [])
        ];
      }

      get changed() { return this[token][0]; }
      get deleted() { return this[token][1]; }
    }

    const cookieQuery = (method, arg) => {
      if (arg === undefined) return {};

      if (typeof arg === 'object' && arg !== null) return { name: arg.name === undefined ? undefined : String(arg.name), url: arg.url };
      return { name: String(arg) };
    };

    class CookieStore extends global.EventTarget {
      constructor(t) {
        if (t !== token) throw illegal('CookieStore');
        super();
      }

      get(arg) {
        if (arguments.length < 1) {
          return Promise.reject(lh.bindingError(TypeError, "Failed to execute 'get' on 'CookieStore': ", "Options must not be empty."));
        }

        return this.getAll(arg).then(list => list[0] || null);
      }

      getAll(arg) {
        const q = cookieQuery('getAll', arg);

        if (q.url !== undefined) {
          let u;
          try {
            u = new URL(String(q.url), global.location.href);
          } catch (e) {
            return Promise.reject(lh.bindingError(TypeError, "Failed to execute 'getAll' on 'CookieStore': ", "Invalid URL"));
          }

          if (u.href.split('#')[0] !== global.location.href.split('#')[0]) {
            return Promise.reject(lh.bindingError(
              TypeError,
              "Failed to execute 'getAll' on 'CookieStore': ",
              "URL must match the document URL"
            ));
          }
        }

        const all = parseCookies();
        return Promise.resolve(q.name === undefined ? all : all.filter(c => c.name === q.name));
      }

      set(name, value) {
        let o;
        if (name && typeof name === 'object') {
          o = name;
        } else {
          if (arguments.length < 2) return Promise.reject(argsError('execute', 'CookieStore', 2, arguments.length));
          o = { name, value };
        }

        const n = o.name === undefined ? '' : String(o.name);
        const v = o.value === undefined ? '' : String(o.value);

        const bad = m => Promise.reject(lh.bindingError(TypeError, "Failed to execute 'set' on 'CookieStore': ", "" + m));
        if (!n && !v) return bad('Cookie name and value both cannot be empty.');
        if (n.includes('=')) return bad("Cookie name cannot contain '='.");
        if (/[\x00-\x1f\x7f;]/.test(n + v)) return bad('Cookie name or value contains invalid characters.');
        if (!n && v.includes('=')) return bad("Cookie value cannot contain '=' if the name is empty.");

        const path = o.path === undefined || o.path === null ? '/' : String(o.path);
        if (!path.startsWith('/')) return bad("Cookie path must start with '/'.");

        let text = (n ? n + '=' : '') + v + '; Path=' + path;
        if (o.domain !== undefined && o.domain !== null) {
          const d = String(o.domain);
          const host = global.location.hostname;
          if (d.startsWith('.') || !(host === d || host.endsWith('.' + d))) return bad('Cookie domain must domain-match current host.');

          text += '; Domain=' + d;
        }

        if (o.expires !== undefined && o.expires !== null) text += '; Expires=' + new Date(+o.expires).toUTCString();

        const ss = o.sameSite === undefined ? 'strict' : String(o.sameSite).toLowerCase();
        if (!['strict', 'lax', 'none'].includes(ss)) {
          return bad(`The provided value '${o.sameSite}' is not a valid enum value of type CookieSameSite.`);
        }

        text += '; SameSite=' + ss[0].toUpperCase() + ss.slice(1);
        if (global.location.protocol === 'https:') text += '; Secure';
        if (o.partitioned) text += '; Partitioned';

        const before = parseCookies();
        lh.setCookie(text);
        cookieChanged(before);

        return Promise.resolve();
      }

      delete(arg) {
        if (arguments.length < 1) return Promise.reject(argsError('execute', 'CookieStore', 1, 0));

        const o = arg && typeof arg === 'object' ? arg : { name: arg };
        const n = String(o.name === undefined ? '' : o.name);

        let text = (n ? n + '=' : '') +
          '; Path=' + (o.path === undefined || o.path === null ? '/' : String(o.path)) +
          '; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
        if (o.domain !== undefined && o.domain !== null) text += '; Domain=' + String(o.domain);
        if (global.location.protocol === 'https:') text += '; Secure';

        const before = parseCookies();
        lh.setCookie(text);
        cookieChanged(before);
        return Promise.resolve();
      }
    }

    handlers(CookieStore.prototype, ['change']);
    expose('CookieStore', CookieStore);
    expose('CookieChangeEvent', CookieChangeEvent);
    defProp(global, 'cookieStore', {
      configurable: true,
      enumerable: true,
      get() {
        return cookieStore || (cookieStore = new CookieStore(token));
      }
    });

    for (let o = global.document; o; o = Object.getPrototypeOf(o)) {
      const d = Object.getOwnPropertyDescriptor(o, 'cookie');
      if (!d || !d.set) continue;

      defProp(o, 'cookie', {
        configurable: true,
        enumerable: d.enumerable,
        get: d.get,
        set(v) {
          const before = cookieStore ? parseCookies() : null;
          d.set.call(this, v);
          if (before) cookieChanged(before);
        }
      });
      break;
    }
  }

  // scheduler: one queue per priority, one task per macrotask; yield() resumes ahead of other tasks at its priority
  const priorities = ['user-blocking', 'user-visible', 'background'];

  class TaskPriorityChangeEvent extends global.Event {
    constructor(type, init) {
      if (arguments.length < 2) throw argsError('construct', 'TaskPriorityChangeEvent', 2, arguments.length);

      init = lh.evDict(init, new.target);
      if (!init || init.previousPriority === undefined) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'TaskPriorityChangeEvent': ",
          "Failed to read the 'previousPriority' property from 'TaskPriorityChangeEventInit': Required member is undefined."
        );
      }

      super(type, init = lh.evDict(init, new.target));
      this[token] = String(init.previousPriority);
    }

    get previousPriority() { return this[token]; }
  }

  class TaskSignal extends global.AbortSignal {
    constructor(t, priority) {
      if (t !== token) throw illegal('TaskSignal');
      super();
      this[token] = priority || 'user-visible';
    }

    get priority() { return this[token]; }

    static any(signals, init) {
      const s = new TaskSignal(
        token,
        init && init.priority instanceof TaskSignal
          ? init.priority.priority
          : init && init.priority ? String(init.priority) : 'user-visible'
      );

      for (const x of signals) {
        lh.followSignal(s, x);
        if (s.aborted) break;
      }

      return s;
    }
  }

  handlers(TaskSignal.prototype, ['prioritychange']);

  class TaskController extends global.AbortController {
    constructor(init) {
      super();

      const p = init && init.priority !== undefined ? String(init.priority) : 'user-visible';
      if (!priorities.includes(p)) {
        throw new TypeError(
          `Failed to construct 'TaskController': The provided value '${p}' is not a valid enum value of type TaskPriority.`
        );
      }

      lh.ro(this, 'signal').signal = new TaskSignal(token, p);
      this[token] = false;
    }

    setPriority(priority) {
      const p = String(priority);
      if (!priorities.includes(p)) {
        throw new TypeError(
          `Failed to execute 'setPriority' on 'TaskController': The provided value '${p}' is not a valid enum value of type TaskPriority.`
        );
      }

      if (this[token]) {
        throw new DOMException(
          "Failed to execute 'setPriority' on 'TaskController': Cannot change the priority of a signal while it is changing.",
          'NotAllowedError'
        );
      }

      const prev = this.signal[token];
      if (prev === p) return;

      this[token] = true;
      this.signal[token] = p;
      try {
        fire(this.signal, new TaskPriorityChangeEvent('prioritychange', { previousPriority: prev }));
      } finally {
        this[token] = false;
      }
    }
  }

  const taskQueues = [[], [], []];
  const continuations = [[], [], []];
  let taskPump = false;

  // the queue of the task that runs, which scheduler.yield() goes on in
  let runningPriority = 1;

  function pumpTasks() {
    taskPump = false;

    for (let i = 0; i < 3; i++) {
      const q = continuations[i].length
        ? continuations[i]
        : taskQueues[i].length ? taskQueues[i] : null;
      if (!q) continue;

      runningPriority = i;
      q.shift().run();
      // an async task goes on after an await in its promise jobs
      lh.microtaskCheckpoint();
      runningPriority = 1;
      break;
    }

    if (taskQueues.some(q => q.length) || continuations.some(q => q.length)) schedulePump();
  }

  function schedulePump() {
    if (!taskPump) {
      taskPump = true;
      lh.setTaskOnce(pumpTasks, 0);
    }
  }

  const priorityOf = (signal, p) => (p !== undefined
    ? p
    : signal && signal instanceof TaskSignal ? signal.priority : 'user-visible');

  class Scheduler {
    constructor(t) {
      if (t !== token) throw illegal('Scheduler');
    }

    postTask(callback, options) {
      if (typeof callback !== 'function') {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'postTask' on 'Scheduler': ",
          "parameter 1 is not of type 'SchedulerPostTaskCallback'."
        ));
      }

      const o = options || {};
      const signal = o.signal;
      const fixed = o.priority !== undefined ? String(o.priority) : undefined;
      if (fixed !== undefined && !priorities.includes(fixed)) {
        return Promise.reject(new TypeError(
          `Failed to execute 'postTask' on 'Scheduler': The provided value '${fixed}' is not a valid enum value of type TaskPriority.`
        ));
      }
      if (signal && signal.aborted) return Promise.reject(signal.reason);

      const d = deferred();
      let queued = null;
      let timer = 0;
      let onAbort = null;
      let onPriority = null;

      // a long-lived signal must not keep the listeners of tasks that already ran
      const detach = () => {
        if (onAbort) lh.unlisten(signal, 'abort', onAbort);
        if (onPriority) lh.unlisten(signal, 'prioritychange', onPriority);
      };

      const task = {
        run() {
          detach();
          if (signal && signal.aborted) return;

          try {
            d.resolve(callback());
          } catch (e) {
            d.reject(e);
          }
        }
      };

      const enqueue = () => {
        queued = taskQueues[priorities.indexOf(priorityOf(signal, fixed))];
        queued.push(task);
        schedulePump();
      };

      if (signal) {
        onAbort = () => {
          detach();
          if (timer) lh.clearTimer(timer);

          if (queued) {
            const i = queued.indexOf(task);
            if (i >= 0) queued.splice(i, 1);
          }

          d.reject(signal.reason);
        };

        lh.listen(signal, 'abort', onAbort, { once: true });

        if (signal instanceof TaskSignal && fixed === undefined) {
          onPriority = () => {
            if (queued) {
              const i = queued.indexOf(task);
              if (i >= 0) {
                queued.splice(i, 1);
                enqueue();
              }
            }
          };

          lh.listen(signal, 'prioritychange', onPriority);
        }
      }

      const delay = Math.max(0, +o.delay || 0);
      if (delay > 0) {
        timer = lh.setTaskOnce(() => {
          timer = 0;
          enqueue();
        }, delay);
      } else enqueue();

      return d.promise;
    }

    yield() {
      const d = deferred();
      continuations[runningPriority].push({
        run() {
          d.resolve();
        }
      });
      schedulePump();
      return d.promise;
    }
  }

  expose('Scheduler', Scheduler);
  expose('TaskController', TaskController);
  expose('TaskSignal', TaskSignal);
  expose('TaskPriorityChangeEvent', TaskPriorityChangeEvent);
  defProp(global, 'scheduler', { value: new Scheduler(token), writable: true, configurable: true, enumerable: true });

  const navigator = global.navigator;
  const navProto = navigator && Object.getPrototypeOf(navigator) !== Object.prototype ? Object.getPrototypeOf(navigator) : navigator;

  const navGetter = (name, get) => {
    if (navigator) defProp(navProto, name, { configurable: true, enumerable: true, get });
  };

  const rtcTypes = /^(video\/(vp8|vp9|h264|av1)|audio\/(opus|g722|pcmu|pcma|telephone-event))\s*(;|$)/i;

  class MediaCapabilities {
    constructor(t) {
      if (t !== token) throw illegal('MediaCapabilities');
    }

    decodingInfo(config) {
      const fail = m => Promise.reject(lh.bindingError(TypeError, "Failed to execute 'decodingInfo' on 'MediaCapabilities': ", "" + m));
      if (!config || typeof config !== 'object') return fail("parameter 1 is not of type 'MediaDecodingConfiguration'.");

      const type = config.type === undefined ? undefined : String(config.type);
      if (!['file', 'media-source', 'webrtc'].includes(type)) {
        return fail(type === undefined
          ? "Failed to read the 'type' property from 'MediaDecodingConfiguration': Required member is undefined."
          : `The provided value '${type}' is not a valid enum value of type MediaDecodingType.`);
      }

      return checkMedia(config, type, fail);
    }

    encodingInfo(config) {
      const fail = m => Promise.reject(lh.bindingError(TypeError, "Failed to execute 'encodingInfo' on 'MediaCapabilities': ", "" + m));
      if (!config || typeof config !== 'object') return fail("parameter 1 is not of type 'MediaEncodingConfiguration'.");

      const type = config.type === undefined ? undefined : String(config.type);
      if (type !== 'webrtc') {
        return fail(type === undefined
          ? "Failed to read the 'type' property from 'MediaEncodingConfiguration': Required member is undefined."
          : `The provided value '${type}' is not a valid enum value of type MediaEncodingType.`);
      }

      return checkMedia(config, type, fail).then(({ supported, smooth }) => ({ supported, smooth, powerEfficient: false }));
    }
  }

  function checkMedia(config, type, fail) {
    const v = config.video;
    const a = config.audio;
    if (!v && !a) return fail('The configuration dictionary has neither |video| nor |audio| specified and needs at least one of them.');

    if (v) {
      for (const k of ['contentType', 'width', 'height', 'bitrate', 'framerate']) {
        if (v[k] === undefined) {
          return fail(
            `Failed to read the 'video' property from 'MediaConfiguration': Failed to read the '${k}' property from 'VideoConfiguration': Required member is undefined.`
          );
        }
      }
    }

    if (a && a.contentType === undefined) {
      return fail(
        "Failed to read the 'audio' property from 'MediaConfiguration': Failed to read the 'contentType' property from 'AudioConfiguration': Required member is undefined."
      );
    }

    const can = c => (type === 'webrtc'
      ? !!global.RTCPeerConnection && rtcTypes.test(String(c.contentType).trim())
      : !!lh.mediaCanPlay(String(c.contentType), type === 'media-source'));
    const supported = (!v || can(v)) && (!a || can(a));
    const hw = !v || /avc1|avc3|hev1|hvc1|vp09|vp9|av01|mp4v/i.test(String(v.contentType));

    return Promise.resolve({ powerEfficient: supported && hw, smooth: supported, supported, keySystemAccess: null });
  }

  class UserActivation {
    constructor(t) {
      if (t !== token) throw illegal('UserActivation');
    }

    get isActive() { return !!(lh.userActivation && lh.userActivation()); }
    get hasBeenActive() { return !!(lh.stickyActivation && lh.stickyActivation()); }
  }

  class Scheduling {
    constructor(t) {
      if (t !== token) throw illegal('Scheduling');
    }

    // input events are delivered between page tasks, so none is ever pending inside one
    isInputPending() {
      return false;
    }
  }

  class KeyboardLayoutMap {
    constructor(t, entries) {
      if (t !== token) throw illegal('KeyboardLayoutMap');
      this[token] = new Map(entries);
    }

    get size() { return this[token].size; }

    get(k) {
      return this[token].get(String(k));
    }

    has(k) {
      return this[token].has(String(k));
    }

    forEach(cb, thisArg) {
      for (const [k, v] of this[token])
        cb.call(thisArg, v, k, this);
    }

    entries() {
      return this[token].entries();
    }

    keys() {
      return this[token].keys();
    }

    values() {
      return this[token].values();
    }

    [Symbol.iterator]() {
      return this[token].entries();
    }
  }

  const kbPending = lh.privateSymbol('kbPending');

  class Keyboard {
    constructor(t) {
      if (t !== token) throw illegal('Keyboard');
    }

    getLayoutMap() {
      if (hasDocument && lh.isFrame() && !lh.frameParent()) {
        return Promise.reject(new DOMException(
          "Failed to execute 'getLayoutMap' on 'Keyboard': getLayoutMap() must be called from a top-level browsing context or allowed by the permission policy.",
          'SecurityError'
        ));
      }

      // the browser answers over IPC, the next task; a call while one is pending gets that promise (Chrome's)
      if (this[kbPending]) return this[kbPending];

      let done;
      const p = new Promise((r) => {
        done = r;
      });
      this[kbPending] = p;

      lh.setTaskOnce(() => {
        this[kbPending] = null;
        done(new KeyboardLayoutMap(token, lh.keyboardLayout()));
      }, 0);

      return p;
    }

    lock() {
      return Promise.reject(new DOMException(
        "Failed to execute 'lock' on 'Keyboard': The keyboard lock is not supported by this browser.",
        'NotSupportedError'
      ));
    }

    unlock() { }
  }

  class Credential {
    constructor() {
      throw illegal('Credential');
    }

    get id() { return this[token] ? this[token].id : ''; }
    get type() { return this[token] ? this[token].type : ''; }

    static isConditionalMediationAvailable() {
      return Promise.resolve(false);
    }
  }

  // a credential made by another file (22-webauthn.js: PublicKeyCredential) gets its id and type here
  lh.credentialInit = (o, id, type) => {
    o[token] = { id, type };
  };

  // navigator.bluetooth, as Chrome's on Windows: whether a radio is there; requestDevice ends as a chooser the user closed
  // (no device access). Sites read it (Google's sign-in sends getAvailability() with the identifier: 0 = no API)
  const bluetoothBrand = lh.realmBrand('Bluetooth');

  class Bluetooth extends global.EventTarget {
    constructor(t) {
      if (t !== token) throw illegal('Bluetooth');
      super();
      bluetoothBrand.mark(this);
    }

    // the radio's state comes from the browser process: ~220 ms for Chrome's first ask, a few tasks once it knows
    getAvailability() {
      const gone = bluetoothBrand.of(this);
      if (!gone) {
        return Promise.reject(lh.bindingError(TypeError, "Failed to execute 'getAvailability' on 'Bluetooth': ", 'Illegal invocation'));
      }
      if (gone()) return Promise.reject(new TypeError("Failed to execute 'getAvailability' on 'Bluetooth': Document not active"));

      const on = !!lh.bluetoothAvailable();
      return new Promise((resolve) => lh.setTaskOnce(() => resolve(on), 0.1 + lh.random() * 0.3));
    }

    requestDevice(options) {
      const ua = global.navigator.userActivation;
      if (ua && !ua.isActive) {
        return Promise.reject(new DOMException(
          "Failed to execute 'requestDevice' on 'Bluetooth': Must be handling a user gesture to show a permission request.",
          'SecurityError'
        ));
      }

      return Promise.reject(new DOMException("User cancelled the requestDevice() chooser.", 'NotFoundError'));
    }
  }

  if (!global.__yhWorker && global.Navigator) {
    let bluetooth = null;
    Object.defineProperty(global.Navigator.prototype, 'bluetooth', {
      get: Object.getOwnPropertyDescriptor({
        get bluetooth() {
          return bluetooth || (bluetooth = new Bluetooth(token));
        }
      }, 'bluetooth').get,
      enumerable: true,
      configurable: true
    });

    global.Bluetooth = Bluetooth;
  }

  // the window's own buttons over the page (engine::titlebar_area_event); in a browser tab there are none
  let titlebarArea = null;

  class WindowControlsOverlay extends global.EventTarget {
    constructor(t) {
      if (t !== token) throw illegal('WindowControlsOverlay');
      super();
    }

    get visible() { return titlebarArea !== null; }

    getTitlebarAreaRect() {
      return new DOMRect(...(titlebarArea || []));
    }
  }

  class WindowControlsOverlayGeometryChangeEvent extends global.Event {
    constructor(type, init) {
      const name = 'WindowControlsOverlayGeometryChangeEvent';
      if (arguments.length < 2) throw argsError('construct', name, 2, arguments.length);

      init = lh.evDict(init, new.target);
      if (!init || !(init.titlebarAreaRect instanceof DOMRect)) {
        throw lh.bindingError(
          TypeError,
          `Failed to construct '${name}': `,
          `Failed to read the 'titlebarAreaRect' property from '${name}Init': Required member is undefined.`
        );
      }

      super(type, init);
      this[token] = { rect: init.titlebarAreaRect, visible: !!init.visible };
    }

    get titlebarAreaRect() { return this[token].rect; }
    get visible() { return this[token].visible; }
  }

  class CredentialsContainer {
    constructor(t) {
      if (t !== token) throw illegal('CredentialsContainer');
    }

    get(options) {
      const o = options || {};

      // passkeys and security keys: 22-webauthn.js converts and checks the options as Chrome does
      if (typeof o === 'object' && o.publicKey !== undefined && lh.webauthnGet) return lh.webauthnGet(options);

      if (o.signal && o.signal.aborted) return Promise.reject(o.signal.reason);
      if (o.publicKey || o.identity || o.otp || o.digital) {
        return Promise.reject(new DOMException('The requested credential type is not supported by this browser.', 'NotSupportedError'));
      }
      if (o.password || o.federated) return Promise.resolve(null);
      return Promise.reject(new DOMException('No credential type was specified in the request.', 'NotSupportedError'));
    }

    create(options) {
      const o = options || {};
      if (typeof o === 'object' && o.publicKey !== undefined && lh.webauthnCreate) return lh.webauthnCreate(options);
      if (o.signal && o.signal.aborted) return Promise.reject(o.signal.reason);

      return Promise.reject(new DOMException(
        o.password || o.federated || o.identity
          ? 'The requested credential type is not supported by this browser.'
          : "Only exactly one of 'password', 'federated', and 'publicKey' credential types are currently supported.",
        'NotSupportedError'
      ));
    }

    store(credential) {
      if (arguments.length < 1) return Promise.reject(argsError('execute', 'CredentialsContainer', 1, 0));
      if (!(credential instanceof Credential)) {
        return Promise.reject(lh.bindingError(
          TypeError,
          "Failed to execute 'store' on 'CredentialsContainer': ",
          "parameter 1 is not of type 'Credential'."
        ));
      }

      return Promise.resolve();
    }

    preventSilentAccess() {
      return Promise.resolve();
    }
  }

  expose('MediaCapabilities', MediaCapabilities);
  expose('Credential', Credential);
  expose('CredentialsContainer', CredentialsContainer);

  if (navigator) {
    const mediaCapabilities = new MediaCapabilities(token);
    const scheduling = new Scheduling(token);

    navGetter('mediaCapabilities', () => mediaCapabilities);
    navGetter('scheduling', () => scheduling);
    expose('Scheduling', Scheduling);
  }

  if (hasDocument && navigator) {
    const userActivation = new UserActivation(token);
    const keyboard = new Keyboard(token);
    const credentials = new CredentialsContainer(token);
    const controlsOverlay = new WindowControlsOverlay(token);

    navGetter('userActivation', () => userActivation);
    navGetter('keyboard', () => keyboard);
    navGetter('credentials', () => credentials);
    navGetter('windowControlsOverlay', () => controlsOverlay);

    handlers(WindowControlsOverlay.prototype, ['geometrychange']);
    expose('WindowControlsOverlay', WindowControlsOverlay);
    expose('WindowControlsOverlayGeometryChangeEvent', WindowControlsOverlayGeometryChangeEvent);

    lh.titlebarArea = (visible, x, y, width, height, initial) => {
      titlebarArea = visible ? [x, y, width, height] : null;
      if (initial) return;

      fire(controlsOverlay, new WindowControlsOverlayGeometryChangeEvent('geometrychange', {
        titlebarAreaRect: controlsOverlay.getTitlebarAreaRect(),
        visible,
      }));
    };

    expose('UserActivation', UserActivation);
    expose('Keyboard', Keyboard);
    expose('KeyboardLayoutMap', KeyboardLayoutMap);

    // matches Chrome: a controller shows only after a button press, against fingerprinting
    const XB = [
      0x1000, 0x2000, 0x4000, 0x8000, 0x0100, 0x0200, -1, -2, 0x0020, 0x0010, 0x0040, 0x0080, 0x0001, 0x0002, 0x0004, 0x0008,
      0x0400
    ];
    const pads = [null, null, null, null];
    const seen = [false, false, false, false];

    class GamepadButton {
      constructor(t, pressed, touched, value) {
        if (t !== token) throw illegal('GamepadButton');
        this[token] = [pressed, touched, value];
      }

      get pressed() { return this[token][0]; }
      get touched() { return this[token][1]; }
      get value() { return this[token][2]; }
    }

    class GamepadHapticActuator {
      constructor(t, slot) {
        if (t !== token) throw illegal('GamepadHapticActuator');
        this[token] = { slot, timer: 0, done: null };
      }

      get effects() { return ['dual-rumble']; }
      get type() { return 'dual-rumble'; }

      playEffect(type, params) {
        const s = this[token];
        if (String(type) !== 'dual-rumble') {
          return Promise.reject(new TypeError(
            `Failed to execute 'playEffect' on 'GamepadHapticActuator': The provided value '${type}' is not a valid enum value of type GamepadHapticEffectType.`
          ));
        }

        const p = params || {};
        const duration = Math.min(5000, Math.max(0, +p.duration || 0));
        const delay = Math.max(0, +p.startDelay || 0);
        const strong = Math.min(1, Math.max(0, +p.strongMagnitude || 0));
        const weak = Math.min(1, Math.max(0, +p.weakMagnitude || 0));

        if (s.done) {
          lh.clearTimer(s.timer);
          lh.gamepadRumble(s.slot, 0, 0);
          s.done('preempted');
        }

        return new Promise(resolve => {
          s.done = r => {
            s.done = null;
            resolve(r);
          };

          s.timer = lh.setTaskOnce(() => {
            lh.gamepadRumble(s.slot, strong, weak);
            s.timer = lh.setTaskOnce(() => {
              lh.gamepadRumble(s.slot, 0, 0);
              if (s.done) s.done('complete');
            }, duration);
          }, delay);
        });
      }

      reset() {
        const s = this[token];
        lh.clearTimer(s.timer);
        lh.gamepadRumble(s.slot, 0, 0);
        if (s.done) s.done('preempted');
        return Promise.resolve('complete');
      }
    }

    class Gamepad {
      constructor(t, slot) {
        if (t !== token) throw illegal('Gamepad');
        this[token] = {
          slot,
          connected: true,
          timestamp: 0,
          axes: Object.freeze([0, 0, 0, 0]),
          buttons: Object.freeze([]),
          packet: -1,
          actuator: new GamepadHapticActuator(token, slot)
        };
      }

      get id() { return 'Xbox 360 Controller (XInput STANDARD GAMEPAD)'; }
      get index() { return this[token].slot; }
      get connected() { return this[token].connected; }
      get timestamp() { return this[token].timestamp; }
      get mapping() { return 'standard'; }
      get axes() { return this[token].axes; }
      get buttons() { return this[token].buttons; }
      get vibrationActuator() { return this[token].actuator; }
    }

    class GamepadEvent extends global.Event {
      constructor(type, init) {
        if (arguments.length < 1) throw argsError('construct', 'GamepadEvent', 1, 0);
        super(type, init = lh.evDict(init, new.target));
        this[token] = init && init.gamepad !== undefined ? init.gamepad : null;
      }

      get gamepad() { return this[token]; }
    }

    const axis = v => Math.max(-1, Math.min(1, (v + 32768) / 32767.5 - 1));

    function pollPads() {
      const now = lh.gamepads();
      const events = [];
      for (let i = 0; i < 4; i++) {
        const st = now[i];
        if (!st) {
          if (pads[i]) {
            pads[i][token].connected = false;
            events.push(['gamepaddisconnected', pads[i]]);
            pads[i] = null;
          }

          seen[i] = false;
          continue;
        }

        if (!seen[i] && (st[1] & 0xF7FF || st[2] > 30 || st[3] > 30)) seen[i] = true;
        if (!seen[i]) continue;

        if (!pads[i]) {
          pads[i] = new Gamepad(token, i);
          events.push(['gamepadconnected', pads[i]]);
        }

        const g = pads[i][token];
        if (g.packet !== st[0]) {
          g.packet = st[0];
          g.timestamp = global.performance.now();
          g.axes = Object.freeze([axis(st[4]), -axis(st[5]), axis(st[6]), -axis(st[7])]);
          lh.ro(g, 'buttons').buttons = Object.freeze(XB.map(bit => {
            if (bit < 0) {
              const v = (bit === -1 ? st[2] : st[3]) / 255;
              return new GamepadButton(token, v * 255 > 30, v > 0, v);
            }

            const on = !!(st[1] & bit);
            return new GamepadButton(token, on, on, on ? 1 : 0);
          }));
        }
      }

      for (const [type, pad] of events)
        fire(global, new GamepadEvent(type, { gamepad: pad }));
    }

    navProto.getGamepads = function getGamepads() {
      pollPads();
      return [pads[0], pads[1], pads[2], pads[3]];
    };

    let padTimer = 0;
    const padListened = () => ['gamepadconnected', 'gamepaddisconnected']
      .some(t => lh.hasListeners(global, t) || typeof global['on' + t] === 'function');

    const padTick = () => {
      padTimer = 0;
      if (!padListened()) return;

      pollPads();
      padTimer = lh.setTaskOnce(padTick, 100);
    };

    const padWatch = () => {
      if (!padTimer) padTimer = lh.setTaskOnce(padTick, 0);
    };

    const addListener = global.EventTarget.prototype.addEventListener;
    const padApply = Reflect.apply;

    global.EventTarget.prototype.addEventListener = function addEventListener(type, listener, options) {
      const r = padApply(addListener, this, [type, listener, options]);
      if ((this === global || this === undefined || this === null) && (type === 'gamepadconnected' || type === 'gamepaddisconnected')) {
        padWatch();
      }

      return r;
    };

    for (const t of ['gamepadconnected', 'gamepaddisconnected']) {
      let h = null;
      defProp(global, 'on' + t, {
        configurable: true,
        enumerable: true,
        get: () => h,
        set(v) {
          h = typeof v === 'function' ? v : null;
          lh.handlerSlot(global, t, h !== null);
          if (h) padWatch();
        }
      });
    }

    expose('Gamepad', Gamepad);
    expose('GamepadButton', GamepadButton);
    expose('GamepadEvent', GamepadEvent);
    expose('GamepadHapticActuator', GamepadHapticActuator);
  }
})(globalThis);
