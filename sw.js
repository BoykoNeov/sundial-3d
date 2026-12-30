/* Service worker: keeps the published page on the device, so that it opens
 * without a signal. It sits at the site root to cover both the entry page and
 * dist/. Everything else, web/ included, goes to the network as usual.
 *
 * The page always opens from the copy, which is instant, and then asks here
 * for a newer version. So releases need no change to this file; raise the
 * number in CACHE only if what is kept, or how, changes. */
const CACHE = 'sundial3d-1';
const PAGE = 'dist/index.html';
const FILES = [PAGE, 'index.html', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const absolute = file => new URL(file, self.registration.scope).href;
// 'no-cache' asks the server whether the browser's own copy is still current.
const fresh = file => new Request(absolute(file), { cache: 'no-cache' });

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await (await caches.open(CACHE)).addAll(FILES.map(fresh));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys())
      if (name.startsWith('sundial3d-') && name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const file = url.origin + url.pathname + (url.pathname.endsWith('/') ? 'index.html' : '');
  if (event.request.method !== 'GET' || !FILES.some(f => absolute(f) === file)) return;
  event.respondWith((async () =>
    await (await caches.open(CACHE)).match(file) || fetch(event.request))());
});

/** Replace the copy if the site has a newer page; tells whether it did. */
async function update() {
  const cache = await caches.open(CACHE);
  const [kept, latest] = await Promise.all([cache.match(absolute(PAGE)), fetch(fresh(PAGE))]);
  // Not the page: an error, or the login page of a public network.
  if (!latest.ok || latest.redirected) return false;
  const text = await latest.clone().text();
  if (!text.includes('<title>Sundial 3D</title>') || (kept && await kept.text() === text)) return false;
  await cache.put(absolute(PAGE), latest);
  await cache.addAll(FILES.filter(f => f !== PAGE).map(fresh)).catch(() => {}); // the page matters most
  return true;
}
self.addEventListener('message', event => {
  if (event.data !== 'check') return;
  event.waitUntil(update().then(
    changed => { if (changed) event.source.postMessage('updated'); },
    () => { /* offline: keep what we have */ }));
});
