// Estimación híbrida de distancia (altura + suelo) con fusión por varianza inversa.
//
//  Método A · altura:  dA = f · H / h        (H = altura real de la clase, h = alto de la caja en px)
//  Método B · suelo:   dB = hc / tan(θ + atan((yb − cy) / f))
//                      (hc = altura del celular, θ = inclinación hacia abajo, yb = base de la caja)
//  Fusión:             d = (dA/σA² + dB/σB²) / (1/σA² + 1/σB²)
//  Seguimiento:        filtro de Kalman 1D por objeto, para que el número no salte.
import { infoClase } from "./clases.js";

const RAD = Math.PI / 180;
export const HFOV_DEFECTO = 68; // grados sobre el lado largo de la imagen (cámara principal típica)

export function focalPorDefecto(w, h, hfov = HFOV_DEFECTO) {
  return (Math.max(w, h) / 2) / Math.tan((hfov / 2) * RAD);
}

// cfg: { f (px), hc (m), pitch (rad, + hacia abajo) | null, sigmaPitch (rad) }
export function estimar(caja, W, H, cfg) {
  const c = infoClase(caja.nombre);
  const { x1, y1, x2, y2 } = caja;
  const h = Math.max(1, y2 - y1);
  const borde = Math.max(3, 0.01 * H);
  const cortadaArriba = y1 <= borde;
  const cortadaAbajo = y2 >= H - borde;
  const cy = H / 2, cx = W / 2, f = cfg.f;
  const res = { A: null, B: null, d: null, sigma: null, cota: false, metodo: "" };

  // A · altura (si la caja está cortada arriba o abajo, el alto visible es menor → dA es solo un máximo)
  const dA = (f * c.H) / h;
  const sA = dA * Math.hypot(c.sH, 0.06); // variación de la clase + ruido de la caja
  if (!cortadaArriba && !cortadaAbajo) res.A = { d: dA, s: sA };

  // B · suelo (solo objetos apoyados en el piso y con la base visible)
  const pitch = cfg.pitch;
  if (c.piso && !cortadaAbajo && pitch != null && cfg.hc > 0) {
    const phi = pitch + Math.atan((y2 - cy) / f);
    if (phi > 1.5 * RAD) {
      const dB = cfg.hc / Math.tan(phi);
      const sPhi = Math.hypot(cfg.sigmaPitch ?? 2 * RAD, (0.02 * h + 2) / f);
      const sB = Math.hypot((cfg.hc / Math.sin(phi) ** 2) * sPhi, dB * 0.05);
      if (dB < 15) res.B = { d: dB, s: sB };
    }
  }

  if (res.A && res.B) {
    const wA = 1 / res.A.s ** 2, wB = 1 / res.B.s ** 2;
    res.d = (res.A.d * wA + res.B.d * wB) / (wA + wB);
    res.sigma = Math.sqrt(1 / (wA + wB));
    res.metodo = "fusión";
  } else if (res.B) {
    Object.assign(res, { d: res.B.d, sigma: res.B.s, metodo: "suelo" });
  } else if (res.A) {
    Object.assign(res, { d: res.A.d, sigma: res.A.s, metodo: "altura" });
  } else {
    // ambas fallan: el objeto está cortado. Usamos la altura como cota superior.
    let d = dA;
    if (cortadaAbajo && pitch != null && cfg.hc > 0) {
      // lo más cerca que se ve del piso en la imagen: el objeto está más cerca que eso
      const phiMin = pitch + Math.atan((H - cy) / f);
      if (phiMin > 1.5 * RAD) d = Math.min(d, cfg.hc / Math.tan(phiMin));
    }
    Object.assign(res, { d, sigma: d * 0.5, cota: true, metodo: "cota" });
  }
  res.ang = Math.atan(((x1 + x2) / 2 - cx) / f) / RAD; // grados, − izquierda / + derecha
  return res;
}

// Kalman 1D (modelo de posición casi constante)
export class Kalman1D {
  constructor(q = 0.25) { this.x = null; this.P = 0; this.q = q; this.t = 0; }
  update(z, sigma, t) {
    if (this.x == null) { this.x = z; this.P = sigma ** 2; this.t = t; return z; }
    const dt = Math.max(0.01, (t - this.t) / 1000);
    this.t = t;
    this.P += this.q * dt; // el objeto (o la persona) se mueve
    const K = this.P / (this.P + sigma ** 2);
    this.x += K * (z - this.x);
    this.P *= 1 - K;
    return this.x;
  }
}

// Inclinación de la cámara trasera desde DeviceOrientation (beta, gamma en grados).
// El eje óptico es −z del equipo; su componente hacia abajo es cos β · cos γ.
// Vertical en retrato (β=90) → 0 · acostado mirando al piso (β=0, γ=0) → 90°. Igual en Android e iOS.
export function pitchDesdeOrientacion(beta, gamma) {
  if (beta == null || gamma == null) return null;
  const v = Math.cos(beta * RAD) * Math.cos(gamma * RAD);
  return Math.asin(Math.max(-1, Math.min(1, v))); // rad, + = mirando hacia abajo
}
