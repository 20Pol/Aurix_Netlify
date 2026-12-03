// Aurix · aplicación principal (rutas, modelos, calibración, prueba de distancia)
import { Detector } from "./detector.js";
import { Asistente, MODOS, registro } from "./asistente.js";
import { ajustes } from "./voz.js";
import { CLASES, infoClase } from "./clases.js";
import { estimar } from "./distancia.js";
import { db, prefs } from "./db.js";
import { iniciarEntrenar } from "./entrenar.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const descargar = (texto, nombre, tipo = "text/csv") => {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([texto], { type: tipo })), download: nombre });
  document.body.appendChild(a); a.click(); a.remove();
};

// En el teléfono se usa la CPU con varios núcleos por defecto: con modelos pequeños suele ir más
// rápido y más estable que WebGPU en Android (Mali/Adreno), y evita una prueba de GPU de hasta 30 s.
// Se puede cambiar en Modelos → "Usar solo CPU".
const movil = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const soloCPU = () => prefs.get("soloCPU", movil);

// clases propias creadas en "Entrena tu casa"
Object.assign(CLASES, prefs.get("proyecto", { extra: {} }).extra || {});

// ---------------- calibración (persistente) ----------------
const calib = {
  get: () => prefs.get("calib", { hc: 1.2, fNorm: null, pitchOffset: 0, pitchFijo: null }),
  set: (v) => prefs.set("calib", { ...calib.get(), ...v }),
};

// ---------------- rutas ----------------
const VISTAS = ["asistente", "entrenar", "modelos", "acerca"];
let entrenarListo = false;
function ruta(evento) {
  const v = VISTAS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "asistente";
  VISTAS.forEach((n) => ($("#v-" + n).hidden = n !== v));
  document.querySelectorAll("nav a").forEach((a) => (a.getAttribute("href") === "#" + v ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  if (v === "entrenar" && !entrenarListo && catalogo) { entrenarListo = true; iniciarEntrenar(catalogo); }
  if (v !== "asistente" && asis && asis.corriendo) detener();
  if (evento) { scrollTo(0, 0); $("#v-" + v + " h1").focus({ preventScroll: true }); }
}
addEventListener("hashchange", ruta);
$(".saltar").addEventListener("click", (evento) => {
  evento.preventDefault();
  document.querySelector("main .vista:not([hidden]) h1").focus();
});

// ---------------- modelos ----------------
let catalogo = null, detector = null, asis = null, modeloActivo = null;

async function listaModelos() {
  const propios = (await db.todos("modelos")).map((m) => ({ ...m, propio: true }));
  return [...propios, ...catalogo.modelos];
}

// descarga con progreso visible (el modelo preciso pesa 38 MB: sin esto parece que no pasa nada)
async function descargarModelo(url, alProgreso) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`no se pudo descargar (${res.status})`);
  const total = +res.headers.get("content-length") || 0;
  if (!res.body || !total) return res.arrayBuffer();
  const out = new Uint8Array(total), lector = res.body.getReader();
  let n = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    if (n + value.length > total) return new Blob([out.subarray(0, n), value, ...(await restoDe(lector))]).arrayBuffer();
    out.set(value, n); n += value.length;
    alProgreso(n / total, total);
  }
  return out.buffer.slice(0, n);
}
async function restoDe(lector) { const r = []; for (;;) { const { done, value } = await lector.read(); if (done) return r; r.push(value); } }

let cargandoModelo = false;
async function usarModelo(id) {
  if (cargandoModelo) return;
  cargandoModelo = true;
  const lista = await listaModelos();
  const m = lista.find((x) => x.id === id) || lista.find((x) => !x.propio);
  const avisar = (t) => { $("#nota-modelo").textContent = t; $("#estado-cambio").textContent = t; };
  avisar(`Cargando ${m.nombre}…`);
  document.querySelectorAll("[data-usar]").forEach((b) => { b.disabled = true; if (b.dataset.usar === m.id) b.textContent = "Cargando…"; });
  $("#btn-iniciar").disabled = true;
  const d = new Detector();
  try {
    if (m.propio) {
      for (const [k, v] of Object.entries(m.info || {})) CLASES[k] = { es: k.replace(/_/g, " "), H: 0.5, sH: 0.5, riesgo: 0.5, piso: false, ...(CLASES[k] || {}), ...v };
      await d.cargar({ buffer: m.buffer.slice(0), imgsz: m.imgsz, names: m.names, sinGPU: soloCPU() });
    } else {
      const buffer = await descargarModelo(new URL(m.archivo, location.href).href, (p, t) => avisar(`Descargando ${m.nombre}: ${Math.round(p * 100)} % de ${(t / 1e6).toFixed(0)} MB`));
      avisar(`Preparando ${m.nombre} en este equipo…`);
      await d.cargar({ buffer, imgsz: m.imgsz, names: m.names, sinGPU: soloCPU() });
    }
  } catch (e) {
    d.terminar();
    cargandoModelo = false;
    const sigue = modeloActivo ? ` Se mantiene ${modeloActivo.nombre}.` : "";
    avisar(`No se pudo cargar ${m.nombre}: ${e.message}.${sigue}`);
    $("#btn-iniciar").disabled = !detector;
    pintarModelos();
    if (!detector) throw e;
    return;
  }
  cargandoModelo = false;
  if (d.gpuDescartada) { prefs.set("soloCPU", true); $("#solo-cpu").checked = true; } // no repetir la prueba de 30 s
  $("#estado-cambio").textContent = `Listo: el asistente ahora usa ${m.nombre}.`;
  if (detector) detector.terminar();
  detector = d; modeloActivo = m;
  prefs.set("modelo", m.id);
  if (asis) asis.detector = d;
  $("#nota-modelo").textContent = `Modelo: ${m.nombre} · ` + (d.proveedor === "webgpu" ? "GPU (WebGPU)" : `CPU · ${d.hilos} hilo(s)`);
  $("#btn-iniciar").disabled = false;
  pintarModelos();
}

async function pintarModelos() {
  if (!catalogo) return;
  const lista = await listaModelos();
  $("#lista-modelos").innerHTML = lista.map((m) => `
    <div class="tarjeta ${modeloActivo && modeloActivo.id === m.id ? "activa" : ""}">
      <h3>${esc(m.nombre)}</h3>
      <div class="nota">${m.names.length} clases · entrada ${m.imgsz}px${m.propio ? " · modelo importado" + (m.metricas ? ` · mAP50 ${esc(m.metricas.mAP50 ?? "")}` : "") : ""}</div>
      <div class="nota">${esc(m.names.slice(0, 14).map((n) => infoClase(n).es).join(", "))}${m.names.length > 14 ? "…" : ""}</div>
      <div class="fila">
        ${modeloActivo && modeloActivo.id === m.id ? "<b>En uso</b>" : `<button data-usar="${esc(m.id)}">Usar este</button>`}
        ${m.propio ? `<button class="peligro" data-borrar="${esc(m.id)}">Quitar</button>` : ""}
      </div>
    </div>`).join("");
  document.querySelectorAll("[data-usar]").forEach((b) => (b.onclick = () => usarModelo(b.dataset.usar)));
  document.querySelectorAll("[data-borrar]").forEach((b) => (b.onclick = async () => { await db.del("modelos", b.dataset.borrar); pintarModelos(); }));
}

$("#in-modelo").onchange = async (e) => {
  const fs = [...e.target.files];
  const onnx = fs.find((f) => f.name.endsWith(".onnx")), js = fs.find((f) => f.name.endsWith(".json"));
  const est = $("#estado-modelo");
  if (!onnx || !js) { est.textContent = "Selecciona los dos archivos a la vez: el .onnx y el .json."; return; }
  try {
    const meta = JSON.parse(await js.text());
    if (!Array.isArray(meta.names)) throw new Error("el .json no tiene la lista 'names'");
    const m = { id: "propio-" + Date.now(), nombre: meta.nombre || onnx.name, imgsz: meta.imgsz || 416, names: meta.names, info: meta.info || {}, metricas: meta.metricas || null, buffer: await onnx.arrayBuffer() };
    await db.put("modelos", m);
    est.textContent = "Modelo guardado. Cargándolo…";
    await usarModelo(m.id);
    est.textContent = "Listo: el asistente ya usa tu modelo.";
  } catch (err) { est.textContent = "No se pudo cargar: " + err.message; }
};

// mediana del tiempo total por imagen (preproceso + inferencia + decodificación) en una imagen 720p
async function medirDetector(activo, n) {
  const c = document.createElement("canvas"); c.width = 1280; c.height = 720;
  const g = c.getContext("2d"); g.fillStyle = "#777"; g.fillRect(0, 0, 1280, 720);
  await activo.detectar(c, { conf: 0.4 });
  const t = [];
  for (let i = 0; i < n; i++) {
    if (activo !== detector) throw new Error("El modelo cambió durante la prueba");
    const r = await activo.detectar(c, { conf: 0.4 });
    t.push(r.ms.pre + r.ms.inf + r.ms.post);
  }
  return t.sort((a, b) => a - b)[n >> 1];
}

$("#solo-cpu").checked = soloCPU();
$("#solo-cpu").onchange = async (e) => {
  prefs.set("soloCPU", e.target.checked);
  $("#res-bench").textContent = "Recargando el modelo…";
  await usarModelo(modeloActivo.id);
  $("#res-bench").textContent = `Listo: ahora usa ${detector.proveedor === "webgpu" ? "la GPU" : "la CPU"}.`;
};

$("#btn-bench").onclick = async (e) => {
  const out = $("#res-bench");
  const boton = e.currentTarget;
  const cpu = $("#btn-bench-cpu");
  if (!detector) return;
  const activo = detector;
  const modelo = modeloActivo;
  boton.disabled = cpu.disabled = true;
  try {
    out.textContent = "Midiendo…";
    const med = await medirDetector(activo, 30);
    out.textContent = `Mediana ${med.toFixed(0)} ms por imagen · ≈ ${(1000 / med).toFixed(1)} FPS (${modelo.nombre} · ${activo.proveedor === "webgpu" ? "GPU" : "CPU"})`;
  } catch (error) {
    out.textContent = `La medición falló. ${error.message}`;
  } finally {
    boton.disabled = cpu.disabled = false;
  }
};

$("#btn-bench-cpu").onclick = async (e) => {
  const boton = e.currentTarget;
  const out = $("#res-bench-cpu");
  const csv = $("#btn-bench-csv");
  const modelo = modeloActivo;
  const equipo = $("#bench-equipo").value.trim();
  csv.hidden = true;
  if (modelo?.imgsz !== 416) {
    out.textContent = "Activa un modelo de 416 px para medirlo.";
    return;
  }

  const otraPrueba = $("#btn-bench");
  boton.disabled = otraPrueba.disabled = true;
  let medicion;
  let cambioVisibilidad = document.hidden;
  const verificarPantalla = () => { cambioVisibilidad ||= document.hidden; };
  document.addEventListener("visibilitychange", verificarPantalla);
  try {
    out.textContent = "Preparando la medición en CPU…";
    medicion = new Detector();
    const buffer = modelo.propio
      ? modelo.buffer.slice(0)
      : await descargarModelo(new URL(modelo.archivo, location.href).href, () => {});
    await medicion.cargar({ buffer, imgsz: 416, sinGPU: true });
    out.textContent = "Calentando el modelo…";
    const { muestras, mediana } = await medicion.medirCPU((n) => {
      out.textContent = `${n} de 50 inferencias · mantén Aurix visible.`;
    });
    if (cambioVisibilidad) {
      out.textContent = "Repite la prueba con Aurix visible durante toda la medición.";
      return;
    }
    const fecha = new Date().toISOString();
    const campos = ["fecha", "equipo", "modelo", "entrada_px", "motor", "hilos", "navegador", "muestra", "ms", "mediana_ms"];
    const entreComillas = (valor) => '"' + String(valor).replaceAll('"', '""') + '"';
    const filas = muestras.map((ms, i) => [
      fecha, equipo, modelo.nombre, 416, "CPU (WASM)", medicion.hilos, navigator.userAgent, i + 1, ms.toFixed(3), mediana.toFixed(3),
    ].map(entreComillas).join(","));
    out.textContent = `${modelo.nombre} · mediana ${mediana.toFixed(1)} ms · CPU, ${medicion.hilos} hilo(s).`;
    csv.onclick = () => descargar("\uFEFF" + [campos.join(","), ...filas].join("\n"), "aurix_cpu_416.csv");
    csv.hidden = false;
  } catch (error) {
    out.textContent = `La medición falló. ${error.message}`;
  } finally {
    document.removeEventListener("visibilitychange", verificarPantalla);
    medicion?.terminar();
    boton.disabled = otraPrueba.disabled = false;
  }
};

// ---------------- asistente ----------------
const btn = (id) => $("#" + id);
function estado(a) {
  const c = a.cfgD || {};
  // texto corto: en el teléfono cabe en una línea sin tapar la imagen
  const modo = MODOS[a.modo];
  $("#estado").textContent = `${modo[0].toUpperCase() + modo.slice(1)} · ${a.fps.toFixed(0)} FPS · ${a.infMs.toFixed(0)} ms ${detector && detector.proveedor === "webgpu" ? "GPU" : "CPU"} · ` +
    (a.pitchSensor != null ? `${(c.pitch * 180 / Math.PI).toFixed(0)}°` : "sin sensor") + ` · ${c.hc} m`;
}

async function iniciar() {
  btn("btn-iniciar").disabled = true;
  try {
    asis = asis || new Asistente({ video: $("#video"), lienzo: $("#lienzo"), detector, calib, alEstado: estado });
    asis.detector = detector;
    asis.modo = Number($(".seg [aria-pressed='true']").dataset.modo);
    asis.pitidos.activar(btn("btn-pitidos").getAttribute("aria-pressed") === "true");
    asis.voz.onTexto = (t, urg) => { const s = $("#subtitulo"); s.textContent = t; s.classList.toggle("urgente", urg); clearTimeout(s._t); s._t = setTimeout(() => (s.textContent = ""), 5000); };
    await asis.iniciar();
    if ($("#v-asistente").hidden) { detener(); return; }
    $("#portada").hidden = true;
    btn("btn-iniciar").hidden = true;
    $("#escena").classList.add("en-vivo");
    ["btn-describir", "btn-detener"].forEach((i) => { btn(i).disabled = false; btn(i).hidden = false; });
    btn("btn-describir").focus({ preventScroll: true });
    // en el teléfono, la imagen de la cámara queda arriba de la pantalla
    if (matchMedia("(max-width: 760px)").matches) $("#escena").scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  } catch (e) {
    $("#nota-modelo").textContent = "No se pudo abrir la cámara: " + e.message + ". Revisa el permiso de cámara y abre Aurix por HTTPS o desde localhost.";
    btn("btn-iniciar").disabled = false;
  }
}
function detener() {
  const focoEnAccion = [btn("btn-describir"), btn("btn-detener")].includes(document.activeElement);
  asis && asis.detener();
  $("#portada").hidden = false; btn("btn-iniciar").disabled = false;
  btn("btn-iniciar").hidden = false;
  $("#escena").classList.remove("en-vivo");
  $("#subtitulo").textContent = "";
  ["btn-describir", "btn-detener"].forEach((i) => { btn(i).disabled = true; btn(i).hidden = true; });
  if (focoEnAccion) btn("btn-iniciar").focus();
  $("#estado").textContent = "Detenido";
}
// toque breve al pulsar un botón (Android): confirma la pulsación sin tener que mirar la pantalla
document.addEventListener("click", (e) => {
  const b = e.target.closest("button, .boton, nav a, summary");
  if (e.isTrusted && b && !b.disabled && navigator.vibrate) navigator.vibrate(12);
}, { passive: true });
btn("btn-iniciar").onclick = iniciar;
btn("btn-detener").onclick = detener;
btn("btn-describir").onclick = () => asis && asis.describirAhora();
$("#escena").addEventListener("click", (e) => { if (asis && asis.corriendo && e.target.closest(".zoom")) asis.describirAhora(); });
document.querySelectorAll("[data-modo]").forEach((b) => (b.onclick = () => {
  document.querySelectorAll("[data-modo]").forEach((x) => x.setAttribute("aria-pressed", x === b));
  if (asis?.corriendo) asis.cambiarModo(+b.dataset.modo);
}));
const voz = (d) => { ajustes.rate = Math.max(0.6, Math.min(2, +(ajustes.rate + d).toFixed(1))); prefs.set("rate", ajustes.rate); asis && asis.voz.decir(`Velocidad ${ajustes.rate}`, { urgente: true, meta: { reg: { tipo: "voz" } } }); };
ajustes.rate = prefs.get("rate", 1.1);
btn("btn-voz-menos").onclick = () => voz(-0.1);
btn("btn-voz-mas").onclick = () => voz(0.1);
btn("btn-pitidos").onclick = (e) => { const on = e.currentTarget.getAttribute("aria-pressed") !== "true"; e.currentTarget.setAttribute("aria-pressed", on); asis && asis.pitidos.activar(on); };
let zoomI = 0;
btn("btn-zoom").onclick = (e) => { zoomI = (zoomI + 1) % 3; const z = [1, 1.5, 2][zoomI]; $("#zoom").style.transform = `scale(${z})`; e.currentTarget.textContent = `Zoom ×${z}`; };
btn("btn-csv").onclick = () => descargar(registro.csv(), `aurix_eventos_${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.csv`);

// ---------------- calibración ----------------
const muestras = (seg, fn) => new Promise((ok) => {
  const out = [], t0 = performance.now();
  const tick = () => { const v = fn(); if (v) out.push(v); performance.now() - t0 < seg * 1000 ? setTimeout(tick, 80) : ok(out); };
  tick();
});
const mediana = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : null; };

btn("btn-calibrar").onclick = () => {
  const c = calib.get();
  $("#c-hc").value = c.hc;
  const nombres = [...new Set(["person", "door", ...(asis && asis.activos ? asis.activos.map((t) => t.nombre) : [])])].filter((n) => detector && detector.names.includes(n));
  $("#c-clase").innerHTML = nombres.map((n) => `<option value="${esc(n)}">${esc(infoClase(n).es)}</option>`).join("");
  $("#c-clase").onchange = () => ($("#c-H").value = infoClase($("#c-clase").value).H);
  $("#c-estado").textContent = c.fNorm ? `Calibrado: campo de visión ${(2 * Math.atan(0.5 / c.fNorm) * 180 / Math.PI).toFixed(0)}° en el lado largo.` : "Sin calibrar: se usa un campo de visión típico de 68°.";
  $("#dlg-calib").showModal();
};
$("#c-cerrar").onclick = () => $("#dlg-calib").close();
$("#c-reset").onclick = () => { prefs.set("calib", { hc: +$("#c-hc").value || 1.2, fNorm: null, pitchOffset: 0, pitchFijo: null }); $("#c-estado").textContent = "Valores por defecto restaurados."; };
$("#c-hc").onchange = (e) => calib.set({ hc: +e.target.value });
$("#c-medir").onclick = async () => {
  const est = $("#c-estado");
  if (!asis || !asis.corriendo) { est.textContent = "Primero inicia el asistente (cierra esto y pulsa Iniciar)."; return; }
  const clase = $("#c-clase").value, H = +$("#c-H").value, D = +$("#c-D").value, hc = +$("#c-hc").value;
  calib.set({ hc });
  est.textContent = "Midiendo… no muevas el celular.";
  const ms = await muestras(3, () => {
    const W = asis.W, Hh = asis.H, b = Math.max(3, 0.01 * Hh);
    const t = (asis.activos || []).filter((x) => x.nombre === clase && x.box.y1 > b && x.box.y2 < Hh - b).sort((p, q) => (q.box.y2 - q.box.y1) - (p.box.y2 - p.box.y1))[0];
    return t ? { h: t.box.y2 - t.box.y1, yb: t.box.y2, L: Math.max(W, Hh), cy: Hh / 2, sensor: asis.pitchSensor } : null;
  });
  if (ms.length < 5) { est.textContent = `No vi ${infoClase(clase).es} completo el tiempo suficiente (${ms.length} cuadros). Debe verse entero, sin cortarse arriba ni abajo.`; return; }
  const f = mediana(ms.map((m) => (m.h * D) / H));
  const fNorm = f / ms[0].L;
  const esperado = Math.atan(hc / D);
  const visto = mediana(ms.map((m) => Math.atan((m.yb - m.cy) / f)));
  const conSensor = ms.filter((m) => m.sensor != null);
  const upd = { fNorm };
  if (conSensor.length > ms.length / 2) upd.pitchOffset = esperado - (mediana(conSensor.map((m) => m.sensor)) + visto);
  else upd.pitchFijo = esperado - visto;
  calib.set(upd);
  const fov = 2 * Math.atan(0.5 / fNorm) * 180 / Math.PI;
  est.textContent = `Listo con ${ms.length} cuadros. Campo de visión ${fov.toFixed(1)}° (lado largo). ` +
    (upd.pitchOffset != null ? `Corrección del sensor ${(upd.pitchOffset * 180 / Math.PI).toFixed(1)}°.` : `Sin sensor: inclinación fija ${(upd.pitchFijo * 180 / Math.PI).toFixed(1)}°; sostén el celular siempre igual.`) +
    (fov < 45 || fov > 100 ? " Ojo: el valor es raro; repite con la persona entera y la distancia bien medida." : "");
  asis.voz.decir("Calibración lista", { urgente: true, meta: { reg: { tipo: "calibracion" } } });
};

// ---------------- prueba de distancia ----------------
const pruebas = prefs.get("pruebas", []);
function pintarPruebas() {
  const f = (v) => (v == null ? "—" : v.toFixed(2));
  $("#p-tabla tbody").innerHTML = pruebas.map((p) => `<tr><td>${esc(infoClase(p.clase).es)}</td><td>${f(p.real)}</td><td>${f(p.A)}</td><td>${f(p.B)}</td><td>${f(p.F)}</td><td>${f(p.K)}</td></tr>`).join("");
  const err = (k) => { const v = pruebas.filter((p) => p[k] != null); if (!v.length) return "—"; const mae = v.reduce((s, p) => s + Math.abs(p[k] - p.real), 0) / v.length; const mape = 100 * v.reduce((s, p) => s + Math.abs(p[k] - p.real) / p.real, 0) / v.length; return `${mae.toFixed(2)} m · ${mape.toFixed(0)}%`; };
  $("#p-tabla tfoot").innerHTML = pruebas.length ? `<tr><td>Error medio (MAE · MAPE)</td><td></td><td>${err("A")}</td><td>${err("B")}</td><td>${err("F")}</td><td>${err("K")}</td></tr>` : "";
}
btn("btn-prueba").onclick = () => { pintarPruebas(); $("#dlg-prueba").showModal(); };
$("#p-cerrar").onclick = () => $("#dlg-prueba").close();
$("#p-limpiar").onclick = () => { pruebas.length = 0; prefs.set("pruebas", pruebas); pintarPruebas(); };
$("#p-csv").onclick = () => descargar("﻿clase,real_m,altura_m,suelo_m,fusion_m,kalman_m\n" + pruebas.map((p) => [p.clase, p.real, p.A, p.B, p.F, p.K].map((v) => (v == null ? "" : typeof v === "number" ? v.toFixed(3) : v)).join(",")).join("\n"), "aurix_prueba_distancia.csv");
$("#p-medir").onclick = async () => {
  const est = $("#p-estado");
  if (!asis || !asis.corriendo) { est.textContent = "Primero inicia el asistente."; return; }
  est.textContent = "Midiendo el objeto más centrado…";
  const ms = await muestras(2, () => {
    const t = (asis.activos || []).slice().sort((a, b) => Math.abs(a.ang) - Math.abs(b.ang))[0];
    if (!t) return null;
    const e = estimar(t.box, asis.W, asis.H, asis.cfgD);
    return { clase: t.nombre, A: e.A && e.A.d, B: e.B && e.B.d, F: e.d, K: t.dist };
  });
  if (!ms.length) { est.textContent = "No vi ningún objeto. Apunta al objeto y vuelve a intentar."; return; }
  const cuenta = {}; ms.forEach((m) => (cuenta[m.clase] = (cuenta[m.clase] || 0) + 1));
  const clase = Object.entries(cuenta).sort((a, b) => b[1] - a[1])[0][0];
  const v = ms.filter((m) => m.clase === clase);
  const med = (k) => { const a = v.map((m) => m[k]).filter((x) => x != null); return a.length ? mediana(a) : null; };
  pruebas.push({ clase, real: +$("#p-real").value, A: med("A"), B: med("B"), F: med("F"), K: med("K") });
  prefs.set("pruebas", pruebas);
  est.textContent = `Guardado: ${infoClase(clase).es} con ${v.length} cuadros.`;
  pintarPruebas();
};

// ---------------- arranque ----------------
(async () => {
  ruta();
  try {
    catalogo = await (await fetch("models/catalogo.json")).json();
    // sin elección previa: con GPU el modelo preciso; sin GPU el ligero (como en la versión de escritorio)
    // En teléfonos se empieza siempre por el modelo ligero (el preciso pesa 38 MB y su GPU es modesta).
    let hayGPU = false;
    if (!movil && !soloCPU()) try {
      hayGPU = !!(navigator.gpu && (await navigator.gpu.requestAdapter())) &&
        (await fetch("vendor/ort.webgpu.min.js", { method: "HEAD" })).ok;
    } catch {}
    const porDefecto = (hayGPU && catalogo.modelos.find((m) => m.gpu)) || catalogo.modelos.find((m) => !m.gpu);
    const elegido = prefs.get("modelo", null);
    await usarModelo(elegido || porDefecto.id);
    const ligero = catalogo.modelos.find((m) => !m.gpu);
    if (hayGPU && detector.proveedor !== "webgpu" && modeloActivo.gpu) await usarModelo(ligero.id);
    else if (!elegido && modeloActivo.gpu) {
      // Primera vez con GPU: si es una GPU modesta (integrada o de teléfono) y el modelo preciso
      // no llega a ~14 FPS, se pasa al ligero. La elección queda guardada (no se vuelve a medir).
      const ms = await medirDetector(5);
      if (ms > 70) {
        $("#nota-modelo").textContent = `GPU modesta (${ms.toFixed(0)} ms por imagen): uso el modelo ligero…`;
        await usarModelo(ligero.id);
      }
    }
    if (location.hash === "#entrenar" && !entrenarListo) { entrenarListo = true; iniciarEntrenar(catalogo); }
  } catch (e) { $("#nota-modelo").textContent = "No se pudo cargar el modelo: " + e.message; }
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
