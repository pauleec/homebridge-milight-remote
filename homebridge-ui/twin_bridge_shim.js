(function(){
  var cfg = window.__HB_TWIN_BOOT__ || {};
  var port = Number(cfg.port || 8588);
  var pubOrig = String(cfg.publicOrigin || '');
  window.__TWIN_PORT__ = port;
  window.__TWIN_ORIGIN__ = pubOrig;
  window.__TWIN_FORCED_SEARCH__ = String(cfg.qStr || '?embed=1&platform=hb&labels=smart');
  window.__TWIN_EMBED_FAST__ = true;

  // 1. Default unspecified wheel/touch listeners to passive
  try {
    var _origAddEv = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function(type, listener, options) {
      if ((type === 'wheel' || type === 'mousewheel' || type === 'touchstart' || type === 'touchmove') && options === undefined) {
        options = { passive: true };
      } else if ((type === 'wheel' || type === 'mousewheel') && typeof options === 'boolean') {
        options = { capture: options, passive: true };
      }
      return _origAddEv.call(this, type, listener, options);
    };
  } catch (_e1) {}

  // 2. Cap embedded pixelRatio at 1 (no rAF monkey-patching!)
  try {
    Object.defineProperty(window, 'devicePixelRatio', { get: function(){ return 1; }, configurable: true });
  } catch (_e2) {}

  var parentOrig = '';
  try { parentOrig = (window.parent && window.parent !== window && window.parent.location) ? window.parent.location.origin : ''; } catch (_) {}

  function hasBinaryExt(urlPath, glbOnly) {
    var clean = String(urlPath || '').split('?')[0].split('#')[0].toLowerCase();
    if (glbOnly) return clean.endsWith('.glb') || clean.endsWith('.bin');
    return clean.endsWith('.glb') || clean.endsWith('.gltf') || clean.endsWith('.bin') ||
           clean.endsWith('.png') || clean.endsWith('.jpg') || clean.endsWith('.jpeg');
  }

  function toRelPath(u) {
    if (typeof u !== 'string' || !u) return null;
    if (u.indexOf('data:') === 0 || u.indexOf('blob:') === 0) return null;
    if (u.charAt(0) === '/') return u;
    if (pubOrig && u.indexOf(pubOrig) === 0) return u.slice(pubOrig.length) || '/';
    if (parentOrig && u.indexOf(parentOrig + '/') === 0) {
      var pRel = u.slice(parentOrig.length);
      if (pRel.indexOf('/api/plugins/') !== 0 && pRel.indexOf('/assets/') !== 0 && pRel.indexOf('/socket.io') !== 0) {
        return pRel;
      }
    }
    if (u.indexOf('://') !== -1) {
      try {
        var parsed = new URL(u);
        if (parsed.pathname.indexOf('/models/') === 0 || parsed.pathname.indexOf('/api/') === 0) {
          return parsed.pathname + (parsed.search || '');
        }
      } catch (_) {}
      return null;
    }
    var trimmed = (u.indexOf('./') === 0) ? u.slice(2) : u;
    return '/' + trimmed;
  }

  var _reqSeq = 1;
  var _pending = new Map();
  var _origFetch = window.fetch.bind(window);

  window.addEventListener('message', function(ev) {
    var d = ev && ev.data;
    if (!d || d.__hbTwinResp !== true) return;
    var p = _pending.get(d.id);
    if (p) {
      _pending.delete(d.id);
      p.resolve(d.res);
    }
  });

  function proxySingleChunk(pathStr, method, bodyStr, binary, offset) {
    return new Promise(function(resolve) {
      if (!window.parent || window.parent === window) {
        return resolve({ ok: false, status: 502, error: 'no parent frame', done: true });
      }
      var id = 'tr_' + (_reqSeq++);
      _pending.set(id, { resolve: resolve });
      window.parent.postMessage({
        __hbTwinReq: true,
        id: id,
        port: port,
        path: pathStr,
        method: method || 'GET',
        body: bodyStr || null,
        binary: Boolean(binary),
        offset: offset || 0
      }, '*');
      setTimeout(function() {
        if (_pending.has(id)) {
          _pending.delete(id);
          resolve({ ok: false, status: 504, error: 'bridge timeout', done: true });
        }
      }, 6000);
    });
  }

  window.fetch = async function(input, init) {
    var rawUrl = (typeof input === 'string') ? input : (input && input.url ? input.url : '');
    var rel = toRelPath(rawUrl);
    if (!rel) return _origFetch(input, init);
    if (rel.indexOf('/models/') === 0) {
      return new Response('{"models":{}}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    var method = (init && init.method) ? init.method : 'GET';
    var body = (init && typeof init.body === 'string') ? init.body : null;
    var r = await proxySingleChunk(rel, method, body, false, 0);
    if ((!r || !r.ok || r.status === 404) && rel.indexOf('/api/remotes/custom-panels') === 0) {
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response((r && r.data) || '{}', { status: (r && r.status) || 200, headers: { 'Content-Type': (r && r.contentType) || 'application/json' } });
  };

  window.EventSource = function() { return { close: function(){}, addEventListener: function(){} }; };
})();
