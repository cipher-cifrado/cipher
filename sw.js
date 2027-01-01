/* Cipher, sin conexión. Con red sirve siempre la última versión; sin red, la última que se vio.
 * Lo que llega desde el menú «Compartir» se queda en memoria hasta que la página lo recoge: nunca se guarda. */
const CACHE = 'cipher';
const FILES = ['./', 'manifest.webmanifest', 'assets/icono-192.png', 'assets/icono-512.png'];
const shared = new Map(); // cada envío, hasta que lo recoja su página

addEventListener('install', (e) => {
  skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});
addEventListener('activate', (e) => e.waitUntil(clients.claim()));

async function fresh(request, key) {
  const cache = await caches.open(CACHE);
  const network = fetch(request, { cache: 'no-cache' }).then(async (r) => { if (r.ok) await cache.put(key, r.clone()); return r; });
  const saved = await cache.match(key);
  if (!saved) return network;
  const passing = (r) => (r.status >= 500 || r.status === 429 || r.status === 408 ? saved : r); // el servidor tiene un mal rato. Si la página ya no existe (404), que se vea
  const late = new Promise((r) => { setTimeout(r, 4000, saved); }); // red muy lenta: mejor la copia que esperar
  return Promise.race([network.then(passing, () => saved), late]);
}
addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const home = new URL('./', location);
  if (url.origin !== home.origin) return;
  if (e.request.method === 'POST' && url.pathname === home.pathname) {
    e.respondWith((async () => {
      const d = await e.request.formData();
      const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(16).padStart(2, '0')).join('');
      shared.set(id, { files: d.getAll('ficheros').filter((f) => f.size || f.name), text: [d.get('titulo'), d.get('texto'), d.get('enlace')].filter(Boolean).join('\n') });
      return Response.redirect('./?compartido=' + id, 303);
    })());
  } else if (e.request.method === 'GET' && (url.pathname === home.pathname || url.pathname === home.pathname + 'index.html')) e.respondWith(fresh('./', './'));
  else if (e.request.method === 'GET' && FILES.some((f) => new URL(f, location).pathname === url.pathname)) e.respondWith(fresh(e.request, url.pathname));
});
addEventListener('message', (e) => {
  if (!e.data || typeof e.data.compartido !== 'string') return;
  e.ports[0].postMessage(shared.get(e.data.compartido) || { lost: true }); // el navegador para a ratos el trabajador, y lo que tenía se pierde
  shared.delete(e.data.compartido);
});
