/* Litera: the one-page reader that used to live at this address kept its files in this browser. This worker clears them,
   sends open tabs to the site, and goes away. The book is now under read/, with its own worker. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('litera-shell-') || k === 'litera-pages') await caches.delete(k);
  await self.clients.claim();
  for (const c of await self.clients.matchAll({type: 'window'})) c.navigate(c.url).catch(() => {});
  await self.registration.unregister();
})()));
