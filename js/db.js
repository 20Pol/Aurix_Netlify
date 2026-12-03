// IndexedDB mínimo: fotos del hogar, modelos propios y ajustes
let _db;
function abrir() {
  if (_db) return _db;
  _db = new Promise((ok, no) => {
    const r = indexedDB.open("aurix", 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore("fotos", { keyPath: "id" });
      d.createObjectStore("modelos", { keyPath: "id" });
      d.createObjectStore("kv");
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  return _db;
}
async function tx(store, modo, fn) {
  const d = await abrir();
  return new Promise((ok, no) => {
    const t = d.transaction(store, modo), s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => ok(r && "result" in r ? r.result : undefined);
    t.onerror = () => no(t.error);
  });
}
export const db = {
  todos: (st) => tx(st, "readonly", (s) => s.getAll()),
  get: (st, k) => tx(st, "readonly", (s) => s.get(k)),
  put: (st, v, k) => tx(st, "readwrite", (s) => (k === undefined ? s.put(v) : s.put(v, k))),
  del: (st, k) => tx(st, "readwrite", (s) => s.delete(k)),
};

// Ajustes rápidos en localStorage (calibración, preferencias)
export const prefs = {
  get(k, def) { try { const v = localStorage.getItem("aurix." + k); return v == null ? def : JSON.parse(v); } catch { return def; } },
  set(k, v) { try { localStorage.setItem("aurix." + k, JSON.stringify(v)); } catch {} },
};
