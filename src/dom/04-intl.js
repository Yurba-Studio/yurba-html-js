// Formatting uses Windows' icu.dll when present, else a JS fallback that covers mostly en-US.
(function (global) {
  'use strict';
  const lh = global.__yh;

  // icu_values in js_codes.h
  lh.ICU_VALUES = { calendars: 0, collations: 1, hourCycle: 2, numbering: 3, zones: 4, currencies: 5 };

  const NBSP = ' ';
  const NNBSP = ' ';

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  let defaultLocale = 'en-US';

  function localeOf(locales) {
    let l = Array.isArray(locales) ? locales[0] : locales;
    if (l && typeof l === 'object' && typeof l.baseName === 'string') l = String(l);
    return typeof l === 'string' && l !== '' ? l : defaultLocale;
  }

  function langOf(locale) {
    return locale.split(/[-_]/)[0].toLowerCase();
  }

  function entryOf(table, locale) {
    return table[locale] || table[langOf(locale)] || table.en;
  }

  // lazy: the first lh.timeZone() call is slow
  let zoneRead = null;

  const systemZoneName = () => {
    if (zoneRead === null) zoneRead = (lh && lh.timeZone && lh.timeZone()) || '';
    return zoneRead;
  };

  const readSystem = () => {
    const first = (String((lh && lh.acceptLanguage && lh.acceptLanguage()) || 'en-US').split(',')[0].split(';')[0].trim()) || 'en-US';

    // Chrome's default is its UI locale: the language alone (uk-UA -> uk), with a region only where Chrome has
    // separate UIs (en-GB, pt-BR, zh-TW)
    defaultLocale = /^(en|pt|zh)-/i.test(first) ? first : first.split('-')[0];

    zoneRead = null;
  };

  if (lh && lh.docInit) lh.docInit(readSystem);
  else readSystem();

  function localZoneName() {
    const systemZone = systemZoneName();
    if (systemZone) return systemZone;

    const off = -new Date().getTimezoneOffset();
    return off === 0 ? 'UTC' : 'Etc/GMT' + (off > 0 ? '-' : '+') + Math.abs(off / 60);
  }

  function gmtLabel(off) {
    if (off === 0) return 'UTC';

    const m = Math.abs(off) % 60;
    return 'GMT' + (off > 0 ? '+' : '-') + Math.floor(Math.abs(off) / 60) + (m ? ':' + (m < 10 ? '0' : '') + m : '');
  }

  // [group separator, decimal separator, min digits in the leftmost group, Indian grouping (3, then 2s)]
  const numberSymbols = {
    en: [',', '.', 1, false], 'en-IN': [',', '.', 1, true], hi: [',', '.', 1, true],
    ja: [',', '.', 1, false], zh: [',', '.', 1, false], ko: [',', '.', 1, false], th: [',', '.', 1, false], he: [',', '.', 1, false],
    ru: [NBSP, ',', 1, false], uk: [NBSP, ',', 1, false], bg: [NBSP, ',', 1, false], cs: [NBSP, ',', 1, false], sk: [NBSP, ',', 1, false],
    sv: [NBSP, ',', 1, false], fi: [NBSP, ',', 1, false], nb: [NBSP, ',', 1, false], no: [NBSP, ',', 1, false], hu: [NBSP, ',', 1, false],
    lt: [NBSP, ',', 1, false], lv: [NBSP, ',', 1, false], et: [NBSP, ',', 1, false], pl: [NBSP, ',', 2, false], 'pt-PT': [NBSP, ',', 2, false],
    fr: [NNBSP, ',', 1, false], 'de-CH': ['’', '.', 1, false], 'de-AT': [NBSP, ',', 1, false],
    de: ['.', ',', 1, false], es: ['.', ',', 2, false], it: ['.', ',', 2, false], nl: ['.', ',', 1, false], pt: ['.', ',', 1, false],
    tr: ['.', ',', 1, false], da: ['.', ',', 1, false], id: ['.', ',', 1, false], el: ['.', ',', 1, false], ro: ['.', ',', 2, false],
  };

  const currencySymbols = {
    USD: '$', EUR: '€', GBP: '£', JPY: '¥', INR: '₹', CNY: 'CN¥', KRW: '₩', CAD: 'CA$', AUD: 'A$',
    BRL: 'R$', MXN: 'MX$', NZD: 'NZ$', HKD: 'HK$', TWD: 'NT$', ILS: '₪', VND: '₫', PHP: '₱',
  };

  const currencyOverrides = {
    'en-GB': { USD: 'US$', JPY: 'JP¥' }, 'de-CH': { EUR: 'EUR' }, ru: { RUB: '₽' }, ja: { JPY: '￥' }, zh: { CNY: '¥' },
    fr: { USD: '$US', JPY: 'JPY' }, es: { USD: 'US$', JPY: 'JPY' }, it: { USD: 'USD', JPY: 'JPY' }, pl: { USD: 'USD', JPY: 'JPY' },
    sv: { USD: 'US$', JPY: 'JPY' }, pt: { USD: 'US$', JPY: 'JP¥' }, nl: { USD: 'US$', JPY: 'JPY' },
  };

  const spacedPrefix = new Set(['pt', 'nl', 'de-CH']);
  const typographicMinus = new Set(['sv', 'fi', 'nb', 'no']);
  const accountingParens = new Set(['en', 'fr', 'ja', 'pl', 'zh', 'ko', 'hi']);
  const zeroDigitCurrencies = new Set([
    'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'
  ]);
  const threeDigitCurrencies = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);
  const percentSpaced = new Set(['ru', 'uk', 'bg', 'cs', 'sk', 'sv', 'fi', 'nb', 'no', 'hu', 'lt', 'lv', 'et', 'de', 'es', 'da', 'fr']);
  const currencySuffixed = new Set([
    'ru', 'uk', 'bg', 'cs', 'sk', 'sv', 'fi', 'nb', 'no', 'hu', 'lt', 'lv', 'et', 'fr', 'de', 'es', 'it', 'da', 'pl', 'ro', 'el'
  ]);

  const compactUnits = [[3, 'K', ' thousand'], [6, 'M', ' million'], [9, 'B', ' billion'], [12, 'T', ' trillion']];

  function currencyDigits(code) {
    return zeroDigitCurrencies.has(code) ? 0
      : threeDigitCurrencies.has(code) ? 3
      : 2;
  }

  function currencySymbolOf(code, locale) {
    const o = currencyOverrides[locale] || currencyOverrides[langOf(locale)] || {};
    if (o[code] !== undefined) return o[code];

    return currencySymbols[code] !== undefined ? currencySymbols[code] : code;
  }

  // numbers are rounded from their shortest decimal representation
  function normalizeZeros(s) {
    return s.replace(/^0+(?=\d)/, '');
  }

  function moveDecimal(plain, k) {
    const dot = plain.indexOf('.');
    const digits = dot < 0 ? plain : plain.slice(0, dot) + plain.slice(dot + 1);
    const point = (dot < 0 ? plain.length : dot) + k;

    if (point <= 0) return '0.' + '0'.repeat(-point) + digits;
    if (point >= digits.length) return normalizeZeros(digits + '0'.repeat(point - digits.length));
    return normalizeZeros(digits.slice(0, point)) + '.' + digits.slice(point);
  }

  function plainDecimal(x) {
    const s = String(x);
    const e = s.indexOf('e');
    return e < 0 ? s : moveDecimal(s.slice(0, e), +s.slice(e + 1));
  }

  function increment(digits) {
    const a = digits.split('');
    let i = a.length - 1;

    while (i >= 0 && a[i] === '9')
      a[i--] = '0';

    if (i < 0) return '1' + a.join('');

    a[i] = String.fromCharCode(a[i].charCodeAt(0) + 1);
    return a.join('');
  }

  // half away from zero
  function roundPlain(plain, maxFrac) {
    const dot = plain.indexOf('.');
    const ip = dot < 0 ? plain : plain.slice(0, dot);
    const fp = dot < 0 ? '' : plain.slice(dot + 1);

    if (fp.length <= maxFrac) return plain;

    let kept = ip + fp.slice(0, maxFrac);
    if (fp.charCodeAt(maxFrac) >= 0x35) kept = increment(kept);

    const cut = kept.length - maxFrac;
    const int = normalizeZeros(kept.slice(0, cut));
    return maxFrac === 0 ? int : int + '.' + kept.slice(cut);
  }

  function roundSignificant(plain, maxSD) {
    const dot = plain.indexOf('.');
    const ip = normalizeZeros(dot < 0 ? plain : plain.slice(0, dot));

    if (ip !== '0') {
      const k = maxSD - ip.length;
      return k >= 0 ? roundPlain(plain, k) : moveDecimal(roundPlain(moveDecimal(plain, k), 0), -k);
    }

    const zeros = /^0*/.exec(dot < 0 ? '' : plain.slice(dot + 1))[0].length;
    return roundPlain(plain, zeros + maxSD);
  }

  function trimFraction(plain, minFrac) {
    const dot = plain.indexOf('.');
    const ip = dot < 0 ? plain : plain.slice(0, dot);
    let fp = dot < 0 ? '' : plain.slice(dot + 1);

    while (fp.length > minFrac && fp.endsWith('0'))
      fp = fp.slice(0, -1);
    while (fp.length < minFrac)
      fp += '0';

    return fp === '' ? ip : ip + '.' + fp;
  }

  // a lone zero counts as one significant digit
  function padSignificant(plain, minSD) {
    const dot = plain.indexOf('.');
    const digits = (dot < 0 ? plain : plain.slice(0, dot) + plain.slice(dot + 1)).replace(/^0+/, '');
    const count = /[1-9]/.test(plain) ? digits.length : 1;
    if (count >= minSD) return plain;

    const zeros = '0'.repeat(minSD - count);
    return dot < 0 ? plain + '.' + zeros : plain + zeros;
  }

  function integerDigitsOf(plain) {
    const dot = plain.indexOf('.');
    return normalizeZeros(dot < 0 ? plain : plain.slice(0, dot)).length;
  }

  function roundCompact(plain) {
    return integerDigitsOf(plain) === 1 ? roundSignificant(plain, 2) : roundPlain(plain, 0);
  }

  function groupInteger(ip, sym) {
    const g = sym[0];
    const minGroup = sym[2];
    const indian = sym[3];

    if (ip.length < 3 + minGroup) return ip;

    if (indian) return ip.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, g) + g + ip.slice(-3);
    return ip.replace(/\B(?=(\d{3})+(?!\d))/g, g);
  }

  function formatDigits(plain, locale, o, style) {
    const sym = entryOf(numberSymbols, locale);
    let r;
    let suffix = '';

    if (o.notation === 'compact') {
      let idx = -1;
      const ipLen = integerDigitsOf(plain);

      for (let i = 0; i < compactUnits.length; i++)
        if (ipLen > compactUnits[i][0]) idx = i;

      r = roundCompact(idx < 0 ? plain : moveDecimal(plain, -compactUnits[idx][0]));

      if (integerDigitsOf(r) > 3 && idx < compactUnits.length - 1) {   // 999.6K is 1M
        idx++;
        r = roundCompact(moveDecimal(plain, -compactUnits[idx][0]));
      }

      if (idx >= 0) {
        suffix = o.compactDisplay === 'long' ? compactUnits[idx][2]
          : locale === 'en-GB' ? ['k', 'm', 'bn', 'tn'][idx]
          : compactUnits[idx][1];
      }

      r = trimFraction(r, 0);
    } else if (o.maximumSignificantDigits !== undefined || o.minimumSignificantDigits !== undefined) {
      const maxSD = o.maximumSignificantDigits !== undefined ? o.maximumSignificantDigits : 21;
      const minSD = o.minimumSignificantDigits !== undefined ? o.minimumSignificantDigits : 1;

      r = padSignificant(trimFraction(roundSignificant(plain, maxSD), 0), minSD);
    } else {
      const cd = style === 'currency' ? currencyDigits(String(o.currency || 'USD').toUpperCase()) : 0;
      const defMin = style === 'currency' ? cd : 0;
      const defMax = style === 'currency' ? cd
        : style === 'percent' ? 0
        : 3;

      let mnfd = o.minimumFractionDigits;
      let mxfd = o.maximumFractionDigits;

      if (mnfd === undefined && mxfd === undefined) {
        mnfd = defMin;
        mxfd = defMax;
      } else if (mnfd === undefined) mnfd = Math.min(defMin, mxfd);
      else if (mxfd === undefined) mxfd = Math.max(defMax, mnfd);
      else if (mnfd > mxfd) throw new RangeError('maximumFractionDigits value is out of range.');

      r = trimFraction(roundPlain(plain, mxfd), mnfd);
    }

    const dot = r.indexOf('.');
    let ip = dot < 0 ? r : r.slice(0, dot);
    const fp = dot < 0 ? '' : r.slice(dot + 1);

    if (o.minimumIntegerDigits) ip = ip.padStart(o.minimumIntegerDigits, '0');
    if (o.useGrouping !== false) ip = groupInteger(ip, sym);

    return { num: ip + (fp ? sym[1] + fp : ''), suffix };
  }

  const shortUnitPlurals = { day: 'days', wk: 'wks', yr: 'yrs', mth: 'mths' };
  const unitNames = {
    meter: ['m', 'meter'], kilometer: ['km', 'kilometer'], centimeter: ['cm', 'centimeter'], millimeter: ['mm', 'millimeter'],
    mile: ['mi', 'mile'], foot: ['ft', 'foot'], inch: ['in', 'inch'], yard: ['yd', 'yard'],
    gram: ['g', 'gram'], kilogram: ['kg', 'kilogram'], pound: ['lb', 'pound'], ounce: ['oz', 'ounce'], stone: ['st', 'stone'],
    liter: ['L', 'liter'], milliliter: ['mL', 'milliliter'], gallon: ['gal', 'gallon'], 'fluid-ounce': ['fl oz', 'fluid ounce'],
    millisecond: ['ms', 'millisecond'], second: ['sec', 'second'], minute: ['min', 'minute'], hour: ['hr', 'hour'],
    day: ['day', 'day'], week: ['wk', 'week'], month: ['mth', 'month'], year: ['yr', 'year'],
    bit: ['bit', 'bit'], byte: ['byte', 'byte'], kilobit: ['kb', 'kilobit'], kilobyte: ['kB', 'kilobyte'], megabit: ['Mb', 'megabit'],
    megabyte: ['MB', 'megabyte'], gigabit: ['Gb', 'gigabit'], gigabyte: ['GB', 'gigabyte'], terabyte: ['TB', 'terabyte'], petabyte: ['PB', 'petabyte'],
    celsius: ['°C', 'degree Celsius'], fahrenheit: ['°F', 'degree Fahrenheit'], degree: ['deg', 'degree'], percent: ['%', 'percent'],
    'kilometer-per-hour': ['km/h', 'kilometer per hour'], 'mile-per-hour': ['mph', 'mile per hour'], 'meter-per-second': ['m/s', 'meter per second'],
  };
  const unitWithoutSpace = new Set(['%', '°C', '°F']);

  function formatNumber(x, locales, o) {
    o = o || {};

    const locale = localeOf(locales);
    const lang = langOf(locale);
    const style = o.style || 'decimal';

    const isBig = typeof x === 'bigint';
    const v = isBig ? 0 : Number(x);
    const neg = isBig ? x < BigInt(0) : v < 0 || Object.is(v, -0);

    let num;
    let suffix = '';

    if (!isBig && Number.isNaN(v)) num = 'NaN';
    else if (!isBig && !Number.isFinite(v)) num = '∞';
    else {
      let plain = isBig ? (neg ? -x : x).toString() : plainDecimal(Math.abs(v));

      if (style === 'percent') plain = moveDecimal(plain, 2);

      const f = formatDigits(plain, locale, o, style);
      num = f.num;
      suffix = f.suffix;
    }

    num += suffix;

    const finite = /\d/.test(num);
    const zero = finite && !/[1-9]/.test(num);

    let sign = '';
    switch (o.signDisplay || 'auto') {
      case 'auto':
        sign = neg ? '-' : '';
        break;
      case 'always':
        sign = neg ? '-' : '+';
        break;
      case 'exceptZero':
        sign = zero || (!isBig && Number.isNaN(v)) ? ''
          : neg ? '-'
          : '+';
        break;
      case 'negative':
        sign = neg && !zero ? '-' : '';
        break;
      default:
        sign = '';
    }

    if (style === 'percent') num += (percentSpaced.has(lang) ? (lang === 'fr' ? NNBSP : NBSP) : '') + '%';

    if (style === 'currency') {
      const code = String(o.currency || '').toUpperCase();

      if (code === '') throw new TypeError('Currency code is required with currency style.');

      const symbol = o.currencyDisplay === 'code' ? code : currencySymbolOf(code, locale);

      if (currencySuffixed.has(lang) && locale !== 'de-CH') num += NBSP + symbol;
      else num = symbol +
        ((/[A-Za-z]$/.test(symbol) || spacedPrefix.has(locale) || spacedPrefix.has(lang)) && /^\d/.test(num) ? NBSP : '') +
        num;

      if (o.currencySign === 'accounting' && sign === '-' && accountingParens.has(lang)) return '(' + num + ')';
    }

    if (style === 'unit') {
      const entry = unitNames[String(o.unit)] || [String(o.unit), String(o.unit)];
      const display = o.unitDisplay || 'short';
      const plural = num !== '1';

      let label;
      if (display === 'long') label = plural && entry[0] !== '%' ? entry[1].replace(/^(\S+)/, '$1s') : entry[1];
      else label = plural && shortUnitPlurals[entry[0]] ? shortUnitPlurals[entry[0]] : entry[0];

      num += (unitWithoutSpace.has(entry[0]) && display !== 'long' ? '' : ' ') + label;
    }

    return (typographicMinus.has(lang) ? sign.replace('-', '−') : sign) + num;
  }

  // [order of numeric fields (M, D, Y), separator, two-digit day and month by default]
  const numericDates = {
    en: ['MDY', '/', false], 'en-GB': ['DMY', '/', true], 'en-AU': ['DMY', '/', true], 'en-IN': ['DMY', '/', false], 'en-CA': ['YMD', '-', true],
    ru: ['DMY', '.', true], uk: ['DMY', '.', true], bg: ['DMY', '.', true], pl: ['DMY', '.', true], tr: ['DMY', '.', true],
    fr: ['DMY', '/', true], pt: ['DMY', '/', true], de: ['DMY', '.', false], es: ['DMY', '/', false], it: ['DMY', '/', false],
    nl: ['DMY', '-', false], da: ['DMY', '.', false], fi: ['DMY', '.', false], nb: ['DMY', '.', false], no: ['DMY', '.', false],
    sv: ['YMD', '-', true], ja: ['YMD', '/', false], zh: ['YMD', '/', false],
  };
  const spaceBetweenDateAndTime = new Set(['fr', 'pt', 'ja', 'zh', 'sv', 'tr']);

  function uses12HourClock(locale) {
    const lang = langOf(locale);
    return (lang === 'en' && locale !== 'en-GB' && locale !== 'en-IE') || lang === 'hi';
  }

  // ECMA-402 ToDateTimeOptions
  function resolveDateFields(options, required, defaults, locale) {
    const src = options || {};
    const o = Object.assign({}, src);

    const dateStyles = {
      full: { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' },
      long: { month: 'long', day: 'numeric', year: 'numeric' },
      medium: { month: 'short', day: 'numeric', year: 'numeric' },
      short: { month: 'numeric', day: 'numeric', year: '2-digit' },
    };

    const timeStyles = {
      full: { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'long' },
      long: { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' },
      medium: { hour: 'numeric', minute: '2-digit', second: '2-digit' },
      short: { hour: 'numeric', minute: '2-digit' },
    };

    let need = src.dateStyle === undefined && src.timeStyle === undefined;

    if (src.dateStyle !== undefined) Object.assign(o, dateStyles[src.dateStyle]);
    if (src.dateStyle === 'short' && locale === 'en-GB') o.year = 'numeric';
    if (src.timeStyle !== undefined) Object.assign(o, timeStyles[src.timeStyle]);

    if (required !== 'time' && (o.weekday || o.year || o.month || o.day)) need = false;
    if (required !== 'date' && (o.hour || o.minute || o.second)) need = false;

    if (need) {
      if (defaults === 'date' || defaults === 'all') {
        o.year = 'numeric';
        o.month = 'numeric';
        o.day = 'numeric';
      }

      if (defaults === 'time' || defaults === 'all') {
        o.hour = 'numeric';
        o.minute = '2-digit';
        o.second = '2-digit';
      }
    }

    return o;
  }

  function canonicalZone(zone) {
    if (zone === undefined) return undefined;

    const name = lh && lh.tzCanonical ? lh.tzCanonical(String(zone))
      : /^(utc|gmt|etc\/utc|etc\/gmt)$/i.test(String(zone)) ? 'UTC'
      : null;

    if (name === null) throw new RangeError('Invalid time zone specified: ' + zone);

    return name;
  }

  // in minutes east of UTC
  function zoneOffset(zone, ms) {
    return lh && lh.tzOffset ? lh.tzOffset(zone, ms) : 0;
  }

  function gmtLongLabel(off) {
    if (off === 0) return 'GMT';

    const a = Math.abs(off);
    const h = Math.floor(a / 60);
    const m = a % 60;

    return 'GMT' + (off > 0 ? '+' : '-') + (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function zoneLabel(style, zone, off, ms, locale) {
    if (style === 'shortOffset') return gmtLabel(off) === 'UTC' ? 'GMT' : gmtLabel(off);
    if (style === 'longOffset') return gmtLongLabel(off);
    if (zone === 'UTC') return style === 'long' || style === 'longGeneric' ? 'Coordinated Universal Time' : 'UTC';

    const long = style === 'long' || style === 'longGeneric';
    const name = zone && lh && lh.tzName ? lh.tzName(zone, ms, long, locale) : '';

    return name || gmtLabel(off);
  }

  function dateTimeParts(date, locales, options, required, defaults) {
    const d = date === undefined ? new Date() : new Date(date);
    if (Number.isNaN(d.getTime())) return null;

    const locale = localeOf(locales);
    const lang = langOf(locale);
    const o = resolveDateFields(options, required, defaults, locale);
    const zone = canonicalZone(o.timeZone);

    let p;
    let off;

    if (zone !== undefined) {
      off = zoneOffset(zone, d.getTime());
      const z = new Date(d.getTime() + off * 60000);
      p = {
        y: z.getUTCFullYear(),
        mo: z.getUTCMonth(),
        day: z.getUTCDate(),
        wd: z.getUTCDay(),
        h: z.getUTCHours(),
        mi: z.getUTCMinutes(),
        s: z.getUTCSeconds()
      };
    } else {
      off = -d.getTimezoneOffset();
      p = {
        y: d.getFullYear(),
        mo: d.getMonth(),
        day: d.getDate(),
        wd: d.getDay(),
        h: d.getHours(),
        mi: d.getMinutes(),
        s: d.getSeconds()
      };
    }

    const layout = entryOf(numericDates, locale);
    const pad2 = n => (n < 10 ? '0' : '') + n;
    const lit = value => ({ type: 'literal', value });

    let dateParts = [];

    const monthName = o.month === 'long' ? monthNames[p.mo]
      : o.month === 'short' ? monthNames[p.mo].slice(0, 3)
      : o.month === 'narrow' ? monthNames[p.mo][0]
      : '';

    if (monthName) {
      const dayStr = o.day ? (o.day === '2-digit' ? pad2(p.day) : String(p.day)) : '';
      const yearStr = o.year ? (o.year === '2-digit' ? pad2(p.y % 100) : String(p.y)) : '';
      const month = { type: 'month', value: monthName };
      const day = { type: 'day', value: dayStr };
      const year = { type: 'year', value: yearStr };

      if (lang === 'en' && layout[0] === 'DMY') {
        for (const part of [day, month, year]) {
          if (part.value) {
            if (dateParts.length) dateParts.push(lit(' '));
            dateParts.push(part);
          }
        }
      } else {
        dateParts.push(month);
        if (dayStr) {
          dateParts.push(lit(' '), day);
          if (yearStr) dateParts.push(lit(', '), year);
        } else if (yearStr) dateParts.push(lit(' '), year);
      }
    } else if (o.year || o.month || o.day) {
      const padNumeric = o.day === '2-digit' || o.month === '2-digit' || layout[2];
      const fields = {
        M: o.month ? { type: 'month', value: o.month === '2-digit' || padNumeric ? pad2(p.mo + 1) : String(p.mo + 1) } : null,
        D: o.day ? { type: 'day', value: o.day === '2-digit' || padNumeric ? pad2(p.day) : String(p.day) } : null,
        Y: o.year ? { type: 'year', value: o.year === '2-digit' ? pad2(p.y % 100) : String(p.y) } : null,
      };

      for (const c of layout[0].split('')) {
        if (!fields[c]) continue;
        if (dateParts.length) dateParts.push(lit(layout[1]));
        dateParts.push(fields[c]);
      }
    }

    if (o.weekday) {
      const wd = o.weekday === 'long' ? dayNames[p.wd]
        : o.weekday === 'short' ? dayNames[p.wd].slice(0, 3)
        : dayNames[p.wd][0];

      dateParts = dateParts.length ? [{ type: 'weekday', value: wd }, lit(', '), ...dateParts] : [{ type: 'weekday', value: wd }];
    }

    let timeParts = [];

    if (o.hour || o.minute || o.second) {
      const h12 = o.hour12 !== undefined ? !!o.hour12
        : o.hourCycle !== undefined ? (o.hourCycle === 'h12' || o.hourCycle === 'h11')
        : uses12HourClock(locale);

      let h = p.h;
      let ampm = '';

      if (h12) {
        ampm = h < 12 ? 'AM' : 'PM';
        h = h % 12 || 12;
      }

      const segs = [];

      if (o.hour) segs.push({ type: 'hour', value: o.hour === '2-digit' || !h12 ? pad2(h) : String(h) });
      if (o.minute) segs.push({ type: 'minute', value: o.hour || o.minute === '2-digit' ? pad2(p.mi) : String(p.mi) });
      if (o.second) segs.push({ type: 'second', value: pad2(p.s) });

      segs.forEach((s, i) => {
        if (i) timeParts.push(lit(':'));
        timeParts.push(s);
      });

      if (o.hour && h12) timeParts.push(lit(' '), { type: 'dayPeriod', value: ampm });
    }

    if (o.timeZoneName) {
      const name = {
        type: 'timeZoneName',
        value: zoneLabel(o.timeZoneName, zone !== undefined ? zone : systemZoneName(), off, d.getTime(), locale)
      };

      if (timeParts.length) timeParts.push(lit(' '), name);
      else if (dateParts.length) dateParts.push(lit(', '), name);
      else dateParts.push(name);
    }

    if (dateParts.length && timeParts.length) {
      const weekdayOnly = !!o.weekday && !o.month && !o.year && !o.day;
      const at = lang === 'en' && o.month === 'long';

      return [
        ...dateParts,
        lit(weekdayOnly ? ' '
          : at ? ' at '
          : spaceBetweenDateAndTime.has(lang) ? ' '
          : ', '),
        ...timeParts
      ];
    }

    return dateParts.length ? dateParts : timeParts;
  }

  function formatDateTime(date, locales, options, required, defaults) {
    const parts = dateTimeParts(date, locales, options, required, defaults);
    return parts === null ? 'Invalid Date' : parts.map(x => x.value).join('');
  }

  // approximates root collation: case and accents matter only after letters, lowercase first
  const punctuationOrder = ' _-,;:!?.\'"()[]{}@*/\\&#%`^+<=>|~$';

  function weightOf(ch) {
    if (/\s/.test(ch)) return 1000 + ch.charCodeAt(0);

    const cp = ch.codePointAt(0);
    if (/\p{L}/u.test(ch)) return 3000000 + cp;
    if (/\p{N}/u.test(ch)) return 2000000 + cp;

    const k = punctuationOrder.indexOf(ch);
    return k >= 0 ? 1100000 + k : 1500000 + cp;
  }

  function isDigit(c) {
    return c >= '0' && c <= '9';
  }

  function marksOf(s) {
    const out = [];

    for (const ch of s.normalize('NFD').toLowerCase()) {
      if (out.length === 0) out.push('');
      if (/[̀-ͯ]/.test(ch)) out[out.length - 1] += ch;
      else out.push('');
    }

    return out;
  }

  function casesOf(s) {
    return Array.from(s.normalize('NFD').replace(/[̀-ͯ]/g, ''), ch => (ch === ch.toLowerCase() ? 0 : 1));
  }

  function compareStrings(a, b, o) {
    o = o || {};

    const base = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const pa = base(a);
    const pb = base(b);

    let i = 0;
    let j = 0;

    while (i < pa.length && j < pb.length) {
      if (o.numeric && isDigit(pa[i]) && isDigit(pb[j])) {
        let ei = i;
        let ej = j;
        while (ei < pa.length && isDigit(pa[ei]))
          ei++;
        while (ej < pb.length && isDigit(pb[ej]))
          ej++;

        const na = pa.slice(i, ei).replace(/^0+(?=\d)/, '');
        const nb = pb.slice(j, ej).replace(/^0+(?=\d)/, '');

        if (na.length !== nb.length) return na.length < nb.length ? -1 : 1;
        if (na !== nb) return na < nb ? -1 : 1;

        i = ei;
        j = ej;
        continue;
      }

      const wa = weightOf(pa[i]);
      const wb = weightOf(pb[j]);
      if (wa !== wb) return wa < wb ? -1 : 1;

      i++;
      j++;
    }

    if (pa.length - i !== pb.length - j) return pa.length - i < pb.length - j ? -1 : 1;

    const sensitivity = o.sensitivity || 'variant';
    if (sensitivity === 'base') return 0;

    if (sensitivity !== 'case') {
      const ma = marksOf(a);
      const mb = marksOf(b);

      for (let k = 0; k < Math.min(ma.length, mb.length); k++)
        if (ma[k] !== mb[k]) return ma[k] < mb[k] ? -1 : 1;
    }

    if (sensitivity !== 'accent') {
      const ca = casesOf(a);
      const cb = casesOf(b);

      for (let k = 0; k < Math.min(ca.length, cb.length); k++) {
        if (ca[k] !== cb[k]) return (o.caseFirst === 'upper') === (ca[k] > cb[k]) ? -1 : 1;
      }
    }

    return 0;
  }

  let icuKnown;

  const hasIcu = () => {
    if (icuKnown === undefined) {
      try {
        icuKnown = !!(lh && lh.icuNumberFormatter && lh.icuSupported('en') === true);
      } catch (e) {
        icuKnown = false;
      }
    }

    return icuKnown;
  };

  const defProp = Object.defineProperty;
  const hidden = (obj, key, value) => defProp(obj, key, { value, writable: true, configurable: true });

  function coerceOptions(options, iface) {
    if (options === undefined) return Object.create(null);
    if (options === null) throw new TypeError((iface || 'Intl') + ' called on null or undefined');

    return Object(options);
  }

  function getOption(o, name, values, def, iface) {
    const v = o[name];
    if (v === undefined) return def;

    const s = String(v);
    if (values && !values.includes(s)) throw new RangeError(`Value ${s} out of range for ${iface} options property ${name}`);

    return s;
  }

  function getNumberOption(o, name, min, max, def) {
    return defaultNumber(o[name], min, max, def, name);
  }

  function defaultNumber(v, min, max, def, name) {
    if (v === undefined) return def;

    v = Number(v);
    if (Number.isNaN(v) || v < min || v > max) throw new RangeError(name + ' value is out of range.');

    return Math.floor(v);
  }

  const typeRe = /^[a-z0-9]{3,8}(-[a-z0-9]{3,8})*$/i;

  // simple form until lh.intlCanonical is set by a later file
  function canonicalLocales(locales) {
    if (lh && lh.intlCanonical) return lh.intlCanonical(locales);
    if (locales === undefined) return [];

    const list = typeof locales === 'string' || (locales && typeof locales === 'object' && typeof locales.baseName === 'string')
      ? [locales]
      : Array.from(locales);

    return list.map(l => String(l));
  }

  // "af,NA,ZA" is af, af-NA, af-ZA; "!ckb,IR" is ckb-IR only
  const chromeLocales =
    'af,NA,ZA;ak,GH;am,ET;ar,001,AE,BH,DJ,DZ,EG,ER,IL,IQ,JO,KM,KW,LB,LY,MA,MR,OM,PS,QA,SA,SD,SO,SS,SY,TD,TN,YE;' +
    'az,AZ,Cyrl,Cyrl-AZ;bg,BG;bn,BD,IN;bs,BA,Cyrl,Cyrl-BA;ca,AD,ES,FR,IT;!ckb,IR;cs,CZ;da,DK,GL;' +
    'de,AT,BE,CH,DE,IT,LI,LU;!ee,TG;el,CY,GR;' +
    'en,001,150,AE,AG,AI,AS,AT,AU,BB,BE,BI,BM,BS,BW,BZ,CA,CC,CH,CK,CM,CX,CY,DE,DK,DM,ER,FI,FJ,FK,FM,GB,GD,GG,GH,GI,GM,GU,GY,HK,ID,IE,IL,IM,IN,IO,JE,JM,KE,KI,KN,KY,LC,LR,LS,MG,MH,MO,MP,MS,MT,MU,MV,MW,MY,NA,NF,NG,NL,NR,NU,NZ,PG,PH,PK,PN,PR,PW,RW,SB,SC,SD,SE,SG,SH,SI,SL,SS,SX,SZ,TC,TK,TO,TT,TV,TZ,UG,UM,US,VC,VG,VI,VU,WS,ZA,ZM,ZW;' +
    'es,419,AR,BO,BR,BZ,CL,CO,CR,CU,DO,EC,ES,GQ,GT,HN,MX,NI,PA,PE,PH,PR,PY,SV,US,UY,VE;et,EE;fa,AF,IR;fi,FI;fil,PH;' +
    'fr,BE,BF,BI,BJ,BL,CA,CD,CF,CG,CH,CI,CM,DJ,DZ,FR,GA,GF,GN,GP,GQ,HT,KM,LU,MA,MC,MF,MG,ML,MQ,MR,MU,NC,NE,PF,PM,RE,RW,SC,SN,SY,TD,TG,TN,VU,WF,YT;' +
    'gu,IN;!ha,GH;he,IL;hi,IN,Latn,Latn-IN;hr,BA,HR;hu,HU;id,ID;it,CH,IT,SM,VA;ja,JP;kk;kn,IN;ko,KP,KR;kok,IN;' +
    'lt,LT;lv,LV;ml,IN;mr,IN;ms,BN,ID,MY,SG;nb;!ne,IN;nl,AW,BE,BQ,CW,NL,SR,SX;no;!oc,ES;!om,KE;pa,Arab,Arab-PK,PK;' +
    'pl,PL;!ps,PK;pt,AO,BR,CH,CV,GQ,GW,LU,MO,MZ,PT,ST,TL;ro,MD,RO;ru,BY,KG,KZ,MD,RU,UA;sd,Deva,Deva-IN,IN;sk,SK;' +
    'sl,SI;!so,KE;!sq,MK,XK;' +
    'sr,BA,Cyrl,Cyrl-BA,Cyrl-ME,Cyrl-RS,Cyrl-XK,Latn,Latn-BA,Latn-ME,Latn-RS,Latn-XK,ME,RS,XK;!st,LS;sv,AX,FI,SE;' +
    'sw,CD,KE,TZ,UG;ta,IN,LK,MY,SG;te,IN;th,TH;!ti,ER;tr,CY,TR;uk,UA;ur,IN,PK;uz,AF,Arab,Arab-AF,Cyrl,Cyrl-UZ,UZ;' +
    'vi,VN;!yo,BJ;zh,CN,HK,Hans,Hans-CN,Hans-HK,Hans-MO,Hans-SG,Hant,Hant-HK,Hant-MO,Hant-TW,MO,SG,TW';

  const chromeNumberLess = 'ckb-IR ee-TG ha-GH ne-IN om-KE ps-PK so-KE sq-MK sq-XK st-LS ti-ER';
  const chromeListLess = 'az az-AZ az-Cyrl az-Cyrl-AZ ckb-IR ee-TG ha-GH ne-IN oc-ES om-KE pa pa-Arab pa-Arab-PK pa-PK ps-PK sd sd-Deva sd-Deva-IN sd-IN so-KE sq-MK sq-XK st-LS ti-ER uz uz-AF uz-Arab uz-Arab-AF uz-Cyrl uz-Cyrl-UZ uz-UZ yo-BJ';

  const chromeCollators =
    'af;am;ar,SA;bg;bn;ca;cs;da;de,AT;el;en,US;es;et;fa,AF;fi;fil;fr,CA;gu;he,IL;hi;hr;hu;id,ID;it;ja;kn;ko;lt;lv;' +
    'ml;mr;ms;nb,NO;nl;no;pl;pt;ro;ru;sk;sl;sr,BA,Cyrl,Cyrl-BA,Cyrl-ME,Cyrl-RS,Latn,Latn-BA,Latn-RS,ME,RS;sv;sw;ta;' +
    'te;th;tr;uk;ur;vi;zh,CN,HK,Hans,Hans-CN,Hans-SG,Hant,Hant-HK,Hant-MO,Hant-TW,MO,SG,TW';

  const chromePlurals =
    'af;ak;am;ar;as;asa;ast;az;be;bem;bez;bg;bho;bm;bn;bo;br;brx;bs;ca;ce;ceb;cgg;chr;ckb;cs;cv;cy;da;de;doi;dsb;' +
    'dv;dz;ee;el;en;eo;es;et;eu;fa;ff;fi;fil;fo;fr;fur;fy;ga;gd;gl;gsw;gu;gv;ha;haw;he;hi;hr;hsb;hu;hy;ia;id;ig;ii;' +
    'is;it;iu;ja;jgo;jmc;jv;ka;kab;kde;kea;kk;kkj;kl;km;kn;ko;kok;ks;ksb;ksh;kw;ky;lag;lb;lg;lkt;ln;lo;lt;lv;mas;' +
    'mg;mgo;mk;ml;mn;mr;ms;mt;my;naq;nb;nd;ne;nl;nn;nnh;no;nqo;nr;nso;nyn;om;or;os;pa;pap;pcm;pl;prg;ps;pt,PT;rm;' +
    'ro;rof;ru;rwk;sah;saq;sat;sc;sd;se;seh;ses;sg;shi;si;sk;sl;sma;smj;smn;sms;sn;so;sq;sr;ss;ssy;st;su;sv;sw;syr;' +
    'ta;te;teo;th;ti;tig;tk;tn;to;tr;ts;tzm;ug;uk;ur;uz;ve;vi;vo;vun;wae;wo;xh;xog;yi;yo;zh;zu';

  function decodeLocales(text, less) {
    const set = new Set();

    for (const entry of text.split(';')) {
      const parts = entry.split(',');
      const only = parts[0][0] === '!';
      const lang = only ? parts[0].slice(1) : parts[0];

      if (!only) set.add(lang);
      for (let i = 1; i < parts.length; i++)
        set.add(lang + '-' + parts[i]);
    }

    if (less) {
      for (const t of less.split(' '))
        set.delete(t);
    }

    return set;
  }

  // kind: 0 DateTimeFormat and RelativeTimeFormat, 1 Collator, 2 PluralRules, 3 NumberFormat, 4 ListFormat
  const availableSets = [null, null, null, null, null];

  function availableLocales(kind) {
    let set = availableSets[kind];
    if (set === null) {
      set = availableSets[kind] = kind === 1 ? decodeLocales(chromeCollators)
        : kind === 2 ? decodeLocales(chromePlurals)
        : decodeLocales(
          chromeLocales,
          kind === 3 ? chromeNumberLess
            : kind === 4 ? chromeListLess
            : ''
        );
    }

    return set;
  }

  // ECMA-402 BestAvailableLocale
  function bestAvailable(base, kind) {
    const set = availableLocales(kind || 0);

    let c = base;
    for (; ;) {
      if (set.has(c)) return c;

      let i = c.lastIndexOf('-');
      if (i < 0) return undefined;

      if (i >= 2 && c[i - 2] === '-') i -= 2;
      c = c.slice(0, i);
    }
  }

  function splitTag(tag) {
    const m = /-u((?:-[a-z0-9]{2,8})+)/i.exec(tag);
    const base = tag.replace(/-[a-wyz0-9](-[a-z0-9]{2,8})+/gi, '').replace(/-x(-[a-z0-9]{1,8})+$/i, '');
    const keys = {};

    if (m) {
      const sub = m[1].slice(1).split('-');

      let k = 0;
      while (k < sub.length && sub[k].length > 2)
        k++;

      while (k < sub.length) {
        const key = sub[k++].toLowerCase();
        const type = [];
        while (k < sub.length && sub[k].length > 2)
          type.push(sub[k++].toLowerCase());

        if (!(key in keys)) keys[key] = type.join('-');
      }
    }

    return { base, keys };
  }

  let defaultResolved = null;

  function defaultIcuLocale() {
    if (defaultResolved === null || defaultResolved[0] !== defaultLocale) {
      let r;
      try {
        r = bestAvailable(splitTag(canonicalLocales(defaultLocale)[0] || 'en-US').base);
      } catch (e) {
        r = undefined;
      }

      defaultResolved = [defaultLocale, r || 'en-US'];
    }

    return defaultResolved[1];
  }

  // ECMA-402 ResolveLocale; an option overrides its keyword, which is then dropped from the tag
  const resolveCache = new Map();

  function resolveLocale(locales, relevant, kind) {
    let list;

    if (locales === undefined) list = [];
    else if (typeof locales === 'string') {
      const hit = resolveCache.get(locales);
      if (hit) list = hit;
      else {
        list = canonicalLocales(locales);
        if (resolveCache.size < 500) resolveCache.set(locales, list);
      }
    } else list = canonicalLocales(locales);

    for (const tag of list) {
      const s = splitTag(tag);
      const found = bestAvailable(s.base, kind);

      if (found !== undefined) {
        const keys = {};
        for (const k of relevant)
          if (k in s.keys) keys[k] = s.keys[k];

        return { locale: found, keys };
      }
    }

    const d = defaultIcuLocale();
    return { locale: kind ? bestAvailable(d, kind) || d : d, keys: {} };
  }

  function withKeys(locale, keys) {
    const ks = Object.keys(keys).sort();

    return ks.length ? locale + '-u-' + ks.map(k => (keys[k] === '' ? k : k + '-' + keys[k])).join('-') : locale;
  }

  function supportedLocalesOf(locales, options, kind) {
    if (options !== undefined) getOption(coerceOptions(options), 'localeMatcher', ['lookup', 'best fit'], 'best fit', 'Intl');

    const list = canonicalLocales(locales);
    if (!hasIcu()) return list;

    return list.filter(t => bestAvailable(splitTag(t).base, kind) !== undefined);
  }

  const localeData = new Map();

  function dataOf(locale, what, fn) {
    const k = what + '|' + locale;
    let v = localeData.get(k);

    if (v === undefined) {
      v = fn();
      localeData.set(k, v);
    }

    return v;
  }

  // newer CLDR than ICU 72: Latin digits for ar, ne, my; Gregorian calendar in Saudi Arabia
  const numberingOverrides = { ar: 'latn', ne: 'latn', my: 'latn' };
  const defaultNumbering = locale => dataOf(locale, 'nu', () => numberingOverrides[locale] || lh.icuValues(lh.ICU_VALUES.numbering, locale)[0] || 'latn');
  const defaultCalendar = locale => dataOf(locale, 'ca', () => (/-SA$/.test(locale) ? 'gregory' : lh.icuValues(lh.ICU_VALUES.calendars, locale)[0] || 'gregory'));
  const defaultHourCycle = locale => dataOf(locale, 'hc', () => lh.icuValues(lh.ICU_VALUES.hourCycle, locale)[0] || 'h23');

  let numberingSystems = null;
  let calendars = null;

  const validNumbering = nu => {
    if (!numberingSystems) numberingSystems = new Set(lh.icuValues(lh.ICU_VALUES.numbering, ''));
    return numberingSystems.has(nu);
  };

  const calendarAliases = { islamicc: 'islamic-civil', ethiopic_amete_alem: 'ethioaa', gregorian: 'gregory' };

  const validCalendar = ca => {
    if (!calendars) calendars = new Set(lh.icuValues(lh.ICU_VALUES.calendars, ''));
    return calendars.has(ca);
  };

  // each UTF-16 unit takes its innermost field's type, and runs of one type are joined
  // r from a native's parts mode: [text, then field (-1: literal), begin, end, flags per run]; flags 1: the run starts
  // a field, 2/4: in the start/end range. Runs of one type join unless the next starts a field.
  function fromRuns(r, typeOf, sources) {
    const text = r[0];
    const out = [];
    let last = null;
    let lastSource = 0;

    for (let i = 1; i + 3 < r.length; i += 4) {
      const f = r[i];
      const flags = r[i + 3];
      const source = flags & 6;
      const type = f < 0 ? 'literal' : typeOf(f, source);
      const value = text.slice(r[i + 1], r[i + 2]);

      if (last !== null && last.type === type && lastSource === source && !((flags & 1) && type !== 'literal')) {
        last.value += value;
        continue;
      }

      last = { type, value };

      if (sources) {
        lh.ro(last, 'source').source = source === 2 ? 'startRange'
          : source === 4 ? 'endRange'
          : 'shared';
      }

      lastSource = source;
      out.push(last);
    }

    return out;
  }

  const nfSlot = lh.privateSymbol('NumberFormat');
  const units = [
    'acre', 'bit', 'byte', 'celsius', 'centimeter', 'day', 'degree', 'fahrenheit', 'fluid-ounce', 'foot', 'gallon', 'gigabit', 'gigabyte',
    'gram', 'hectare', 'hour', 'inch', 'kilobit', 'kilobyte', 'kilogram', 'kilometer', 'liter', 'megabit', 'megabyte', 'meter',
    'microsecond', 'mile', 'mile-scandinavian', 'milliliter', 'millimeter', 'millisecond', 'minute', 'month', 'nanosecond', 'ounce',
    'percent', 'petabyte', 'pound', 'second', 'stone', 'terabit', 'terabyte', 'week', 'yard', 'year'
  ];
  const unitSet = new Set(units);

  function wellFormedUnit(u) {
    if (unitSet.has(u)) return true;

    const i = u.indexOf('-per-');
    return i > 0 && unitSet.has(u.slice(0, i)) && unitSet.has(u.slice(i + 5));
  }

  const roundingModes = ['ceil', 'floor', 'expand', 'trunc', 'halfCeil', 'halfFloor', 'halfExpand', 'halfTrunc', 'halfEven'];
  const icuRoundingModes = {
    ceil: 'ceiling',
    floor: 'floor',
    expand: 'up',
    trunc: 'down',
    halfCeil: 'half-ceiling',
    halfFloor: 'half-floor',
    halfExpand: 'half-up',
    halfTrunc: 'half-down',
    halfEven: 'half-even'
  };
  const increments = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000];

  function currencyDigitsOf(code) {
    if (!hasIcu()) return currencyDigits(code);

    return dataOf(code, 'cd', () => {
      const d = lh.icuCurrencyDigits(code);
      return d >= 0 ? d : 2;
    });
  }

  // ECMA-402 SetNumberFormatDigitOptions
  function digitOptions(s, o, mnfdDefault, mxfdDefault, notation, iface) {
    const mnid = getNumberOption(o, 'minimumIntegerDigits', 1, 21, 1);

    let mnfd = o.minimumFractionDigits;
    let mxfd = o.maximumFractionDigits;
    let mnsd = o.minimumSignificantDigits;
    let mxsd = o.maximumSignificantDigits;

    s.minimumIntegerDigits = mnid;

    const inc = getNumberOption(o, 'roundingIncrement', 1, 5000, 1);
    if (!increments.includes(inc)) throw new RangeError('roundingIncrement value is out of range.');

    const mode = getOption(o, 'roundingMode', roundingModes, 'halfExpand', iface);
    const priority = getOption(o, 'roundingPriority', ['auto', 'morePrecision', 'lessPrecision'], 'auto', iface);
    const tzd = getOption(o, 'trailingZeroDisplay', ['auto', 'stripIfInteger'], 'auto', iface);

    if (inc !== 1) mxfdDefault = mnfdDefault;
    s.roundingIncrement = inc;
    s.roundingMode = mode;
    s.trailingZeroDisplay = tzd;

    const hasSd = mnsd !== undefined || mxsd !== undefined;
    const hasFd = mnfd !== undefined || mxfd !== undefined;
    let needSd = true;
    let needFd = true;

    if (priority === 'auto') {
      needSd = hasSd;
      if (needSd || (!hasFd && notation === 'compact')) needFd = false;
    }

    if (needSd) {
      if (hasSd) {
        mnsd = defaultNumber(mnsd, 1, 21, 1, 'minimumSignificantDigits');
        mxsd = defaultNumber(mxsd, mnsd, 21, 21, 'maximumSignificantDigits');
      } else {
        mnsd = 1;
        mxsd = 21;
      }

      s.minimumSignificantDigits = mnsd;
      s.maximumSignificantDigits = mxsd;
    }

    if (needFd) {
      if (hasFd) {
        mnfd = defaultNumber(mnfd, 0, 100, undefined, 'minimumFractionDigits');
        mxfd = defaultNumber(mxfd, 0, 100, undefined, 'maximumFractionDigits');
        if (mnfd === undefined) mnfd = Math.min(mnfdDefault, mxfd);
        else if (mxfd === undefined) mxfd = Math.max(mxfdDefault, mnfd);
        else if (mnfd > mxfd) throw new RangeError('maximumFractionDigits value is out of range.');
      } else {
        mnfd = mnfdDefault;
        mxfd = mxfdDefault;
      }

      s.minimumFractionDigits = mnfd;
      s.maximumFractionDigits = mxfd;
    }

    if (!needSd && !needFd) {
      // ICU's compact default: two significant digits below 100
      s.minimumFractionDigits = 0;
      s.maximumFractionDigits = 0;
      s.minimumSignificantDigits = 1;
      s.maximumSignificantDigits = 2;
      s.roundingType = 'compact';
      s.roundingPriority = 'morePrecision';
    } else if (priority === 'auto') {
      s.roundingType = hasSd ? 'significantDigits' : 'fractionDigits';
      s.roundingPriority = 'auto';
    } else {
      s.roundingType = priority;
      s.roundingPriority = priority;
    }

    if (inc !== 1) {
      if (s.roundingType !== 'fractionDigits') throw new TypeError('Bad rounding type ' + s.roundingType);
      if (s.maximumFractionDigits !== s.minimumFractionDigits) throw new RangeError('maximumFractionDigits value is out of range.');
    }

    if (s.roundingType === 'fractionDigits') {
      delete s.minimumSignificantDigits;
      delete s.maximumSignificantDigits;
    } else if (s.roundingType === 'significantDigits') {
      delete s.minimumFractionDigits;
      delete s.maximumFractionDigits;
    }
  }

  function precisionSkeleton(s) {
    const out = [];
    const strip = s.trailingZeroDisplay === 'stripIfInteger' ? '/w' : '';
    const frac = () => (s.maximumFractionDigits === 0
      ? 'precision-integer'
      : '.' + '0'.repeat(s.minimumFractionDigits) + '#'.repeat(s.maximumFractionDigits - s.minimumFractionDigits));
    const sig = () => '@'.repeat(s.minimumSignificantDigits) + '#'.repeat(s.maximumSignificantDigits - s.minimumSignificantDigits);

    if (s.roundingIncrement !== 1) {
      const d = s.maximumFractionDigits;
      const v = String(s.roundingIncrement).padStart(d + 1, '0');
      out.push('precision-increment/' + (d ? v.slice(0, -d) + '.' + v.slice(-d) : v) + strip);
    } else if (s.roundingType === 'significantDigits') out.push(sig() + strip);
    else if (s.roundingType === 'fractionDigits') out.push(frac() + (s.maximumFractionDigits === 0 ? '' : strip));
    else if (s.roundingType === 'morePrecision' || s.roundingType === 'lessPrecision') {
      const f = s.maximumFractionDigits === 0 ? '.' : frac();
      out.push((f === '.' ? 'precision-integer' : f) + '/' + sig() + (s.roundingType === 'morePrecision' ? 'r' : 's'));
    }

    out.push('rounding-mode-' + icuRoundingModes[s.roundingMode]);

    if (s.minimumIntegerDigits > 1) out.push('integer-width/*' + '0'.repeat(s.minimumIntegerDigits));

    return out;
  }

  function numberSkeleton(s) {
    const out = [];

    if (s.style === 'currency') {
      out.push('currency/' + s.currency);
      if (s.currencyDisplay === 'code') out.push('unit-width-iso-code');
      else if (s.currencyDisplay === 'narrowSymbol') out.push('unit-width-narrow');
      else if (s.currencyDisplay === 'name') out.push('unit-width-full-name');
    } else if (s.style === 'percent') out.push('percent', 'scale/100');
    else if (s.style === 'unit') {
      out.push(s.unit === 'percent' ? 'percent' : 'unit/' + s.unit);
      out.push(
        s.unitDisplay === 'long' ? 'unit-width-full-name'
          : s.unitDisplay === 'narrow' ? 'unit-width-narrow'
          : 'unit-width-short'
      );
    }

    if (s.notation === 'scientific') out.push('scientific');
    else if (s.notation === 'engineering') out.push('engineering');
    else if (s.notation === 'compact') out.push(s.compactDisplay === 'long' ? 'compact-long' : 'compact-short');

    out.push(...precisionSkeleton(s));

    if (s.useGrouping === false) out.push('group-off');
    else if (s.useGrouping === 'min2') out.push('group-min2');
    else if (s.useGrouping === 'always') out.push('group-on-aligned');

    const accounting = s.style === 'currency' && s.currencySign === 'accounting';
    const signs = accounting
      ? {
        auto: 'sign-accounting',
        always: 'sign-accounting-always',
        exceptZero: 'sign-accounting-except-zero',
        negative: 'sign-accounting-negative',
        never: 'sign-never'
      }
      : { auto: '', always: 'sign-always', exceptZero: 'sign-except-zero', negative: 'sign-negative', never: 'sign-never' };

    if (signs[s.signDisplay]) out.push(signs[s.signDisplay]);

    return out.join(' ');
  }

  // resolved but without formats of their own, so they format as root
  const rootless = new Set(
    ('az az-AZ az-Cyrl az-Cyrl-AZ bs bs-BA ckb-IR ee-TG ha-GH kk kok kok-IN ne-IN oc-ES om-KE pa ps-PK sd sd-Deva sd-Deva-IN ' +
      'sd-IN so-KE sq-MK sq-XK st-LS ti-ER uz uz-UZ yo-BJ').split(' ')
  );
  const dataLocale = locale => (rootless.has(locale) ? 'und' : locale);

  function icuLocaleOf(locale, nu, ca) {
    const keys = [];

    if (ca) keys.push('ca-' + ca);
    if (nu) keys.push('nu-' + nu);

    return keys.length ? dataLocale(locale) + '-u-' + keys.join('-') : dataLocale(locale);
  }

  function makeNumberFormat(locales, options) {
    const iface = 'Intl.NumberFormat';
    const o = coerceOptions(options, iface);
    getOption(o, 'localeMatcher', ['lookup', 'best fit'], 'best fit', iface);

    let nu = getOption(o, 'numberingSystem', undefined, undefined, iface);
    if (nu !== undefined && !typeRe.test(nu)) throw new RangeError('Invalid numberingSystem : ' + nu);

    const icuOk = hasIcu();
    const r = icuOk ? resolveLocale(locales, ['nu'], 3) : { locale: localeOf(locales), keys: {} };
    const s = { locale: r.locale };

    if (icuOk) {
      if (nu !== undefined && !validNumbering(nu)) nu = undefined;
      if (r.keys.nu !== undefined && !validNumbering(r.keys.nu)) delete r.keys.nu;
      if (nu !== undefined && r.keys.nu !== undefined && nu !== r.keys.nu) delete r.keys.nu;

      s.numberingSystem = nu || r.keys.nu || defaultNumbering(r.locale);
      s.locale = withKeys(r.locale, r.keys);
    } else s.numberingSystem = 'latn';

    lh.ro(s, 'style').style = getOption(o, 'style', ['decimal', 'percent', 'currency', 'unit'], 'decimal', iface);

    let currency = getOption(o, 'currency', undefined, undefined, iface);
    if (currency !== undefined && !/^[A-Za-z]{3}$/.test(currency)) throw new RangeError('Invalid currency code : ' + currency);

    const currencyDisplay = getOption(o, 'currencyDisplay', ['code', 'symbol', 'narrowSymbol', 'name'], 'symbol', iface);
    const currencySign = getOption(o, 'currencySign', ['standard', 'accounting'], 'standard', iface);

    const unit = getOption(o, 'unit', undefined, undefined, iface);
    if (unit !== undefined && !wellFormedUnit(unit)) {
      throw new RangeError('Invalid unit argument for Intl.NumberFormat() \'' + unit + '\'');
    }

    const unitDisplay = getOption(o, 'unitDisplay', ['short', 'narrow', 'long'], 'short', iface);

    if (s.style === 'currency') {
      if (currency === undefined) throw new TypeError('Currency code is required with currency style.');
      s.currency = currency.toUpperCase();
      s.currencyDisplay = currencyDisplay;
      s.currencySign = currencySign;
    }

    if (s.style === 'unit') {
      if (unit === undefined) throw new TypeError('Unit is required with unit style.');
      s.unit = unit;
      s.unitDisplay = unitDisplay;
    }

    const notation = getOption(o, 'notation', ['standard', 'scientific', 'engineering', 'compact'], 'standard', iface);

    let mnfdDefault = 0;
    let mxfdDefault = s.style === 'percent' ? 0 : 3;
    if (s.style === 'currency' && notation === 'standard') {
      mnfdDefault = mxfdDefault = currencyDigitsOf(s.currency);
    }

    digitOptions(s, o, mnfdDefault, mxfdDefault, notation, iface);

    const compactDisplay = getOption(o, 'compactDisplay', ['short', 'long'], 'short', iface);
    const groupingDefault = notation === 'compact' ? 'min2' : 'auto';

    let g = o.useGrouping;
    if (g === undefined) g = groupingDefault;
    else if (g === true) g = 'always';
    else if (!g) g = false;
    else {
      g = String(g);
      if (g === 'true' || g === 'false') g = groupingDefault;
      else if (!['min2', 'auto', 'always'].includes(g)) {
        throw new RangeError(`Value ${g} out of range for ${iface} options property useGrouping`);
      }
    }

    s.useGrouping = g;
    s.notation = notation;
    if (notation === 'compact') s.compactDisplay = compactDisplay;

    s.signDisplay = getOption(o, 'signDisplay', ['auto', 'never', 'always', 'exceptZero', 'negative'], 'auto', iface);

    s.icuLocale = icuOk ? icuLocaleOf(r.locale, s.numberingSystem) : s.locale;
    s.skeleton = numberSkeleton(s);
    s.compactGB = notation === 'compact' && s.compactDisplay === 'short' && r.locale === 'en-GB';

    // newer CLDR than ICU 72: apostrophe, not U+2019
    s.apostrophe = /^de-(CH|LI)$/.test(r.locale);

    s.handle = icuOk ? lh.icuNumberFormatter(s.icuLocale, s.skeleton, false) : -1;
    s.raw = icuOk ? null : Object.assign({}, options || {});

    return s;
  }

  const decimalRe = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

  function toIntlValue(x) {
    if (typeof x === 'bigint') return [Number(x), x.toString()];

    if (typeof x === 'string') {
      const t = x.trim();
      if (decimalRe.test(t) && t.replace(/^[+-]/, '').replace(/e.*$/i, '').replace('.', '').length > 15) {
        return [Number(t), t.replace(/^\+/, '')];
      }

      return [Number(t === '' ? 0 : t), ''];
    }

    return [Number(x), ''];
  }

  const numberFieldTypes = [
    'integer', 'fraction', 'decimal', 'exponentSeparator', 'exponentMinusSign', 'exponentInteger', 'group', 'currency', 'percentSign',
    'unknown', 'sign', 'unit', 'compact', 'approximatelySign'
  ];

  function numberPartType(f, s, v) {
    let t = numberFieldTypes[f] || 'unknown';

    if (t === 'integer') {
      return Number.isNaN(v) ? 'nan'
        : Number.isFinite(v) ? 'integer'
        : 'infinity';
    }
    if (t === 'sign') return v < 0 || Object.is(v, -0) ? 'minusSign' : 'plusSign';
    if (t === 'percentSign') return s.style === 'percent' ? 'percentSign' : 'unit';

    return t;
  }

  const compactGB = { K: 'k', M: 'm', B: 'bn', T: 'tn' };

  function numberResult(s, x, parts) {
    let v = x;
    let dec = '';
    if (typeof x !== 'number') [v, dec] = toIntlValue(x);

    if (s.handle >= 0) {
      if (s.compactGB) {
        // newer CLDR than ICU 72: en-GB compact units are k, m, bn, tn
        const r = lh.icuFormatNumber(s.handle, v, dec || null, true);
        if (r !== null) {
          const out = fromRuns(r, f => numberPartType(f, s, v));

          for (const p of out)
            if (p.type === 'compact') p.value = compactGB[p.value] || p.value;

          return parts ? out : out.map(p => p.value).join('');
        }
      }

      const r = lh.icuFormatNumber(s.handle, v, dec || null, parts);
      if (r !== null) {
        if (s.apostrophe) {
          if (!parts) return r.replace(/\u2019/g, '\'');
          r[0] = r[0].replace(/\u2019/g, '\'');
        }

        return parts ? fromRuns(r, f => numberPartType(f, s, v)) : r;
      }
    }

    const text = formatNumber(typeof x === 'bigint' ? x : v, s.locale, s.raw || s);
    return parts ? [{ type: 'literal', value: text }] : text;
  }

  function numberRange(s, x, y, parts) {
    if (x === undefined || y === undefined) throw new TypeError('start or end is undefined');

    const [a, da] = toIntlValue(x);
    const [b, db] = toIntlValue(y);

    if (Number.isNaN(a) || Number.isNaN(b)) throw new RangeError('Invalid number value');

    if (s.rangeHandle === undefined) s.rangeHandle = s.handle >= 0 ? lh.icuNumberFormatter(s.icuLocale, s.skeleton, true) : -1;

    if (s.rangeHandle >= 0) {
      const exact = da || db;
      const r = lh.icuFormatNumberRange(
        s.rangeHandle,
        a,
        exact ? da || plainDecimalSigned(a) : null,
        b,
        exact ? db || plainDecimalSigned(b) : null,
        parts
      );
      if (r !== null) {
        if (s.apostrophe) {
          if (!parts) return r.replace(/’/g, '\'');
          r[0] = r[0].replace(/’/g, '\'');
        }

        if (!parts) return r;
        return fromRuns(r, (f, source) => numberPartType(f, s, source === 4 ? b : a), true);
      }
    }

    const text = numberResult(s, x, false) + '–' + numberResult(s, y, false);
    return parts ? [{ type: 'literal', value: text, source: 'shared' }] : text;
  }

  function plainDecimalSigned(v) {
    return (v < 0 || Object.is(v, -0) ? '-' : '') + plainDecimal(Math.abs(v));
  }

  const nfResolvedKeys = [
    'locale', 'numberingSystem', 'style', 'currency', 'currencyDisplay', 'currencySign', 'unit', 'unitDisplay', 'minimumIntegerDigits',
    'minimumFractionDigits', 'maximumFractionDigits', 'minimumSignificantDigits', 'maximumSignificantDigits', 'useGrouping', 'notation',
    'compactDisplay', 'signDisplay', 'roundingIncrement', 'roundingMode', 'roundingPriority', 'trailingZeroDisplay'
  ];

  function slotOf(obj, slot, iface, method) {
    const s = obj !== null && (typeof obj === 'object' || typeof obj === 'function') ? obj[slot] : undefined;

    if (!s) {
      let what = String(obj);
      if (obj !== null && typeof obj === 'object') {
        const c = obj.constructor;
        what = '#<' + (typeof c === 'function' && c.name ? c.name : 'Object') + '>';
      }

      const name = method === 'format' || method === 'compare' ? 'Unwrap' + iface.slice(5) : iface + '.prototype.' + method;
      throw new TypeError(`Method ${name} called on incompatible receiver ${what}`);
    }

    return s;
  }

  function NumberFormat(locales, options) {
    if (!new.target) return new NumberFormat(locales, options);

    hidden(this, nfSlot, makeNumberFormat(locales, options));
  }

  function methods(proto, table) {
    for (const k of Object.keys(table)) {
      const d = Object.getOwnPropertyDescriptor(table, k);
      if (d.get) defProp(proto, k, { get: d.get, configurable: true });
      else hidden(proto, k, d.value);
    }
  }

  methods(NumberFormat.prototype, {
    get format() {
      const s = slotOf(this, nfSlot, 'Intl.NumberFormat', 'format');
      if (!s.bound) s.bound = x => numberResult(s, x, false);
      return s.bound;
    },

    formatToParts(x) {
      return numberResult(slotOf(this, nfSlot, 'Intl.NumberFormat', 'formatToParts'), x, true);
    },

    formatRange(x, y) {
      return numberRange(slotOf(this, nfSlot, 'Intl.NumberFormat', 'formatRange'), x, y, false);
    },

    formatRangeToParts(x, y) {
      return numberRange(slotOf(this, nfSlot, 'Intl.NumberFormat', 'formatRangeToParts'), x, y, true);
    },

    resolvedOptions() {
      const s = slotOf(this, nfSlot, 'Intl.NumberFormat', 'resolvedOptions');
      const out = {};

      for (const k of nfResolvedKeys)
        if (s[k] !== undefined) out[k] = s[k];

      return out;
    },
  });

  const dtfSlot = lh.privateSymbol('DateTimeFormat');
  const dateFields = [
    ['weekday', ['narrow', 'short', 'long']], ['era', ['narrow', 'short', 'long']], ['year', ['2-digit', 'numeric']],
    ['month', ['2-digit', 'numeric', 'narrow', 'short', 'long']], ['day', ['2-digit', 'numeric']], ['dayPeriod', ['narrow', 'short', 'long']],
    ['hour', ['2-digit', 'numeric']], ['minute', ['2-digit', 'numeric']], ['second', ['2-digit', 'numeric']], ['fractionalSecondDigits', null],
    ['timeZoneName', ['short', 'long', 'shortOffset', 'longOffset', 'shortGeneric', 'longGeneric']],
  ];

  const skeletonChars = {
    weekday: { narrow: 'EEEEE', short: 'EEE', long: 'EEEE' },
    era: { narrow: 'GGGGG', short: 'GGG', long: 'GGGG' },
    year: { '2-digit': 'yy', numeric: 'y' },
    month: { '2-digit': 'MM', numeric: 'M', narrow: 'MMMMM', short: 'MMM', long: 'MMMM' }, day: { '2-digit': 'dd', numeric: 'd' },
    dayPeriod: { narrow: 'BBBBB', short: 'B', long: 'BBBB' },
    minute: { '2-digit': 'mm', numeric: 'm' },
    second: { '2-digit': 'ss', numeric: 's' },
    timeZoneName: { short: 'z', long: 'zzzz', shortOffset: 'O', longOffset: 'OOOO', shortGeneric: 'v', longGeneric: 'vvvv' },
  };

  const hcChars = { h11: 'K', h12: 'h', h23: 'H', h24: 'k' };
  const styleIndex = { full: 0, long: 1, medium: 2, short: 3 };

  // matches Chrome: plain spaces instead of ICU's U+202F and thin spaces
  const spacesRe = /[  ]/g;
  const fixSpaces = t => (/[\u202f\u2009]/.test(t) ? t.replace(spacesRe, ' ') : t);

  function replaceHourCycle(pattern, hc) {
    if (!hc) return pattern;

    const to = hcChars[hc];
    let out = '';
    let quoted = false;
    let last = '';

    for (const ch of pattern) {
      if (ch === '\'') {
        quoted = !quoted;
        out += ch;
      } else if (ch === 'H' || ch === 'h' || ch === 'K' || ch === 'k') {
        if (!quoted && last === 'd') out += ' ';
        out += quoted ? ch : to;
      } else out += ch;

      last = ch;
    }

    return out;
  }

  const patternCache = new Map();

  function bestPattern(locale, skeleton, hc) {
    const k = locale + '|' + skeleton + '|' + (hc || '');
    let p = patternCache.get(k);
    if (p === undefined) {
      p = lh.icuDatePattern(locale, skeleton);

      // a 24-hour clock drops the day period; ICU 72 turns "BH" into "HH"
      if (/B/.test(skeleton) && !/[abB]/.test(p.replace(/'[^']*'/g, ''))) {
        p = lh.icuDatePattern(locale, skeleton.replace(/B+/g, ''));
      }

      // newer CLDR than ICU 72: an hour alone in ru and uk is "H"
      if (p === 'HH' && /^(ru|uk)\b/.test(locale) && !/HH/.test(skeleton)) p = 'H';

      p = replaceHourCycle(p, hc);

      if (patternCache.size < 2000) patternCache.set(k, p);
    }

    return p;
  }

  function hourCycleOfPattern(p) {
    let quoted = false;

    for (const ch of p) {
      if (ch === '\'') quoted = !quoted;
      else if (!quoted) {
        if (ch === 'h') return 'h12';
        if (ch === 'H') return 'h23';
        if (ch === 'K') return 'h11';
        if (ch === 'k') return 'h24';
      }
    }

    return undefined;
  }

  // in another hour cycle, the style's skeleton is used with its hours replaced and no day period
  function stylePattern(locale, dateStyle, timeStyle, hc) {
    const k = locale + '|style|' + dateStyle + '|' + timeStyle + '|' + (hc || '');
    let p = patternCache.get(k);
    if (p !== undefined) return p;

    p = lh.icuDateStylePattern(
      locale,
      dateStyle === undefined ? -1 : styleIndex[dateStyle],
      timeStyle === undefined ? -1 : styleIndex[timeStyle]
    );

    if (timeStyle !== undefined && hc && hourCycleOfPattern(p) !== hc) {
      const sk = lh.icuDateSkeleton(p).replace(/[abB]/g, '').replace(/[hHkK]/g, hcChars[hc]);
      p = bestPattern(locale, sk, hc);
    }

    patternCache.set(k, p);
    return p;
  }

  const patternItems = [
    ['weekday', [['EEEEE', 'narrow'], ['EEEE', 'long'], ['EEE', 'short'], ['ccccc', 'narrow'], ['cccc', 'long'], ['ccc', 'short']]],
    ['era', [['GGGGG', 'narrow'], ['GGGG', 'long'], ['GGG', 'short']]],
    ['year', [['yy', '2-digit'], ['y', 'numeric'], ['YY', '2-digit'], ['Y', 'numeric']]],
    ['month', [
      ['MMMMM', 'narrow'], ['MMMM', 'long'], ['MMM', 'short'], ['MM', '2-digit'], ['M', 'numeric'],
      ['LLLLL', 'narrow'], ['LLLL', 'long'], ['LLL', 'short'], ['LL', '2-digit'], ['L', 'numeric']
    ]],
    ['day', [['dd', '2-digit'], ['d', 'numeric']]],
    ['dayPeriod', [['BBBBB', 'narrow'], ['bbbbb', 'narrow'], ['BBBB', 'long'], ['bbbb', 'long'], ['B', 'short'], ['b', 'short']]],
    ['hour', [
      ['HH', '2-digit'], ['H', 'numeric'], ['hh', '2-digit'], ['h', 'numeric'],
      ['kk', '2-digit'], ['k', 'numeric'], ['KK', '2-digit'], ['K', 'numeric']
    ]],
    ['minute', [['mm', '2-digit'], ['m', 'numeric']]],
    ['second', [['ss', '2-digit'], ['s', 'numeric']]],
    ['timeZoneName', [['zzzz', 'long'], ['z', 'short'], ['OOOO', 'longOffset'], ['O', 'shortOffset'], ['vvvv', 'longGeneric'], ['v', 'shortGeneric']]],
  ];

  function fieldsOfPattern(p) {
    const f = [];

    for (const [name, pairs] of patternItems) {
      if (name === 'timeZoneName') {
        const fsd = Math.min(3, p.split('S').length - 1);
        if (fsd > 0) f.push(['fractionalSecondDigits', fsd]);
      }

      for (const [letters, value] of pairs) {
        if (p.includes(letters)) {
          f.push([name, value]);
          break;
        }
      }
    }

    return f;
  }

  const icuZone = z => (z[0] === '+' || z[0] === '-' ? 'GMT' + z : z);
  const dtfOptionNames = [
    'weekday', 'era', 'year', 'month', 'day', 'dayPeriod', 'hour', 'minute', 'second', 'fractionalSecondDigits', 'timeZoneName'
  ];

  function makeDateTimeFormat(locales, options, required, defaults, zone) {
    const iface = 'Intl.DateTimeFormat';
    const o = coerceOptions(options, iface);
    getOption(o, 'localeMatcher', ['lookup', 'best fit'], 'best fit', iface);

    let ca = getOption(o, 'calendar', undefined, undefined, iface);
    if (ca !== undefined && !typeRe.test(ca)) throw new RangeError('Invalid calendar : ' + ca);

    let nu = getOption(o, 'numberingSystem', undefined, undefined, iface);
    if (nu !== undefined && !typeRe.test(nu)) throw new RangeError('Invalid numberingSystem : ' + nu);

    const hour12 = o.hour12 === undefined ? undefined : !!o.hour12;
    let hourCycle = getOption(o, 'hourCycle', ['h11', 'h12', 'h23', 'h24'], undefined, iface);
    if (hour12 !== undefined) hourCycle = null;

    const r = resolveLocale(locales, ['ca', 'hc', 'nu']);
    const s = { locale: r.locale };

    if (ca !== undefined) {
      ca = ca.toLowerCase();
      ca = calendarAliases[ca] || ca;
      if (!validCalendar(ca)) ca = undefined;
    }

    if (r.keys.ca !== undefined) {
      const k = calendarAliases[r.keys.ca] || r.keys.ca;
      if (validCalendar(k)) r.keys.ca = k;
      else delete r.keys.ca;
    }

    if (ca !== undefined && r.keys.ca !== undefined && ca !== r.keys.ca) delete r.keys.ca;

    if (nu !== undefined && !validNumbering(nu)) nu = undefined;
    if (r.keys.nu !== undefined && !validNumbering(r.keys.nu)) delete r.keys.nu;
    if (nu !== undefined && r.keys.nu !== undefined && nu !== r.keys.nu) delete r.keys.nu;

    if (r.keys.hc !== undefined && !hcChars[r.keys.hc]) delete r.keys.hc;

    s.calendar = ca || r.keys.ca || defaultCalendar(r.locale);
    s.numberingSystem = nu || r.keys.nu || defaultNumbering(r.locale);

    const localeHc = r.keys.hc || defaultHourCycle(r.locale);
    let hc = hourCycle || (hourCycle === undefined ? r.keys.hc : undefined);

    if (hour12 !== undefined) {
      hc = hour12
        ? (localeHc === 'h11' || localeHc === 'h12' ? localeHc
          : /-JP(-|$)/.test(r.locale) ? 'h11'
          : 'h12')
        : (localeHc === 'h23' || localeHc === 'h24' ? localeHc : 'h23');
    } else if (!hc) hc = localeHc;

    // a ZonedDateTime's toLocaleString formats in its own zone and takes none in the options
    if (zone !== undefined && o.timeZone !== undefined) {
      throw new TypeError('Temporal.ZonedDateTime.prototype.toLocaleString takes no timeZone option');
    }

    s.timeZone = zone !== undefined ? canonicalZone(zone)
      : o.timeZone === undefined ? localZoneName()
      : canonicalZone(String(o.timeZone));

    const fields = {};

    for (const [name, values] of dateFields) {
      if (name === 'fractionalSecondDigits') {
        const v = getNumberOption(o, name, 1, 3, undefined);
        if (v !== undefined) fields[name] = v;
      } else {
        const v = getOption(o, name, values, undefined, iface);
        if (v !== undefined) fields[name] = v;
      }
    }

    getOption(o, 'formatMatcher', ['basic', 'best fit'], 'best fit', iface);
    const dateStyle = getOption(o, 'dateStyle', ['full', 'long', 'medium', 'short'], undefined, iface);
    const timeStyle = getOption(o, 'timeStyle', ['full', 'long', 'medium', 'short'], undefined, iface);

    const icuLocale = icuLocaleOf(r.locale, s.numberingSystem, s.calendar);

    let dtfHc;
    let pattern;

    if (dateStyle !== undefined || timeStyle !== undefined) {
      if (Object.keys(fields).length) throw new TypeError('Invalid option : option');
      if (required === 'date' && timeStyle !== undefined) throw new TypeError('Invalid option : timeStyle');
      if (required === 'time' && dateStyle !== undefined) throw new TypeError('Invalid option : dateStyle');

      s.dateStyle = dateStyle;
      s.timeStyle = timeStyle;

      if (timeStyle !== undefined) dtfHc = hc;
      pattern = stylePattern(icuLocale, dateStyle, timeStyle, dtfHc);
    } else {
      let need = true;

      if ((required === 'date' || required === 'any') && (fields.weekday || fields.year || fields.month || fields.day)) {
        need = false;
      }
      if ((required === 'time' || required === 'any') &&
        (fields.dayPeriod || fields.hour || fields.minute || fields.second || fields.fractionalSecondDigits)) {
        need = false;
      }

      let sk = '';

      for (const name of dtfOptionNames) {
        const v = fields[name];
        if (v === undefined) continue;

        if (name === 'hour') {
          const c = hcChars[hc];
          sk += v === '2-digit' ? c + c : c;
        } else if (name === 'fractionalSecondDigits') sk += 'S'.repeat(v);
        else sk += skeletonChars[name][v];
      }

      if (need && (defaults === 'date' || defaults === 'all')) sk += 'yMd';
      if (need && (defaults === 'time' || defaults === 'all')) sk += hcChars[hc] + 'ms';

      if (fields.hour !== undefined) dtfHc = hc;

      pattern = bestPattern(icuLocale, sk, dtfHc);
    }

    if ((hour12 !== undefined || hourCycle !== undefined) && r.keys.hc !== undefined && r.keys.hc !== dtfHc) {
      delete r.keys.hc;
    }

    s.pattern = pattern;
    s.icuLocale = icuLocale;
    s.hourCycle = dtfHc;

    // a Temporal object's own fields come from these (temporalSlot)
    s.userFields = fields;
    s.hc = hc;

    s.fields = dateStyle !== undefined || timeStyle !== undefined ? null : fieldsOfPattern(pattern);
    s.locale = withKeys(r.locale, r.keys);
    s.handle = lh.icuDateFormatter(icuLocale, pattern, icuZone(s.timeZone));

    return s;
  }

  function timeOf(d) {
    const t = d === undefined ? Date.now() : Number(d);
    if (!Number.isFinite(t) || Math.abs(t) > 8.64e15) throw new RangeError('Invalid time value');

    return Math.trunc(t) + 0;
  }

  const dateFieldTypes = [
    'era', 'year', 'month', 'day', 'hour', 'hour', 'minute', 'second', 'fractionalSecond', 'weekday', 'unknown', 'unknown', 'unknown',
    'unknown', 'dayPeriod', 'hour', 'hour', 'timeZoneName', 'year', 'weekday', 'year', 'unknown', 'unknown', 'timeZoneName',
    'timeZoneName', 'weekday', 'month', 'unknown', 'unknown', 'timeZoneName', 'yearName', 'timeZoneName', 'timeZoneName', 'timeZoneName',
    'relatedYear', 'dayPeriod', 'dayPeriod'
  ];
  const datePartType = f => dateFieldTypes[f] || 'unknown';

  function dateResult(s, t, parts) {
    const r = s.handle >= 0 ? lh.icuFormatDate(s.handle, t, parts) : null;
    if (r === null) throw new RangeError('Invalid time value');

    if (!parts) return fixSpaces(r);

    r[0] = fixSpaces(r[0]);
    return fromRuns(r, datePartType);
  }

  function dateRange(s, x, y, parts) {
    if (x === undefined || y === undefined) throw new TypeError('startDate or endDate is undefined');

    const a = timeOf(x);
    const b = timeOf(y);

    if (s.intervalHandle === undefined) {
      // The hour cycle reaches interval formats as the locale's hc keyword.
      const sk = lh.icuDateSkeleton(s.pattern);
      const loc = s.hourCycle ? s.icuLocale + (s.icuLocale.includes('-u-') ? '-hc-' : '-u-hc-') + s.hourCycle : s.icuLocale;
      s.intervalHandle = sk ? lh.icuIntervalFormatter(loc, sk, icuZone(s.timeZone)) : -1;
    }

    const r = s.intervalHandle >= 0 ? lh.icuFormatDateRange(s.intervalHandle, a, b, parts) : null;

    if (r === false || r === null) {
      if (r === null && a !== b) {
        const text = dateResult(s, a, false) + ' – ' + dateResult(s, b, false);
        return parts ? [{ type: 'literal', value: text, source: 'shared' }] : text;
      }

      if (!parts) return dateResult(s, a, false);
      return dateResult(s, a, true).map(p => (lh.ro(p, 'source').source = 'shared', p));
    }

    if (!parts) return fixSpaces(r);

    r[0] = fixSpaces(r[0]);
    return fromRuns(r, datePartType, true);
  }

  // Temporal objects, as Chrome formats them: each kind with its own fields (a PlainDate the date ones, a PlainTime the
  // time ones; what the formatter has of neither is a TypeError), plain kinds as wall time with no zone, an Instant in
  // the formatter's zone, a ZonedDateTime only through its own toLocaleString (in its zone, with the zone's name)
  // letters: the skeleton letters a kind has no field for
  const temporalKinds = {
    PlainDate: { letters: /[abBhHkKjJmsSzZvVOX]/g, defaults: 'yMd', date: true },
    PlainYearMonth: { letters: /[dEcabBhHkKjJmsSzZvVOX]/g, defaults: 'yM', date: true, strictCalendar: true },
    PlainMonthDay: { letters: /[GyYuEcabBhHkKjJmsSzZvVOX]/g, defaults: 'Md', date: true, strictCalendar: true },
    PlainTime: { letters: /[GyYuMLdEczZvVOX]/g, defaults: 'hms', time: true },
    PlainDateTime: { letters: /[zZvVOX]/g, defaults: 'yMdhms', date: true, time: true },
    Instant: { letters: /(?!)/g, defaults: 'yMdhms', date: true, time: true, zoned: true },
    ZonedDateTime: { letters: /(?!)/g, defaults: 'yMdhmsz', date: true, time: true, zoned: true },
  };

  // the brand checks: a prototype getter that throws on anything but its own kind. V8 adds Temporal to each context
  // after the snapshot this file runs into, so they are read (and toLocaleString set) per context, by setupTemporal.
  const temporalBrands = new Map();

  function temporalKind(x) {
    if (!temporalBrands.size || x === null || typeof x !== 'object' || x instanceof Date) return null;

    const e = temporalBrands.get(x[Symbol.toStringTag]);
    if (!e) return null;

    try {
      e[1].call(x);
    } catch (_) {
      return null;
    }

    return e[0];
  }

  const zoneLetters = /[zZvVOX]/g;

  function temporalSlot(s, kind) {
    const cache = s.temporal || (s.temporal = Object.create(null));
    if (cache[kind]) return cache[kind];

    const info = temporalKinds[kind];

    let pattern;
    let hc;

    if (s.dateStyle !== undefined || s.timeStyle !== undefined) {
      // a kind takes the styles it has fields for, and needs one of them
      const ds = info.date ? s.dateStyle : undefined;
      const ts = info.time ? s.timeStyle : undefined;
      if (ds === undefined && ts === undefined) {
        throw new TypeError('Invalid option : ' + (info.time ? 'timeStyle' : 'dateStyle') + ' is needed for ' + kind);
      }

      if (info.zoned) {
        pattern = s.pattern;
        hc = s.hourCycle;
      } else {
        hc = ts !== undefined ? s.hc : undefined;

        const p = stylePattern(s.icuLocale, ds, ts, hc);
        const sk = lh.icuDateSkeleton(p);
        const plain = sk.replace(info.letters, '');

        pattern = plain === sk ? p : bestPattern(s.icuLocale, plain, hc);
      }
    } else {
      const asked = Object.keys(s.userFields).some(k => k !== 'timeZoneName');

      let sk;
      let whole = false;

      if (asked) {
        // as V8: the formatter's own pattern with the fields the kind lacks taken out (ja "M/d H時" -> "M/d"), the
        // pattern itself when the kind has them all
        const full = lh.icuDateSkeleton(s.pattern);
        sk = full.replace(info.letters, '');

        if (!sk.replace(zoneLetters, '')) throw new TypeError('Invalid option : no ' + kind + ' fields');

        whole = sk === full;

        // a numeric hour asked for: the locale's 2-digit hour came from the pattern (ru "HH" alone is "H")
        if (!whole && s.userFields.hour === 'numeric') sk = sk.replace(/([hHkK])\1/, '$1');
      } else {
        sk = info.defaults.replace('hms', hcChars[s.hc] + 'ms');
        const zoneName = s.userFields.timeZoneName;
        if (zoneName !== undefined && info.zoned) sk = sk.replace('z', '') + skeletonChars.timeZoneName[zoneName];
      }

      if (whole) {
        pattern = s.pattern;
        hc = s.hourCycle;
      } else {
        if (/[hHkK]/.test(sk)) hc = s.hc;

        pattern = bestPattern(s.icuLocale, sk, hc);
      }
    }

    const timeZone = info.zoned ? s.timeZone : 'UTC';
    const t = {
      pattern,
      icuLocale: s.icuLocale,
      hourCycle: hc,
      timeZone,
      handle: lh.icuDateFormatter(s.icuLocale, pattern, icuZone(timeZone))
    };

    cache[kind] = t;
    return t;
  }

  const isoDateRe = /^([+-]\d{6}|\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?)?/;

  // the instant the formatter shows: a plain kind's wall time read as UTC
  function temporalTime(s, x, kind) {
    const e = temporalBrands.get('Temporal.' + kind);

    if (kind !== 'Instant' && kind !== 'PlainTime') {
      const ca = e[1].call(x);
      if ((ca !== 'iso8601' || temporalKinds[kind].strictCalendar) && ca !== s.calendar) {
        throw new RangeError('Calendar mismatch: ' + ca + ' and ' + s.calendar);
      }
    }

    if (kind === 'Instant' || kind === 'ZonedDateTime') return x.epochMilliseconds;

    const d = new Date(0);

    if (kind === 'PlainTime') {
      d.setUTCHours(x.hour, x.minute, x.second, x.millisecond);
      return d.getTime();
    }

    const m = isoDateRe.exec(e[2].call(x, { calendarName: 'always' }));
    if (!m) throw new RangeError('Invalid time value');

    d.setUTCFullYear(+m[1], m[2] - 1, +m[3]);
    if (m[4] !== undefined) d.setUTCHours(+m[4], +m[5], +(m[6] || 0), +((m[7] || '') + '00').slice(0, 3));

    return d.getTime();
  }

  // format, formatToParts: a Temporal object or the usual date value
  function dateValue(s, d, parts) {
    const kind = temporalKind(d);

    if (!kind) return dateResult(s, timeOf(d), parts);

    if (kind === 'ZonedDateTime') throw new TypeError('Temporal.ZonedDateTime is formatted with its own toLocaleString');

    // the calendar is checked before the fields (RangeError first, as Chrome)
    const t = temporalTime(s, d, kind);
    return dateResult(temporalSlot(s, kind), t, parts);
  }

  function dateRangeValue(s, x, y, parts) {
    const kx = temporalKind(x);
    const ky = temporalKind(y);

    if (!kx && !ky) return dateRange(s, x, y, parts);

    if (kx !== ky) throw new TypeError('Intl.DateTimeFormat: a range needs two values of one kind');
    if (kx === 'ZonedDateTime') throw new TypeError('Temporal.ZonedDateTime is formatted with its own toLocaleString');

    const a = temporalTime(s, x, kx);
    const b = temporalTime(s, y, kx);
    return dateRange(temporalSlot(s, kx), a, b, parts);
  }

  function DateTimeFormat(locales, options) {
    if (!new.target) return new DateTimeFormat(locales, options);

    hidden(
      this,
      dtfSlot,
      hasIcu() ? makeDateTimeFormat(locales, options, 'any', 'date') : legacyDateTimeFormat(locales, options)
    );
  }

  function legacyDateTimeFormat(locales, options) {
    const o = Object.assign({}, options || {});

    if (o.timeZone !== undefined) o.timeZone = canonicalZone(o.timeZone);

    return { legacy: true, locale: localeOf(locales), o };
  }

  methods(DateTimeFormat.prototype, {
    get format() {
      const s = slotOf(this, dtfSlot, 'Intl.DateTimeFormat', 'format');
      if (!s.bound) s.bound = d => (s.legacy ? formatDateTime(timeOf(d), s.locale, s.o, 'any', 'date') : dateValue(s, d, false));
      return s.bound;
    },

    formatToParts(d) {
      const s = slotOf(this, dtfSlot, 'Intl.DateTimeFormat', 'formatToParts');
      if (s.legacy) return dateTimeParts(timeOf(d), s.locale, s.o, 'any', 'date').filter(x => x.value !== '');

      return dateValue(s, d, true);
    },

    formatRange(x, y) {
      const s = slotOf(this, dtfSlot, 'Intl.DateTimeFormat', 'formatRange');
      if (s.legacy) {
        return formatDateTime(timeOf(x), s.locale, s.o, 'any', 'date') + ' – '
          + formatDateTime(timeOf(y), s.locale, s.o, 'any', 'date');
      }

      return dateRangeValue(s, x, y, false);
    },

    formatRangeToParts(x, y) {
      const s = slotOf(this, dtfSlot, 'Intl.DateTimeFormat', 'formatRangeToParts');
      if (s.legacy) return [{ type: 'literal', value: this.formatRange(x, y), source: 'shared' }];

      return dateRangeValue(s, x, y, true);
    },

    resolvedOptions() {
      const s = slotOf(this, dtfSlot, 'Intl.DateTimeFormat', 'resolvedOptions');
      if (s.legacy) return Object.assign({
        locale: s.locale,
        calendar: 'gregory',
        numberingSystem: 'latn',
        timeZone: localZoneName()
      }, s.o);

      const out = { locale: s.locale, calendar: s.calendar, numberingSystem: s.numberingSystem, timeZone: s.timeZone };

      if (s.hourCycle !== undefined) {
        out.hourCycle = s.hourCycle;
        out.hour12 = s.hourCycle === 'h11' || s.hourCycle === 'h12';
      }

      if (s.fields) {
        for (const [k, v] of s.fields)
          out[k] = v;
      } else {
        if (s.dateStyle !== undefined) out.dateStyle = s.dateStyle;
        if (s.timeStyle !== undefined) out.timeStyle = s.timeStyle;
      }

      return out;
    },
  });

  const colSlot = lh.privateSymbol('Collator');

  function makeCollator(locales, options) {
    const iface = 'Intl.Collator';
    const o = coerceOptions(options, iface);

    const usage = getOption(o, 'usage', ['sort', 'search'], 'sort', iface);
    getOption(o, 'localeMatcher', ['lookup', 'best fit'], 'best fit', iface);

    let co = getOption(o, 'collation', undefined, undefined, iface);
    if (co !== undefined && !typeRe.test(co)) throw new RangeError('Invalid collation : ' + co);

    let kn = o.numeric === undefined ? undefined : !!o.numeric;
    let kf = getOption(o, 'caseFirst', ['upper', 'lower', 'false'], undefined, iface);

    const sensitivity = getOption(o, 'sensitivity', ['base', 'accent', 'case', 'variant'], undefined, iface);
    const ignorePunctuation = o.ignorePunctuation === undefined ? undefined : !!o.ignorePunctuation;

    const icuOk = hasIcu();
    const r = icuOk ? resolveLocale(locales, ['co', 'kf', 'kn'], 1) : { locale: localeOf(locales), keys: {} };

    const keys = r.keys;

    // standard and search are usages, not collations
    const collations = icuOk ? dataOf(r.locale, 'co', () => lh.icuValues(lh.ICU_VALUES.collations, r.locale)) : [];

    if (co !== undefined && !collations.includes(co)) co = undefined;
    if (keys.co !== undefined && !collations.includes(keys.co)) delete keys.co;
    if (co !== undefined && keys.co !== undefined && co !== keys.co) delete keys.co;
    if (co !== undefined && keys.co === undefined) keys.co = co;

    if (keys.kn !== undefined) {
      if (keys.kn === '' || keys.kn === 'true') keys.kn = '';
      else if (keys.kn !== 'false') delete keys.kn;
    }

    if (kn !== undefined && keys.kn !== undefined && kn !== (keys.kn !== 'false')) delete keys.kn;

    if (keys.kf !== undefined && !['upper', 'lower', 'false'].includes(keys.kf)) delete keys.kf;
    if (kf !== undefined && keys.kf !== undefined && kf !== keys.kf) delete keys.kf;

    if (usage === 'search') {
      delete keys.co;
      co = undefined;
    }

    const s = { usage };
    s.collation = co || keys.co || 'default';
    s.numeric = kn !== undefined ? kn
      : keys.kn !== undefined ? keys.kn !== 'false'
      : false;

    const caseFirst = kf !== undefined ? kf : keys.kf;
    s.caseFirst = caseFirst || 'false';

    s.sensitivity = sensitivity || 'variant';
    s.locale = withKeys(r.locale, keys);

    const icuLocale = usage === 'search' ? r.locale + '-u-co-search'
      : s.collation !== 'default' ? r.locale + '-u-co-' + s.collation
      : r.locale;

    if (icuOk) {
      const strength = sensitivity === undefined && usage === 'search' ? -1 : { base: 0, accent: 1, case: 0, variant: 2 }[s.sensitivity];

      s.handle = lh.icuCollator(
        icuLocale,
        strength,
        s.sensitivity === 'case',
        caseFirst === undefined ? -1 : { false: 0, lower: 1, upper: 2 }[caseFirst],
        s.numeric,
        ignorePunctuation === undefined ? -1
          : ignorePunctuation ? 1
          : 0
      );

      const info = s.handle >= 0 ? lh.icuCollatorInfo(s.handle) : null;

      if (info) {
        s.numeric = info[0] === '1';
        s.caseFirst = info[1];
        s.sensitivity = info[2];
        s.ignorePunctuation = info[3] === '1';
        if (usage !== 'search' && s.collation === 'default' && info[4]) s.collation = info[4];
      } else s.ignorePunctuation = !!ignorePunctuation;
    } else {
      s.handle = -1;
      s.ignorePunctuation = !!ignorePunctuation;
    }

    s.raw = { sensitivity: s.sensitivity, numeric: s.numeric, caseFirst: s.caseFirst };
    return s;
  }

  function collate(s, a, b) {
    a = String(a);
    b = String(b);

    return s.handle >= 0 ? lh.icuCompare(s.handle, a, b) : compareStrings(a, b, s.raw);
  }

  function Collator(locales, options) {
    if (!new.target) return new Collator(locales, options);

    hidden(this, colSlot, makeCollator(locales, options));
  }

  methods(Collator.prototype, {
    get compare() {
      const s = slotOf(this, colSlot, 'Intl.Collator', 'compare');
      if (!s.bound) s.bound = (a, b) => collate(s, a, b);
      return s.bound;
    },

    resolvedOptions() {
      const s = slotOf(this, colSlot, 'Intl.Collator', 'resolvedOptions');
      return {
        locale: s.locale,
        usage: s.usage,
        sensitivity: s.sensitivity,
        ignorePunctuation: s.ignorePunctuation,
        collation: s.collation,
        numeric: s.numeric,
        caseFirst: s.caseFirst
      };
    },
  });

  const prSlot = lh.privateSymbol('PluralRules');
  const pluralOrder = ['zero', 'one', 'two', 'few', 'many', 'other'];

  function PluralRules(locales, options) {
    if (!new.target) throw new TypeError("Constructor Intl.PluralRules requires 'new'");

    const iface = 'Intl.PluralRules';
    const o = coerceOptions(options, iface);
    getOption(o, 'localeMatcher', ['lookup', 'best fit'], 'best fit', iface);

    const type = getOption(o, 'type', ['cardinal', 'ordinal'], 'cardinal', iface);
    const notation = getOption(o, 'notation', ['standard', 'scientific', 'engineering', 'compact'], 'standard', iface);

    const icuOk = hasIcu();
    const r = icuOk ? resolveLocale(locales, [], 2) : { locale: localeOf(locales), keys: {} };

    const s = { locale: r.locale, type, notation, style: 'decimal', useGrouping: 'auto', signDisplay: 'auto' };
    digitOptions(s, o, 0, 3, notation, iface);

    if (icuOk) {
      s.notation = notation;
      s.handle = lh.icuNumberFormatter(r.locale, numberSkeleton(s), false);

      // integers keep their own form: their plural operands are the number's, no formatting needed
      s.plainIntegers = notation === 'standard' &&
        s.roundingType === 'fractionDigits' &&
        s.minimumFractionDigits === 0 &&
        s.roundingIncrement === 1;

      s.categories = lh.icuPluralCategories(r.locale, type === 'ordinal' ? 1 : 0).sort(
        (a, b) => pluralOrder.indexOf(a) - pluralOrder.indexOf(b)
      );
    } else {
      s.handle = -1;
      s.categories = ['one', 'other'];
    }

    hidden(this, prSlot, s);
  }

  function pluralOf(s, x) {
    const v = Number(x);

    if (s.handle >= 0) {
      const plain = s.plainIntegers && Number.isInteger(v) && Math.abs(v) < 1e15;
      const r = lh.icuPlural(s.locale, s.type === 'ordinal' ? 1 : 0, plain ? -2 : s.handle, v, null);

      if (r !== null) return r;
    }

    return legacyPlural(s.locale, s.type, v);
  }

  methods(PluralRules.prototype, {
    select(x) {
      return pluralOf(slotOf(this, prSlot, 'Intl.PluralRules', 'select'), x);
    },

    selectRange(x, y) {
      const s = slotOf(this, prSlot, 'Intl.PluralRules', 'selectRange');

      if (x === undefined || y === undefined) throw new TypeError('start or end is undefined');
      if (Number.isNaN(Number(x)) || Number.isNaN(Number(y))) throw new RangeError('Invalid number value');

      // CLDR plural ranges mostly take the end's category.
      return pluralOf(s, y);
    },

    resolvedOptions() {
      const s = slotOf(this, prSlot, 'Intl.PluralRules', 'resolvedOptions');
      const out = { locale: s.locale, type: s.type, notation: s.notation, minimumIntegerDigits: s.minimumIntegerDigits };

      for (const k of ['minimumFractionDigits', 'maximumFractionDigits', 'minimumSignificantDigits', 'maximumSignificantDigits'])
        if (s[k] !== undefined) out[k] = s[k];

      out.pluralCategories = s.categories.slice();
      out.roundingIncrement = s.roundingIncrement;
      out.roundingMode = s.roundingMode;
      out.roundingPriority = s.roundingPriority;
      out.trailingZeroDisplay = s.trailingZeroDisplay;

      return out;
    },
  });

  function legacyPlural(locale, type, n) {
    const lang = langOf(locale);

    if (type === 'ordinal') {
      if (lang !== 'en') return 'other';

      const m10 = n % 10;
      const m100 = n % 100;

      if (m10 === 1 && m100 !== 11) return 'one';
      if (m10 === 2 && m100 !== 12) return 'two';
      if (m10 === 3 && m100 !== 13) return 'few';
      return 'other';
    }

    if (lang === 'ru' || lang === 'uk') {
      if (!Number.isInteger(n)) return 'other';

      const a = Math.abs(n);
      const m10 = a % 10;
      const m100 = a % 100;

      if (m10 === 1 && m100 !== 11) return 'one';
      if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'few';
      return 'many';
    }

    if (lang === 'fr') return Math.abs(n) < 2 ? 'one' : 'other';
    if (lang === 'ja' || lang === 'zh' || lang === 'ko') return 'other';
    return n === 1 ? 'one' : 'other';
  }

  const lfSlot = lh.privateSymbol('ListFormat');

  function ListFormat(locales, options) {
    if (!new.target) throw new TypeError("Constructor Intl.ListFormat requires 'new'");

    const iface = 'Intl.ListFormat';
    const o = coerceOptions(options, iface);
    getOption(o, 'localeMatcher', ['lookup', 'best fit'], 'best fit', iface);

    const r = hasIcu() ? resolveLocale(locales, [], 4) : { locale: localeOf(locales) };
    const type = getOption(o, 'type', ['conjunction', 'disjunction', 'unit'], 'conjunction', iface);
    const style = getOption(o, 'style', ['long', 'short', 'narrow'], 'long', iface);

    hidden(this, lfSlot, { locale: r.locale, type, style });
  }

  function listItems(list) {
    if (list === undefined) return [];

    const out = [];

    for (const x of list) {
      if (typeof x !== 'string') {
        throw new TypeError('Iterable yielded ' + (typeof x === 'symbol' ? 'Symbol()' : String(x)) + ' which is not a string');
      }

      out.push(x);
    }

    return out;
  }

  function listResult(s, list, parts) {
    const items = listItems(list);

    if (hasIcu()) {
      const r = lh.icuListParts(
        dataLocale(s.locale),
        items,
        ['conjunction', 'disjunction', 'unit'].indexOf(s.type),
        ['long', 'short', 'narrow'].indexOf(s.style),
        parts
      );
      if (r !== null) return parts ? fromRuns(r, () => 'element') : r;
    }

    const text = legacyList(items, s.type, s.style);
    return parts ? [{ type: 'literal', value: text }] : text;
  }

  function legacyList(a, type, style) {
    if (a.length === 0) return '';
    if (a.length === 1) return a[0];
    if (type === 'unit') return a.join(style === 'narrow' ? ' ' : ', ');

    const word = type === 'disjunction' ? 'or'
      : style === 'long' ? 'and'
      : style === 'short' ? '&'
      : '';

    if (a.length === 2) return word ? a[0] + ' ' + word + ' ' + a[1] : a[0] + ', ' + a[1];
    return a.slice(0, -1).join(', ') + (word ? ', ' + word + ' ' : ', ') + a[a.length - 1];
  }

  methods(ListFormat.prototype, {
    format(list) {
      return listResult(slotOf(this, lfSlot, 'Intl.ListFormat', 'format'), list, false);
    },

    formatToParts(list) {
      return listResult(slotOf(this, lfSlot, 'Intl.ListFormat', 'formatToParts'), list, true);
    },

    resolvedOptions() {
      const s = slotOf(this, lfSlot, 'Intl.ListFormat', 'resolvedOptions');
      return { locale: s.locale, type: s.type, style: s.style };
    },
  });

  const rtfSlot = lh.privateSymbol('RelativeTimeFormat');
  const relativeUnits = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'];
  const relativeAuto = {
    second: { 0: 'now' }, minute: { 0: 'this minute' }, hour: { 0: 'this hour' },
    day: { '-1': 'yesterday', 0: 'today', 1: 'tomorrow' },
    week: { '-1': 'last week', 0: 'this week', 1: 'next week' }, month: { '-1': 'last month', 0: 'this month', 1: 'next month' },
    quarter: { '-1': 'last quarter', 0: 'this quarter', 1: 'next quarter' }, year: { '-1': 'last year', 0: 'this year', 1: 'next year' },
  };

  function RelativeTimeFormat(locales, options) {
    if (!new.target) throw new TypeError("Constructor Intl.RelativeTimeFormat requires 'new'");

    const iface = 'Intl.RelativeTimeFormat';
    const o = coerceOptions(options, iface);
    getOption(o, 'localeMatcher', ['lookup', 'best fit'], 'best fit', iface);

    let nu = getOption(o, 'numberingSystem', undefined, undefined, iface);
    if (nu !== undefined && !typeRe.test(nu)) throw new RangeError('Invalid numberingSystem : ' + nu);

    const icuOk = hasIcu();
    const r = icuOk ? resolveLocale(locales, ['nu']) : { locale: localeOf(locales), keys: {} };
    const s = { locale: r.locale };

    if (icuOk) {
      if (nu !== undefined && !validNumbering(nu)) nu = undefined;
      if (r.keys.nu !== undefined && !validNumbering(r.keys.nu)) delete r.keys.nu;
      if (nu !== undefined && r.keys.nu !== undefined && nu !== r.keys.nu) delete r.keys.nu;
      s.numberingSystem = nu || r.keys.nu || defaultNumbering(r.locale);
      s.locale = withKeys(r.locale, r.keys);
      s.icuLocale = icuLocaleOf(r.locale, s.numberingSystem);
    } else {
      s.numberingSystem = 'latn';
      s.icuLocale = s.locale;
    }

    lh.ro(s, 'style').style = getOption(o, 'style', ['long', 'short', 'narrow'], 'long', iface);
    s.numeric = getOption(o, 'numeric', ['always', 'auto'], 'always', iface);

    hidden(this, rtfSlot, s);
  }

  function relativeResult(s, value, unit, parts, method) {
    const v = Number(value);
    const u = String(unit);
    const singular = u.endsWith('s') ? u.slice(0, -1) : u;

    const k = relativeUnits.indexOf(singular);
    if (k < 0) throw new RangeError('Invalid unit argument for Intl.RelativeTimeFormat.prototype.' + method + "() '" + u + "'");
    if (!Number.isFinite(v)) throw new RangeError('Invalid number value');

    if (hasIcu()) {
      const r = lh.icuRelative(s.icuLocale, ['long', 'short', 'narrow'].indexOf(s.style), s.numeric === 'auto', v, k, parts);
      if (r !== null) {
        if (!parts) return r;

        const out = fromRuns(r, f => numberPartType(f, s, Math.abs(v)));
        for (const p of out)
          if (p.type !== 'literal') p.unit = singular;

        return out;
      }
    }

    const key = Object.is(v, -0) ? '0' : String(v);

    let text;
    if (s.numeric === 'auto' && relativeAuto[singular][key] !== undefined) text = relativeAuto[singular][key];
    else {
      const abs = Math.abs(v);
      const label = abs === 1 ? singular : singular + 's';
      const num = formatNumber(abs, s.locale, {});
      text = v < 0 || Object.is(v, -0) ? num + ' ' + label + ' ago' : 'in ' + num + ' ' + label;
    }

    return parts ? [{ type: 'literal', value: text }] : text;
  }

  methods(RelativeTimeFormat.prototype, {
    format(value, unit) {
      return relativeResult(slotOf(this, rtfSlot, 'Intl.RelativeTimeFormat', 'format'), value, unit, false, 'format');
    },

    formatToParts(value, unit) {
      return relativeResult(slotOf(this, rtfSlot, 'Intl.RelativeTimeFormat', 'formatToParts'), value, unit, true, 'formatToParts');
    },

    resolvedOptions() {
      const s = slotOf(this, rtfSlot, 'Intl.RelativeTimeFormat', 'resolvedOptions');
      return { locale: s.locale, style: s.style, numeric: s.numeric, numberingSystem: s.numberingSystem };
    },
  });

  for (const [C, name, kind] of [
    [NumberFormat, 'NumberFormat', 3],
    [DateTimeFormat, 'DateTimeFormat', 0],
    [Collator, 'Collator', 1],
    [PluralRules, 'PluralRules', 2],
    [ListFormat, 'ListFormat', 4],
    [RelativeTimeFormat, 'RelativeTimeFormat', 0]
  ]) {
    defProp(C, 'length', { value: 0, configurable: true });
    defProp(C, 'name', { value: name, configurable: true });
    hidden(C, 'supportedLocalesOf', function supportedLocalesOfFn(locales, options) {
      return supportedLocalesOf(locales, options, kind);
    });
    defProp(C.prototype, Symbol.toStringTag, { value: 'Intl.' + name, configurable: true });
  }

  // UAX #29 without dictionaries: an ideograph is a word, and so is a run of Thai, Lao, Khmer or Myanmar
  const graphemeExtend = '[\\p{M}\\u200C\\u200D\\p{Emoji_Modifier}\\u{E0020}-\\u{E007F}]';
  const hangul = '[\\u1100-\\u115F\\uA960-\\uA97C]*(?:[\\u1160-\\u11A7\\uD7B0-\\uD7C6]+|[\\uAC00-\\uD7A3][\\u1160-\\u11A7\\uD7B0-\\uD7C6]*)[\\u11A8-\\u11FF\\uD7CB-\\uD7FB]*|[\\u1100-\\u115F\\uA960-\\uA97C]+|[\\u11A8-\\u11FF\\uD7CB-\\uD7FB]+';
  const graphemeRe = new RegExp('\\r\\n|[\\r\\n\\p{Cc}\\u2028\\u2029]|(?:\\p{Regional_Indicator}{2}|' + hangul +
    '|\\p{Extended_Pictographic}(?:' + graphemeExtend + '*\\u200D\\p{Extended_Pictographic})*|[\\s\\S])' +
    '(?:[\\u094D\\u09CD\\u0ACD\\u0B4D\\u0C4D\\u0D4D]\\u200D?\\p{Lo}|' + graphemeExtend + ')*', 'gu');

  const wordClassCache = new Map();
  const asciiWordClass = [];

  function wordClass(cp) {
    if (cp < 128 && asciiWordClass[cp] !== undefined) return asciiWordClass[cp];

    let c = wordClassCache.get(cp);
    if (c !== undefined) return c;

    const ch = String.fromCodePoint(cp);

    if (cp === 13) c = 'CR';
    else if (cp === 10 || cp === 11 || cp === 12 || cp === 0x85 || cp === 0x2028 || cp === 0x2029) c = 'NL';
    else if (cp === 0x200D) c = 'ZWJ';
    else if (/[\p{M}‌\p{Emoji_Modifier}\u{E0020}-\u{E007F}]/u.test(ch)) c = 'EX';
    else if (/\p{Cf}/u.test(ch)) c = 'FO';
    else if (/\p{Regional_Indicator}/u.test(ch)) c = 'RI';
    else if (/[\p{Script=Katakana}ーｰ〱-〵゛゜゠]/u.test(ch)) c = 'KA';
    else if (/[\p{Script=Han}\p{Script=Hiragana}々〇〻]/u.test(ch)) c = 'ID';
    else if (/[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tai_Tham}]/u.test(ch)) c = 'SA';
    else if (/\p{Nd}/u.test(ch)) c = 'NU';
    else if (/[\p{Alphabetic}׳]/u.test(ch) && !/\p{Extended_Pictographic}/u.test(ch)) c = 'AL';
    else if (/[\p{Pc} ]/u.test(ch)) c = 'XN';
    else if (/[:··՟״‧︓﹕：]/u.test(ch)) c = 'ML';
    else if (/['.‘’․﹒＇．]/u.test(ch)) c = 'MNL';
    else if (/[,;;։،؍٬߸⁄︐︔﹐﹔，；]/u.test(ch)) c = 'MN';
    else if (/\p{Zs}/u.test(ch)) c = 'WS';
    else if (/\p{Extended_Pictographic}/u.test(ch)) c = 'EP';
    else c = 'OT';

    if (cp < 128) asciiWordClass[cp] = c;
    else if (wordClassCache.size < 20000) wordClassCache.set(cp, c);

    return c;
  }

  const absorbed = c => c === 'EX' || c === 'FO' || c === 'ZWJ';

  // [start, end, isWordLike] in code units
  function wordBounds(str) {
    const out = [];
    const n = str.length;
    const at = i => str.codePointAt(i);
    const len = cp => cp > 0xFFFF ? 2 : 1;

    const skipExtend = i => {
      while (i < n) {
        const cp = at(i);
        if (!absorbed(wordClass(cp))) break;
        i += len(cp);
      }

      return i;
    };

    const next = i => {
      i = skipExtend(i);

      return i < n ? [wordClass(at(i)), i] : [null, n];
    };

    let i = 0;
    while (i < n) {
      const start = i;
      let cp = at(i);
      let c = wordClass(cp);
      i += len(cp);

      let wordLike = false;

      if (c === 'CR') {
        if (i < n && str.charCodeAt(i) === 10) i++;
      } else if (c === 'NL') {
        // a newline is a segment on its own
      } else if (c === 'AL' || c === 'NU' || c === 'XN' || c === 'KA') {
        i = skipExtend(i);
        let prev = c;

        for (; ;) {
          const [nc, ni] = next(i);
          if (nc === null) break;

          const word = (nc === 'AL' || nc === 'NU') && (prev === 'AL' || prev === 'NU' || prev === 'XN');
          const kata = nc === 'KA' && (prev === 'KA' || prev === 'XN');
          const ext = nc === 'XN' && prev !== null || (prev === 'XN' && (nc === 'AL' || nc === 'NU' || nc === 'KA'));

          if (word || kata || ext) {
            i = skipExtend(ni + len(at(ni)));
            prev = nc;
            continue;
          }

          // letter, middle char, letter ("can't", "e.g"); number, separator, number (3.14, 1,000)
          const mid = (prev === 'AL' && (nc === 'ML' || nc === 'MNL')) || (prev === 'NU' && (nc === 'MN' || nc === 'MNL'));
          if (mid) {
            const [ac, ai] = next(ni + len(at(ni)));
            if (ac === prev) {
              i = skipExtend(ai + len(at(ai)));
              continue;
            }
          }

          break;
        }

        wordLike = true;
      } else if (c === 'SA') {
        i = skipExtend(i);

        for (; ;) {
          const [nc, ni] = next(i);
          if (nc !== 'SA') break;
          i = skipExtend(ni + len(at(ni)));
        }

        wordLike = true;
      } else if (c === 'WS') {
        while (i < n && wordClass(at(i)) === 'WS')
          i += len(at(i));

        i = skipExtend(i);
      } else if (c === 'RI') {
        if (i < n && wordClass(at(i)) === 'RI') i += 2;

        i = skipExtend(i);
      } else if (c === 'EP' || c === 'ZWJ') {
        for (; ;) {
          while (i < n) {
            const nc = wordClass(at(i));
            if (nc !== 'EX' && nc !== 'FO') break;
            i += len(at(i));
          }

          if (i < n && str.charCodeAt(i) === 0x200D) {
            i++;
            if (i < n && wordClass(at(i)) === 'EP') {
              i += len(at(i));
              continue;
            }
          }

          break;
        }
      } else {
        wordLike = c === 'ID';

        i = skipExtend(i);
      }

      out.push([start, i, wordLike]);
    }

    return out;
  }

  // a full stop directly followed by a lowercase word, a digit or a letter doesn't end a sentence
  const sTerm = /[!?։؟۔܀-܂߹।॥၊။።፧፨᙮᠃᠉᥄᥅‼‽⁇-⁉⸮⸼。꓿꘎꘏꡶꡷﹒﹖﹗！．？｡]/;

  function sentenceBounds(str) {
    const out = [];
    const n = str.length;
    let start = 0;
    let i = 0;

    while (i < n) {
      const ch = str[i];

      if (ch === '\n' || ch === '\r' || ch === ' ' || ch === ' ' || ch === '\x85') {
        i += ch === '\r' && str[i + 1] === '\n' ? 2 : 1;
        out.push([start, i]);
        start = i;
        continue;
      }

      const aTerm = ch === '.' || ch === '․' || ch === '﹒' || ch === '．';

      if (!aTerm && !sTerm.test(ch) && ch !== '…') {
        i++;
        continue;
      }

      let j = i + 1;
      while (j < n && (str[j] === '.' || sTerm.test(str[j]) || str[j] === '…'))
        j++;

      if (aTerm && j === i + 1 && j < n && /[\p{L}\p{Nd}]/u.test(str[j])) {
        i = j;
        continue;
      }

      while (j < n && /[\p{Pe}\p{Pf}\p{Pi}"'»’”]/u.test(str[j]))
        j++;

      const spaces = j;
      while (j < n && (str[j] === ' ' || str[j] === '\t' || str[j] === ' ' || /\p{Zs}/u.test(str[j])))
        j++;

      if (j < n && (str[j] === '\n' || str[j] === '\r' || str[j] === ' ' || str[j] === ' ')) {
        j += str[j] === '\r' && str[j + 1] === '\n' ? 2 : 1;
      }

      if (aTerm && spaces < n) {
        let k = j;
        while (k < n && !/[\p{L}\n\r.!?]/u.test(str[k]))
          k++;

        if (k < n && /\p{Ll}/u.test(str[k])) {
          i = j;
          continue;
        }
      }

      if (j >= n) break;

      out.push([start, j]);
      start = i = j;
    }

    if (start < n) out.push([start, n]);

    return out;
  }

  function graphemeBounds(str) {
    const out = [];
    const re = new RegExp(graphemeRe.source, 'gu');
    let m;

    while ((m = re.exec(str)) !== null)
      out.push([m.index, m.index + m[0].length]);

    return out;
  }

  const segmenterToken = lh.privateSymbol('Segmenter');

  class Segments {
    constructor(token, granularity, str) {
      if (token !== segmenterToken) throw new TypeError('Illegal constructor');

      this._g = granularity;
      this._s = str;
      this._b = null;
    }

    _bounds() {
      if (!this._b) {
        this._b = this._g === 'word' ? wordBounds(this._s)
          : this._g === 'sentence' ? sentenceBounds(this._s)
          : graphemeBounds(this._s);
      }

      return this._b;
    }

    _data(b) {
      const d = { segment: this._s.slice(b[0], b[1]), index: b[0], input: this._s };
      if (this._g === 'word') d.isWordLike = b[2];
      return d;
    }

    containing(index) {
      let n = Math.trunc(Number(index)) || 0;
      if (n < 0 || n >= this._s.length) return undefined;

      const b = this._bounds();

      let lo = 0;
      let hi = b.length - 1;

      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (b[mid][1] <= n) lo = mid + 1;
        else if (b[mid][0] > n) hi = mid - 1;
        else return this._data(b[mid]);
      }

      return undefined;
    }

    [Symbol.iterator]() {
      const b = this._bounds();
      let k = 0;

      const self = this;

      const it = {
        next() {
          return k < b.length ? { value: self._data(b[k++]), done: false } : { value: undefined, done: true };
        },
        [Symbol.iterator]() { return this; },
      };

      Object.defineProperty(it, Symbol.toStringTag, { value: 'Segmenter String Iterator' });
      return it;
    }
  }

  class Segmenter {
    constructor(locales, options) {
      if (!new.target) throw new TypeError("Constructor Intl.Segmenter requires 'new'");

      // ECMA-402 order: the locales, then the options localeMatcher and granularity
      const l = canonicalLocales(locales)[0] || defaultLocale;

      if (options !== undefined && (options === null || (typeof options !== 'object' && typeof options !== 'function'))) {
        throw new TypeError('Options must be an object');
      }

      const lm = options === undefined ? undefined : options.localeMatcher;
      if (lm !== undefined && String(lm) !== 'lookup' && String(lm) !== 'best fit') {
        throw new RangeError('Value ' + String(lm) + " out of range for Intl.Segmenter options property localeMatcher");
      }

      const g = options !== undefined && options.granularity !== undefined ? String(options.granularity) : 'grapheme';
      if (g !== 'grapheme' && g !== 'word' && g !== 'sentence') {
        throw new RangeError('Value ' + g + " out of range for Intl.Segmenter options property granularity");
      }

      this._l = l;
      this._g = g;
    }

    segment(input) {
      return new Segments(segmenterToken, this._g, String(input));
    }

    resolvedOptions() {
      return { locale: this._l, granularity: this._g };
    }

    static supportedLocalesOf(l) {
      return Array.isArray(l) ? l.slice()
        : l ? [l]
        : [];
    }
  }

  Object.defineProperty(Segmenter.prototype, Symbol.toStringTag, { value: 'Intl.Segmenter' });

  defProp(Segmenter, 'supportedLocalesOf', {
    value: function supportedLocalesOfFn(locales, options) {
      return supportedLocalesOf(locales, options);
    },
    writable: true,
    configurable: true
  });

  const Intl = global.Intl || {};
  if (!Object.prototype.hasOwnProperty.call(Intl, Symbol.toStringTag)) {
    defProp(Intl, Symbol.toStringTag, { value: 'Intl', configurable: true });
  }

  for (const [name, C] of Object.entries({
    NumberFormat,
    DateTimeFormat,
    Collator,
    PluralRules,
    ListFormat,
    RelativeTimeFormat,
    Segmenter
  }))
    hidden(Intl, name, C);

  // replaced with full versions by a later file
  hidden(Intl, 'getCanonicalLocales', function getCanonicalLocales(l) {
    return canonicalLocales(l);
  });
  hidden(Intl, 'supportedValuesOf', function supportedValuesOf() {
    return [];
  });

  if (!global.Intl) hidden(global, 'Intl', Intl);

  const builtinCache = new Map();
  let builtinDefaults = Object.create(null);
  let builtinDefaultLocale = null;

  function builtinFormatter(kind, locales, options, make) {
    if (locales === undefined && options === undefined) {
      if (builtinDefaultLocale !== defaultLocale) {
        builtinDefaults = Object.create(null);
        builtinDefaultLocale = defaultLocale;
      }
      return builtinDefaults[kind] || (builtinDefaults[kind] = make());
    }

    if (options !== undefined || typeof locales !== 'string') return make();

    const k = kind + '|' + (locales === undefined ? '' : locales) + '|' + defaultLocale;
    let f = builtinCache.get(k);

    if (f === undefined) {
      f = make();
      if (builtinCache.size > 200) builtinCache.clear();
      builtinCache.set(k, f);
    }

    return f;
  }

  const defineMethod = (obj, name, fn) => Object.defineProperty(obj, name, {
    value: fn,
    writable: true,
    configurable: true,
    enumerable: false
  });
  const numberValueOf = Number.prototype.valueOf;
  const bigintValueOf = BigInt.prototype.valueOf;
  const dateValueOf = Date.prototype.valueOf;

  defineMethod(Number.prototype, 'toLocaleString', function toLocaleString(locales, options) {
    const x = numberValueOf.call(this);

    if (!hasIcu()) return formatNumber(x, locales, options);

    return numberResult(builtinFormatter('nf', locales, options, () => makeNumberFormat(locales, options)), x, false);
  });

  defineMethod(BigInt.prototype, 'toLocaleString', function toLocaleString(locales, options) {
    const x = bigintValueOf.call(this);

    if (!hasIcu()) return formatNumber(x, locales, options);

    return numberResult(builtinFormatter('nf', locales, options, () => makeNumberFormat(locales, options)), x, false);
  });

  defineMethod(String.prototype, 'localeCompare', function localeCompare(that, locales, options) {
    if (this === null || this === undefined) throw new TypeError('String.prototype.localeCompare called on null or undefined');

    return collate(builtinFormatter('co', locales, options, () => makeCollator(locales, options)), this, that);
  });

  const toUpper = String.prototype.toUpperCase;
  const toLower = String.prototype.toLowerCase;

  // the last string tag and its language: pages call this in loops with the same one
  let caseTag = null;
  let caseLang = '';

  function localeCase(str, locales, upper) {
    if (str === null || str === undefined) {
      throw new TypeError('String.prototype.toLocale' + (upper ? 'Upper' : 'Lower') + 'Case called on null or undefined');
    }

    const s = String(str);

    let lang;
    if (typeof locales === 'string' && locales === caseTag) lang = caseLang;
    else {
      const list = locales === undefined ? [] : canonicalLocales(locales);
      lang = String(list.length ? list[0] : defaultLocale).split('-')[0].toLowerCase();
      if (typeof locales === 'string') {
        caseTag = locales;
        caseLang = lang;
      }
    }

    if ((lang === 'tr' || lang === 'az' || lang === 'lt' || lang === 'el') && hasIcu()) {
      const r = lh.icuCase(lang, upper, s);
      if (r !== null) return r;
    }

    return upper ? toUpper.call(s) : toLower.call(s);
  }

  defineMethod(String.prototype, 'toLocaleUpperCase', function toLocaleUpperCase(locales) {
    return localeCase(this, locales, true);
  });

  defineMethod(String.prototype, 'toLocaleLowerCase', function toLocaleLowerCase(locales) {
    return localeCase(this, locales, false);
  });

  function localeDate(d, locales, options, required, defaults, kind) {
    const t = dateValueOf.call(d);

    if (Number.isNaN(t)) return 'Invalid Date';

    if (!hasIcu()) return formatDateTime(t, locales, options, required, defaults);

    return dateResult(
      builtinFormatter(kind, locales, options, () => makeDateTimeFormat(locales, options, required, defaults)),
      t,
      false
    );
  }

  defineMethod(Date.prototype, 'toLocaleDateString', function toLocaleDateString(locales, options) {
    return localeDate(this, locales, options, 'date', 'date', 'dd');
  });

  defineMethod(Date.prototype, 'toLocaleTimeString', function toLocaleTimeString(locales, options) {
    return localeDate(this, locales, options, 'time', 'time', 'dt');
  });

  defineMethod(Date.prototype, 'toLocaleString', function toLocaleString(locales, options) {
    return localeDate(this, locales, options, 'any', 'all', 'da');
  });

  // V8's message for a method called on the wrong kind of object
  function incompatible(x, method) {
    let what = String(x);
    if (x !== null && typeof x === 'object') {
      const c = x.constructor;
      what = '#<' + (typeof c === 'function' && c.name ? c.name : 'Object') + '>';
    }

    return new TypeError('Method ' + method + ' called on incompatible receiver ' + what);
  }

  lh.incompatibleReceiver = incompatible;

  // Temporal's toLocaleString: V8 without ICU gives the ISO string, Chrome's formats as Intl.DateTimeFormat does
  function setupTemporal() {
    const T = global.Temporal;
    if (!T || typeof T !== 'object') return;

    for (const kind of Object.keys(temporalKinds)) {
      const proto = T[kind] && T[kind].prototype;
      const d = proto && Object.getOwnPropertyDescriptor(
        proto,
        kind === 'Instant' ? 'epochMilliseconds'
          : kind === 'PlainTime' ? 'hour'
          : 'calendarId'
      );
      if (!d || !d.get) continue;

      const brand = d.get;
      const iso = proto.toString;

      temporalBrands.set('Temporal.' + kind, [kind, brand, iso]);

      // a method as V8's own: no prototype, length 0
      const fn = {
        toLocaleString(locales, options) {
          try {
            brand.call(this);
          } catch (e) {
            throw incompatible(this, 'Temporal.' + kind + '.prototype.toLocaleString');
          }

          if (!hasIcu()) return iso.call(this);

          if (kind === 'ZonedDateTime') {
            const zone = this.timeZoneId;
            const s = builtinFormatter(
              'tz|' + zone,
              locales,
              options,
              () => makeDateTimeFormat(locales, options, 'any', 'none', zone)
            );

            return dateResult(temporalSlot(s, kind), temporalTime(s, this, kind), false);
          }

          // as Chrome makes the formatter for the kind: a date kind refuses timeStyle up front, PlainTime dateStyle
          const info = temporalKinds[kind];
          const required = info.date && info.time ? 'any'
            : info.date ? 'date'
            : 'time';

          return dateValue(
            builtinFormatter('tl|' + required, locales, options, () => makeDateTimeFormat(locales, options, required, 'none')),
            this,
            false
          );
        },
      }.toLocaleString;

      Object.defineProperty(fn, 'length', { value: 0, configurable: true });
      defineMethod(proto, 'toLocaleString', fn);
    }
  }

  if (lh && lh.docInit) lh.docInit(setupTemporal);
  else setupTemporal();

  // shows ICU's English zone name, not Windows' localized one
  const dateToString = Date.prototype.toString;
  const dateToTimeString = Date.prototype.toTimeString;

  function withZoneName(s, d) {
    // the Windows name may contain its own parentheses
    const at = s.indexOf(' (', s.indexOf('GMT'));
    if (at < 0 || !s.endsWith(')') || !hasIcu()) return s;

    const zone = systemZoneName();
    const name = zone && lh.tzName(zone, dateValueOf.call(d), true, 'en-US', true);

    return name ? s.slice(0, at) + ' (' + name + ')' : s;
  }

  defineMethod(Date.prototype, 'toString', function toString() {
    return withZoneName(dateToString.call(this), this);
  });

  defineMethod(Date.prototype, 'toTimeString', function toTimeString() {
    return withZoneName(dateToTimeString.call(this), this);
  });

  defineMethod(Array.prototype, 'toLocaleString', function (locales, options) {
    return this.map(x => (x == null ? '' : x.toLocaleString(locales, options))).join(',');
  });

  function cloneError(what) {
    const message = what + ' could not be cloned.';

    if (typeof DOMException === 'function') return new DOMException(message, 'DataCloneError');

    const e = new Error(message);
    lh.ro(e, 'name').name = 'DataCloneError';
    return e;
  }

  // views are made again here: another window's constructors would make that window's
  const viewCtors = {};

  for (const n of [
    'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array',
    'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'
  ]) {
    if (typeof global[n] === 'function') viewCtors[n] = global[n];
  }

  const viewName = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;

  function cloneBuffer(b) {
    if (b.detached) throw cloneError('An ArrayBuffer is detached and');
    if (b instanceof ArrayBuffer) return bufferSlice.call(b, 0);

    // slice() of another window's buffer makes that window's
    const out = new Uint8Array(b.byteLength);
    out.set(new Uint8Array(b));

    return out.buffer;
  }

  const bufferSlice = ArrayBuffer.prototype.slice;

  function cloneValue(v, seen) {
    if (typeof v === 'symbol') throw cloneError(String(v));
    if (typeof v === 'function') throw cloneError(String(v).slice(0, 60));
    if (v === null || typeof v !== 'object') return v;
    if (lh.crossOriginObjects && lh.crossOriginObjects.has(v)) throw cloneError('[object Object]');
    // V8's serializer refuses a Proxy
    if (lh.isProxy && lh.isProxy(v)) throw cloneError('#<Object>');
    if (seen.has(v)) return seen.get(v);

    let out;
    const proto = Object.getPrototypeOf(v);
    const kind = proto === Object.prototype || proto === Array.prototype ? '' : lh.builtinKind(v);

    if (kind === 'Date') out = new Date(+v);
    else if (kind === 'RegExp') out = new RegExp(v.source, v.flags);
    else if (kind === 'Boolean' || kind === 'Number' || kind === 'String') out = Object(v.valueOf());
    else if (kind === 'ArrayBuffer') out = cloneBuffer(v);
    else if (kind === 'View') {
      const buf = cloneValue(v.buffer, seen);
      const name = viewName.call(v);
      out = name === undefined ? new DataView(buf, v.byteOffset, v.byteLength) : new viewCtors[name](buf, v.byteOffset, v.length);
    } else if (kind === 'Map') {
      out = new Map();
      seen.set(v, out);
      // a getter in a value may change the map: what it held at the start is copied
      for (const [k, x] of [...v])
        out.set(cloneValue(k, seen), cloneValue(x, seen));
      return out;
    } else if (kind === 'Set') {
      out = new Set();
      seen.set(v, out);
      for (const x of [...v])
        out.add(cloneValue(x, seen));
      return out;
    } else if (typeof DOMException === 'function' &&
      (v instanceof DOMException || (kind === '' && lh.isBrand(v, DOMException.prototype, 'DOMException')))) {
      out = new DOMException(v.message, v.name);
      if (v.stack !== undefined) {
        Object.defineProperty(out, 'stack', { value: v.stack, writable: true, configurable: true });
      }
    } else if (kind === 'Error') {
      const types = { EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError };
      out = new (types[v.name] || Error)(v.message);
      if (v.stack !== undefined) out.stack = v.stack;

      if (Object.prototype.hasOwnProperty.call(v, 'cause')) {
        seen.set(v, out);
        Object.defineProperty(out, 'cause', { value: cloneValue(v.cause, seen), writable: true, configurable: true });
      }
    } else if (lh.isBlob && lh.isBlob(v)) {
      out = lh.isBrand(v, File.prototype, 'File')
        ? new File([v], v.name, { type: v.type, lastModified: v.lastModified })
        : new Blob([v], { type: v.type });
    }
    // ImageData's fields aren't own properties
    else if (typeof ImageData === 'function' && lh.isBrand(v, ImageData.prototype, 'ImageData')) {
      out = new ImageData(cloneValue(v.data, seen), v.width, v.height, { colorSpace: v.colorSpace || 'srgb' });
    }
    // new reference to the same native pixels
    else if (lh.isVideoFrame && lh.isVideoFrame(v)) out = lh.videoFrameFromState(lh.videoFrameState(v));
    else if (lh.isImageBitmap && lh.isImageBitmap(v)) out = lh.imageBitmapFromState(lh.imageBitmapState(v));
    else if (typeof ReadableStream === 'function' && v instanceof ReadableStream) throw cloneError('ReadableStream');
    // a compiled module: a new object for the same code (V8's serializer; Google Maps sends its wasm over a MessagePort)
    else if (typeof WebAssembly === 'object' && v instanceof WebAssembly.Module) {
      try {
        out = lh.deserialize(lh.serialize(v));
      } catch (e) {
        out = null;
      }

      if (!(out instanceof WebAssembly.Module)) out = v;
    }
    // a MessagePort moves only if it's in the transfer list (structuredClone adds those to seen)
    else if (v.__yhPort) {
      const e = cloneError('MessagePort');
      lh.ro(e, 'message').message = 'A MessagePort could not be cloned because it was not transferred.';
      throw e;
    } else if ((lh.isNode && lh.isNode(v)) ||
      v instanceof WeakMap ||
      v instanceof WeakSet ||
      v instanceof Promise ||
      (lh.collectionProtos !== undefined && lh.collectionProtos.has(proto)) ||
      (typeof WeakRef === 'function' && v instanceof WeakRef)) {
      throw cloneError('#<' + (v.constructor && v.constructor.name || 'Object') + '>');
    } else if (Array.isArray(v)) {
      out = new Array(v.length);
      seen.set(v, out);
      for (const k of Object.keys(v))
        out[k] = cloneValue(v[k], seen);
      return out;
    } else {
      out = {};
      seen.set(v, out);
      for (const k of Object.keys(v))
        out[k] = cloneValue(v[k], seen);
      return out;
    }

    seen.set(v, out);
    return out;
  }

  // prefix: how Chrome names the call in the message, as for its other DOM methods
  lh.cloneMessage = (value, transfer, prefix) => {
    if (transfer && !Array.isArray(transfer) && typeof transfer === 'object') transfer = transfer.transfer;
    if (!transfer && (value === null || (typeof value !== 'object' && typeof value !== 'function' && typeof value !== 'symbol'))) {
      return value;
    }

    const seen = new Map();

    // ports and canvases move: on this thread they stay the same object
    if (Array.isArray(transfer)) {
      for (const x of transfer)
        if (x && (x.__yhPort || (lh.isOffscreenCanvas && lh.isOffscreenCanvas(x)))) seen.set(x, x);
    }

    let out;
    try {
      out = cloneValue(value, seen);
    } catch (e) {
      if (e && e.name === 'DataCloneError' && !global.__yhWorker &&
        typeof e.message === 'string' && !e.message.startsWith('Failed to execute')) {
        throw new DOMException(prefix + e.message, 'DataCloneError');
      }

      throw e;
    }

    lh.detachTransferred(transfer);
    return out;
  };

  global.structuredClone = function structuredClone(value, options = undefined) {
    if (arguments.length === 0) {
      throw new TypeError("Failed to execute 'structuredClone' on 'Window': 1 argument required, but only 0 present.");
    }

    return lh.cloneMessage(value, options ? options.transfer : undefined, "Failed to execute 'structuredClone' on 'Window': ");
  };
})(globalThis);
