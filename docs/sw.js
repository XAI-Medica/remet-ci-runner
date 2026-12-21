const APP_CACHE = 'remet-cockpit-shell-v3';
const SHARE_CACHE = 'remet-share-cache-v1';
const SHARE_KEY = '/_shared_payload.json';
const SHELL_ASSETS = [
  './',
  './index.html',
  './app.css',
  './app.js',
  './icon.svg',
  './manifest.webmanifest',
  './guide.html'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k.startsWith('remet-cockpit-shell-') && k !== APP_CACHE).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith((async () => {
      try {
        const formData = await event.request.formData();
        const title = formData.get('title') || '';
        const text = formData.get('text') || '';
        const sharedUrl = formData.get('url') || '';
        const file = formData.get('patch_file');

        let fileName = '';
        let fileContent = '';
        let encodingWarning = '';

        if (file && typeof file.arrayBuffer === 'function') {
          fileName = file.name || 'shared_patch.py';
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          const slice = (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
            ? bytes.subarray(3)
            : bytes;
          try {
            fileContent = new TextDecoder('utf-8', { fatal: true }).decode(slice);
          } catch (e) {
            fileContent = new TextDecoder('utf-8', { fatal: false }).decode(slice);
            encodingWarning = 'У переданому файлі знайдено не-UTF-8 послідовності (перевірте кодування).';
          }
        }

        const payload = {
          ts: Date.now(),
          title: String(title),
          text: String(text),
          url: String(sharedUrl),
          fileName,
          fileContent,
          encodingWarning
        };

        const cache = await caches.open(SHARE_CACHE);
        await cache.put(
          SHARE_KEY,
          new Response(JSON.stringify(payload), {
            headers: { 'Content-Type': 'application/json; charset=utf-8' }
          })
        );
      } catch (err) {}
      return Response.redirect('./index.html?shared=1', 303);
    })());
    return;
  }

  if (event.request.method === 'GET' && url.origin === location.origin) {
    event.respondWith(
      fetch(event.request)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(APP_CACHE).then((c) => c.put(event.request, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match(event.request))
    );
  }
});
