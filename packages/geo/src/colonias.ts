import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BLOCKED_COLONIA_IDS, MAX_CALLE_LENGTH, type SiacColonia } from "@celaya/contracts";

/**
 * Deterministic canonical colony overrides (`Readonly<Record<string, number>>`),
 * 100% verified against `fixtures/siac/catalogoColonias.json` (§2.3 H16, §5.5):
 * resolves exact duplicate IDs, orthographic variants, dirty spaces, and prefix collisions.
 */
export const COLONIA_CANONICAL_OVERRIDES: Readonly<Record<string, number>> = {
  CENTRO: 2,
  "CELAYA CENTRO": 2,
  "ZONA CENTRO": 2,
  "EL CENTRO": 2,
  "CENTRO HISTORICO": 2,
  ALAMEDA: 3,
  "EMILIANO ZAPATA": 6,
  INSURGENTES: 9,
  RENACIMIENTO: 16,
  RESURECCION: 18,
  "VALLE HERMOSO": 21,
  "TRES GUERRAS": 22,
  TRESGUERRAS: 22,
  "CD INDUSTRIAL": 26,
  "CIUDAD INDUSTRIAL": 26,
  "CD INDUSTRIAL CELAYA": 26,
  "CIUDAD INDUSTRIAL CELAYA": 26,
  "BENITO JUAREZ": 27,
  "LAZARO CARDENAS": 33,
  "LAS MARGARITAS": 35,
  GOBERNADORES: 44,
  "10 DE ABRIL": 47,
  "DIEZ DE ABRIL": 47,
  "1RA FRACCION DE CRESPO": 75,
  CRESPO: 75,
  "JARDINES DE CELAYA": 107,
  "JARDINES DE CELAYA 1ER SECCION": 107,
  "JARDINES DE CELAYA 1RA SECCION": 107,
  "JARDINES DE CELAYA 1A SECCION": 107,
  "LAS FUENTES": 108,
  "SAN JUANICO": 120,
  "DEL PARQUE": 129,
  "EL PARQUE": 129,
  CAMPESTRE: 130,
  "LOS PINOS": 134,
  "RESIDENCIAL TECNOLOGICO": 146,
  TECNOLOGICO: 146,
  "LA MISION": 157,
  "LOS OLIVOS": 233,
  "LOS OLIVOS RESIDENCIAL": 233,
  "VILLAS DEL BAJIO": 241,
  FOVISSSTE: 279,
  "LA CRUZ": 300,
  ROQUE: 310,
  "LA AURORA": 332,
  "MONTE BLANCO": 343,
  "RINCON DE TAMAYO": 359,
  TAMAYO: 359,
  "SAN JUAN DE LA VEGA": 371,
  "SAN MIGUEL OCTOPAN": 372,
  OCTOPAN: 372,
  "SANTA ANITA": 373,
  "LOS ARENALES": 800,
  GIRASOLES: 949,
  "GIRASOLES 1RA SECCION": 949,
  "MIGUEL ALEMAN": 955,
  "UNIDAD HABITACIONAL MIGUEL ALEMAN": 955,
  EXCELARIS: 956,
  EXELARIS: 956,
  RESURRECCION: 959,
  "LAS INSURGENTES": 962,
};

const COLONIA_PREFIX_RE =
  /^(COLONIA|COL|FRACCIONAMIENTO|FRACC|FRAC|UNIDAD HABITACIONAL|UNID HAB|U HAB|CONJUNTO HABITACIONAL|CONJ HAB|BARRIO|BO|COMUNIDAD|EJIDO)\b\.?\s*/;

/** Strips accents, punctuation, extra spaces, and common settlement prefixes (`COL.`, `FRACC.`, etc.). */
export function normalizeColoniaName(value: string | null | undefined): string {
  let s = String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[.,;:()[\]"'`´/-]/g, " ")
    .replace(/[\s\u00a0]+/g, " ")
    .trim();

  for (let i = 0; i < 3; i++) {
    const next = s.replace(COLONIA_PREFIX_RE, "").trim();
    if (next === s) break;
    s = next;
  }
  return s;
}

/** Cleans dirty catalog display strings (e.g. trailing spaces on `800` and lowercase on `955`, H16). */
export function cleanColoniaDisplayName(raw: string): string {
  return raw.replace(/[\s\u00a0]+/g, " ").trim().toUpperCase();
}

function trigrams(s: string): Set<string> {
  const padded = `  ${s} `;
  const out = new Set<string>();
  for (let i = 0; i < padded.length - 2; i++) {
    out.add(padded.slice(i, i + 3));
  }
  return out;
}

/** `pg_trgm`-compatible trigram Jaccard similarity in `[0, 1]`. */
export function trigramSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ta = trigrams(a);
  const tb = trigrams(b);
  let shared = 0;
  for (const t of ta) {
    if (tb.has(t)) shared++;
  }
  const denom = ta.size + tb.size - shared;
  return denom > 0 ? shared / denom : 0;
}

const STOP_TOKENS = new Set(["DE", "DEL", "LA", "LAS", "EL", "LOS", "Y", "EN"]);

function significantTokens(norm: string): string[] {
  return norm
    .split(" ")
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_TOKENS.has(t));
}

/** Combined trigram + token overlap score in `[0, 1]`. */
export function coloniaSimilarityScore(queryNorm: string, targetNorm: string): number {
  const trgm = trigramSimilarity(queryNorm, targetNorm);
  const qa = significantTokens(queryNorm);
  const tb = significantTokens(targetNorm);
  if (qa.length === 0 || tb.length === 0) return trgm;

  const setB = new Set(tb);
  let shared = 0;
  for (const tok of qa) {
    if (setB.has(tok)) shared++;
  }
  const union = new Set([...qa, ...tb]).size;
  const tokenJaccard = union > 0 ? shared / union : 0;
  return 0.65 * trgm + 0.35 * tokenJaccard;
}

export interface ColoniaMatch {
  claveColonia: number;
  colonia: string;
  score: number;
  via: "CANONICAL_OVERRIDE" | "EXACT" | "TRGM_FUZZY";
}

interface IndexedColonia {
  claveColonia: number;
  colonia: string;
  norm: string;
}

/**
 * In-memory SIAC colony index enforcing `claveColonia <> 1` (H5), `COLONIA_CANONICAL_OVERRIDES`,
 * prefix-stripped exact match, and trigram/token similarity with deterministic lowest-ID tie-breaking (H16).
 */
export class ColoniaIndex {
  private readonly entries: readonly IndexedColonia[];
  private readonly byIdMap: ReadonlyMap<number, IndexedColonia>;

  constructor(colonias: ReadonlyArray<{ claveColonia: number; Colonia: string }>) {
    const cleaned = colonias
      .filter(
        (c) =>
          Number.isSafeInteger(Number(c.claveColonia)) &&
          Number(c.claveColonia) > 0 &&
          !BLOCKED_COLONIA_IDS.has(Number(c.claveColonia)) &&
          typeof c.Colonia === "string" &&
          c.Colonia.trim().length > 0,
      )
      .map((c) => ({
        claveColonia: Number(c.claveColonia),
        colonia: cleanColoniaDisplayName(c.Colonia),
        norm: normalizeColoniaName(c.Colonia),
      }))
      .sort((a, b) => a.claveColonia - b.claveColonia);

    const seenIds = new Set<number>();
    const deduped: IndexedColonia[] = [];
    for (const item of cleaned) {
      if (seenIds.has(item.claveColonia)) continue;
      seenIds.add(item.claveColonia);
      deduped.push(item);
    }

    this.entries = deduped;
    this.byIdMap = new Map(deduped.map((e) => [e.claveColonia, e]));
  }

  get size(): number {
    return this.entries.length;
  }

  all(): ReadonlyArray<{ claveColonia: number; colonia: string; norm: string }> {
    return this.entries;
  }

  byId(claveColonia: number): { claveColonia: number; colonia: string } | undefined {
    if (BLOCKED_COLONIA_IDS.has(claveColonia)) return undefined;
    const found = this.byIdMap.get(claveColonia);
    return found ? { claveColonia: found.claveColonia, colonia: found.colonia } : undefined;
  }

  /**
   * Matches a raw colony candidate via:
   * 1) `COLONIA_CANONICAL_OVERRIDES` (both raw uppercase and prefix-stripped)
   * 2) Exact normalized match (lowest `claveColonia` wins)
   * 3) Trigram + token fuzzy match (`score >= minScore`, ties broken by lowest `claveColonia`)
   * Never returns `claveColonia = 1`.
   */
  match(name: string | null | undefined, minScore = 0.45): ColoniaMatch | null {
    if (!name || !name.trim()) return null;

    const rawUpper = String(name)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase()
      .replace(/[.,;:()[\]"'`´/-]/g, " ")
      .replace(/[\s\u00a0]+/g, " ")
      .trim();
    const norm = normalizeColoniaName(name);
    if (!norm) return null;

    const overrideId = COLONIA_CANONICAL_OVERRIDES[rawUpper] ?? COLONIA_CANONICAL_OVERRIDES[norm];
    if (overrideId !== undefined && !BLOCKED_COLONIA_IDS.has(overrideId)) {
      const target = this.byId(overrideId);
      if (target) {
        return {
          claveColonia: target.claveColonia,
          colonia: target.colonia,
          score: 1,
          via: "CANONICAL_OVERRIDE",
        };
      }
    }

    const exact = this.entries.find((e) => e.norm === norm);
    if (exact) {
      return {
        claveColonia: exact.claveColonia,
        colonia: exact.colonia,
        score: 1,
        via: "EXACT",
      };
    }

    let best: ColoniaMatch | null = null;
    for (const entry of this.entries) {
      const score = Math.max(
        trigramSimilarity(norm, entry.norm),
        coloniaSimilarityScore(norm, entry.norm),
      );
      if (!best || score > best.score) {
        best = {
          claveColonia: entry.claveColonia,
          colonia: entry.colonia,
          score,
          via: "TRGM_FUZZY",
        };
      }
    }

    if (!best || best.score < minScore || BLOCKED_COLONIA_IDS.has(best.claveColonia)) {
      return null;
    }
    return { ...best, score: Number(best.score.toFixed(3)) };
  }
}

export interface HintExtractionResult {
  coloniaMatch: ColoniaMatch | null;
  calle: string | null;
  numero: string | null;
  entrecalle1: string | null;
  entrecalle2: string | null;
}

const INCIDENT_START_WORDS = new Set([
  "HAY",
  "UN",
  "UNA",
  "BACHE",
  "LAMPARA",
  "LUMINARIA",
  "FOCO",
  "POSTE",
  "ARBOL",
  "RAMA",
  "BASURA",
  "ESCOMBRO",
  "PERRO",
  "GATO",
  "ANIMAL",
  "NO",
  "PASO",
  "CAMION",
  "ENJAMBRE",
  "ABEJAS",
  "FUGA",
  "AGUA",
  "DRENAJE",
  "PODA",
  "SELFIE",
  "REPORTE",
  "TODA",
  "VARIAS",
  "CIRCUITO",
]);

function cleanStreetPart(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/[\s\u00a0]+/g, " ")
    .trim()
    .toUpperCase()
    .slice(0, MAX_CALLE_LENGTH);
  return cleaned.length >= 2 ? cleaned : null;
}

/**
 * Extracts colony and optional street / house number / cross-streets from free-form citizen `hintText`.
 */
export function extractFromHintText(
  hintText: string | null | undefined,
  index: ColoniaIndex,
): HintExtractionResult {
  const empty: HintExtractionResult = {
    coloniaMatch: null,
    calle: null,
    numero: null,
    entrecalle1: null,
    entrecalle2: null,
  };
  if (!hintText || !hintText.trim()) return empty;

  // 1. Extract optional street, house number, and cross-streets
  let calle: string | null = null;
  let numero: string | null = null;
  let entrecalle1: string | null = null;
  let entrecalle2: string | null = null;

  const entreMatch =
    /\bentre\s+([a-z0-9áéíóúñü.\s]{2,45}?)\s+y\s+([a-z0-9áéíóúñü.\s]{2,45}?)(?=$|[,;|]|\bcol(?:onia|\.)?\b|\bfracc)/iu.exec(
      hintText,
    );
  if (entreMatch) {
    entrecalle1 = cleanStreetPart(entreMatch[1]);
    entrecalle2 = cleanStreetPart(entreMatch[2]);
  }

  const streetMatch =
    /\b((?:av\.?|avenida|blvd\.?|bulevar|calle|prol\.?|prolongacion|priv\.?|privada|andador|eje|carretera)\s+[a-z0-9áéíóúñü.\s]{2,55}?)(?=\s*(?:#|num\.?|no\.?|\d+|,|;|\||entre\b|esquina\b|col(?:onia|\.)?\b|fracc|$))/iu.exec(
      hintText,
    );
  if (streetMatch?.[1]) {
    calle = cleanStreetPart(streetMatch[1]);
  }

  const numMatch = /(?:#|num\.?\s*|no\.?\s*)(\d+[a-zA-Z0-9-]{0,6})\b/iu.exec(hintText);
  if (numMatch?.[1]) {
    numero = numMatch[1].toUpperCase().slice(0, 30);
  }

  // 2. Direct override or exact match on the entire hintText
  const directNorm = normalizeColoniaName(hintText);
  if (directNorm) {
    const directOverride = COLONIA_CANONICAL_OVERRIDES[directNorm];
    if (directOverride !== undefined) {
      const byId = index.byId(directOverride);
      if (byId) {
        return {
          coloniaMatch: {
            claveColonia: byId.claveColonia,
            colonia: byId.colonia,
            score: 1,
            via: "CANONICAL_OVERRIDE",
          },
          calle,
          numero,
          entrecalle1,
          entrecalle2,
        };
      }
    }
    const exactWhole = index.all().find((e) => e.norm === directNorm);
    if (exactWhole) {
      return {
        coloniaMatch: {
          claveColonia: exactWhole.claveColonia,
          colonia: exactWhole.colonia,
          score: 1,
          via: "EXACT",
        },
        calle,
        numero,
        entrecalle1,
        entrecalle2,
      };
    }
  }

  // 3. Explicit settlement prefix in free text ("Col. Las Margaritas", "Fracc. Exelaris", etc.)
  const prefixSpanRe =
    /\b(?:colonia|col\.?|fraccionamiento|fracc\.?|unidad\s+habitacional|unid\.?\s*hab\.?|u\.?\s*hab\.?|conjunto\s+habitacional|conj\.?\s*hab\.?|barrio|comunidad|residencial)\s+([a-z0-9áéíóúñü.\s]{2,50}?)(?=$|[,;|]|\b(?:calle|av\.?|avenida|blvd|entre|esquina|frente|cerca|sobre)\b|#)/giu;
  let prefixMatch: RegExpExecArray | null;
  while ((prefixMatch = prefixSpanRe.exec(hintText)) !== null) {
    const candidate = prefixMatch[1]?.trim();
    if (!candidate) continue;
    const matched = index.match(candidate, 0.5);
    if (matched) {
      return { coloniaMatch: matched, calle, numero, entrecalle1, entrecalle2 };
    }
  }

  // 4. Whole-phrase containment against canonical overrides & catalog entries (>= 5 chars, longest wins)
  const hayPadded = ` ${ String(hintText)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[.,;:()[\]"'`´/-]/g, " ")
    .replace(/[\s\u00a0]+/g, " ")
    .trim() } `;

  let bestContained: { len: number; match: ColoniaMatch } | null = null;
  for (const [alias, id] of Object.entries(COLONIA_CANONICAL_OVERRIDES)) {
    if (alias.length < 5) continue;
    if (hayPadded.includes(` ${alias} `)) {
      const target = index.byId(id);
      if (target && (!bestContained || alias.length > bestContained.len)) {
        bestContained = {
          len: alias.length,
          match: {
            claveColonia: target.claveColonia,
            colonia: target.colonia,
            score: 1,
            via: "CANONICAL_OVERRIDE",
          },
        };
      }
    }
  }
  if (bestContained) {
    return { coloniaMatch: bestContained.match, calle, numero, entrecalle1, entrecalle2 };
  }

  for (const entry of index.all()) {
    if (entry.norm.length < 6) continue;
    if (hayPadded.includes(` ${entry.norm} `)) {
      if (!bestContained || entry.norm.length > bestContained.len) {
        bestContained = {
          len: entry.norm.length,
          match: {
            claveColonia: entry.claveColonia,
            colonia: entry.colonia,
            score: 1,
            via: "EXACT",
          },
        };
      }
    }
  }
  if (bestContained) {
    return { coloniaMatch: bestContained.match, calle, numero, entrecalle1, entrecalle2 };
  }

  // 5. Short direct colony hint (fuzzy match when hintText is a neighborhood query rather than a sentence)
  const firstWord = directNorm.split(" ")[0] ?? "";
  if (directNorm.length >= 4 && directNorm.length <= 45 && !INCIDENT_START_WORDS.has(firstWord)) {
    const fuzzy = index.match(hintText, 0.52);
    if (fuzzy) {
      return { coloniaMatch: fuzzy, calle, numero, entrecalle1, entrecalle2 };
    }
  }

  return { coloniaMatch: null, calle, numero, entrecalle1, entrecalle2 };
}

export const DEFAULT_COLONIAS_FIXTURE = resolve(
  import.meta.dirname,
  "../../../fixtures/siac/catalogoColonias.json",
);

let cachedDefaultIndex: ColoniaIndex | null = null;

export function loadColoniaIndexFromFixture(path = DEFAULT_COLONIAS_FIXTURE): ColoniaIndex {
  if (path === DEFAULT_COLONIAS_FIXTURE && cachedDefaultIndex) {
    return cachedDefaultIndex;
  }
  const json = JSON.parse(readFileSync(path, "utf8")) as {
    catalogoColonias?: SiacColonia[];
    Table?: SiacColonia[];
  };
  const rows = json.catalogoColonias ?? json.Table ?? [];
  const idx = new ColoniaIndex(rows);
  if (path === DEFAULT_COLONIAS_FIXTURE) {
    cachedDefaultIndex = idx;
  }
  return idx;
}
