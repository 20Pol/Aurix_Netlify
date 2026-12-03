// "Entrena tu casa": el familiar toma fotos, el modelo grande (YOLOE-26s) propone cajas,
// el familiar corrige y se exporta un dataset YOLO listo para el notebook de Colab.
import { db, prefs } from "./db.js";
import { Detector } from "./detector.js";
import { infoClase, CLASES, CLASES_ENTRENAMIENTO } from "./clases.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const HABITACIONES = ["sala", "comedor", "cocina", "dormitorio", "baño", "pasillo", "escalera", "patio", "otro"];

let fotos = [], etiquetador = null, catalogo = null, editor = null;
const proyecto = () => prefs.get("proyecto", { clases: CLASES_ENTRENAMIENTO.slice(), extra: {} });
const guardarProyecto = (p) => prefs.set("proyecto", p);
const nombreEs = (k) => (proyecto().extra[k] ? proyecto().extra[k].es : infoClase(k).es);

export async function iniciarEntrenar(cat) {
  catalogo = cat;
  $("#hab").innerHTML = HABITACIONES.map((h) => `<option>${h}</option>`).join("");
  $("#in-fotos").onchange = (e) => importar(e.target.files);
  $("#in-camara").onchange = (e) => importar(e.target.files);
  $("#btn-auto").onclick = autoEtiquetar;
  $("#btn-zip").onclick = exportar;
  $("#btn-add-clase").onclick = agregarClase;
  $("#btn-borrar-todo").onclick = borrarTodo;
  $("#conf-auto").oninput = (e) => ($("#conf-auto-v").textContent = (+e.target.value).toFixed(2));
  fotos = (await db.todos("fotos")).sort((a, b) => a.fecha - b.fecha);
  pintarClases();
  pintar();
}

function pintarClases() {
  const p = proyecto();
  $("#lista-clases").innerHTML = p.clases.map((k) => `<label class="chip"><input type="checkbox" checked data-k="${esc(k)}"> ${esc(nombreEs(k))}</label>`).join("");
  $("#lista-clases").querySelectorAll("input").forEach((i) => (i.onchange = () => {
    const pp = proyecto();
    if (!i.checked) pp.clases = pp.clases.filter((k) => k !== i.dataset.k);
    guardarProyecto(pp); pintarClases();
  }));
  const quitadas = [...new Set([...CLASES_ENTRENAMIENTO, ...Object.keys(p.extra)])].filter((k) => !p.clases.includes(k));
  $("#clases-quitadas").innerHTML = quitadas.length ? "Volver a agregar: " + quitadas.map((k) => `<button class="lnk" data-k="${esc(k)}">${esc(nombreEs(k))}</button>`).join(" ") : "";
  $("#clases-quitadas").querySelectorAll("button").forEach((b) => (b.onclick = () => { const pp = proyecto(); pp.clases.push(b.dataset.k); guardarProyecto(pp); pintarClases(); }));
}

function agregarClase() {
  const es = $("#nueva-clase").value.trim();
  if (!es) return;
  const H = parseFloat($("#nueva-altura").value) || 0.5;
  const piso = $("#nueva-piso").checked;
  const k = es.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const p = proyecto();
  if (!p.clases.includes(k)) p.clases.push(k);
  p.extra[k] = { es, H, sH: 0.15, riesgo: 0.6, piso };
  CLASES[k] = p.extra[k];
  guardarProyecto(p);
  $("#nueva-clase").value = "";
  pintarClases();
}

async function importar(lista) {
  const hab = $("#hab").value;
  for (const f of lista) {
    try {
      const bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
      const r = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
      const c = new OffscreenCanvas(Math.round(bmp.width * r), Math.round(bmp.height * r));
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await c.convertToBlob({ type: "image/jpeg", quality: 0.9 });
      const foto = { id: crypto.randomUUID(), blob, w: c.width, h: c.height, habitacion: hab, cajas: [], estado: "nueva", fecha: Date.now() };
      await db.put("fotos", foto);
      fotos.push(foto);
    } catch (e) { console.warn("No se pudo leer", f.name, e); }
  }
  pintar();
}

const urls = new Map();
const urlDe = (f) => urls.get(f.id) || (urls.set(f.id, URL.createObjectURL(f.blob)), urls.get(f.id));

function pintar() {
  const rev = fotos.filter((f) => f.estado === "revisada").length;
  const porClase = {};
  fotos.forEach((f) => f.estado === "revisada" && f.cajas.forEach((c) => (porClase[c.k] = (porClase[c.k] || 0) + 1)));
  $("#resumen-fotos").innerHTML = `<b>${fotos.length}</b> fotos · <b>${rev}</b> revisadas · ` +
    (Object.keys(porClase).length ? Object.entries(porClase).map(([k, n]) => `${esc(nombreEs(k))} ${n}`).join(" · ") : "aún sin cajas revisadas");
  $("#grid-fotos").innerHTML = fotos.length ? fotos.map((f, i) => `
    <button class="foto ${f.estado}" data-i="${i}" aria-label="Foto ${i + 1}, ${esc(f.habitacion)}, ${f.estado}, ${f.cajas.length} cajas">
      <img src="${urlDe(f)}" alt="" loading="lazy"><span>${esc(f.habitacion)} · ${f.cajas.length} cajas</span><em>${f.estado}</em>
    </button>`).join("") : `<p class="vacio">Aún no hay fotos. Toma entre 20 y 50 fotos por habitación: de día y de noche, desde la altura del pecho, con la puerta abierta y cerrada.</p>`;
  $("#grid-fotos").querySelectorAll(".foto").forEach((b) => (b.onclick = () => abrirEditor(+b.dataset.i)));
  $("#btn-zip").disabled = !rev;
}

async function cargarEtiquetador(estado) {
  if (etiquetador) return etiquetador;
  estado("Cargando el modelo etiquetador (36 MB, solo la primera vez)…");
  const d = new Detector();
  await d.cargar({ url: new URL(catalogo.etiquetador.archivo, location.href).href, imgsz: catalogo.etiquetador.imgsz, names: catalogo.etiquetador.names });
  etiquetador = d;
  return d;
}

async function autoEtiquetar() {
  const est = (t) => ($("#estado-auto").textContent = t);
  const btn = $("#btn-auto"); btn.disabled = true;
  try {
    const d = await cargarEtiquetador(est);
    const p = proyecto();
    const ids = new Set(d.names.map((n, i) => (p.clases.includes(n) ? i : -1)).filter((i) => i >= 0));
    const conf = +$("#conf-auto").value;
    const pend = fotos.filter((f) => f.estado === "nueva");
    if (!pend.length) { est("No hay fotos nuevas. Las revisadas no se tocan."); return; }
    let i = 0;
    for (const f of pend) {
      est(`Proponiendo cajas ${++i} de ${pend.length}…`);
      const r = await d.detectar(f.blob, { conf, iou: 0.5, clases: ids });
      f.cajas = r.cajas.map((c) => ({ k: c.nombre, x1: c.x1 / r.w, y1: c.y1 / r.h, x2: c.x2 / r.w, y2: c.y2 / r.h, sug: true, score: +c.score.toFixed(2) }));
      f.estado = "sugerida";
      await db.put("fotos", f);
      pintar();
    }
    est(`Listo: ${pend.length} fotos con cajas sugeridas. Ábrelas para revisar y corregir.`);
  } catch (e) { est("Error: " + e.message); }
  finally { btn.disabled = false; }
}

async function borrarTodo() {
  const b = $("#btn-borrar-todo");
  if (b.dataset.ok !== "1") { b.dataset.ok = "1"; b.textContent = "Toca otra vez para borrar todas las fotos"; setTimeout(() => { b.dataset.ok = ""; b.textContent = "Borrar todas las fotos"; }, 4000); return; }
  for (const f of fotos) await db.del("fotos", f.id);
  fotos = []; b.dataset.ok = ""; b.textContent = "Borrar todas las fotos"; pintar();
}

// ---------------- exportar dataset YOLO ----------------
async function exportar() {
  const p = proyecto();
  const rev = fotos.filter((f) => f.estado === "revisada");
  const usadas = [...new Set(rev.flatMap((f) => f.cajas.map((c) => c.k)))];
  const names = [...p.clases.filter((k) => usadas.includes(k)), ...usadas.filter((k) => !p.clases.includes(k))];
  const zip = new JSZip();
  let nT = 0, nV = 0;
  for (const f of rev) {
    const val = parseInt(f.id.replace(/-/g, "").slice(0, 8), 16) % 5 === 0; // ~20 % validación, estable
    const sp = val ? "val" : "train"; val ? nV++ : nT++;
    const base = `${f.habitacion}_${f.id.slice(0, 8)}`;
    zip.file(`images/${sp}/${base}.jpg`, f.blob);
    zip.file(`labels/${sp}/${base}.txt`, f.cajas.map((c) => {
      const cx = (c.x1 + c.x2) / 2, cy = (c.y1 + c.y2) / 2, w = c.x2 - c.x1, h = c.y2 - c.y1;
      return `${names.indexOf(c.k)} ${cx.toFixed(6)} ${cy.toFixed(6)} ${w.toFixed(6)} ${h.toFixed(6)}`;
    }).join("\n"));
  }
  zip.file("data.yaml", `# Dataset exportado desde Aurix · Entrena tu casa\npath: .\ntrain: images/train\nval: images/val\nnames:\n${names.map((n, i) => `  ${i}: ${n}`).join("\n")}\n`);
  zip.file("aurix_dataset.json", JSON.stringify({
    creado: new Date().toISOString(), fotos: rev.length, train: nT, val: nV, names,
    info: Object.fromEntries(names.map((k) => [k, p.extra[k] || (({ es, H, sH, riesgo, piso }) => ({ es, H, sH, riesgo, piso }))(infoClase(k))])),
    habitaciones: rev.reduce((a, f) => ((a[f.habitacion] = (a[f.habitacion] || 0) + 1), a), {}),
  }, null, 1));
  const blob = await zip.generateAsync({ type: "blob" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `aurix_casa_${new Date().toISOString().slice(0, 10)}.zip` });
  document.body.appendChild(a); a.click(); a.remove();
  $("#estado-auto").textContent = `ZIP listo: ${nT} fotos de entrenamiento y ${nV} de validación. Súbelo al notebook de Colab.`;
}

// ---------------- editor de cajas ----------------
async function abrirEditor(i) {
  const dlg = $("#editor");
  const f = fotos[i];
  const img = new Image(); img.src = urlDe(f); await img.decode();
  const cv = $("#ed-lienzo"), ctx = cv.getContext("2d");
  cv.width = f.w; cv.height = f.h;
  editor = { i, f, sel: -1, dibujar: false, arr: null };
  const p = proyecto();
  $("#ed-clase").innerHTML = p.clases.map((k) => `<option value="${esc(k)}">${esc(nombreEs(k))}</option>`).join("");
  $("#ed-titulo").textContent = `Foto ${i + 1} de ${fotos.length} · ${f.habitacion}`;

  const dibuja = () => {
    ctx.drawImage(img, 0, 0, f.w, f.h);
    const lw = Math.max(3, f.w / 250);
    ctx.font = `700 ${Math.round(lw * 7)}px "Atkinson Hyperlegible", sans-serif`;
    f.cajas.forEach((c, j) => {
      const x = c.x1 * f.w, y = c.y1 * f.h, w = (c.x2 - c.x1) * f.w, h = (c.y2 - c.y1) * f.h;
      const col = j === editor.sel ? "#00e5ff" : c.sug ? "#ffd600" : "#34c759";
      ctx.setLineDash(c.sug ? [lw * 3, lw * 2] : []);
      ctx.lineWidth = lw * 2.2; ctx.strokeStyle = "#000"; ctx.strokeRect(x, y, w, h);
      ctx.lineWidth = lw; ctx.strokeStyle = col; ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
      const t = nombreEs(c.k) + (c.sug ? " ?" : "");
      const tw = ctx.measureText(t).width;
      ctx.fillStyle = "#000"; ctx.fillRect(x, Math.max(0, y - lw * 9), tw + lw * 3, lw * 9);
      ctx.fillStyle = col; ctx.fillText(t, x + lw * 1.5, Math.max(lw * 7, y - lw * 2));
      if (j === editor.sel) [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].forEach(([a, b]) => { ctx.fillStyle = "#00e5ff"; ctx.fillRect(a - lw * 3, b - lw * 3, lw * 6, lw * 6); });
    });
    const s = f.cajas[editor.sel];
    $("#ed-clase").disabled = !s; $("#ed-borrar").disabled = !s;
    if (s) $("#ed-clase").value = s.k;
    $("#ed-dibujar").setAttribute("aria-pressed", editor.dibujar);
    $("#ed-info").textContent = `${f.cajas.length} cajas · ${f.cajas.filter((c) => c.sug).length} sugeridas sin confirmar`;
  };
  editor.dibuja = dibuja;

  const pt = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
  cv.onpointerdown = (e) => {
    cv.setPointerCapture(e.pointerId);
    const q = pt(e), tol = 0.04, s = f.cajas[editor.sel];
    if (s) { // ¿esquina de la seleccionada?
      for (const [cx, cy, kx, ky] of [[s.x1, s.y1, "x1", "y1"], [s.x2, s.y1, "x2", "y1"], [s.x1, s.y2, "x1", "y2"], [s.x2, s.y2, "x2", "y2"]])
        if (Math.abs(q.x - cx) < tol && Math.abs(q.y - cy) < tol) { editor.arr = { modo: "esq", kx, ky }; return; }
    }
    if (editor.dibujar) {
      const k = $("#ed-clase").value || p.clases[0];
      f.cajas.push({ k, x1: q.x, y1: q.y, x2: q.x, y2: q.y });
      editor.sel = f.cajas.length - 1; editor.arr = { modo: "esq", kx: "x2", ky: "y2", nueva: true }; dibuja(); return;
    }
    const j = f.cajas.map((c, j) => [c, j]).filter(([c]) => q.x >= c.x1 && q.x <= c.x2 && q.y >= c.y1 && q.y <= c.y2)
      .sort((a, b) => (a[0].x2 - a[0].x1) * (a[0].y2 - a[0].y1) - (b[0].x2 - b[0].x1) * (b[0].y2 - b[0].y1))[0];
    editor.sel = j ? j[1] : -1;
    if (j) editor.arr = { modo: "mover", q0: q, c0: { ...j[0] } };
    dibuja();
  };
  cv.onpointermove = (e) => {
    const a = editor.arr, s = f.cajas[editor.sel];
    if (!a || !s) return;
    const q = pt(e), cl = (v) => Math.max(0, Math.min(1, v));
    if (a.modo === "esq") { s[a.kx] = cl(q.x); s[a.ky] = cl(q.y); }
    else { const dx = q.x - a.q0.x, dy = q.y - a.q0.y; const w = a.c0.x2 - a.c0.x1, h = a.c0.y2 - a.c0.y1; s.x1 = cl(a.c0.x1 + dx); s.y1 = cl(a.c0.y1 + dy); s.x2 = cl(s.x1 + w); s.y2 = cl(s.y1 + h); }
    s.sug = false; dibuja();
  };
  cv.onpointerup = () => {
    const s = f.cajas[editor.sel];
    if (s) { [s.x1, s.x2] = [Math.min(s.x1, s.x2), Math.max(s.x1, s.x2)]; [s.y1, s.y2] = [Math.min(s.y1, s.y2), Math.max(s.y1, s.y2)];
      if ((s.x2 - s.x1) < 0.01 || (s.y2 - s.y1) < 0.01) { f.cajas.splice(editor.sel, 1); editor.sel = -1; } }
    if (editor.arr && editor.arr.nueva) editor.dibujar = false;
    editor.arr = null; dibuja();
  };
  $("#ed-clase").onchange = (e) => { const s = f.cajas[editor.sel]; if (s) { s.k = e.target.value; s.sug = false; dibuja(); } };
  $("#ed-borrar").onclick = () => { if (editor.sel >= 0) { f.cajas.splice(editor.sel, 1); editor.sel = -1; dibuja(); } };
  $("#ed-dibujar").onclick = () => { editor.dibujar = !editor.dibujar; dibuja(); };
  $("#ed-aceptar").onclick = () => { f.cajas.forEach((c) => (c.sug = false)); dibuja(); };
  $("#ed-hab").innerHTML = HABITACIONES.map((h) => `<option ${h === f.habitacion ? "selected" : ""}>${h}</option>`).join("");
  $("#ed-hab").onchange = (e) => (f.habitacion = e.target.value);
  const guardar = async (estado) => { if (estado) f.estado = estado; await db.put("fotos", f); pintar(); };
  $("#ed-listo").onclick = async () => { f.cajas.forEach((c) => (c.sug = false)); await guardar("revisada"); fotos[i + 1] ? abrirEditor(i + 1) : dlg.close(); };
  $("#ed-ant").onclick = async () => { await guardar(); i > 0 && abrirEditor(i - 1); };
  $("#ed-sig").onclick = async () => { await guardar(); fotos[i + 1] && abrirEditor(i + 1); };
  $("#ed-eliminar").onclick = async () => { await db.del("fotos", f.id); fotos.splice(i, 1); pintar(); dlg.close(); };
  $("#ed-cerrar").onclick = async () => { await guardar(); dlg.close(); };
  dibuja();
  if (!dlg.open) dlg.showModal();
}

export const cantidadFotos = () => fotos.length;
