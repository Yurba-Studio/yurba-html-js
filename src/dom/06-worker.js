// A worker loads the same files as a page, with an empty document; __yhWorkerInit then adapts the global.
'use strict';
(function (global) {
  const lh = global.__yh;
  const { setTimeout, clearTimeout, setInterval, clearInterval } = lh.ownTimers;
  const defProp = Object.defineProperty;
  const clone = global.__yhClone;

  global.__yhWorkerInit = function (name, isModule) {
    delete global.__yhWorkerInit;

    const shared = name.startsWith('\u0001shared:');
    if (shared) name = name.slice(8);

    const service = name.startsWith('\u0001service:');

    // a worker's fetch skips service workers, and it has no navigator.serviceWorker
    defProp(global, '__yhIsWorker', { value: true, configurable: true });

    const EventTarget = global.EventTarget;
    const MessageEvent = global.MessageEvent;

    const Node = global.Node;
    for (const key of Object.getOwnPropertyNames(global)) {
      let v;
      try {
        v = global[key];
      } catch (e) {
        continue;
      }
      if (typeof v === 'function' && Node && (v === Node || v.prototype instanceof Node)) {
        try {
          delete global[key];
        } catch (e) { }
      }
    }

    for (const key of [
      'document', 'window', 'top', 'parent', 'frames', 'opener', 'frameElement', 'length', 'closed',
      'localStorage', 'sessionStorage', 'alert', 'confirm', 'prompt', 'print', 'open', 'stop', 'focus', 'blur', 'history',
      'screen', 'screenX', 'screenY', 'screenLeft', 'screenTop', 'innerWidth', 'innerHeight', 'outerWidth', 'outerHeight',
      'scrollX', 'scrollY', 'pageXOffset', 'pageYOffset', 'scrollTo', 'scroll', 'scrollBy', 'devicePixelRatio',
      'visualViewport', 'customElements', 'CustomElementRegistry', 'getComputedStyle', 'matchMedia', 'getSelection',
      'Selection', 'Range', 'StaticRange', 'DOMParser', 'XMLSerializer', 'MutationObserver', 'MutationRecord',
      'IntersectionObserver', 'IntersectionObserverEntry', 'ResizeObserver', 'ResizeObserverEntry', 'NodeList',
      'HTMLCollection', 'NamedNodeMap', 'NodeFilter', 'TreeWalker', 'NodeIterator', 'ShadowRoot', 'Image', 'Audio',
      'Option', 'CSSStyleDeclaration', 'StyleSheet', 'CSSStyleSheet', 'StyleSheetList', 'MediaQueryList', 'DOMTokenList',
      'locationbar', 'menubar', 'personalbar', 'scrollbars', 'statusbar', 'toolbar', 'external', 'speechSynthesis',
      'clientInformation', 'status', 'moveTo', 'moveBy', 'resizeTo', 'resizeBy', 'postMessage', 'cancelIdleCallback',
      'requestIdleCallback', 'frameElement', 'styleMedia', 'AudioContext', 'MediaSource', 'offscreenBuffering', 'credentialless',
      'originAgentCluster', 'requestResize', 'webkitRequestAnimationFrame', 'webkitCancelAnimationFrame', 'SVGUnitTypes',
      'VisualViewport', 'Clipboard', 'InputDeviceCapabilities', 'Window'
    ]) {
      try {
        delete global[key];
      } catch (e) { }
    }

    global.requestAnimationFrame = cb => setTimeout(() => cb(performance.now()), 16);
    global.cancelAnimationFrame = id => clearTimeout(id);

    class WorkerGlobalScope extends EventTarget { }
    class DedicatedWorkerGlobalScope extends WorkerGlobalScope { }
    class SharedWorkerGlobalScope extends WorkerGlobalScope { }

    defProp(WorkerGlobalScope, Symbol.hasInstance, { value: o => o === global });
    defProp(DedicatedWorkerGlobalScope, Symbol.hasInstance, { value: o => o === global && !shared });
    defProp(SharedWorkerGlobalScope, Symbol.hasInstance, { value: o => o === global && shared });

    Object.assign(global, { WorkerGlobalScope, DedicatedWorkerGlobalScope, SharedWorkerGlobalScope });

    defProp(global, 'constructor', {
      value: shared ? SharedWorkerGlobalScope : DedicatedWorkerGlobalScope,
      writable: true,
      configurable: true
    });

    class WorkerLocation { }
    class WorkerNavigator { }

    defProp(WorkerLocation, Symbol.hasInstance, { value: o => o === global.location });
    defProp(WorkerNavigator, Symbol.hasInstance, { value: o => o === global.navigator });

    Object.assign(global, { WorkerLocation, WorkerNavigator });

    for (const [k, v] of Object.entries({ self: global, name }))
      defProp(global, k, { value: v, writable: true, configurable: true, enumerable: true });

    defProp(global, Symbol.toStringTag, { value: shared ? 'SharedWorkerGlobalScope' : 'DedicatedWorkerGlobalScope', configurable: true });

    global.importScripts = function (...urls) {
      for (const u of urls) {
        const url = new URL(String(u), global.location.href).href;

        const r = lh.fetch(url, 'GET', undefined, [], { mode: 'script' });

        if (r.error || r.status < 200 || r.status >= 300) {
          throw new DOMException(
            `Failed to execute 'importScripts' on 'WorkerGlobalScope': The script at '${url}' failed to load.`,
            'NetworkError'
          );
        }

        lh.evalScript(lh.utf8Decode(r.body, false, false), url, false);
      }
    };

    global.close = () => lh.workerClose();
    defProp(global, '__yhWorkerError', { value: message => lh.workerError(message, global.location.href, 0), configurable: true });

    const link = clone.link(bytes => lh.workerPostToParent(bytes));
    const post = (message, transfer) => lh.workerPostToParent(link.encode(message, transfer));

    if (service) {
      const scope = name.slice(9);

      class ExtendableEvent extends Event {
        constructor(type, init) {
          super(type, init = lh.evDict(init, new.target));
          this._waits = [];
        }

        waitUntil(p) {
          this._waits.push(Promise.resolve(p));
        }
      }

      class FetchEvent extends ExtendableEvent {
        constructor(type, init) {
          super(type, init = lh.evDict(init, new.target));
          init = init || {};

          this.request = init.request;
          this.clientId = init.clientId || '';
          this.resultingClientId = init.resultingClientId || '';

          this.preloadResponse = Promise.resolve(undefined);
          this.handled = Promise.resolve();
          this._response = null;
        }

        respondWith(p) {
          if (this._response) {
            throw new DOMException(
              "Failed to execute 'respondWith' on 'FetchEvent': The event has already been responded to.",
              'InvalidStateError'
            );
          }

          this._response = Promise.resolve(p);
          this.stopImmediatePropagation && this.stopImmediatePropagation();
        }
      }

      class ExtendableMessageEvent extends ExtendableEvent {
        constructor(type, init) {
          super(type, init = lh.evDict(init, new.target));
          init = init || {};

          lh.ro(this, 'data').data = init.data;
          lh.ro(this, 'source').source = init.source || null;
          lh.ro(this, 'origin').origin = init.origin || '';
          lh.ro(this, 'lastEventId').lastEventId = '';
          lh.ro(this, 'ports').ports = init.ports || [];
        }
      }

      let clientInfo = { id: '', url: '' };

      class Client {
        constructor(info) {
          this.id = info.id;
          lh.ro(this, 'url').url = info.url;
          lh.ro(this, 'type').type = 'window';
          this.frameType = 'top-level';
        }

        postMessage(message, transfer) {
          post({ __yhSW: 'clientmsg', data: message }, transfer);
        }
      }

      class WindowClient extends Client {
        constructor(info) {
          super(info);
          this.focused = true;
          this.visibilityState = 'visible';
        }

        focus() {
          return Promise.resolve(this);
        }

        navigate() {
          return Promise.resolve(null);
        }
      }

      const client = () => new WindowClient(clientInfo);

      class Clients {
        get(id) {
          return Promise.resolve(id === clientInfo.id ? client() : undefined);
        }

        matchAll(options) {
          return Promise.resolve(options && options.type && options.type !== 'window' && options.type !== 'all' ? [] : [client()]);
        }

        claim() {
          post({ __yhSW: 'claim' });
          return Promise.resolve();
        }

        openWindow() {
          return Promise.resolve(null);
        }
      }

      class ServiceWorkerGlobalScope extends WorkerGlobalScope { }
      defProp(ServiceWorkerGlobalScope, Symbol.hasInstance, { value: o => o === global });
      defProp(global, Symbol.toStringTag, { value: 'ServiceWorkerGlobalScope', configurable: true });

      const self_ = {
        scriptURL: global.location.href,
        state: 'activated',
        postMessage() { },
        addEventListener() { },
        removeEventListener() { }
      };

      const registration = {
        scope,
        installing: null,
        waiting: null,
        active: self_,
        navigationPreload: {
          enable: () => Promise.resolve(),
          disable: () => Promise.resolve(),
          setHeaderValue: () => Promise.resolve(),
          getState: () => Promise.resolve({ enabled: false, headerValue: 'true' })
        },
        update: () => Promise.resolve(),
        unregister: () => Promise.resolve(false),
        showNotification: () => Promise.resolve(),
        getNotifications: () => Promise.resolve([]),
        pushManager: {
          getSubscription: () => Promise.resolve(null),
          subscribe: () => Promise.reject(new DOMException('Push is not supported', 'NotSupportedError')),
          permissionState: () => Promise.resolve('denied')
        },
        addEventListener() { },
        removeEventListener() { },
      };

      Object.assign(global, {
        ExtendableEvent,
        FetchEvent,
        ExtendableMessageEvent,
        Client,
        WindowClient,
        Clients,
        ServiceWorkerGlobalScope
      });

      for (const [k, v] of Object.entries({
        registration,
        clients: new Clients(),
        serviceWorker: self_,
        skipWaiting: () => Promise.resolve()
      })) {
        defProp(global, k, { value: v, writable: true, configurable: true, enumerable: true });
      }

      for (const type of [
        'install', 'activate', 'fetch', 'message', 'messageerror',
        'push', 'sync', 'notificationclick', 'notificationclose'
      ]) {
        let handler = null;

        defProp(global, 'on' + type, {
          get: () => handler,
          set: v => {
            handler = typeof v === 'function' ? v : null;
          },
          configurable: true,
          enumerable: true
        });
      }

      const extendable = ev => {
        lh.dispatch(global, ev);
        return Promise.all(ev._waits);
      };

      const lifecycle = () => {
        extendable(new ExtendableEvent('install'))
          .then(() => {
            post({ __yhSW: 'state', state: 'installed' });
            post({ __yhSW: 'state', state: 'activating' });
            return extendable(new ExtendableEvent('activate'));
          })
          .then(() => post({ __yhSW: 'state', state: 'activated' }),
            e => post({ __yhSW: 'state', state: 'redundant', error: String(e && e.message || e) }));
      };

      // bodies on their way to the page, by request
      const bodyReaders = new Map();

      const respond = (id, r) => {
        if (!(r instanceof Response)) {
          post({ __yhSW: 'response', id, error: true });
          return;
        }

        if (r.type === 'error') {
          post({ __yhSW: 'response', id, error: true });
          return;
        }

        const headers = [];
        r.headers.forEach((v, k) => headers.push([k, v]));

        const head = {
          status: r.status,
          statusText: r.statusText,
          url: r.url,
          redirected: r.redirected,
          type: r.type,
          headers,
          body: null
        };

        if (r._stream && !r.bodyUsed) {
          // the page gets the head at once and the body as it comes: an event stream has no end
          let reader;
          try {
            reader = r.body.getReader();
          } catch (e) {
            post({ __yhSW: 'response', id, error: true });
            return;
          }

          bodyReaders.set(id, reader);
          post({ __yhSW: 'response', id, response: head, streamed: true });

          const step = () => reader.read().then(({ value, done }) => {
            if (!bodyReaders.has(id)) return;

            if (!done) {
              post({ __yhSW: 'chunk', id, data: value });
              step();
              return;
            }

            bodyReaders.delete(id);
            post({ __yhSW: 'chunk', id, end: true });
          }).catch(() => {
            if (bodyReaders.delete(id)) post({ __yhSW: 'chunk', id, end: true, error: true });
          });

          step();
          return;
        }

        r.arrayBuffer().then(body => {
          head.body = new Uint8Array(body);
          post({ __yhSW: 'response', id, response: head });
        }, () => post({ __yhSW: 'response', id, error: true }));
      };

      global.__yhWorkerMessage = bytes => {
        let m;
        let ports = [];

        try {
          const r = link.receive(bytes);
          m = r && r.data;
          ports = r ? r.ports : [];
        } catch (e) {
          lh.dispatch(global, new MessageEvent('messageerror'));
          return;
        }

        if (!m || !m.__yhSW) return;

        switch (m.__yhSW) {
          case 'init':
            clientInfo = m.client || clientInfo;
            if (m.mode === 'install') lifecycle();
            break;

          case 'fetch': {
            const q = m.request;

            let req;
            try {
              const init = {
                method: q.method,
                headers: q.headers,
                credentials: q.credentials,
                cache: q.cache,
                redirect: q.redirect
              };

              if (q.mode && q.mode !== 'navigate') lh.ro(init, 'mode').mode = q.mode;
              if (q.body && q.method !== 'GET' && q.method !== 'HEAD') init.body = q.body;

              req = new Request(q.url, init);
            } catch (e) {
              post({ __yhSW: 'response', id: m.id, fallback: true });
              break;
            }

            const ev = new FetchEvent('fetch', { request: req, clientId: clientInfo.id, cancelable: true });
            lh.dispatch(global, ev);

            if (!ev._response) {
              post({ __yhSW: 'response', id: m.id, fallback: true });
              break;
            }

            ev._response.then(r => respond(m.id, r), () => post({ __yhSW: 'response', id: m.id, error: true }));
            break;
          }

          case 'cancel': {
            const reader = bodyReaders.get(m.id);
            bodyReaders.delete(m.id);
            if (reader) reader.cancel().catch(() => { });
            break;
          }

          case 'message':
            lh.dispatch(global, new ExtendableMessageEvent('message', {
              data: m.data,
              source: client(),
              origin: new URL(clientInfo.url || global.location.href).origin,
              ports
            }));
            break;
        }
      };

      return;
    }

    // connect fires after the script runs and before the page's first message
    let port = null;
    let connected = false;

    const connect = () => {
      if (connected) return;

      connected = true;
      lh.dispatch(global, new MessageEvent('connect', { data: '', ports: [port], source: port }));
    };

    if (shared) {
      port = new EventTarget();
      port.onmessage = null;
      port.onmessageerror = null;
      port.postMessage = post;
      port.start = () => { };
      port.close = () => { };
      setTimeout(connect, 0);
    } else {
      global.postMessage = post;
      // encoded transforms (17-webrtc): RTCRtpScriptTransformer and onrtctransform
      if (lh.rtcWorkerInit && !name.startsWith('\u0001audioworklet:')) lh.rtcWorkerInit();
    }

    for (const type of [
      'message', 'messageerror', 'connect', 'error', 'unhandledrejection',
      'rejectionhandled', 'languagechange', 'online', 'offline'
    ]) {
      if (!Object.getOwnPropertyDescriptor(global, 'on' + type)) {
        let handler = null;

        defProp(global, 'on' + type, {
          get: () => handler,
          set: v => {
            handler = typeof v === 'function' ? v : null;
          },
          configurable: true,
          enumerable: true
        });
      }
    }

    global.__yhWorkerMessage = bytes => {
      if (port) connect();

      const target = port || global;

      let m;

      try {
        m = link.receive(bytes);
      } catch (e) {
        lh.dispatch(target, new MessageEvent('messageerror'));
        return;
      }

      if (!m) return;

      // a page's RTCRtpScriptTransform for this worker: an rtctransform event, not a message
      const d = m.data;
      if (lh.rtcTransformArrived && d && typeof d === 'object' && d[lh.rtcTransformKey] === 1) {
        lh.rtcTransformArrived(d);
        return;
      }

      lh.dispatch(target, new MessageEvent('message', { data: m.data, ports: m.ports }));
    };

    if (name.startsWith('\u0001audioworklet:')) audioWorkletScope(+name.slice(14));
  };

  function audioWorkletScope(rate) {
    const EventTarget = global.EventTarget;
    const MessageEvent = global.MessageEvent;
    const send = (m) => lh.workerPostToParent(lh.serialize(m));

    for (const k of ['postMessage', 'onmessage', 'onmessageerror', 'close', 'importScripts', 'self', 'location', 'navigator', 'name']) {
      try {
        delete global[k];
      } catch (e) { }
    }

    let frame = 0;
    let time = 0;

    defProp(global, 'sampleRate', { get: () => rate, configurable: true, enumerable: true });
    defProp(global, 'currentFrame', { get: () => frame, configurable: true, enumerable: true });
    defProp(global, 'currentTime', { get: () => time, configurable: true, enumerable: true });
    defProp(global, Symbol.toStringTag, { value: 'AudioWorkletGlobalScope', configurable: true });

    class WorkletPort extends EventTarget {
      constructor(node) {
        super();
        this._node = node;
        this.onmessage = null;
        this.onmessageerror = null;
      }

      postMessage(data) {
        send({ t: 'port', node: this._node, data });
      }

      start() { }
      close() { }
    }

    let pendingPort = null;

    class AudioWorkletProcessor {
      constructor() {
        if (!pendingPort) {
          throw lh.bindingError(TypeError, "Failed to construct 'AudioWorkletProcessor': ", "Illegal invocation");
        }

        this._port = pendingPort;
        pendingPort = null;
      }

      get port() { return this._port; }
    }

    const registered = new Map();
    const processors = new Map();
    global.AudioWorkletProcessor = AudioWorkletProcessor;

    global.registerProcessor = function (pname, ctor) {
      pname = String(pname);
      if (!pname) {
        throw new DOMException(
          "Failed to execute 'registerProcessor' on 'AudioWorkletGlobalScope': The processor name cannot be empty.",
          'NotSupportedError'
        );
      }

      if (registered.has(pname)) {
        throw new DOMException(
          `Failed to execute 'registerProcessor' on 'AudioWorkletGlobalScope': An AudioWorkletProcessor with name:"${pname}" is already registered.`,
          'NotSupportedError'
        );
      }

      if (typeof ctor !== 'function' || !ctor.prototype) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'registerProcessor' on 'AudioWorkletGlobalScope': ",
          "The provided callback is not a function."
        );
      }

      const descriptors = [];

      const pd = ctor.parameterDescriptors;

      if (pd !== undefined && pd !== null) {
        for (const d of pd) {
          descriptors.push({
            name: String(d.name),
            defaultValue: d.defaultValue === undefined ? 0 : +d.defaultValue,
            minValue: d.minValue === undefined ? -3.4028234663852886e38 : +d.minValue,
            maxValue: d.maxValue === undefined ? 3.4028234663852886e38 : +d.maxValue,
            automationRate: d.automationRate === 'k-rate' ? 'k-rate' : 'a-rate'
          });
        }
      }

      registered.set(pname, { ctor, descriptors });
      send({ t: 'registered', name: pname, descriptors });
    };

    global.__yhWorkerMessage = (bytes) => {
      let m;
      try {
        m = lh.deserialize(bytes);
      } catch (e) {
        return;
      }

      if (m.t === 'module') {
        try {
          lh.evalScript(m.source, m.url, true);
        } catch (e) {
          send({ t: 'loaded', id: m.id, error: String(e) });
          return;
        }

        // a module runs after its imports, so answer after this task's jobs
        Promise.resolve().then(() => Promise.resolve()).then(() => send({ t: 'loaded', id: m.id }));
      } else if (m.t === 'create') {
        const r = registered.get(m.name);
        if (!r) {
          send({ t: 'procerror', node: m.node, message: 'no processor ' + m.name });
          return;
        }

        pendingPort = new WorkletPort(m.node);

        try {
          const proc = new r.ctor(m.options);
          processors.set(m.node, { proc, names: r.descriptors.map((d) => d.name) });
        } catch (e) {
          send({ t: 'procerror', node: m.node, message: String(e && e.message || e) });
        }

        pendingPort = null;
      } else if (m.t === 'port') {
        const p = processors.get(m.node);
        if (p) lh.dispatch(p.proc.port, new MessageEvent('message', { data: m.data }));
      }
    };

    // returns [keep alive, outputs as ArrayBuffers per output and channel]
    lh.workletProcess = function (node, f, t, ins, params, outs) {
      frame = f;
      time = t;

      const p = processors.get(node);
      if (!p) return [true, []];

      const inputs = ins.map((chs) => chs.map((b) => new Float32Array(b)));

      const outputs = outs.map((n) => {
        const a = [];

        for (let c = 0; c < n; c++)
          a.push(new Float32Array(128));

        return a;
      });

      const parameters = {};
      for (let i = 0; i < p.names.length; i++)
        parameters[p.names[i]] = new Float32Array(params[i] || new ArrayBuffer(4));

      let alive = false;

      try {
        alive = !!p.proc.process(inputs, outputs, parameters);
      } catch (e) {
        send({ t: 'procerror', node, message: String(e && e.message || e) });
        processors.delete(node);
        return [false, []];
      }

      // a processor that returned false keeps running while its inputs get data
      if (!alive) alive = ins.some((chs) => chs.length > 0);

      return [alive, outputs.map((chs) => chs.map((a) => a.buffer))];
    };
  }

  // CSP without 'unsafe-eval'
  lh.docInit(() => {
    if (!lh.csp('eval', false)) {
      const refuse = () => {
        lh.csp('eval', true);
        throw new EvalError('Code generation from strings disallowed for this context');
      };

      const evalFn = {
        eval(x) {
          if (typeof x !== 'string') return x;
          refuse();
        }
      }.eval;

      defProp(global, 'eval', { value: evalFn, writable: true, configurable: true });

      const kinds = [
        Function,
        Object.getPrototypeOf(function* () { }).constructor,
        Object.getPrototypeOf(async function () { }).constructor,
        Object.getPrototypeOf(async function* () { }).constructor
      ];

      for (const F of kinds) {
        const blocked = function () { refuse(); };
        defProp(blocked, 'name', { value: F.name });
        blocked.prototype = F.prototype;
        defProp(F.prototype, 'constructor', { value: blocked, writable: true, configurable: true });

        if (F === Function) defProp(global, 'Function', { value: blocked, writable: true, configurable: true });
      }
    }
  });
})(globalThis);
