/**
 * Clasificador de texto destilado ("alumno"). Regresión logística multinomial sobre palabras, pares de
 * palabras y fragmentos de 4 letras, entrenada con las etiquetas que puso un modelo grande ("maestro",
 * Gemini 2.5 Flash) sobre un corpus de frases en español de Celaya (scripts/destilado/).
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

const VACIAS = new Set(["el", "la", "los", "las", "un", "una", "de", "del", "en", "y", "a", "al", "es", "se", "me", "mi", "por", "para", "con", "lo", "le", "su", "ke"]);

/** Rasgos dispersos de una frase (sin repetir). */
export function rasgos(texto: string): string[] {
  const t = plegar(texto);
  if (!t) return [];
  const toks = t.split(" ");
  const out = new Set<string>();
  for (const w of toks) {
    if (w.length >= 2 && !VACIAS.has(w)) out.add(`w:${w}`);
    if (w.length >= 4) {
      const b = `<${w}>`;
      for (let i = 0; i + 4 <= b.length; i++) out.add(`c:${b.slice(i, i + 4)}`);
    }
  }
  for (let i = 0; i + 1 < toks.length; i++) out.add(`b:${toks[i]}_${toks[i + 1]}`);
  return [...out];
}

export function predecir(m: ModeloAlumno, texto: string): VeredictoAlumno | null {
  const fs = rasgos(texto).filter((f) => m.pesos[f]);
  if (fs.length === 0) return null;
  const z = [...m.sesgo];
  for (const f of fs) for (const [k, w] of m.pesos[f]!) z[k]! += w;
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
export function modeloAlumno(): ModeloAlumno | null {
  if (cache !== undefined) return cache;
  try {
    cache = JSON.parse(readFileSync(new URL("./modelo.json", import.meta.url), "utf8")) as ModeloAlumno;
  } catch {
    cache = null;
  }
  return cache;
}
