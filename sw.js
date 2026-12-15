// Жылу шағымы: тек өз беттерімізді кэштейміз (желі бірінші), Supabase сұраулары — тек желіден.
const CACHE = 'jilu-v2';
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', 'index.html', 'config.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png']))));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone();
    caches.open(CACHE).then(c => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request)));
});
