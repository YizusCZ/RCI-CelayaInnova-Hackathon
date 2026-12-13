/**
 * Municipal geofence for Celaya, Guanajuato (INEGI municipality `11007`, §5.5 Layer 1).
 * Covers the Celaya urban core plus rural communities including Rincón de Tamayo,
 * San Miguel Octopan, San Juan de la Vega, Roque, Tenería del Santuario, Crespo, and Ojo Seco
 * (approx. `lat 20.36..20.72`, `lng -100.98..-100.68`).
 */
export const CELAYA_MUNICIPAL_POLYGON: ReadonlyArray<readonly [lng: number, lat: number]> = [
  [-100.98, 20.46],
  [-100.94, 20.38],
  [-100.83, 20.36],
  [-100.72, 20.365],
  [-100.68, 20.42],
  [-100.68, 20.52],
  [-100.695, 20.64],
  [-100.77, 20.72],
  [-100.89, 20.71],
  [-100.96, 20.63],
  [-100.98, 20.54],
];

export const CELAYA_APPROX_POLYGON = CELAYA_MUNICIPAL_POLYGON;

export const CELAYA_BOUNDS = {
  minLat: 20.36,
  maxLat: 20.72,
  minLng: -100.98,
  maxLng: -100.68,
} as const;

/** Ray-casting point-in-polygon check (`[lng, lat]` vertices). */
export function pointInPolygon(
  lng: number,
  lat: number,
  polygon: ReadonlyArray<readonly [number, number]>,
): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pi = polygon[i];
    const pj = polygon[j];
    if (!pi || !pj) continue;
    const [xi, yi] = pi;
    const [xj, yj] = pj;
    const intersects =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Layer 1 municipal geofence check for INEGI `11007` (Celaya, Guanajuato).
 */
export function isInsideCelayaGeofence(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (
    lat < CELAYA_BOUNDS.minLat ||
    lat > CELAYA_BOUNDS.maxLat ||
    lng < CELAYA_BOUNDS.minLng ||
    lng > CELAYA_BOUNDS.maxLng
  ) {
    return false;
  }
  return pointInPolygon(lng, lat, CELAYA_MUNICIPAL_POLYGON);
}

/** Backwards-compatible alias for `isInsideCelayaGeofence`. */
export const isInsideCelaya = isInsideCelayaGeofence;
