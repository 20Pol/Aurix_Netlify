// Bucle en vivo: cámara → YOLO → seguimiento → distancia híbrida → prioridad → voz
import { infoClase, esCasa } from "./clases.js";
import { estimar, Kalman1D, focalPorDefecto, pitchDesdeOrientacion } from "./distancia.js";
import { Voz, Pitidos, vibrar, describir, componerGrupos, textoDistancia, registro } from "./voz.js";

export const CFG = {
  // Al modelo se le pide confianza baja: así un objeto ya confirmado no "parpadea" cuando un
  // cuadro sale peor. Para CREAR un objeto nuevo se exige confNuevo (o el umbral de su clase).
  conf: 0.15, confNuevo: 0.35, minFrames: 3, distPeligro: 1.0, distAlerta: 2.0, distMaxDesc: 5.0,
  cooldownPeligro: 4000, maxAnuncios: 3,
};
// Clases que disparan "¡Cuidado!" o se confunden fácil piden más confianza; las grandes, menos.
export const CONF_CLASE = {
  person: 0.35, door: 0.3, stairs: 0.35, chair: 0.3, table: 0.3, "dining table": 0.3, sofa: 0.3, couch: 0.3,
  bed: 0.3, refrigerator: 0.35, wardrobe: 0.35, window: 0.35, knife: 0.5, scissors: 0.5, fork: 0.45,
  spoon: 0.45, dog: 0.4, cat: 0.4, shoe: 0.4, rug: 0.45, box: 0.4, "door handle": 0.4, "cell phone": 0.4,
};
const umbralNuevo = (n) => CONF_CLASE[n] ?? CFG.confNuevo;
const mediana = (a) => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
export const MODOS = { 1: "alerta", 2: "descriptivo", 3: "bajo demanda" };

// en el teléfono la cámara a 960x540 basta (el modelo ve 416 px) y cuesta menos copiar cada cuadro
const movil = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
let sigId = 1;
class Track {
  constructor(c) { this.id = sigId++; this.nombre = c.nombre; this.hits = 0; this.kf = new Kalman1D(); this.anunciado = false; this.distAnunciada = null; this.ultAnuncio = 0; this.ultPeligro = 0; this.box = c; this.raw = c; this.hist = []; }
  // caja suavizada para dibujar y medir (quita el temblor de las cajas cuadro a cuadro)
  suavizar(c, a = 0.6) {
    const b = this.box;
    this.box = { ...c, x1: a * c.x1 + (1 - a) * b.x1, y1: a * c.y1 + (1 - a) * b.y1, x2: a * c.x2 + (1 - a) * b.x2, y2: a * c.y2 + (1 - a) * b.y2 };
    this.raw = c;
  }
}

const iou = (p, q) => {
  const iw = Math.max(0, Math.min(p.x2, q.x2) - Math.max(p.x1, q.x1)), ih = Math.max(0, Math.min(p.y2, q.y2) - Math.max(p.y1, q.y1));
  const i = iw * ih; return i / ((p.x2 - p.x1) * (p.y2 - p.y1) + (q.x2 - q.x1) * (q.y2 - q.y1) - i + 1e-9);
};

export class Asistente {
  constructor({ video, lienzo, detector, calib, alEstado }) {
    Object.assign(this, { video, lienzo, detector, calib, alEstado });
    this.ctx = lienzo.getContext("2d");
    this.voz = new Voz();
    this.pitidos = new Pitidos();
    this.modo = 2;
    this.tracks = [];
    this.corriendo = false;
    this.fps = 0; this.infMs = 0;
    this.pitchSensor = null;
    this.ultimaVista = [];
    this.filtroClases = null;
    this._orient = (e) => { this.pitchSensor = pitchDesdeOrientacion(e.beta, e.gamma); };
  }

  async iniciar() {
    this.voz.desbloquear();
    try {
      if (typeof DeviceOrientationEvent !== "undefined" && DeviceOrientationEvent.requestPermission) await DeviceOrientationEvent.requestPermission();
    } catch {}
    window.addEventListener("deviceorientation", this._orient);
    // 30 FPS como máximo: el modelo no analiza más rápido y así la cámara gasta menos batería
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: movil ? 960 : 1280 }, height: { ideal: movil ? 540 : 720 }, frameRate: { ideal: 30, max: 30 } } });
    this.video.srcObject = this.stream;
    await this.video.play();
    // pantalla encendida mientras el asistente funciona (si se apaga, el navegador corta la cámara)
    this._pedirPantalla();
    this._vis = () => {
      if (document.hidden) { this.pausado = true; speechSynthesis && speechSynthesis.cancel(); }
      else if (this.corriendo) { this.pausado = false; this._pedirPantalla(); }
    };
    document.addEventListener("visibilitychange", this._vis);
    // con el modelo COCO solo anunciamos clases de casa
    const n = this.detector.names;
    this.filtroClases = n.length > 40 ? new Set(n.map((x, i) => (esCasa(x) ? i : -1)).filter((i) => i >= 0)) : null;
    this.corriendo = true;
    this.voz.decir(`Sistema listo. Modo ${MODOS[this.modo]}.`, { urgente: true, meta: { reg: { modo: MODOS[this.modo], tipo: "sistema" } } });
    this._bucle();
  }

  async _pedirPantalla() {
    try { if ("wakeLock" in navigator && !this.bloqueo) { this.bloqueo = await navigator.wakeLock.request("screen"); this.bloqueo.addEventListener("release", () => (this.bloqueo = null)); } } catch {}
  }

  detener() {
    this.corriendo = false;
    this.pausado = false;
    document.removeEventListener("visibilitychange", this._vis);
    this.bloqueo && this.bloqueo.release().catch(() => {});
    this.bloqueo = null;
    window.removeEventListener("deviceorientation", this._orient);
    this.stream && this.stream.getTracks().forEach((t) => t.stop());
    this.pitidos.obj = null;
    speechSynthesis && speechSynthesis.cancel();
  }

  cfgDistancia(W, H) {
    const c = this.calib.get();
    const f = c.fNorm ? c.fNorm * Math.max(W, H) : focalPorDefecto(W, H);
    let pitch = null, sigmaPitch = 3 * Math.PI / 180;
    if (this.pitchSensor != null) { pitch = this.pitchSensor + (c.pitchOffset || 0); sigmaPitch = 1.5 * Math.PI / 180; }
    else if (c.pitchFijo != null) pitch = c.pitchFijo;
    else { pitch = 5 * Math.PI / 180; sigmaPitch = 7 * Math.PI / 180; } // supuesto: celular casi vertical
    return { f, hc: c.hc || 1.2, pitch, sigmaPitch };
  }

  // Espera un cuadro NUEVO de la cámara solo si la inferencia fue más rápida que la cámara
  // (con GPU); si fue más lenta ya hay uno nuevo y se analiza de inmediato.
  _vigilarCuadros() {
    this.nCuadro = 0; this.nAnalizado = -1;
    if (!("requestVideoFrameCallback" in HTMLVideoElement.prototype)) return;
    const cb = () => { this.nCuadro++; const r = this._esperaCuadro; this._esperaCuadro = null; r && r(); this.corriendo && this.video.requestVideoFrameCallback(cb); };
    this.video.requestVideoFrameCallback(cb);
  }
  _cuadroNuevo() {
    if (!("requestVideoFrameCallback" in HTMLVideoElement.prototype) || this.nCuadro !== this.nAnalizado) return Promise.resolve();
    return new Promise((r) => { this._esperaCuadro = r; setTimeout(r, 100); });
  }

  async _bucle() {
    let tPrev = performance.now();
    this._vigilarCuadros();
    let tEstado = 0;
    while (this.corriendo) {
      // en segundo plano no se analiza nada: ahorra batería y evita que el teléfono se caliente
      if (this.pausado || this.video.readyState < 2) { await new Promise((r) => setTimeout(r, this.pausado ? 250 : 50)); tPrev = performance.now(); continue; }
      await this._cuadroNuevo();
      this.nAnalizado = this.nCuadro;
      const tCap = performance.now();
      let r;
      try { r = await this.detector.detectar(this.video, { conf: CFG.conf, clases: this.filtroClases }); }
      catch (e) { console.error(e); await new Promise((r) => setTimeout(r, 300)); continue; }
      this.infMs = 0.8 * this.infMs + 0.2 * r.ms.inf;
      const ahora = performance.now();
      const dt = ahora - tPrev; tPrev = ahora;
      this.fps = this.fps ? 0.9 * this.fps + 0.1 * (1000 / dt) : 1000 / dt;
      this._procesar(r.cajas, r.w, r.h, tCap, ahora);
      // dibujar en el próximo refresco de pantalla sin frenar la siguiente inferencia
      if (!this._dibujoPendiente) {
        this._dibujoPendiente = true;
        requestAnimationFrame((t) => {
          this._dibujoPendiente = false; this._dibujar(this.W, this.H);
          // el texto de estado cambia el diseño de la página: 2 veces por segundo basta
          if (this.alEstado && t - tEstado > 500) { tEstado = t; this.alEstado(this); }
        });
      }
    }
  }

  _procesar(cajas, W, H, tCap, ahora) {
    const cfg = this.cfgDistancia(W, H);
    this.W = W; this.H = H; this.cfgD = cfg;
    const medio = Math.atan(W / 2 / cfg.f) * 180 / Math.PI; this.medioFov = medio;
    // asociación greedy por IoU dentro de la misma clase
    const libres = new Set(this.tracks);
    for (const c of cajas.sort((a, b) => b.score - a.score)) {
      let mejor = null, mv = 0.25;
      for (const t of libres) { if (t.nombre !== c.nombre) continue; const v = iou(t.raw, c); if (v > mv) { mv = v; mejor = t; } }
      if (!mejor) {
        if (c.score < umbralNuevo(c.nombre)) continue; // detección débil sin objeto previo: se ignora
        mejor = new Track(c); this.tracks.push(mejor);
      } else {
        // un objeto aún sin confirmar también necesita su umbral para sumar cuadros
        if (mejor.hits < CFG.minFrames && c.score < umbralNuevo(c.nombre)) continue;
        libres.delete(mejor);
        mejor.suavizar(c);
      }
      const e = estimar(c, W, H, cfg);
      mejor.hits++; mejor.visto = ahora; mejor.score0 = c.score;
      mejor.est = e; mejor.cota = e.cota; mejor.ang = e.ang;
      // mediana de las últimas 5 medidas antes del Kalman: elimina saltos por cajas mal ajustadas
      if (e.cota) mejor.hist = []; // una cota no es una medida: no se mezcla con las reales
      else { mejor.hist.push(e.d); if (mejor.hist.length > 5) mejor.hist.shift(); }
      mejor.dist = e.cota ? e.d : mejor.kf.update(mediana(mejor.hist), e.sigma, ahora);
      const ic = infoClase(c.nombre);
      mejor.riesgo = ic.riesgo;
      mejor.central = Math.max(0, 1 - Math.abs(e.ang) / medio);
      mejor.score = mejor.riesgo * (1 / (0.5 + mejor.dist)) * (0.5 + 0.5 * mejor.central);
    }
    this.tracks = this.tracks.filter((t) => ahora - t.visto < 1500);
    const activos = this.tracks.filter((t) => t.visto === ahora && t.hits >= CFG.minFrames).sort((a, b) => b.score - a.score);
    this.activos = activos;
    this._anunciar(activos, ahora, tCap);

    const cand = activos.filter((t) => t.riesgo >= 0.4 && t.dist <= 3);
    const m = cand.sort((a, b) => a.dist - b.dist)[0];
    this.pitidos.obj = m ? { d: m.dist, pan: Math.max(-1, Math.min(1, m.ang / this.medioFov)) } : null;
  }

  esPeligro(t) { return t.dist <= CFG.distPeligro && t.riesgo >= 0.5 && t.central >= 0.2; }

  _anunciar(activos, ahora, tCap) {
    const modo = this.modo, urg = [], acerca = [], nuevos = [];
    for (const t of activos) {
      if (this.esPeligro(t) && ahora - t.ultPeligro > CFG.cooldownPeligro) { urg.push(t); continue; }
      if (modo !== 3 && t.riesgo >= 0.6 && t.anunciado && t.distAnunciada != null && t.dist < t.distAnunciada - 0.7 && ahora - t.ultAnuncio > 3000) { acerca.push(t); continue; }
      if (modo === 1) {
        if (t.dist > CFG.distAlerta + 0.5) t.anunciado = false;
        else if (!t.anunciado && t.dist <= CFG.distAlerta && t.riesgo >= 0.4 && t.central >= 0.2) nuevos.push(t);
      } else if (modo === 2 && !t.anunciado && t.dist <= CFG.distMaxDesc) nuevos.push(t);
    }
    const reg = (tipo, t) => ({ modo: MODOS[modo], tipo, dist_m: t ? t.dist.toFixed(2) : "", metodo: t && t.est ? t.est.metodo : "", fps: this.fps.toFixed(1), inferencia_ms: this.infMs.toFixed(0) });
    const marca = (t) => { t.anunciado = true; t.ultAnuncio = ahora; t.distAnunciada = t.dist; };
    if (urg.length) {
      const t = urg[0]; t.ultPeligro = ahora; marca(t);
      vibrar([200, 80, 200]);
      this.voz.decir("¡Cuidado! " + describir(t), { urgente: true, meta: { tCaptura: tCap, reg: reg("peligro", t) } });
      return;
    }
    if (acerca.length) {
      const t = acerca[0]; t.ultAnuncio = ahora; t.distAnunciada = t.dist;
      this.voz.decir(`${infoClase(t.nombre).es} se acerca, ${textoDistancia(t.dist, t.cota)}`, { meta: { tCaptura: tCap, reg: reg("acerca", t) } });
    }
    if (nuevos.length) {
      const el = nuevos.slice(0, CFG.maxAnuncios); el.forEach(marca);
      this.voz.decir(componerGrupos(el), { meta: { tCaptura: tCap, reg: reg("nuevo", el[0]) } });
    }
  }

  describirAhora() {
    const v = (this.activos || []).slice(0, 6);
    const txt = v.length ? "Veo " + componerGrupos(v) : "No detecto objetos conocidos frente a ti";
    this.voz.decir(txt, { urgente: true, meta: { tCaptura: performance.now(), reg: { modo: MODOS[this.modo], tipo: "descripcion", dist_m: v[0] ? v[0].dist.toFixed(2) : "" } } });
  }

  cambiarModo(m) {
    this.modo = m;
    this.tracks.forEach((t) => (t.anunciado = false));
    this.voz.decir(`Modo ${MODOS[m]}`, { urgente: true, meta: { reg: { modo: MODOS[m], tipo: "modo" } } });
  }

  _dibujar(W, H) {
    const cv = this.lienzo, ctx = this.ctx;
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; this._lienzoVacio = true; }
    const hay = this.activos && this.activos.length;
    if (!hay && this._lienzoVacio) return; // nada que borrar ni dibujar: no se toca el lienzo
    ctx.clearRect(0, 0, W, H);
    this._lienzoVacio = !hay;
    if (!hay) return;
    const esc = Math.max(W, H) / 900;
    ctx.lineJoin = "round";
    ctx.font = `700 ${Math.round(26 * esc)}px "Atkinson Hyperlegible", system-ui, sans-serif`;
    for (const t of this.activos || []) {
      const { x1, y1, x2, y2 } = t.box, p = this.esPeligro(t);
      const col = p ? "#ff3b30" : "#ffd600";
      ctx.lineWidth = 10 * esc; ctx.strokeStyle = "#000"; ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.lineWidth = 5 * esc; ctx.strokeStyle = col; ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      const et = `${infoClase(t.nombre).es} ${t.cota ? "<" : ""}${t.dist.toFixed(1)} m`;
      const tw = ctx.measureText(et).width, th = 34 * esc;
      const ty = Math.max(th, y1);
      ctx.fillStyle = "#000"; ctx.fillRect(x1, ty - th, tw + 16 * esc, th);
      ctx.fillStyle = col; ctx.fillText(et, x1 + 8 * esc, ty - 9 * esc);
    }
  }
}

export { registro };
