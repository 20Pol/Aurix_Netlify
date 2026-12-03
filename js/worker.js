// Worker de inferencia: carga un modelo YOLO en ONNX y devuelve cajas.
// Sirve para YOLOv8 / YOLO11 / YOLO26 / YOLOE exportados con Ultralytics:
//   salida [1, 4+nc, N] (cx,cy,w,h + puntajes)  ->  se aplica NMS aquí
//   salida [1, N, 6]    (x1,y1,x2,y2,score,cls) ->  modelos end-to-end (sin NMS)
// Si el navegador tiene WebGPU y está la versión de ONNX Runtime con WebGPU en vendor/, la inferencia
// corre en la tarjeta gráfica (equivalente web de CUDA: 5-10x más rápido). Si no, WASM en CPU.
// ONNX Runtime se carga con el primer "cargar": si se pide solo CPU se usa la versión WASM pura,
// que es más liviana y no arrastra el código de WebGPU.
let conWebGPU = false, ortListo = false, gpuDescartada = false;
function cargarORT(sinGPU) {
  if (ortListo) return;
  ortListo = true;
  if (!sinGPU && self.navigator && navigator.gpu) {
    try { importScripts("../vendor/ort.webgpu.min.js"); conWebGPU = true; } catch { /* no está: se usa WASM */ }
  }
  if (!conWebGPU) importScripts("../vendor/ort.wasm.min.js");
  ort.env.wasm.wasmPaths = new URL("../vendor/", self.location).href;
  // la mitad de los núcleos lógicos (los otros quedan para cámara, voz y dibujo), entre 1 y 8
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) >> 1)) : 1;
}

let sesion = null, imgsz = 416, nombreIn = "images", canvas = null, ctx = null, proveedor = "wasm";

// Intenta usar la GPU y COMPRUEBA que da los mismos números que la CPU. En algunos Android
// (GPUs Mali/Adreno/PowerVR) WebGPU compila pero devuelve basura o NaN: la app "funciona" pero
// no reconoce nada. Si no coinciden, si falla o si tarda demasiado, se usa la CPU (WASM).
async function probarWebGPU(buf, sz) {
  ort.env.webgpu.powerPreference = "high-performance"; // portátiles con dos GPU: la dedicada
  if (!(await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }).catch(() => null))) return null;
  // Con GPU la CPU casi no trabaja: 1 hilo evita el arranque de hilos WASM, que en algunos
  // navegadores se cuelga (y la sesión de comprobación en CPU también lo usa).
  ort.env.wasm.numThreads = 1;
  const entrada = () => {
    const f = new Float32Array(3 * sz * sz); let x = 12345;
    for (let i = 0; i < f.length; i++) { x = (x * 1103515245 + 12345) >>> 0; f[i] = (x >>> 8) / 16777216; }
    return new ort.Tensor("float32", f, [1, 3, sz, sz]);
  };
  const gpu = await ort.InferenceSession.create(buf, { executionProviders: ["webgpu"], graphOptimizationLevel: "all" });
  const outG = (await gpu.run({ [gpu.inputNames[0]]: entrada() }))[gpu.outputNames[0]].data;
  const cpu = await ort.InferenceSession.create(buf, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
  const outC = (await cpu.run({ [cpu.inputNames[0]]: entrada() }))[cpu.outputNames[0]].data;
  cpu.release && cpu.release();
  if (parecidas(outG, outC)) return gpu;
  console.warn("[worker] WebGPU da resultados distintos a la CPU en este equipo: uso CPU.");
  gpu.release && gpu.release();
  return null;
}

// compara las salidas ordenadas (así no importa si la GPU ordena distinto los candidatos)
function parecidas(a, b) {
  if (a.length !== b.length) return false;
  const A = Float32Array.from(a).sort(), B = Float32Array.from(b).sort();
  let dif = 0, mag = 0;
  for (let i = 0; i < A.length; i++) {
    if (!Number.isFinite(A[i]) || !Number.isFinite(B[i])) return false;
    dif += Math.abs(A[i] - B[i]); mag += Math.abs(B[i]);
  }
  return mag > 0 && dif <= 0.03 * mag;
}

const conLimite = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("WebGPU tardó demasiado")), ms))]);

async function crearSesion(buf, sz, sinGPU) {
  if (conWebGPU && !sinGPU) {
    try {
      // en teléfonos la primera compilación de la GPU puede tardar; 30 s como máximo
      const s = await conLimite(probarWebGPU(buf, sz), 30000);
      if (s) { proveedor = "webgpu"; return s; }
    } catch (e) { console.warn("[worker] WebGPU no disponible, uso CPU:", e); }
    // La prueba de la GPU dejó WASM con 1 solo hilo y eso ya no se puede cambiar en este worker.
    // Se avisa a la página para que abra un worker nuevo solo con CPU y TODOS sus hilos.
    gpuDescartada = true;
  }
  proveedor = "wasm";
  self.postMessage({ tipo: "fase", id: idCarga, fase: "sesion" }); // desde aquí corre el reloj de los hilos
  return ort.InferenceSession.create(buf, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
}

let idCarga = 0;
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.tipo === "cargar") {
      cargarORT(m.sinGPU);
      if (m.hilos) ort.env.wasm.numThreads = m.hilos; // reintento con menos hilos
      idCarga = m.id;
      const buf = m.buffer || await (await fetch(new URL(m.url, self.location.href))).arrayBuffer();
      imgsz = m.imgsz || 416;
      sesion = await crearSesion(buf, imgsz, m.sinGPU);
      nombreIn = sesion.inputNames[0];
      canvas = ctx = null;
      // calentamiento
      await sesion.run({ [nombreIn]: new ort.Tensor("float32", new Float32Array(3 * imgsz * imgsz), [1, 3, imgsz, imgsz]) });
      self.postMessage({ tipo: "listo", id: m.id, hilos: ort.env.wasm.numThreads, proveedor, gpuDescartada });
    } else if (m.tipo === "medirCPU") {
      if (!sesion || proveedor !== "wasm" || imgsz !== 416) {
        throw new Error("La prueba requiere un modelo ONNX de 416 px cargado en CPU");
      }
      const tensor = new ort.Tensor("float32", new Float32Array(3 * imgsz * imgsz), [1, 3, imgsz, imgsz]);
      const entrada = { [nombreIn]: tensor };
      for (let i = 0; i < 10; i++) await sesion.run(entrada);
      const muestras = [];
      for (let i = 0; i < 50; i++) {
        const inicio = performance.now();
        await sesion.run(entrada);
        muestras.push(performance.now() - inicio);
        if ((i + 1) % 10 === 0) self.postMessage({ tipo: "fase", id: m.id, fase: i + 1 });
      }
      const ordenadas = muestras.slice().sort((a, b) => a - b);
      self.postMessage({ tipo: "medicion", id: m.id, muestras, mediana: (ordenadas[24] + ordenadas[25]) / 2 });
    } else if (m.tipo === "detectar") {
      if (!sesion) throw new Error("Modelo no cargado");
      const t0 = performance.now();
      const { tensor, r, px, py, w, h } = preprocesar(m.imagen, m.w, m.h);
      m.imagen.close && m.imagen.close();
      const t1 = performance.now();
      const out = await sesion.run({ [nombreIn]: tensor });
      const t2 = performance.now();
      const salida = out[sesion.outputNames[0]];
      const cajas = nmsEntreClases(decodificar(salida, m.conf ?? 0.35, m.iou ?? 0.5, m.clases || null), 0.8)
        .map((b) => ({ ...b, x1: clamp((b.x1 - px) / r, 0, w), y1: clamp((b.y1 - py) / r, 0, h), x2: clamp((b.x2 - px) / r, 0, w), y2: clamp((b.y2 - py) / r, 0, h) }));
      self.postMessage({ tipo: "cajas", id: m.id, cajas, w, h, ms: { pre: t1 - t0, inf: t2 - t1, post: performance.now() - t2 } });
    }
  } catch (err) {
    self.postMessage({ tipo: "error", id: m.id, error: String(err && err.message || err) });
  }
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// La imagen puede llegar ya reducida desde la página (w,h = tamaño original del cuadro).
// El búfer de entrada se reutiliza entre cuadros: en el teléfono evita crear ~2 MB por cuadro
// y las pausas del recolector de basura que eso provoca.
let buf = null;
const INV = 1 / 255;
function preprocesar(img, w0, h0) {
  if (!ctx) {
    canvas = new OffscreenCanvas(imgsz, imgsz);
    ctx = canvas.getContext("2d", { willReadFrequently: true });
  }
  const w = w0 || img.width, h = h0 || img.height;
  const r = Math.min(imgsz / w, imgsz / h);
  const nw = Math.round(w * r), nh = Math.round(h * r);
  const px = Math.floor((imgsz - nw) / 2), py = Math.floor((imgsz - nh) / 2);
  ctx.fillStyle = "rgb(114,114,114)";
  ctx.fillRect(0, 0, imgsz, imgsz);
  ctx.drawImage(img, px, py, nw, nh);
  const d = ctx.getImageData(0, 0, imgsz, imgsz).data;
  const n = imgsz * imgsz;
  if (!buf || buf.length !== 3 * n) buf = new Float32Array(3 * n);
  const f = buf;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    f[i] = d[j] * INV; f[i + n] = d[j + 1] * INV; f[i + 2 * n] = d[j + 2] * INV;
  }
  return { tensor: new ort.Tensor("float32", f, [1, 3, imgsz, imgsz]), r, px, py, w, h };
}

function decodificar(t, conf, iou, filtro) {
  const [, a, b] = t.dims, d = t.data, cajas = [];
  if (b === 6 && a > b) { // end-to-end [1,N,6]
    for (let i = 0; i < a; i++) {
      const o = i * 6, s = d[o + 4], c = d[o + 5] | 0;
      if (s < conf || (filtro && !filtro.has(c))) continue;
      cajas.push({ x1: d[o], y1: d[o + 1], x2: d[o + 2], y2: d[o + 3], score: s, cls: c });
    }
    return cajas;
  }
  const C = a, N = b, nc = C - 4; // [1, 4+nc, N]
  for (let i = 0; i < N; i++) {
    let best = 0, bc = -1;
    for (let c = 0; c < nc; c++) {
      const s = d[(4 + c) * N + i];
      if (s > best) { best = s; bc = c; }
    }
    if (best < conf || (filtro && !filtro.has(bc))) continue;
    const cx = d[i], cy = d[N + i], w = d[2 * N + i], h = d[3 * N + i];
    cajas.push({ x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2, score: best, cls: bc });
  }
  return nms(cajas, iou);
}

function nms(cajas, umbral) {
  cajas.sort((p, q) => q.score - p.score);
  const keep = [];
  for (const c of cajas) {
    if (keep.length >= 100) break;
    if (keep.every((k) => k.cls !== c.cls || iouDe(k, c) < umbral)) keep.push(c);
  }
  return keep;
}

// YOLOE (vocabulario abierto) a veces da el mismo objeto con dos clases ("mesa" y "gabinete").
// Si dos cajas de distinta clase se solapan casi por completo, queda la de mayor confianza.
function nmsEntreClases(cajas, umbral) {
  cajas.sort((p, q) => q.score - p.score);
  const keep = [];
  for (const c of cajas) if (keep.every((k) => k.cls === c.cls || iouDe(k, c) < umbral)) keep.push(c);
  return keep;
}

function iouDe(p, q) {
  const iw = Math.max(0, Math.min(p.x2, q.x2) - Math.max(p.x1, q.x1));
  const ih = Math.max(0, Math.min(p.y2, q.y2) - Math.max(p.y1, q.y1));
  const i = iw * ih;
  return i / ((p.x2 - p.x1) * (p.y2 - p.y1) + (q.x2 - q.x1) * (q.y2 - q.y1) - i + 1e-9);
}
