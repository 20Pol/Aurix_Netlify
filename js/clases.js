// Datos por clase (clave = nombre en inglés que entrega el modelo).
// es: nombre hablado · H: altura real típica (m) · sH: variación relativa de esa altura
// riesgo: 0-1, importancia de avisar · piso: el objeto se apoya en el suelo (sirve el método de suelo)
const C = (es, H, sH, riesgo, piso, pl) => ({ es, H, sH, riesgo, piso, pl });

export const CLASES = {
  person: C("persona", 1.65, 0.08, 0.9, true),
  door: C("puerta", 2.05, 0.05, 0.8, true),
  stairs: C("escalera", 1.0, 0.6, 1.0, true),
  chair: C("silla", 0.9, 0.15, 0.7, true),
  stool: C("banco", 0.6, 0.3, 0.7, true),
  table: C("mesa", 0.75, 0.12, 0.7, true),
  "dining table": C("mesa", 0.75, 0.12, 0.7, true),
  sofa: C("sofá", 0.85, 0.15, 0.5, true, "sofás"),
  couch: C("sofá", 0.85, 0.15, 0.5, true, "sofás"),
  bed: C("cama", 0.6, 0.25, 0.4, true),
  toilet: C("inodoro", 0.75, 0.15, 0.3, true),
  refrigerator: C("refrigerador", 1.7, 0.12, 0.4, true, "refrigeradores"),
  "door handle": C("manija", 0.12, 0.4, 0.2, false),
  handle: C("manija", 0.12, 0.4, 0.2, false),
  cabinet: C("gabinete", 0.8, 0.4, 0.4, true),
  "cabinet door": C("puerta de gabinete", 0.7, 0.4, 0.3, false),
  "refrigerator door": C("puerta del refrigerador", 1.0, 0.4, 0.3, false),
  sink: C("lavadero", 0.3, 0.3, 0.3, false),
  television: C("televisor", 0.55, 0.3, 0.2, false),
  tv: C("televisor", 0.55, 0.3, 0.2, false),
  dog: C("perro", 0.5, 0.35, 0.8, true),
  cat: C("gato", 0.28, 0.25, 0.7, true),
  "potted plant": C("maceta", 0.5, 0.5, 0.6, true),
  box: C("caja", 0.35, 0.5, 0.6, true),
  shoe: C("zapato", 0.1, 0.3, 0.5, true),
  "trash can": C("tacho de basura", 0.6, 0.3, 0.6, true),
  bottle: C("botella", 0.25, 0.3, 0.4, false),
  wardrobe: C("ropero", 1.8, 0.12, 0.4, true),
  bathtub: C("tina", 0.55, 0.2, 0.5, true),
  window: C("ventana", 1.2, 0.3, 0.1, false),
  backpack: C("mochila", 0.45, 0.25, 0.5, true),
  laptop: C("laptop", 0.24, 0.2, 0.2, false, "laptops"),
  cup: C("taza", 0.1, 0.25, 0.3, false),
  "washing machine": C("lavadora", 0.85, 0.1, 0.4, true),
  oven: C("horno", 0.6, 0.3, 0.5, false),
  rug: C("alfombra", 0.02, 1, 0.5, true),
  microwave: C("microondas", 0.28, 0.15, 0.2, false),
  toaster: C("tostadora", 0.2, 0.2, 0.2, false),
  book: C("libro", 0.24, 0.3, 0.1, false),
  clock: C("reloj", 0.3, 0.4, 0.1, false),
  "cell phone": C("celular", 0.15, 0.1, 0.2, false, "celulares"),
  remote: C("control remoto", 0.18, 0.15, 0.1, false, "controles remotos"),
  scissors: C("tijeras", 0.18, 0.2, 0.7, false, "tijeras"),
  knife: C("cuchillo", 0.22, 0.25, 0.8, false),
  vase: C("florero", 0.3, 0.4, 0.4, false),
  umbrella: C("paraguas", 0.8, 0.3, 0.4, true, "paraguas"),
  suitcase: C("maleta", 0.6, 0.25, 0.7, true),
  handbag: C("bolso", 0.3, 0.3, 0.3, false),
  bowl: C("tazón", 0.08, 0.3, 0.2, false, "tazones"),
  keyboard: C("teclado", 0.04, 0.3, 0.1, false),
  mouse: C("ratón", 0.04, 0.3, 0.1, false, "ratones"),
  "wine glass": C("copa", 0.2, 0.2, 0.3, false),
  fork: C("tenedor", 0.19, 0.1, 0.2, false),
  spoon: C("cuchara", 0.18, 0.1, 0.1, false),
  bicycle: C("bicicleta", 1.0, 0.15, 0.7, true),
};

// Clases COCO que tiene sentido anunciar dentro de casa (el resto se ignora con el modelo COCO)
export function infoClase(nombre) {
  const k = String(nombre).toLowerCase().replace(/_/g, " ");
  return CLASES[k] || C(k, 0.5, 0.6, 0.2, false);
}
export const esCasa = (nombre) => !!CLASES[String(nombre).toLowerCase().replace(/_/g, " ")];

export function plural(c) {
  if (c.pl) return c.pl;
  const n = c.es;
  return n + (/[aeiouáéíóú]$/.test(n) ? "s" : "es");
}

// Clases sugeridas para "Entrena tu casa" (las mismas claves que usa el notebook de Colab)
export const CLASES_ENTRENAMIENTO = [
  "door", "stairs", "chair", "table", "sofa", "bed", "person", "toilet",
  "refrigerator", "door handle", "cabinet", "dog", "cat", "potted plant",
];
