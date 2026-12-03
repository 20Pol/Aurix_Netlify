// Envoltura del worker de inferencia (una instancia = un modelo)
export class Detector {
  constructor() {
    this.pend = new Map();
    this.n = 0;
    this.names = [];
    this.ocupado = false;
    this._reiniciarWorker();
  }
  _reiniciarWorker() {
    if (this.w) this.w.terminate();
    this.pend.clear();
    this.w = new Worker(new URL("./worker.js", import.meta.url));
    this.w.onmessage = (e) => {
      const m = e.data, p = this.pend.get(m.id);
      if (!p) return;
      if (m.tipo === "fase") { p.fase && p.fase(m.fase); return; }
      this.pend.delete(m.id);
      m.tipo === "error" ? p.no(new Error(m.error)) : p.si(m);
    };
    // Si el worker muere (p. ej. el teléfono se queda sin memoria con un modelo grande), antes la
    // promesa quedaba esperando para siempre y el cambio de modelo "no hacía nada".
    this.w.onerror = (e) => {
      e.preventDefault && e.preventDefault();
      const err = new Error("el equipo no pudo cargar este modelo (posible falta de memoria)");
      for (const p of this.pend.values()) p.no(err);
      this.pend.clear();
    };
  }
  _pedir(msg, transfer, fase) {
    if (this.cerrado) {
      transfer?.forEach((recurso) => recurso.close?.());
      return Promise.reject(new Error("La sesión de inferencia se cerró"));
    }
    const id = ++this.n;
    return new Promise((si, no) => {
      this.pend.set(id, { si, no, fase });
      this.w.postMessage({ ...msg, id }, transfer || []);
    });
  }
  async cargar({ url, buffer, imgsz, names, sinGPU = false }) {
    this.names = names || [];
    this.imgsz = imgsz;
    // En algunos navegadores/teléfonos ONNX Runtime se queda colgado al crear los hilos WASM.
    // Si la sesión no está lista en 15 s (contados tras descargar el modelo), se reinicia el
    // worker con 1 hilo, que siempre funciona.
    const copia = buffer ? buffer.slice(0) : null;
    let r;
    try {
      r = await new Promise((si, no) => {
        let reloj = null;
        this._pedir({ tipo: "cargar", url, buffer, imgsz, sinGPU }, buffer ? [buffer] : [],
          () => { reloj = setTimeout(() => no(new Error("timeout-hilos")), 15000); })
          .then((x) => { clearTimeout(reloj); si(x); }, (e) => { clearTimeout(reloj); no(e); });
      });
    } catch (e) {
      if (e.message !== "timeout-hilos") throw e;
      console.warn("[Detector] La carga con varios hilos no respondió; reintento con 1 hilo.");
      this._reiniciarWorker();
      // el reintento va directo a CPU con 1 hilo, que funciona en todos los navegadores
      r = await this._pedir({ tipo: "cargar", url, buffer: copia, imgsz, hilos: 1, sinGPU: true }, copia ? [copia] : []);
    }
    if (r.gpuDescartada) {
      // la GPU no sirvió (resultados distintos, error o lentitud): CPU con todos los hilos
      console.warn("[Detector] WebGPU descartada; recargo en CPU con varios hilos.");
      this._reiniciarWorker();
      r = await this._pedir({ tipo: "cargar", url, buffer: copia, imgsz, sinGPU: true }, copia ? [copia] : []);
      this.gpuDescartada = true;
    }
    this.hilos = r.hilos;
    this.proveedor = r.proveedor || "wasm";
    return r;
  }
  // fuente: <video>, <img>, <canvas>, Blob o ImageBitmap
  // En el teléfono lo más caro no es el modelo sino mover el cuadro de 1280x720 al worker y
  // reducirlo allí con la CPU. Por eso el cuadro se reduce aquí, al tamaño de entrada del
  // modelo, con createImageBitmap (lo hace la GPU del navegador) y se envía ya pequeño.
  async detectar(fuente, { conf = 0.35, iou = 0.5, clases = null } = {}) {
    if (fuente instanceof Blob) fuente = await createImageBitmap(fuente); // fotos de "Entrena tu casa"
    const w =fuente.videoWidth || fuente.naturalWidth || fuente.width, h = fuente.videoHeight || fuente.naturalHeight || fuente.height;
    let imagen;
    if (fuente instanceof ImageBitmap) imagen = fuente;
    else {
      const r = Math.min(this.imgsz / w, this.imgsz / h);
      const nw = Math.max(1, Math.round(w * r)), nh = Math.max(1, Math.round(h * r));
      if (Detector.reducir !== false) {
        try { imagen = await createImageBitmap(fuente, { resizeWidth: nw, resizeHeight: nh, resizeQuality: "low" }); }
        catch { Detector.reducir = false; } // navegador sin opciones de tamaño: se reduce en el worker
      }
      if (!imagen) imagen = await createImageBitmap(fuente);
    }
    this.ocupado = true;
    try {
      const r = await this._pedir({ tipo: "detectar", imagen, w, h, conf, iou, clases }, [imagen]);
      r.cajas.forEach((c) => (c.nombre = this.names[c.cls] ?? String(c.cls)));
      return r;
    } finally {
      this.ocupado = false;
    }
  }
  medirCPU(alProgreso) {
    return this._pedir({ tipo: "medirCPU" }, [], alProgreso);
  }
  terminar() {
    this.cerrado = true;
    this.w.terminate();
    for (const pendiente of this.pend.values()) pendiente.no(new Error("La sesión de inferencia se cerró"));
    this.pend.clear();
  }
}
