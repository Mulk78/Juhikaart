// Teenindustöötaja: töötab võrguta ja võtab vastu "Jaga" menüüst saadetud DDD-faile.
const CACHE = 'juhikaart-v3';
const SHELL = ['./', 'index.html', 'style.css', 'core.js', 'vu.js', 'app.js', 'reader.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== 'shared-files').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      const form = await req.formData();
      const files = form.getAll('files');
      const c = await caches.open('shared-files');
      let n = 0;
      for (const f of files) { if (f && f.arrayBuffer) { await c.put('shared/' + (n++) + '/' + encodeURIComponent(f.name), new Response(f)); } }
      return Response.redirect('./?shared=' + n, 303);
    })());
    return;
  }
  if (req.method !== 'GET') return;
  e.respondWith(fetch(req).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return r; }).catch(() => caches.match(req, { ignoreSearch: true })));
});
