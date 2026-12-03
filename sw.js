// Service worker: guarda la app y los modelos para que funcione sin internet.
const V = "aurix-v13"; // subir al cambiar archivos: así los teléfonos reciben la versión nueva
const BASE = ["./", "index.html", "css/app.css?v=11", "manifest.webmanifest", "js/app.js?v=11", "js/asistente.js", "js/clases.js", "js/db.js",
  "js/detector.js", "js/distancia.js", "js/entrenar.js", "js/voz.js", "js/worker.js", "vendor/ort.wasm.min.js",
  "vendor/ort-wasm-simd-threaded.wasm", "vendor/ort-wasm-simd-threaded.mjs", "vendor/jszip.min.js",
  "fonts/atkinson-hyperlegible-latin-400-normal.woff2", "fonts/atkinson-hyperlegible-latin-700-normal.woff2",
  "icons/icon-192.png", "models/catalogo.json", "models/hogar-yoloe26n-416.onnx"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(BASE)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  // primero caché; si no está, red y se guarda (así el etiquetador y el modelo COCO quedan offline tras usarlos)
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request).then((res) => {
    if (res.ok && new URL(e.request.url).origin === location.origin) { const cp = res.clone(); caches.open(V).then((c) => c.put(e.request, cp)); }
    return res;
  })));
});
