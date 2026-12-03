// Voz (Web Speech API), pitidos estéreo (Web Audio), vibración y registro de eventos.
import { plural, infoClase } from "./clases.js";

export const ajustes = { rate: 1.1, usarReloj: false };

export function textoDistancia(d, cota = false) {
  if (d == null) return "";
  if (d < 0.5) return "a menos de medio metro";
  const n = Math.round(d * 2) / 2;
  let s = n <= 0.5 ? "a medio metro" : n === 1 ? "a 1 metro" : Number.isInteger(n) ? `a ${n} metros` : `a ${Math.floor(n)} y medio metros`;
  if (cota) s = s.replace("a ", "a menos de ");
  return s;
}

export function textoPosicion(ang) {
  if (ajustes.usarReloj) {
    const hora = (Math.round(ang / 12) % 12 + 12) % 12 || 12;
    return hora === 12 ? "al frente" : `a las ${hora}`;
  }
  const a = Math.abs(ang), lado = ang < 0 ? "izquierda" : "derecha";
  if (a < 8) return "al frente";
  if (a < 20) return `ligeramente a tu ${lado}`;
  return `a tu ${lado}`;
}

export const describir = (t) => {
  const d = textoDistancia(t.dist, t.cota);
  return `${infoClase(t.nombre).es} ${textoPosicion(t.ang)}${d ? ", " + d : ""}`;
};

export function componerGrupos(lista) {
  const g = new Map();
  for (const t of lista) (g.get(t.nombre) || g.set(t.nombre, []).get(t.nombre)).push(t);
  const partes = [];
  for (const [nombre, ts] of g) {
    if (ts.length === 1) partes.push(describir(ts[0]));
    else partes.push(`${ts.length} ${plural(infoClase(nombre))}: ` + ts.map((x) => `${textoPosicion(x.ang)} ${textoDistancia(x.dist, x.cota)}`).join(", "));
  }
  return partes.join(". ");
}

// ---------------- registro (para el artículo) ----------------
export const registro = {
  filas: [],
  add(f) { this.filas.push({ fecha: new Date().toISOString(), ...f }); if (this.filas.length > 20000) this.filas.shift(); },
  csv() {
    const cab = ["fecha", "modo", "tipo", "texto", "dist_m", "metodo", "fps", "inferencia_ms", "latencia_ms"];
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    return "﻿" + [cab.join(","), ...this.filas.map((r) => cab.map((k) => esc(r[k])).join(","))].join("\n");
  },
};

// ---------------- voz ----------------
export class Voz {
  constructor() {
    this.ss = window.speechSynthesis;
    this.cola = [];
    this.hablando = false;
    this.voz = null;
    this.ultimo = "";
    this.tUltimo = 0;
    this.latencias = [];
    this.onTexto = null;
    const elegir = () => {
      const vs = this.ss ? this.ss.getVoices() : [];
      this.voz = vs.find((v) => /^es[-_](PE|419|MX|US|CO|AR)/i.test(v.lang)) || vs.find((v) => /^es/i.test(v.lang)) || null;
    };
    if (this.ss) { elegir(); this.ss.onvoiceschanged = elegir; }
  }
  // Algunos navegadores (iOS) solo hablan si la primera frase sale de un toque del usuario
  desbloquear() { if (this.ss) { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; this.ss.speak(u); } }
  decir(texto, { urgente = false, meta = {} } = {}) {
    const msg = { texto, urgente, meta, t: performance.now() };
    if (urgente) { this.cola = [msg]; this.ss && this.ss.cancel(); this.hablando = false; }
    else { this.cola.push(msg); this.cola = this.cola.slice(-2); }
    this._siguiente();
  }
  _siguiente() {
    if (!this.ss || this.hablando) return;
    const ahora = performance.now();
    this.cola = this.cola.filter((m) => m.urgente || ahora - m.t < 3000); // descarta avisos viejos
    const m = this.cola.shift();
    if (!m) return;
    const u = new SpeechSynthesisUtterance(m.texto);
    u.lang = this.voz ? this.voz.lang : "es-ES";
    if (this.voz) u.voice = this.voz;
    u.rate = ajustes.rate;
    u.onstart = () => {
      const lat = m.meta.tCaptura ? performance.now() - m.meta.tCaptura : null;
      if (lat != null) this.latencias.push(lat);
      registro.add({ ...m.meta.reg, texto: m.texto, latencia_ms: lat == null ? "" : lat.toFixed(0) });
    };
    const fin = () => { this.hablando = false; setTimeout(() => this._siguiente(), 60); };
    u.onend = fin; u.onerror = fin;
    this.hablando = true;
    this.ultimo = m.texto; this.tUltimo = ahora;
    this.onTexto && this.onTexto(m.texto, m.urgente);
    this.ss.speak(u);
    // seguro anti-bloqueo (algunos Android no disparan onend)
    const lim = 1500 + m.texto.length * 90 / ajustes.rate;
    setTimeout(() => { if (this.hablando && this.ultimo === m.texto) fin(); }, lim);
  }
}

// ---------------- pitidos estéreo: lado = paneo, cercanía = tono y ritmo ----------------
export class Pitidos {
  constructor() { this.ctx = null; this.on = false; this.obj = null; this._loop(); }
  activar(v) {
    this.on = v;
    if (v && !this.ctx) { try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { this.on = false; } }
    this.ctx && this.ctx.state === "suspended" && this.ctx.resume();
  }
  _loop() {
    const o = this.obj;
    let espera = 120;
    if (this.on && this.ctx && o) {
      const k = Math.min(1, Math.max(0, (o.d - 0.3) / 2.7));
      const freq = 1400 - 1000 * k;
      espera = 120 + 880 * k;
      const t = this.ctx.currentTime, osc = this.ctx.createOscillator(), g = this.ctx.createGain();
      const pan = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : null;
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
      osc.connect(g);
      if (pan) { pan.pan.value = o.pan; g.connect(pan).connect(this.ctx.destination); } else g.connect(this.ctx.destination);
      osc.start(t); osc.stop(t + 0.08);
    }
    setTimeout(() => this._loop(), espera);
  }
}

export const vibrar = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch {} };
