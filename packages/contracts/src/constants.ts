/**
 * Immutable municipal & safety constants verified against fixtures/siac/ and PLAN_IMPLEMENTACION.md v3 (§2.3 H5/H13, §5.3, §5.4, §5.5).
 */

/**
 * Paid private services or internal appointment services in SIAC that MUST NEVER
 * receive automated public-way citizen reports (§2.3 H13, §5.4):
 * - 37: Recoleccion poda de ramas y pasto a particulares (con costo por m3)
 * - 39: Cotizacion de poda y/o tala de arboles en predios particulares (con costo por hora)
 * - 40: Cotizacion de limpieza de lotes baldios (predio particular)
 * - 59: Servicio de recoleccion especial comercios e industrias (servicios pagados)
 * - 80: Citas con Direccion de Turismo
 */
export const DENYLIST_SERVICE_ID_LIST = [37, 39, 40, 59, 80] as const;
export const DENYLIST_SERVICE_IDS: ReadonlySet<number> = new Set<number>(DENYLIST_SERVICE_ID_LIST);

/**
 * Administrative / workshop / permit areas excluded from urban incident routing (§2.3 H13, §5.4):
 * - 19: Instituto de la Juventud (talleres/concursos)
 * - 82: Vivienda (licencias de construccion/anuncios)
 * - 123: Turismo
 */
export const EXCLUDED_AREA_ID_LIST = [19, 82, 123] as const;
export const EXCLUDED_AREA_IDS: ReadonlySet<number> = new Set<number>(EXCLUDED_AREA_ID_LIST);

/**
 * Invalid colony placeholder in live SIAC (" SELECCIONE UNA COLONIA", §2.3 H5, §5.4).
 */
export const BLOCKED_COLONIA_ID_LIST = [1] as const;
export const BLOCKED_COLONIA_IDS: ReadonlySet<number> = new Set<number>(BLOCKED_COLONIA_ID_LIST);

/** Area 157 (ReportedeBaches) has empty services in test snapshot (§2.3 H2). */
export const BACHES_AREA_ID = 157 as const;
export const MOCK_BACHES_SYNTHETIC_SERVICE_ID = 9001 as const;

/** INEGI municipal geostatistical code for Celaya, Guanajuato (§5.5). */
export const CELAYA_INEGI_MUNICIPIO_CODE = "11007" as const;

/** Verified demo fallback coordinates in Zona Centro, Celaya (§5.5). */
export const CELAYA_DEMO_FALLBACK_LOCATION = {
  lat: 20.52281,
  lng: -100.81427,
  claveColonia: 2,
  colonia: "ZONA CENTRO",
} as const;

/** Autonomous undo/correction window in milliseconds (§5.2). */
export const CORRECTION_WINDOW_MS = 4000 as const;

/** Hard SQL/SOAP VARCHAR safety limits (§2.3 H12/H17, §5.3). */
export const MAX_PETICION_LENGTH = 480 as const;
export const MAX_CALLE_LENGTH = 100 as const;

/** Prefixes for controlled test probes and H3 dead-animal routing (§5.3). */
export const SIAC_TEST_PROBE_PREFIX = "PRUEBA TECNICA - NO ATENDER" as const;
export const ANIMAL_MUERTO_PETICION_PREFIX = "[ANIMAL MUERTO]" as const;

/** Official JUMAPA external portal per Manual_SIAC_API.pdf p. 2 (§2.2, §5.4). */
export const JUMAPA_PORTAL_URL = "http://ventanillavirtual.jumapacelaya.gob.mx/noagua" as const;

/** Institutional anonymous defaults for RegistraReporteSIAC when citizen keeps anonymous mode (§2.5 S2). */
export const ANONYMOUS_SOLICITANTE_DEFAULTS = {
  nombreSolicitante: "CIUDADANO APP CELAYA REPORTA",
  domicilioSolicitante: "REPORTE MOVIL GEORREFERENCIADO",
  telefono: "0000000000",
  mail: "reportes@celayareporta.mx",
} as const;

export function isDeniedServiceId(claveServicio: number): boolean {
  return DENYLIST_SERVICE_IDS.has(Number(claveServicio));
}

export function isExcludedAreaId(claveArea: number): boolean {
  return EXCLUDED_AREA_IDS.has(Number(claveArea));
}

export function isBlockedColoniaId(claveColonia: number): boolean {
  return BLOCKED_COLONIA_IDS.has(Number(claveColonia));
}
