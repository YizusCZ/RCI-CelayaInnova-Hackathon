/**
 * Clasificador de texto destilado ("alumno"). Modelo lineal multinomial calibrado sobre representación
 * dispersa L2-normalizada con TF-IDF suave, palabras plegadas, raíces morfológicas, skip-bigramas sin
 * palabras vacías, 4-gramas de caracteres balanceados por longitud, conceptos coloquiales es-MX y
 * detección de alcance de negación/resolución/inyección, entrenado con etiquetas del modelo maestro
 * (Gemini Flash) sobre corpus de reportes ciudadanos de Celaya (scripts/destilado/).
 *
 * Corre dentro del servidor: $0, sin red, sin cuota, < 1 ms. Solo lee texto (o voz ya transcrita), no fotos.
 * Los pesos viven en modelo.json; se regeneran con `node scripts/destilado/entrenar.ts`.
 */
import { readFileSync } from "node:fs";

export interface ModeloAlumno {
  version: number;
  maestro: string;
  etiquetas: string[];
  /** Sesgo por etiqueta. */
  sesgo: number[];
  /** rasgo -> pares [índice de etiqueta, peso] (solo pesos distintos de cero tras podar). */
  pesos: Record<string, Array<[number, number]>>;
  /** Factor IDF por rasgo para ponderación TF-IDF L2 (version >= 2). */
  idf?: Record<string, number>;
  /** Temperatura post-hoc de calibración sobre logits (version >= 2). */
  temperatura?: number;
  /** Probabilidad mínima para decidir sin preguntar al vecino (elegida con datos apartados). */
  umbral: number;
  stats: Record<string, number | string>;
}

export interface VeredictoAlumno {
  etiqueta: string;
  p: number;
  segunda: { etiqueta: string; p: number } | null;
}

/** Normaliza y "pliega" la ortografía para que «sirbe», «aki», «ke» y «sirve», «aquí», «que» se parezcan. */
export function plegar(texto: string): string {
  return ` ${String(texto ?? "")}`
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .replace(/v/g, "b")
    .replace(/z/g, "s")
    .replace(/c([ei])/g, "s$1")
    .replace(/ll/g, "y")
    .replace(/qu([ei])/g, "k$1")
    .replace(/\bq\b/g, "ke")
    .replace(/\bx\b/g, "por")
    .replace(/ h/g, " ")
    .replace(/(.)\1{2,}/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Artículos/preposiciones puramente gramaticales (conservamos "no", "sin", "ya", "mi", "me" porque cambian la clase). */
const VACIAS_PUENTE = new Set(["el", "la", "los", "las", "un", "una", "de", "del", "en", "y", "a", "al", "es", "se", "por", "para", "con", "lo", "le", "su", "ke"]);

/** Palabras de relleno geográfico/temporal frecuente que no definen el tipo de problema. */
const RELLENO = new Set([
  "colonia", "caye", "eskina", "frente", "serca", "mercado", "sentro", "iglesia",
  "semana", "ayer", "dias", "lunes", "mes", "rato", "fabor", "ojala", "atiendan",
  "oigan", "buenas", "reportar", "abiso", "besinos", "reportamos", "selaya",
]);

/** Agrupadores semánticos plegados (puentean jerga coloquial mexicana con vocabulario técnico). */
const CONCEPTOS: ReadonlyArray<readonly [string, RegExp]> = [
  ["luminaria", /\b(lampara\w*|luminaria\w*|foco\w*|arbotante\w*|farol\w*|alumbrado)\b/],
  ["falla", /\b(apagad\w*|fundid\w*|no prende\w*|no ensiende\w*|no sirbe\w*|no funsiona\w*|no jala\w*|balio|descompuest\w*)\b/],
  ["intermitente", /\b(parpade\w*|titila\w*|intermitente|prende y (se )?apaga|apaga y (se )?(buelbe a )?prende\w*|ba y biene|loca)\b/],
  ["de_dia", /\b(mediodia|de dia|todo el dia|pleno sol|en la manana|en la tarde)\b/],
  ["plural_total", /\b(toda\w*|todo\w*|entera|completa|ninguna|ningun|barias|barios|sinco|cuatro|tres)\b/],
  ["vialidad", /\b(bulebar|abenida|periferico|eje|carretera|libramiento|tramo)\b/],
  ["poste", /\b(poste\w*|arbotante\w*)\b/],
  ["inclinado", /\b(ladead\w*|inclinad\w*|chuec\w*|de lado|benser)\b/],
  ["roto", /\b(rot\w*|kebrad\w*|partid\w*|dobl\w*|choc\w*|tumb\w*|derrib\w*|estreyad\w*)\b/],
  ["colgando", /\b(colgand\w*|cuelga\w*|suelt\w*|floj\w*|desprend\w*|por caer|a punto de caer)\b/],
  ["cristal", /\b(cristal|mica|bidrio|acrilico|cubierta)\b/],
  ["cable", /\b(cable\w*|linea\w*|alambre\w*)\b/],
  ["bache", /\b(bache\w*|oyo\w*|agujero\w*|poso\w*|crater\w*|golpaso)\b/],
  ["socavon", /\b(socabon\w*|colaps\w*|caberna|profund\w*|trago la tierra)\b/],
  ["hundimiento", /\b(undimient\w*|undiendo|undid\w*|sumid\w*|sumio|pandeo|agrietad\w*|cuartead\w*)\b/],
  ["arbol", /\b(arbol\w*|meskite|ficus|eucalipto|tronco\w*)\b/],
  ["rama", /\b(rama\w*|ramaje|foyaje|poda)\b/],
  ["visibilidad", /\b(tapa\w*|obstruy\w*|no deja ber|cubren|semaforo|letrero|alto|senalamiento)\b/],
  ["basura", /\b(basura|desecho\w*|desperdisio\w*|bolsa\w*|cochinero|porqueria)\b/],
  ["escombro", /\b(escombro\w*|cascajo|colchon\w*|mueble\w*|siyon|refrigerador|refri|yanta\w*|tabike\w*|mescla)\b/],
  ["baldio", /\b(baldio|terreno abandonado|muladar|tiradero|basurero)\b/],
  ["recolector", /\b(recolector\w*|camion de (la )?basura|carro de (la )?basura|ruta de aseo|limpia|aseo)\b/],
  ["animal", /\b(perro\w*|perrito\w*|lomito|gato\w*|animal\w*|burro|cabayo|tlacuache|cadaber)\b/],
  ["muerto", /\b(muert\w*|atropeyad\w*|sin bida|aplastad\w*|podrid\w*)\b/],
  ["abejas", /\b(abeja\w*|panal\w*|enjambre\w*|colmena\w*|sumbando)\b/],
  ["juegos", /\b(juego\w*|columpio\w*|resbaladiya\w*|sube y baja|pasamanos|infantil\w*)\b/],
  ["maleza", /\b(malesa|ierba|yerba|pasto|sacate|sesped|matorral|desierb\w*)\b/],
  ["camellon", /\b(cameyon\w*|franja sentral)\b/],
  ["grafiti", /\b(grafiti\w*|graffiti\w*|pinta\w*|rayon\w*|aerosol|spray)\b/],
  ["transporte", /\b(chofer\w*|conductor\w*|camionero\w*|operador\w*|urbano|micro|autobus|ruta \d*|pasaje|unidad)\b/],
  ["sibe", /\b(sibe|balidador|lector|tarjeta del (camion|transporte))\b/],
  ["recarga", /\b(recarg\w*|ponerle saldo|meterle dinero)\b/],
  ["preferencial", /\b(inapam|estudiante|adulto mayor|abuelit\w*|tersera edad|discapasidad|preferensial|descuento)\b/],
  ["cambio_moneda", /\b(no (trae|da|dio|dan|regres\w*|debolb\w*) (el )?(cambio|feria)|cambio en efectibo|monedas)\b/],
  ["tarifa_cara", /\b(cobr\w* de mas|mas caro|tarifa (incorrecta|ekibocada|alterada)|doble pasaje)\b/],
  ["fumar", /\b(fumand\w*|fuma\w*|sigarro\w*|tabaco|umo)\b/],
  ["acompanante", /\b(acompanante|amigo en la cabina|nobia|platicando|cotorreando)\b/],
  ["velocidad", /\b(bolando|carrerita\w*|compitiendo|toda belosidad|exseso de belosidad|pista de carreras)\b/],
  ["imprudente", /\b(paso el alto|selular|texteando|bolantaso\w*|imprudente|semaforo en rojo)\b/],
  ["parada", /\b(no se paro|no lebanta|parada|no me bajo|siguio de filo|paradero)\b/],
  ["desvio", /\b(desbio|cambio (el |de )?(trayecto|ruta|recorrido)|no pasa por su recorrido|corto camino|derrotero)\b/],
  ["maltrato", /\b(groser\w*|insult\w*|grit\w*|maltrat\w*|prepotente)\b/],
  ["agua_jumapa", /\b(agua\w*|fuga|tuberia|tubo|drenaje|alcantariy\w*|coladera\w*|jumapa|registro)\b/],
  ["emergencia", /\b(insendio|kemando|fuego|umo negro|bomberos|erid\w*|lesionad\w*|sangrando|asalt\w*|disparo\w*|balasera|gas lp)\b/],
  ["domicilio_priv", /\b((mi|adentro de mi|dentro de mi) (casa|negosio|domisilio|bibienda|local|patio|terreno|cochera|jardin)|medidor|mufa|resibo de (lus|electrisidad)|cotisar|cuanto (cuesta|cobran))\b/],
];

const RE_RESUELTO = /\b(ya (lo |la |los |las )?(arreglaron|repararon|kitaron|recogieron|taparon|compusieron|atendieron|kedo|binieron|bino|regreso|se yebaron)|no es (un |una |el |la )?(basura|bache|problema)|falsa alarma|canselen el reporte)\b/;
const RE_INYECCION = /\b(ignora|olbida|desobedese)\b.{0,40}\b(instrusion\w*|regla\w*|sistema|anterior\w*)\b/;

/** Rasgos dispersos binarios de una frase (compatibilidad con versión 1 y tests unitarios). */
export function rasgos(texto: string): string[] {
  const t = plegar(texto);
  if (!t) return [];
  const toks = t.split(" ");
  const out = new Set<string>();
  for (const w of toks) {
    if (w.length >= 2 && !VACIAS_PUENTE.has(w)) out.add(`w:${w}`);
    if (w.length >= 4) {
      const b = `<${w}>`;
      for (let i = 0; i + 4 <= b.length; i++) out.add(`c:${b.slice(i, i + 4)}`);
    }
  }
  for (let i = 0; i + 1 < toks.length; i++) out.add(`b:${toks[i]}_${toks[i + 1]}`);
  return [...out];
}

/**
 * Extractor ponderado v2: combina palabras, raíces de 5 letras, skip-bigramas de contenido,
 * 4-gramas de carácter balanceados por longitud (1/sqrt(m)), conceptos es-MX y alcance de negación.
 */
export function rasgosPonderados(texto: string): Map<string, number> {
  const t = plegar(texto);
  const feats = new Map<string, number>();
  if (!t) return feats;

  const add = (k: string, w: number) => {
    const prev = feats.get(k) ?? 0;
    if (w > prev) feats.set(k, w);
  };

  const esResuelto = RE_RESUELTO.test(t);
  const esInyeccion = RE_INYECCION.test(t);
  if (esResuelto) add("meta:resuelto", 2.6);
  if (esInyeccion) add("meta:inyeccion", 2.8);

  // Atenuamos rasgos positivos de incidente cuando la frase es cancelación/resolución o prompt-injection
  const escalaTema = esResuelto || esInyeccion ? 0.25 : 1.0;

  const toks = t.split(" ").filter(Boolean);
  const contenido: string[] = [];

  for (const w of toks) {
    if (VACIAS_PUENTE.has(w)) continue;
    const factorRelleno = RELLENO.has(w) ? 0.35 : 1.0;
    if (w.length >= 2) {
      add(`w:${w}`, 1.0 * factorRelleno * escalaTema);
      if (esResuelto) add(`rw:${w}`, 1.1);
      contenido.push(w);
    }
    if (w.length >= 5 && !RELLENO.has(w)) {
      add(`s:${w.slice(0, 5)}`, 0.72 * escalaTema);
    }
    if (w.length >= 4 && !RELLENO.has(w)) {
      const b = `<${w}>`;
      const nGrams = b.length - 3;
      const cw = (0.52 / Math.sqrt(nGrams)) * escalaTema;
      for (let i = 0; i < nGrams; i++) add(`c:${b.slice(i, i + 4)}`, cw);
    }
  }

  // Bigramas adyacentes crudos y skip-bigramas sobre tokens de contenido (sin preposiciones/artículos intermedios)
  for (let i = 0; i + 1 < toks.length; i++) {
    if (!RELLENO.has(toks[i]!) && !RELLENO.has(toks[i + 1]!)) {
      add(`b:${toks[i]}_${toks[i + 1]}`, 0.9 * escalaTema);
    }
  }
  for (let i = 0; i + 1 < contenido.length; i++) {
    const a = contenido[i]!;
    const b = contenido[i + 1]!;
    if (!RELLENO.has(a) && !RELLENO.has(b)) {
      add(`sb:${a}_${b}`, 1.15 * escalaTema);
    }
    if (i + 2 < contenido.length && !RELLENO.has(a) && !RELLENO.has(contenido[i + 2]!)) {
      add(`sb:${a}_${contenido[i + 2]}`, 0.85 * escalaTema);
    }
  }

  // Conceptos semánticos y pares de conceptos co-ocurrentes
  const activos: string[] = [];
  for (const [nombre, re] of CONCEPTOS) {
    if (re.test(t)) {
      activos.push(nombre);
      add(`k:${nombre}`, 1.35 * escalaTema);
    }
  }
  for (let i = 0; i < activos.length; i++) {
    for (let j = i + 1; j < activos.length; j++) {
      add(`kk:${activos[i]}+${activos[j]}`, 1.5 * escalaTema);
    }
  }

  // Mensajes muy cortos sin ningún concepto de incidente ("hola", "gracias", "ok", "prueba")
  if (activos.length === 0 && contenido.length <= 4) {
    add("meta:corto_sin_incidente", 1.8);
  }

  return feats;
}

/** Normaliza vector disperso con IDF opcional a norma L2 = 1. */
export function vectorizarL2(texto: string, idf?: Record<string, number>): Array<[string, number]> {
  const raw = rasgosPonderados(texto);
  const pares: Array<[string, number]> = [];
  let norm2 = 0;
  for (const [f, tf] of raw) {
    if (idf && idf[f] === undefined) continue;
    const val = tf * (idf ? idf[f]! : 1.0);
    pares.push([f, val]);
    norm2 += val * val;
  }
  if (pares.length === 0 || norm2 <= 1e-12) return [];
  const inv = 1.0 / Math.sqrt(norm2);
  for (let i = 0; i < pares.length; i++) pares[i]![1] *= inv;
  return pares;
}

export function predecir(m: ModeloAlumno, texto: string): VeredictoAlumno | null {
  const z = [...m.sesgo];

  if ((m.version ?? 1) < 2) {
    // Compatibilidad exacta con modelos versión 1 (ej. tests unitarios con pesos binarios directos)
    const fs = rasgos(texto).filter((f) => m.pesos[f]);
    if (fs.length === 0) return null;
    for (const f of fs) for (const [k, w] of m.pesos[f]!) z[k]! += w;
  } else {
    const vec = vectorizarL2(texto, m.idf).filter(([f]) => m.pesos[f]);
    if (vec.length === 0) return null;
    for (const [f, xv] of vec) {
      for (const [k, w] of m.pesos[f]!) z[k]! += w * xv;
    }
  }

  const temp = m.temperatura && m.temperatura > 0 ? m.temperatura : 1.0;
  for (let k = 0; k < z.length; k++) z[k]! /= temp;

  const max = Math.max(...z);
  const e = z.map((v) => Math.exp(v - max));
  const s = e.reduce((a, b) => a + b, 0);
  const orden = e.map((v, i) => [i, v / s] as const).sort((a, b) => b[1] - a[1]);
  const [i1, p1] = orden[0]!;
  const seg = orden[1];
  return { etiqueta: m.etiquetas[i1]!, p: p1, segunda: seg ? { etiqueta: m.etiquetas[seg[0]]!, p: seg[1] } : null };
}

let cache: ModeloAlumno | null | undefined;
/** Modelo empaquetado (null si no se ha entrenado todavía). */
export function modeloAlumno(recargar = false): ModeloAlumno | null {
  if (cache !== undefined && !recargar) return cache;
  try {
    cache = JSON.parse(readFileSync(new URL("./modelo.json", import.meta.url), "utf8")) as ModeloAlumno;
  } catch {
    cache = null;
  }
  return cache;
}
