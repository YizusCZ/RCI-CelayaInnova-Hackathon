import { distanceMeters } from "@celaya/geo";
import type { Db, ReportRow } from "../db.ts";

/** Physics-aware dedup windows per category/subtype (§5.5.2). */
export interface DedupRule {
  radiusM: number;
  windowMs: number;
  sameStreet?: boolean;
}

const H = 3600_000;
const D = 24 * H;

export function dedupRuleFor(categoria: string, subtipo: string): DedupRule | null {
  if (categoria === "TRANSPORTE_PUBLICO") return null; // moving units: never merged by GPS
  if (subtipo === "CIRCUITO_APAGADO" || subtipo === "VIALIDAD_SIN_LUZ") return { radiusM: 120, windowMs: 7 * D };
  switch (categoria) {
    case "BACHE":
      return { radiusM: 25, windowMs: 30 * D };
    case "LUMINARIA":
      return { radiusM: 25, windowMs: 14 * D };
    case "ARBOL":
    case "ESPACIO_PUBLICO":
      return { radiusM: 35, windowMs: 14 * D };
    case "BASURA_ESCOMBRO":
      return { radiusM: 35, windowMs: subtipo === "BASURA_EN_VIA" ? 7 * D : 14 * D };
    case "ANIMAL_MUERTO":
    case "FAUNA_RIESGO":
      return { radiusM: 30, windowMs: 3 * D };
    case "RECOLECCION":
      return { radiusM: 150, windowMs: 18 * H, sameStreet: true };
    default:
      return null;
  }
}

const OPEN_STATES = ["PENDING_COMMIT", "COMMITTING", "RECIBIDO", "EN_PROCESO", "PENDIENTE_CANALIZACION", "CORRECTED_READY", "NEEDS_RECONCILIATION"];

export interface DuplicateHit {
  row: ReportRow;
  distanceM: number;
}

/**
 * Finds the closest open report of the same category inside the rule window. Uses a bounding-box
 * prefilter in SQL and exact haversine in JS (PostGIS `ST_DWithin` equivalent).
 */
export function findDuplicate(
  db: Db,
  q: { categoria: string; subtipo: string; lat: number; lng: number; claveColonia: number; calle: string; now?: number },
): DuplicateHit | null {
  const rule = dedupRuleFor(q.categoria, q.subtipo);
  if (!rule) return null;
  const now = q.now ?? Date.now();
  const dLat = rule.radiusM / 111_000 + 1e-6;
  const dLng = rule.radiusM / (111_000 * Math.cos((q.lat * Math.PI) / 180)) + 1e-6;
  const placeholders = OPEN_STATES.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT * FROM reports WHERE categoria = ? AND estado IN (${placeholders}) AND created_at >= ?
       AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`,
    )
    .all(q.categoria, ...OPEN_STATES, new Date(now - rule.windowMs).toISOString(), q.lat - dLat, q.lat + dLat, q.lng - dLng, q.lng + dLng) as unknown as ReportRow[];
  let best: DuplicateHit | null = null;
  for (const row of rows) {
    if (rule.sameStreet && (row.clave_colonia !== q.claveColonia || row.calle !== q.calle)) continue;
    const d = distanceMeters({ lat: q.lat, lng: q.lng }, { lat: row.lat, lng: row.lng });
    if (d <= rule.radiusM && (!best || d < best.distanceM)) best = { row, distanceM: Math.round(d) };
  }
  return best;
}
