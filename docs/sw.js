const SHARE_CACHE = 'remet-share-cache-v1';
const SHARE_KEY = '/_shared_payload.json';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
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
          // Strip UTF-8 BOM if present, decode strictly as UTF-8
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
      } catch (err) {
        // Fallback redirect even if parsing failed
      }
      return Response.redirect('./remet-pipeline-cockpit.html?shared=1', 303);
    })());
  }
});
