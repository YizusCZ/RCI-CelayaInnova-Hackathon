/**
 * Guía de voz ciudadana de Celaya Reporta: las 7 reglas obligatorias convertidas en un revisor
 * determinista. Todo texto que vea la ciudadanía (app, push, ficha, errores) debe pasar `revisarTexto`.
 *
 *  R1 Trato de "tú", con respeto y sin exceso de confianza.
 *  R2 Máximo 2 oraciones por mensaje.
 *  R3 Sin muletillas de IA.
 *  R4 Sin jerga legal o de oficina.
 *  R5 Sin signos de exclamación ni emojis celebratorios.
 *  R6 Si falta información, una sola pregunta concreta.
 *  R7 Sin plazos ni promesas que no vengan del sistema.
 */

export type ReglaId = "R1_TRATO" | "R2_LONGITUD" | "R3_MULETILLA" | "R4_JERGA" | "R5_EXCLAMACION" | "R6_UNA_PREGUNTA" | "R7_PROMESA";

export interface Hallazgo {
  regla: ReglaId;
  fragmento: string;
  sugerencia?: string;
}

export interface OpcionesRevision {
  /**
   * El texto incluye un plazo leído del sistema (p. ej. SLA del catálogo SIAC o `venceEl`).
   * Solo así se permiten cifras de días u horas (R7).
   */
  plazoDelSistema?: boolean;
  /** Límite de oraciones (R2). Por defecto 2. */
  maxOraciones?: number;
}

/** Minúsculas y sin acentos, para comparar sin depender de la ortografía del texto. */
export function plano(texto: string): string {
  return texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export const MULETILLAS_IA: readonly string[] = [
  "es importante destacar",
  "es importante mencionar",
  "cabe destacar",
  "cabe mencionar",
  "en resumen",
  "en conclusion",
  "estoy aqui para ayudarte",
  "estamos aqui para ayudarte",
  "lamento los inconvenientes",
  "lamentamos los inconvenientes",
  "disculpa las molestias",
  "tu aporte es muy valioso",
  "tu reporte es muy valioso",
  "entiendo tu frustracion",
  "entendemos tu frustracion",
  "gracias por tu paciencia",
  "no dudes en",
  "como modelo de lenguaje",
];

/** R4: palabra de oficina → palabra ciudadana. Las expresiones se evalúan sobre `plano()`. */
export const JERGA: ReadonlyArray<{ patron: RegExp; sugerencia: string }> = [
  { patron: /\bradic(?:ar|a|as|o|amos|ado|ada|ados|adas|aremos|ara|acion)\b/, sugerencia: "enviar" },
  { patron: /\bincidencias?\b/, sugerencia: "problema o reporte" },
  { patron: /\bsubsan\w*/, sugerencia: "completar" },
  { patron: /\bgestion\w*/, sugerencia: "resolver" },
  { patron: /\bcanaliza\w*/, sugerencia: "enviar a la dependencia" },
  { patron: /\b(?:tramitar|tramitaremos|tramitado)\b/, sugerencia: "enviar" },
  { patron: /\bpeticionario\b/, sugerencia: "tú" },
  { patron: /\bciudadano solicitante\b/, sugerencia: "tú" },
  { patron: /\bpor medio del presente\b/, sugerencia: "(quitar)" },
  { patron: /\ba efecto de\b/, sugerencia: "para" },
];

/** R1: trato de usted o confianza excesiva. */
const TRATO: ReadonlyArray<{ patron: RegExp; sugerencia: string }> = [
  { patron: /\bustede?s?\b/, sugerencia: "tú" },
  { patron: /\b(?:amig[oa]|compa|carnal|wey|guey|mi rey|mi reina|jefe|jefa|cariño|corazon)\b/, sugerencia: "(quitar el apodo)" },
];

/** R5: emojis de celebración o efusividad. */
const EMOJIS_CELEBRATORIOS = /[\u{1F389}\u{1F38A}\u{1F973}\u{2728}\u{1F44F}\u{1F64C}\u{1F4AA}\u{2705}\u{1F600}-\u{1F606}\u{1F60A}\u{1F60D}\u{1F929}\u{1F31F}\u{2B50}\u{1F525}\u{1F680}\u{1F44D}]/u;

/** R7: promesas o plazos sin dato del sistema. */
const PROMESAS: readonly RegExp[] = [
  /\ba la brevedad\b/,
  /\ben breve\b/,
  /\bpronto\b/,
  /\blo antes posible\b/,
  /\bgarantiz\w*/,
  /\bte aseguramos\b/,
  /\b(?:resolveremos|repararemos|arreglaremos|atenderemos|solucionaremos)\b/,
  /\bquedara (?:resuelto|arreglado|reparado|listo)\b/,
  /\ben cuanto (?:este|haya|se pueda)\b/,
];
const PLAZO_NUMERICO = /\b(?:en|dentro de|antes de|maximo)\s+(?:\d+|un|una|dos|tres|cuatro|cinco)\s+(?:minutos?|horas?|dias?|semanas?|meses?)\b/;

/**
 * Cuenta oraciones: cortes en . ? ! … seguidos de espacio o fin. No corta en números (#49412, 3.5),
 * abreviaturas comunes (Av., No., Col.) ni en los puntos suspensivos de un texto que aún carga.
 */
export function contarOraciones(texto: string): number {
  const limpio = texto
    .replace(/\b(av|no|col|num|sr|sra|lic|ing|dr|dra|calz|blvd|prol|esq)\./gi, "$1")
    .replace(/(\d)\.(\d)/g, "$1$2")
    .trim();
  if (!limpio) return 0;
  const partes = limpio.split(/(?<=[.?!…])\s+/).filter((p) => /[\p{L}\p{N}]/u.test(p));
  return partes.length;
}

export function revisarTexto(texto: string, opciones: OpcionesRevision = {}): Hallazgo[] {
  const hallazgos: Hallazgo[] = [];
  const p = plano(texto);
  const max = opciones.maxOraciones ?? 2;

  for (const t of TRATO) {
    const m = p.match(t.patron);
    if (m) hallazgos.push({ regla: "R1_TRATO", fragmento: m[0], sugerencia: t.sugerencia });
  }

  const n = contarOraciones(texto);
  if (n > max) hallazgos.push({ regla: "R2_LONGITUD", fragmento: `${n} oraciones`, sugerencia: `máximo ${max}` });

  for (const m of MULETILLAS_IA) {
    if (p.includes(m)) hallazgos.push({ regla: "R3_MULETILLA", fragmento: m, sugerencia: "ir directo al dato" });
  }

  for (const j of JERGA) {
    const m = p.match(j.patron);
    if (m) hallazgos.push({ regla: "R4_JERGA", fragmento: m[0], sugerencia: j.sugerencia });
  }

  if (/[!¡]/.test(texto)) hallazgos.push({ regla: "R5_EXCLAMACION", fragmento: (texto.match(/[^.?!¡]*[!¡][^.?!]*/) ?? ["!"])[0].trim() });
  const emoji = texto.match(EMOJIS_CELEBRATORIOS);
  if (emoji) hallazgos.push({ regla: "R5_EXCLAMACION", fragmento: emoji[0] });

  const preguntas = (texto.match(/\?/g) ?? []).length;
  if (preguntas > 1) hallazgos.push({ regla: "R6_UNA_PREGUNTA", fragmento: `${preguntas} preguntas`, sugerencia: "una sola pregunta concreta" });

  for (const r of PROMESAS) {
    const m = p.match(r);
    if (m) hallazgos.push({ regla: "R7_PROMESA", fragmento: m[0], sugerencia: "decir solo lo que el sistema sabe" });
  }
  if (!opciones.plazoDelSistema) {
    const m = p.match(PLAZO_NUMERICO);
    if (m) hallazgos.push({ regla: "R7_PROMESA", fragmento: m[0], sugerencia: "usar el SLA o venceEl del sistema" });
  }
  return hallazgos;
}

export function cumpleVoz(texto: string, opciones?: OpcionesRevision): boolean {
  return revisarTexto(texto, opciones).length === 0;
}

/** Lanza si el texto rompe la guía. Útil para fijar textos en tiempo de arranque o en pruebas. */
export function asegurarVoz(texto: string, opciones?: OpcionesRevision): string {
  const h = revisarTexto(texto, opciones);
  if (h.length) throw new Error(`Texto fuera de la guía de voz (${h.map((x) => `${x.regla}: "${x.fragmento}"`).join("; ")}): ${texto}`);
  return texto;
}
