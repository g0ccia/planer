/* Planer: Seite selbst immer frisch laden, damit neue Fassungen sofort ankommen.
   Seit 29.12.2026 zusätzlich ohne Internet: Seite, Bibliotheken und Schriften liegen im Cache „planer-seite-1“.
   Einträge und Handschrift kommen ohne Netz aus dem Gerätespeicher (siehe Speicher-Skript in index.html). */
var BOX = "planer-seite-1";
var KERN = ["./", "vendor/supabase.js", "manifest.webmanifest", "icon-rusty-180.png", "icon-rusty-192.png"];
var ROOT = new URL("./", self.registration.scope);

self.addEventListener("install", function (e) {
  self.skipWaiting();
  e.waitUntil(caches.open(BOX).then(function (c) {
    return Promise.all(KERN.map(function (u) {
      var url = new URL(u, ROOT).href;
      return fetch(url, { cache: "reload" }).then(function (r) { if (r.ok) return c.put(url, r); }).catch(function () {});
    }));
  }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k.indexOf("planer-seite-") === 0 && k !== BOX; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function legen(key, r) {
  var k = r.clone();
  return caches.open(BOX).then(function (c) { return c.put(key, k); }).catch(function () {});
}
/* Seite: Netz zuerst; antwortet es in 5 Sekunden nicht, die letzte Fassung */
function seite(e) {
  var key = ROOT.href;
  var netz = fetch(e.request, { cache: "no-store" }).then(function (r) {
    if (r.ok) e.waitUntil(legen(key, r));
    return r;
  });
  e.waitUntil(netz.then(function () {}, function () {}));
  return caches.open(BOX).then(function (c) { return c.match(key); }).catch(function () {}).then(function (alt) {
    if (!alt) return netz.catch(function () { return fetch(e.request); });
    return new Promise(function (ok) {
      var t = setTimeout(function () { ok(alt); }, 5000);
      netz.then(function (r) { clearTimeout(t); ok(r.ok ? r : alt); }, function () { clearTimeout(t); ok(alt); });
    });
  });
}
/* Bibliotheken, Symbole, Schriften: aus dem Cache, im Hintergrund auffrischen */
function beiwerk(e, frisch) {
  return caches.open(BOX).then(function (c) {
    return c.match(e.request.url).then(function (alt) {
      if (alt && !frisch) return alt;
      var netz = fetch(e.request).then(function (r) {
        if (r.ok || r.type === "opaque") e.waitUntil(legen(e.request.url, r));
        return r;
      });
      if (!alt) return netz;
      e.waitUntil(netz.then(function () {}, function () {}));
      return alt;
    });
  }).catch(function () { return fetch(e.request); });
}

self.addEventListener("fetch", function (e) {
  var u;
  if (e.request.method !== "GET") return;
  try { u = new URL(e.request.url); } catch (x) { return; }
  if (e.request.mode === "navigate") {
    if (u.origin === ROOT.origin && (u.pathname === ROOT.pathname || u.pathname === ROOT.pathname + "index.html")) e.respondWith(seite(e));
    else e.respondWith(fetch(e.request, { cache: "no-store" }).catch(function () { return fetch(e.request); }));
    return;
  }
  if (e.request.headers.has("range")) return;
  if (u.hostname === "fonts.gstatic.com") return e.respondWith(beiwerk(e, false));
  if (u.hostname === "fonts.googleapis.com") return e.respondWith(beiwerk(e, true));
  if (u.origin !== ROOT.origin || u.pathname.indexOf(ROOT.pathname) !== 0) return;
  var rel = u.pathname.slice(ROOT.pathname.length);
  if (/^(vendor\/|icon-|manifest\.webmanifest$)/.test(rel)) e.respondWith(beiwerk(e, true));
});
