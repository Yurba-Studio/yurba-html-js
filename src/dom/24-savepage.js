// Save page as: the document as static HTML for the browser's Save dialog. Scripts and event handlers are left out, so
// the file shows the page as it was; form fields keep what was typed (not passwords). "Complete" also lists the files
// the page draws with (style sheets, images, icons, url() in CSS) under names in filesDir, and points the HTML at them;
// the browser fetches those and rewrites the style sheets it fetched. Anything else gets an absolute URL.
'use strict';
(function (global) {
  if (!global.document) return;

  const lh = global.__yh;

  const JS_TYPES = /^(|module|text\/(java|ecma|j|live)script(1\.[0-5])?|application\/(x-)?(java|ecma)script)$/i;
  const DROP_LINKS = /(^|\s)(preload|modulepreload|prefetch|prerender|preconnect|dns-prefetch)(\s|$)/i;
  const ICON_LINKS = /(^|\s)(icon|apple-touch-icon(-precomposed)?|mask-icon)(\s|$)/i;
  const XLINK = 'http://www.w3.org/1999/xlink';

  function savePage(complete, filesDir) {
    const doc = global.document;
    const base = doc.baseURI || global.location.href;

    // also ( ) ' so the path stays whole in an unquoted url()
    const enc = (v) => encodeURIComponent(v).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    const dir = enc(String(filesDir || ''));

    const resources = [];
    const byUrl = new Map();
    const names = new Set();

    const absolute = (u, from) => {
      u = String(u).trim();
      if (!u || u[0] === '#') return u;

      try {
        return new URL(u, from || base).href;
      } catch (e) {
        return u;
      }
    };

    const fileName = (url, kind) => {
      let n = '';
      try {
        n = decodeURIComponent(new URL(url).pathname.split('/').pop());
      } catch (e) { }

      n = n.replace(/[^\w.-]+/g, '_').replace(/^[._]+/, '') || (kind === 'css' ? 'style' : 'file');

      let dot = n.lastIndexOf('.');
      if (kind === 'css' && !/\.css$/i.test(n)) {
        n += '.css';
        dot = n.lastIndexOf('.');
      }

      let stem = dot > 0 ? n.slice(0, dot) : n;
      let ext = dot > 0 ? n.slice(dot) : '';
      stem = stem.slice(0, 60);
      ext = ext.slice(0, 12);

      let name = stem + ext;
      for (let i = 1; names.has(name.toLowerCase()); i++)
        name = stem + '-' + i + ext;

      names.add(name.toLowerCase());
      return name;
    };

    // the URL the saved file uses for a resource
    const local = (u, kind, from) => {
      const abs = absolute(u, from);
      if (!complete || !/^(https?|blob):/i.test(abs)) return abs;

      const hash = abs.indexOf('#');
      const url = hash < 0 ? abs : abs.slice(0, hash);

      let r = byUrl.get(url);
      if (!r) {
        r = { url, name: fileName(url, kind), kind };
        byUrl.set(url, r);
        resources.push(r);
      } else if (kind === 'css') r.kind = 'css';

      return dir + '/' + enc(r.name) + (hash < 0 ? '' : abs.slice(hash));
    };

    // a candidate's URL is everything up to a space, commas in it included; commas at its end finish the candidate, and
    // so does one after the descriptors, outside parentheses
    const srcset = (v) => {
      v = String(v);
      const out = [];
      for (let i = 0; i < v.length;) {
        const m = /^[\s,]*([^\s,]\S*)/.exec(v.slice(i));
        if (!m) break;

        i += m[0].length;
        const url = m[1].replace(/,+$/, '');
        const start = i;

        if (url.length === m[1].length) {
          for (let depth = 0; i < v.length && (depth || v[i] !== ','); i++) {
            if (v[i] === '(') depth++;
            else if (v[i] === ')' && depth) depth--;
          }
        }

        const rest = v.slice(start, i).trim();
        out.push(local(url, 'res') + (rest ? ' ' + rest : ''));
      }

      return out.join(', ');
    };

    // CSS escapes, read and written
    const unescape = (s) => s.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|\s)?|(\r\n|[\s\S]))/gi, (all, hex, c) => {
      if (hex === undefined) return /^[\r\n\f]/.test(c) ? '' : c;

      const n = parseInt(hex, 16);
      return n && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\ufffd';
    });

    const quoted = (s, q) => q +
      s.replace(/[\\\n\r\f]/g, c => (c === '\\' ? '\\\\' : '\\' + c.charCodeAt(0).toString(16) + ' ')).replaceAll(q, '\\' + q) +
      q;

    // one pass, so a URL already made local isn't read again; other strings are skipped whole (url( in content: "")
    const cssUrls = (text) => String(text).replace(
      /\/\*[\s\S]*?\*\/|(@import\s+)?(?:(["'])((?:\\[\s\S]|(?!\2)[^\\])*)\2|url\(\s*(?:(["'])((?:\\[\s\S]|(?!\4)[^\\])*)\4|((?:\\[\s\S]|[^"'()\\\s])*))\s*\))/gi,
      (all, imp, q, str, uq, inQuotes, bare) => {
        if (str !== undefined) return imp ? imp + quoted(local(unescape(str), 'css'), q) : all;

        const raw = uq ? inQuotes : bare;
        if (raw === undefined) return all;

        const u = unescape(raw).trim();
        if (!u || /^(data|about|javascript):/i.test(u) || u[0] === '#') return all;

        const url = local(u, imp ? 'css' : 'res');
        return (imp || '') + 'url(' + (uq || /[\s"'()\\]/.test(url) ? quoted(url, uq || '"') : url) + ')';
      });

    const rulesText = (sheet) => {
      try {
        return Array.from(sheet.cssRules, r => r.cssText).join('\n');
      } catch (e) {
        return '';
      }
    };

    const root = doc.documentElement;
    if (!root) return JSON.stringify({ html: '', resources: [], type: doc.contentType || '' });

    const clone = root.cloneNode(true);
    const from = [root, ...root.querySelectorAll('*')];
    const to = [clone, ...clone.querySelectorAll('*')];
    const drop = [];

    for (let i = 0; i < to.length; i++) {
      const s = from[i];
      const d = to[i];
      if (!d) break;

      const tag = d.localName;
      for (const a of Array.from(d.attributes)) {
        if (/^on/i.test(a.name)) d.removeAttribute(a.name);
      }

      if (d.hasAttribute('style')) d.setAttribute('style', cssUrls(d.getAttribute('style')));

      if (d.namespaceURI === 'http://www.w3.org/2000/svg') {
        for (const name of ['href', 'xlink:href']) {
          const v = d.getAttribute(name);
          if (v === null || v[0] === '#') continue;
          const url = tag === 'image' || tag === 'use' || tag === 'feImage' ? local(v, 'res') : absolute(v);
          if (name === 'href') d.setAttribute(name, url);
          else d.setAttributeNS(XLINK, name, url);
        }
        continue;
      }

      switch (tag) {
        case 'script':
          if (JS_TYPES.test((d.getAttribute('type') || '').trim())) drop.push(d);
          else if (d.hasAttribute('src')) d.setAttribute('src', absolute(d.getAttribute('src')));
          break;

        case 'base':
          drop.push(d);
          break;

        case 'meta': {
          const eq = (d.getAttribute('http-equiv') || '').toLowerCase();
          if (d.hasAttribute('charset') || eq === 'content-type' || eq === 'refresh' || eq === 'content-security-policy') drop.push(d);
          break;
        }

        case 'link': {
          const rel = d.getAttribute('rel') || '';
          const href = d.getAttribute('href');

          if (DROP_LINKS.test(rel)) drop.push(d);
          else if (href === null) break;
          else if (/(^|\s)stylesheet(\s|$)/i.test(rel)) {
            d.setAttribute('href', local(href, 'css'));
            d.removeAttribute('integrity');
          } else d.setAttribute('href', ICON_LINKS.test(rel) ? local(href, 'res') : absolute(href));
          break;
        }

        case 'style': {
          let text = d.textContent;
          // CSS-in-JS libraries fill an empty <style> through insertRule
          if (!text.trim() && s.sheet) text = rulesText(s.sheet);
          d.textContent = cssUrls(text);
          break;
        }

        case 'img':
          if (d.hasAttribute('src')) d.setAttribute('src', local(d.getAttribute('src'), 'res'));
          if (d.hasAttribute('srcset')) d.setAttribute('srcset', srcset(d.getAttribute('srcset')));
          d.removeAttribute('loading');
          break;

        case 'source':
          if (d.hasAttribute('srcset')) d.setAttribute('srcset', srcset(d.getAttribute('srcset')));
          if (d.hasAttribute('src')) d.setAttribute('src', absolute(d.getAttribute('src')));
          break;

        case 'input': {
          const type = (d.getAttribute('type') || '').toLowerCase();
          if (type === 'image' && d.hasAttribute('src')) d.setAttribute('src', local(d.getAttribute('src'), 'res'));
          if (type === 'checkbox' || type === 'radio') {
            if (s.checked) d.setAttribute('checked', '');
            else d.removeAttribute('checked');
          } else if (type !== 'password' && type !== 'file' && type !== 'image') d.setAttribute('value', s.value);
          break;
        }

        case 'textarea':
          d.textContent = s.value;
          break;

        case 'option':
          if (s.selected) d.setAttribute('selected', '');
          else d.removeAttribute('selected');
          break;

        case 'video':
          if (d.hasAttribute('poster')) d.setAttribute('poster', local(d.getAttribute('poster'), 'res'));
          if (d.hasAttribute('src')) d.setAttribute('src', absolute(d.getAttribute('src')));
          break;

        case 'body':
        case 'table':
        case 'td':
        case 'th':
          if (d.hasAttribute('background')) d.setAttribute('background', local(d.getAttribute('background'), 'res'));
          break;

        case 'a':
        case 'area':
          if (d.hasAttribute('href') && !/^\s*(#|javascript:)/i.test(d.getAttribute('href'))) {
            d.setAttribute('href', absolute(d.getAttribute('href')));
          }
          break;

        case 'form':
          if (d.hasAttribute('action')) d.setAttribute('action', absolute(d.getAttribute('action')));
          break;

        case 'iframe':
        case 'frame':
        case 'audio':
        case 'track':
        case 'embed':
          if (d.hasAttribute('src')) d.setAttribute('src', absolute(d.getAttribute('src')));
          break;

        case 'object':
          if (d.hasAttribute('data')) d.setAttribute('data', absolute(d.getAttribute('data')));
          break;
      }
    }

    for (const d of drop)
      d.remove();

    let head = clone.querySelector('head');
    if (!head) {
      head = doc.createElement('head');
      clone.insertBefore(head, clone.firstChild);
    }

    const meta = doc.createElement('meta');
    meta.setAttribute('charset', 'utf-8');
    head.insertBefore(meta, head.firstChild);

    // sheets a script built with new CSSStyleSheet()
    for (const sheet of Array.from(doc.adoptedStyleSheets || [])) {
      const style = doc.createElement('style');
      style.textContent = cssUrls(rulesText(sheet));
      head.appendChild(style);
    }

    let out = '';
    const dt = doc.doctype;
    if (dt) {
      out = '<!DOCTYPE ' + dt.name + (dt.publicId ? ' PUBLIC "' + dt.publicId + '"' : '') +
        (dt.systemId ? (dt.publicId ? '' : ' SYSTEM') + ' "' + dt.systemId + '"' : '') + '>\n';
    }

    const page = String(global.location.href);
    // Chrome's mark, which also tells Windows where the file came from
    out += '<!-- saved from url=(' + String(page.length).padStart(4, '0') + ')' + page.replace(/--/g, '%2D%2D') + ' -->\n';
    out += clone.outerHTML;

    return JSON.stringify({ html: out, resources, type: doc.contentType || 'text/html', url: page });
  }

  lh.savePage = (complete, filesDir) => {
    try {
      return savePage(!!complete, filesDir);
    } catch (e) {
      return JSON.stringify({ error: String(e && e.stack || e) });
    }
  };
})(globalThis);
