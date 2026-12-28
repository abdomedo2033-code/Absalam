/* Absalam service worker v5 - offline shell + saved study data + cached third-party start-up scripts.
 * Sits next to index.html, registered as 'absalam_sw.js'. Bump VERSION on every deploy.
 * v5 vs v4: MCQs and Book are downloaded on the first open; study data (MCQs, Book, Written, Practical)
 * lives in its own cache that survives VERSION bumps; on every launch each saved data file is checked
 * with the server and replaced only if it changed.
 */
'use strict';

var VERSION = 'absalam-v24';
var DATA = 'absdata-v1';                      /* study data: never deleted on a VERSION bump (name must not start with 'absalam-') */
var SCOPE = self.registration.scope;
var SHELL_KEY = new URL('index.html', SCOPE).href;
var SHELL_SRC = [SCOPE, SHELL_KEY];
var LIBS = [
  'https://telegram.org/js/telegram-web-app.js',
  'https://www.gstatic.com/firebasejs/13.4.0/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/13.4.0/firebase-database-compat.js'
];
var LOCAL = ['absalam_app.js?v=26-34', 'absalam_extras.js?v=26-16', 'absalam_pdffonts.js?v=1'];   /* app code: keep ?v= the same as in index.html */
var PRELOAD = ['absalam_mcqs.js?v=26-33', 'absalam_collect.js?v=26-24'];   /* MCQs + Book, saved on first open: same ?v= rule */
var IS_DATA = /\/absalam_(mcqs|collect|book[a-z0-9_-]*|written|important|images|slides199|xray)\.(js|json)$/i;
var STATIC = /\.(js|css|png|jpe?g|gif|webp|svg|ico|woff2?|webmanifest)$/i;

function wait(p, ms) {                       /* resolves undefined if p fails or takes longer than ms */
  return Promise.race([p.catch(function () {}), new Promise(function (r) { setTimeout(r, ms); })]);
}
function usable(r) { return !!r && (r.ok || r.type === 'opaque'); }
function empty(type) { return new Response('', { status: 200, headers: { 'content-type': type } }); }
function offline() {
  return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<body style="font:16px system-ui;padding:32px;text-align:center"><h2>Offline</h2>' +
    '<p>Open the app once while online so it can be saved for offline use.</p></body>',
    { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
function clean(r) {                          /* a redirected response cannot be served to a navigation */
  if (!r.redirected) return Promise.resolve(r);
  return r.blob().then(function (b) { return new Response(b, { status: r.status, statusText: r.statusText, headers: r.headers }); });
}
function fetchShell() {                      /* revalidates with the server; unchanged page = cheap 304 */
  var i = 0;
  function next() {
    if (i >= SHELL_SRC.length) return Promise.reject(new Error('shell unavailable'));
    return fetch(SHELL_SRC[i++], { cache: 'no-cache' }).then(function (r) { return r.ok ? clean(r) : next(); }, next);
  }
  return next();
}
function fetchLib(u) {                       /* CORS first (no storage padding), opaque as a fallback */
  return fetch(u, { mode: 'cors', credentials: 'omit' }).catch(function () {
    return fetch(u, { mode: 'no-cors', credentials: 'omit' });
  });
}
function cacheLib(c, u) {
  return fetchLib(u).then(function (r) { return usable(r) ? c.put(u, r) : null; });
}
function refreshShell(c, hit) {
  return fetchShell().then(function (r) {
    var a = hit.headers.get('etag'), b = r.headers.get('etag');
    var la = hit.headers.get('last-modified'), lb = r.headers.get('last-modified');
    if ((a && a === b) || (!a && la && la === lb)) { try { r.body.cancel(); } catch (e) {} return; }
    return c.put(SHELL_KEY, r);
  }).catch(function () {});
}

function navigate(e, url) {
  var isShell = url.pathname === new URL(SCOPE).pathname || /\/index\.html$/.test(url.pathname);
  return caches.open(VERSION).then(function (c) {
    return c.match(SHELL_KEY).then(function (hit) {
      if (isShell && hit) { e.waitUntil(refreshShell(c, hit)); return hit; }       /* cache first, update in background */
      var net = isShell ? fetchShell() : fetch(e.request);
      return net.then(function (r) {
        if (isShell) c.put(SHELL_KEY, r.clone()).catch(function () {});
        return r;
      }).catch(function () { return hit || offline(); });
    });
  }).catch(function () { return fetch(e.request).catch(offline); });
}
function sameOrigin(e) {
  var req = e.request;
  return caches.open(VERSION).then(function (c) {
    return c.match(req).then(function (hit) {
      var net = fetch(req).then(function (r) {
        if (r && r.ok && r.status === 200 && r.type === 'basic') c.put(req, r.clone()).catch(function () {});
        return r;
      });
      if (hit) { e.waitUntil(net.catch(function () {})); return hit; }
      return net.catch(function () { return Response.error(); });
    });
  });
}
function prune(c, url) {                     /* drop other ?v= copies of the file the page is using */
  var path = new URL(url).pathname;
  return c.keys().then(function (keys) {
    return Promise.all(keys.map(function (k) {
      if (k.url !== url && new URL(k.url).pathname === path) return c.delete(k);
    }));
  });
}
function putData(c, url, r) { return c.put(url, r).then(function () { return prune(c, url); }); }
function saveData(c, url) {                  /* first save; reuses a copy an older version already downloaded */
  return c.match(url).then(function (hit) {
    if (hit) return;
    return caches.match(url).then(function (old) {
      return old || fetch(url).then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r; });
    }).then(function (r) { return c.put(url, r); });          /* no prune: only the page knows which ?v= is current */
  });
}
function checkData(c, url) {                 /* unchanged = tiny 304, nothing downloaded; changed = replaced */
  return c.match(url).then(function (hit) {
    if (!hit) return;
    var headers = {}, tag = hit.headers.get('etag'), when = hit.headers.get('last-modified');
    if (tag) headers['If-None-Match'] = tag;
    else if (when) headers['If-Modified-Since'] = when;
    return fetch(url, { cache: 'no-store', headers: headers }).then(function (r) {
      if (r.status !== 200) return;
      var t = r.headers.get('etag'), w = r.headers.get('last-modified');
      if ((tag && t === tag) || (!tag && when && w === when)) { try { r.body.cancel(); } catch (e) {} return; }
      return c.put(url, r);
    });
  }).catch(function () {});                  /* offline or interrupted: keep the saved copy */
}
function checkAllData() {                    /* one file at a time, to go easy on phones */
  return caches.open(DATA).then(function (c) {
    return c.keys().then(function (keys) {
      return keys.reduce(function (p, k) { return p.then(function () { return checkData(c, k.url); }); }, Promise.resolve());
    });
  }).catch(function () {});
}
function data(e) {                           /* saved copy first; a new ?v= is downloaded at once */
  var url = e.request.url;
  return caches.open(DATA).then(function (c) {
    return c.match(url).then(function (hit) {
      if (hit) { e.waitUntil(prune(c, url).catch(function () {})); return hit; }
      var older = function () { return c.match(url, { ignoreSearch: true }).then(function (o) { return o || caches.match(url, { ignoreSearch: true }); }); };
      return fetch(e.request).then(function (r) {
        if (r.ok && r.status === 200) { e.waitUntil(putData(c, url, r.clone()).catch(function () {})); return r; }
        return older().then(function (o) { return o || r; });
      }, function () { return older().then(function (o) { return o || Response.error(); }); });
    });
  }).catch(function () { return fetch(e.request); });
}
function lib(e, refresh, ms, type) {         /* cache first; time-boxed network when nothing is saved yet */
  var u = e.request.url;
  return caches.open(VERSION).then(function (c) {
    return c.match(u, { ignoreVary: true }).then(function (hit) {
      if (hit) {
        if (refresh) e.waitUntil(cacheLib(c, u).catch(function () {}));
        return hit;
      }
      return wait(fetchLib(u).then(function (r) {
        if (usable(r)) c.put(u, r.clone()).catch(function () {});
        return r;
      }), ms).then(function (r) { return r || (type ? empty(type) : Response.error()); });
    });
  });
}

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(VERSION).then(function (c) {
      var shell = fetchShell().then(function (r) { return c.put(SHELL_KEY, r); });                 /* required */
      var libs = wait(Promise.all(LIBS.map(function (u) { return cacheLib(c, u).catch(function () {}); })), 8000);   /* best effort */
      var code = wait(Promise.all(LOCAL.map(function (u) { return c.add(new URL(u, SCOPE).href).catch(function () {}); })), 8000);
      var study = wait(caches.open(DATA).then(function (d) {                                       /* MCQs + Book */
        return Promise.all(PRELOAD.map(function (u) { return saveData(d, new URL(u, SCOPE).href).catch(function () {}); }));
      }), 120000);
      return Promise.all([shell, libs, code, study]);
    }).then(function () { return self.skipWaiting(); })
  );
});

function keepOldData() {                     /* move Practical / Written saved by v4 before its cache is deleted */
  return caches.open(DATA).then(function (d) {
    return caches.keys().then(function (names) {
      return Promise.all(names.filter(function (n) { return n !== VERSION && n.indexOf('absalam-') === 0; }).map(function (n) {
        return caches.open(n).then(function (c) {
          return c.keys().then(function (keys) {
            return keys.reduce(function (p, k) {
              if (!IS_DATA.test(new URL(k.url).pathname)) return p;
              return p.then(function () {
                return d.match(k.url, { ignoreSearch: true }).then(function (have) {
                  if (!have) return c.match(k).then(function (r) { return d.put(k.url, r); });
                });
              });
            }, Promise.resolve());
          });
        });
      }));
    });
  }).catch(function () {});
}

self.addEventListener('activate', function (e) {
  e.waitUntil(
    keepOldData().then(function () { return caches.keys(); }).then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== VERSION && k.indexOf('absalam-') === 0) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;                  /* POSTs go straight to the network */
  var url = new URL(req.url), host = url.hostname;

  if (/workers\.dev$/.test(host) && url.origin !== location.origin) {   /* API only — never our own host */
    e.respondWith(fetch(req).catch(function () {
      return new Response(JSON.stringify({ ok: false, offline: true }), { status: 503, headers: { 'content-type': 'application/json' } });
    }));
    return;
  }
  if (req.mode === 'navigate') {
    e.respondWith(navigate(e, url));
    e.waitUntil(checkAllData());                     /* every launch: pick up files you changed */
    return;
  }

  if (url.origin === location.origin) {
    if (/\/sdk\.js$/.test(url.pathname)) return;     /* ad SDK copy: leave to the network */
    if (IS_DATA.test(url.pathname)) e.respondWith(data(e));
    else if (STATIC.test(url.pathname)) e.respondWith(sameOrigin(e));
    return;
  }
  if (host === 'telegram.org' && url.pathname === '/js/telegram-web-app.js') e.respondWith(lib(e, true, 8000));
  else if (host === 'www.gstatic.com' && url.pathname.indexOf('/firebasejs/') === 0) e.respondWith(lib(e, false, 8000));
  else if (host === 'fonts.googleapis.com') e.respondWith(lib(e, true, 3500, 'text/css'));
  else if (host === 'fonts.gstatic.com') e.respondWith(lib(e, false, 3500));
  else if (host === 'libtl.com') e.respondWith(wait(fetch(req), 4000).then(function (r) { return r || empty('application/javascript'); }));
});

self.addEventListener('message', function (e) {
  if (e.data === 'abs-skip-waiting') self.skipWaiting();
});
