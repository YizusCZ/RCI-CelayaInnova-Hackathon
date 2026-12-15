import {
  CategoriaSchema,
  ClassificationSchema,
  FueraDeAlcanceCodeSchema,
  type Categoria,
  type Classification,
} from "@celaya/contracts";
import { CATEGORY_DEFAULT_SUBTIPO, getRoute, type RouteEntry } from "./routing-map.ts";

/**
 * Model free text is shown to citizens, on the public map and sent to SIAC. A photo of a sign saying
 * "llama al 461…" or "visita evil.mx" must not turn the classifier into a channel for that text, so links,
 * e-mails, phone numbers and @handles are removed (prompt-injection defence in depth, besides prompt rule 9).
 */
const LINK = /\b(?:https?:\/\/|www\.)\S+|\b[\w.-]+\.(?:com|mx|net|org|info|io|ly|me|xyz|app|link|site|online|gob)(?:\.mx)?(?:\/\S*)?/gi;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?:\+?\d[\s().-]*){7,}/g;
const HANDLE = /(?:^|\s)@\w{2,}/g;
export function scrubFreeText(text: string, fallback: string, max: number): string {
  const clean = text
    .replace(EMAIL, " ")
    .replace(LINK, " ")
    .replace(PHONE, " ")
    .replace(HANDLE, " ")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (clean.length >= 3 ? clean : fallback).slice(0, max);
}

export class InvalidProviderOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidProviderOutputError";
  }
}

/** Extracts the first JSON object from a model answer (tolerates ```json fences and preambles). */
export function extractJsonObject(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) throw new InvalidProviderOutputError("No JSON object in model output");
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new InvalidProviderOutputError("Model output is not valid JSON");
  }
}

const clamp01 = (n: unknown, fallback = 0.5): number => {
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v > 1 && v <= 100 ? v / 100 : v)) : fallback;
};

const P0: ReadonlySet<Categoria> = new Set(["LUMINARIA", "BACHE", "ARBOL", "BASURA_ESCOMBRO", "ANIMAL_MUERTO", "RECOLECCION"]);
export const anilloFor = (c: Categoria): "P0" | "P1" | null => (c === "OTRO" ? null : P0.has(c) ? "P0" : "P1");

/**
 * Coerces a provider's raw JSON into a valid `Classification`: unknown subtypes fall back to the
 * category default, the category is re-derived from the routing map, ranges are clamped.
 */
export function coerceClassification(raw: unknown): Classification {
  if (!raw || typeof raw !== "object") throw new InvalidProviderOutputError("Model output is not an object");
  const o = raw as Record<string, unknown>;
  const cat = CategoriaSchema.safeParse(String(o.categoria ?? "").toUpperCase());
  let categoria: Categoria = cat.success ? cat.data : "OTRO";
  let subtipo = String(o.subtipo ?? "").toUpperCase().trim();
  let route: RouteEntry | undefined = getRoute(subtipo);
  if (!route && categoria !== "OTRO") {
    const def = CATEGORY_DEFAULT_SUBTIPO[categoria];
    route = getRoute(def);
    subtipo = def ?? "OTRO";
  }
  if (route) categoria = route.categoria;
  if (!route) subtipo = "OTRO";

  const fda = FueraDeAlcanceCodeSchema.safeParse(o.fuera_de_alcance);
  const obs = (o.observacion_objetiva ?? {}) as Record<string, unknown>;
  const priv = (o.privacidad ?? {}) as Record<string, unknown>;
  const alternativas = Array.isArray(o.alternativas)
    ? o.alternativas
        .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
        .map((a) => ({ subtipo: String(a.subtipo ?? "OTRO").toUpperCase(), confianza: clamp01(a.confianza, 0) }))
        .slice(0, 3)
    : [];
  const severidad = Math.round(Number(o.severidad));
  const candidate = {
    observacion_objetiva: {
      entorno_visible: String(obs.entorno_visible ?? ""),
      objetos_detectados: Array.isArray(obs.objetos_detectados) ? obs.objetos_detectados.map(String).slice(0, 20) : [],
      condicion_iluminacion: obs.condicion_iluminacion ?? "DESCONOCIDA",
      obstruccion_vial: obs.obstruccion_vial === true,
      calidad_imagen: obs.calidad_imagen ?? "ACEPTABLE",
      posible_captura_pantalla: obs.posible_captura_pantalla === true,
    },
    es_valido: o.es_valido !== false,
    motivo_invalido: o.es_valido === false ? (o.motivo_invalido ?? "SIN_INCIDENCIA") : null,
    fuera_de_alcance: fda.success ? fda.data : null,
    anillo: anilloFor(categoria),
    categoria,
    subtipo,
    confianza: clamp01(o.confianza),
    alternativas,
    severidad: Number.isFinite(severidad) ? Math.min(5, Math.max(1, severidad)) : (route?.severidadBase ?? 3),
    urgencia: ["BAJA", "MEDIA", "ALTA", "CRITICA"].includes(String(o.urgencia)) ? o.urgencia : (route?.urgenciaBase ?? "MEDIA"),
    riesgos: Array.isArray(o.riesgos) ? o.riesgos.map(String).slice(0, 10) : [...(route?.riesgosBase ?? [])],
    resumen_tecnico: scrubFreeText(String(o.resumen_tecnico ?? ""), route?.definicion ?? "Reporte ciudadano", 600),
    titulo_ciudadano: scrubFreeText(String(o.titulo_ciudadano ?? ""), route?.titulo ?? "Reporte ciudadano", 80),
    privacidad: {
      rostros_detectados: priv.rostros_detectados === true,
      placas_detectadas: priv.placas_detectadas === true,
      cajas_difuminado: Array.isArray(priv.cajas_difuminado) ? priv.cajas_difuminado : [],
    },
  };
  const parsed = ClassificationSchema.safeParse(candidate);
  if (!parsed.success) {
    // Retry once without the (optional, frequently malformed) blur boxes and enums.
    const relaxed = ClassificationSchema.safeParse({
      ...candidate,
      observacion_objetiva: { ...candidate.observacion_objetiva, condicion_iluminacion: "DESCONOCIDA", calidad_imagen: "ACEPTABLE" },
      motivo_invalido: candidate.es_valido ? null : "SIN_INCIDENCIA",
      privacidad: { ...candidate.privacidad, cajas_difuminado: [] },
    });
    if (!relaxed.success) throw new InvalidProviderOutputError(`Classification schema mismatch: ${relaxed.error.message}`);
    return relaxed.data;
  }
  return parsed.data;
}

/**
 * Removes contact data (phones, e-mails, links, @usuarios) from text that reaches SIAC or the crews.
 * The citizen chooses to share contact only through the opt-in form, never through the description.
 */
export function redactPII(text: string): string {
  return text
    .replace(/https?:\/\/\S+|www\.\S+/gi, "[enlace]")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[correo]")
    .replace(/(?<![\w])@\w{3,}/g, "[usuario]")
    .replace(/(\+?\d[\d\s().-]{6,}\d)/g, (m) => (m.replace(/\D/g, "").length >= 7 ? "[telefono]" : m));
}

/** Builds a full Classification from a routing entry (used by the rules-only path). */
export function classificationFromRoute(
  subtipo: string,
  opts: { confianza: number; hasImage: boolean; transcript?: string },
): Classification {
  const route = getRoute(subtipo);
  const categoria: Categoria = route?.categoria ?? "OTRO";
  return ClassificationSchema.parse({
    observacion_objetiva: {
      entorno_visible: opts.hasImage ? "Imagen no analizada (clasificacion lexica)" : "Sin imagen",
      objetos_detectados: [],
      condicion_iluminacion: opts.hasImage ? "DESCONOCIDA" : "SIN_IMAGEN",
      obstruccion_vial: false,
      calidad_imagen: opts.hasImage ? "ACEPTABLE" : "SIN_IMAGEN",
      posible_captura_pantalla: false,
    },
    es_valido: true,
    motivo_invalido: null,
    fuera_de_alcance: null,
    anillo: anilloFor(categoria),
    categoria,
    subtipo: route ? route.subtipo : "OTRO",
    confianza: opts.confianza,
    alternativas: [],
    severidad: route?.severidadBase ?? 3,
    urgencia: route?.urgenciaBase ?? "MEDIA",
    riesgos: [...(route?.riesgosBase ?? [])],
    resumen_tecnico: `${route?.titulo ?? "Reporte ciudadano"}. ${opts.transcript ? `Ciudadano: ${redactPII(opts.transcript.trim()).slice(0, 200)}` : ""}`.trim(),
    titulo_ciudadano: route?.titulo ?? "Reporte ciudadano",
    privacidad: { rostros_detectados: false, placas_detectadas: false, cajas_difuminado: [] },
  });
}
