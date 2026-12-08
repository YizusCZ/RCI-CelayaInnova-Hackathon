import {
  SIAC_STATUS_CODE_TO_TEXT,
  SiacAreaSchema,
  SiacColoniaSchema,
  SiacRawColoniaSchema,
  SiacServicioSchema,
  parseTiempoRespuestaDias,
  type SiacArea,
  type SiacColonia,
  type SiacConsultaEstatusResult,
  type SiacServicio,
  type SiacStatusCode,
  type SiacStatusHistoryItem,
} from "@celaya/contracts";
import { BlockedServiceError, SiacError } from "./errors.ts";

/** SIAC timestamps come without timezone offset; America/Mexico_City is permanent UTC-06:00 since Oct 2022 (H6). */
export const MEXICO_CITY_OFFSET = "-06:00" as const;

/**
 * Normalizes naive SIAC timestamps (`"2023-05-31T12:56:27.667"` or `"2023-05-31 12:56:27"`)
 * explicitly into `America/Mexico_City` (`-06:00`) ISO-8601 strings (H6).
 */
export function toMexicoCityIso(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const s = raw.trim().replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/, "$1T$2");
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) return s;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) return null;
  return `${s}${MEXICO_CITY_OFFSET}`;
}

/**
 * Tolerant SLA parser for dirty `tiempoRespuesta` strings in SIAC (`"10 DÍ" -> 10`, `"5   " -> 5`, `"" -> null`, H11).
 */
export function parseSlaDias(tiempoRespuesta: string | number | null | undefined): number | null {
  if (tiempoRespuesta === null || tiempoRespuesta === undefined) return null;
  if (typeof tiempoRespuesta === "number") {
    return Number.isFinite(tiempoRespuesta) && tiempoRespuesta > 0
      ? Math.floor(tiempoRespuesta)
      : null;
  }
  return parseTiempoRespuestaDias(tiempoRespuesta);
}

/**
 * Parses the decoded JSON text inside `<*Result>` into its `Table` rows (H8: empty vs `"null"` vs invalid JSON).
 */
export function parseTableRows(text: string | null, operation = "SIAC"): Record<string, unknown>[] {
  if (text === null) {
    throw new SiacError("PARSE", operation, `Missing <${operation}Result> element in SOAP response`);
  }
  const trimmed = text.trim();
  if (trimmed === "") {
    throw new SiacError("EMPTY", operation, `SIAC returned an empty <${operation}Result> body`);
  }
  if (trimmed.toLowerCase() === "null") {
    throw new SiacError("NULL", operation, `SIAC returned literal null for ${operation}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (cause) {
    throw new SiacError("PARSE", operation, "Result text is not valid JSON", {
      cause,
      detail: trimmed.slice(0, 200),
    });
  }

  if (parsed === null) {
    throw new SiacError("NULL", operation, `SIAC returned JSON null for ${operation}`);
  }
  if (typeof parsed !== "object" || !Array.isArray((parsed as { Table?: unknown }).Table)) {
    throw new SiacError("PARSE", operation, "Result JSON does not contain a Table array", {
      detail: trimmed.slice(0, 200),
    });
  }

  return (parsed as { Table: unknown[] }).Table.filter(
    (row): row is Record<string, unknown> => Boolean(row) && typeof row === "object",
  );
}

/** Deduplicates areas by `claveArea`, keeping the first row (H4: area `105` appears twice). */
export function parseAreas(rows: ReadonlyArray<Record<string, unknown>>): SiacArea[] {
  const seen = new Set<number>();
  const out: SiacArea[] = [];
  for (const row of rows) {
    const res = SiacAreaSchema.safeParse(row);
    if (!res.success || seen.has(res.data.claveArea)) continue;
    seen.add(res.data.claveArea);
    out.push({
      claveArea: res.data.claveArea,
      nombre: res.data.nombre.replace(/[\s\u00a0]+/g, " ").trim(),
    });
  }
  return out;
}

export function parseServicios(rows: ReadonlyArray<Record<string, unknown>>): SiacServicio[] {
  const out: SiacServicio[] = [];
  for (const row of rows) {
    const res = SiacServicioSchema.safeParse({
      ...row,
      tiempoRespuesta: row.tiempoRespuesta ?? "",
    });
    if (res.success) out.push(res.data);
  }
  return out;
}

/** Filters out `claveColonia = 1` placeholder (`" SELECCIONE UNA COLONIA"`, H5) and invalid rows. */
export function parseColonias(rows: ReadonlyArray<Record<string, unknown>>): SiacColonia[] {
  const out: SiacColonia[] = [];
  for (const row of rows) {
    const raw = SiacRawColoniaSchema.safeParse(row);
    if (!raw.success) continue;
    const valid = SiacColoniaSchema.safeParse(raw.data);
    if (valid.success) out.push(valid.data);
  }
  return out;
}

/** Extracts the integer folio from `Column1` (§2.5 S1). Empty `Table: []` throws `EMPTY`. */
export function parseRegistraFolio(
  rows: ReadonlyArray<Record<string, unknown>>,
  operation = "RegistraReporteSIAC",
): number {
  if (rows.length === 0) {
    throw new SiacError("EMPTY", operation, "RegistraReporteSIAC returned an empty Table");
  }
  for (const row of rows) {
    if (row.Column1 === undefined || row.Column1 === null) continue;
    const rawStr = String(row.Column1).trim();
    if (!/^\d+$/.test(rawStr)) continue;
    const folio = Number.parseInt(rawStr, 10);
    if (Number.isSafeInteger(folio) && folio > 0) return folio;
  }
  throw new SiacError("PARSE", operation, "RegistraReporteSIAC result did not contain a positive integer Column1 folio", {
    detail: JSON.stringify(rows).slice(0, 200),
  });
}

function asStatusCode(value: unknown): SiacStatusCode | null {
  const n = Number.parseInt(String(value ?? "").trim(), 10);
  return n === 1 || n === 2 || n === 3 || n === 4 ? n : null;
}

/**
 * Validates that a folio is a positive integer BEFORE building SOAP XML (H7 guardrail).
 * Throws `SiacError(kind: "BLOCKED")` on non-integer, zero, negative, or non-numeric values.
 */
export function guardFolio(folioInput: unknown, operation = "ConsultaEstatusReporteSIAC"): number {
  if (typeof folioInput === "number") {
    if (Number.isSafeInteger(folioInput) && folioInput > 0) return folioInput;
    throw new SiacError("PARSE", operation, `Invalid non-integer or non-positive folio: ${String(folioInput)}`);
  }
  if (typeof folioInput === "string") {
    const trimmed = folioInput.trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  throw new SiacError("PARSE", operation, `Blocked non-integer folio before SOAP call (H7): ${String(folioInput)}`);
}

/**
 * Deduplicates `ConsultaEstatusReporteSIAC` historical rows by `(estatus, fechaModificacion)`,
 * preserving non-empty `Observaciones` and normalizing timestamps to `America/Mexico_City` (H6).
 */
export function deduplicateStatusHistory(
  rows: ReadonlyArray<Record<string, unknown>>,
): SiacStatusHistoryItem[] {
  const byKey = new Map<string, SiacStatusHistoryItem>();
  for (const row of rows) {
    const codigo = asStatusCode(row.estatus ?? row.codigo);
    if (codigo === null) continue;
    const fechaModificacion = toMexicoCityIso(row.fechaModificacion);
    const fechaCaptura = toMexicoCityIso(row["fecha Captura"] ?? row.fechaCaptura);
    const rawObs = row.Observaciones ?? row.observaciones;
    const obsClean = typeof rawObs === "string" ? rawObs.trim() : "";
    const key = `${codigo}|${fechaModificacion ?? ""}`;
    const prev = byKey.get(key);
    if (prev) {
      if (!prev.observaciones && obsClean) {
        prev.observaciones = obsClean;
      }
      if (!prev.fechaCaptura && fechaCaptura) {
        prev.fechaCaptura = fechaCaptura;
      }
      continue;
    }
    byKey.set(key, {
      codigo,
      texto: SIAC_STATUS_CODE_TO_TEXT[codigo],
      fechaCaptura,
      fechaModificacion,
      observaciones: obsClean || null,
    });
  }
  return [...byKey.values()].sort((a, b) =>
    String(a.fechaModificacion ?? "").localeCompare(String(b.fechaModificacion ?? "")),
  );
}

/**
 * Normalizes `ConsultaEstatusReporteSIAC` rows into `{ folio, currentStatus, currentText, history }` (H6).
 */
export function parseEstatus(
  folioInput: number | string,
  rows: ReadonlyArray<Record<string, unknown>>,
): SiacConsultaEstatusResult {
  const folio = guardFolio(folioInput, "ConsultaEstatusReporteSIAC");
  const history = deduplicateStatusHistory(rows);
  const last = history.at(-1) ?? null;
  return {
    folio,
    currentStatus: last?.codigo ?? null,
    currentText: last?.texto ?? null,
    history,
  };
}
