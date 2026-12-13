import {
  BLOCKED_COLONIA_IDS,
  DENYLIST_SERVICE_IDS,
  EXCLUDED_AREA_IDS,
  SiacRegistraReporteInputSchema,
  type SiacArea,
  type SiacColonia,
  type SiacConsultaEstatusResult,
  type SiacRegistraReporteInput,
  type SiacRegistraReporteInputRaw,
  type SiacRegistraReporteResult,
  type SiacServicio,
} from "@celaya/contracts";
import { BlockedServiceError } from "./errors.ts";

/**
 * Service IDs belonging to administrative/workshop/permit areas `EXCLUDED_AREA_IDS` (`19, 82, 123`)
 * in `fixtures/siac/catalogoServiciosxArea.json` (§2.3 H13):
 * - Area 19 (Instituto de la Juventud): 82..134
 * - Area 82 (Vivienda): 135, 136, 138, 139, 141, 142, 143, 144, 145
 * - Area 123 (Turismo): 80
 */
export const EXCLUDED_AREA_SERVICE_IDS: ReadonlySet<number> = new Set<number>([
  80,
  82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99,
  100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114,
  115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129,
  130, 131, 132, 133, 134,
  135, 136, 138, 139, 141, 142, 143, 144, 145,
]);

export type RegistraReporteRequest = SiacRegistraReporteInputRaw & {
  /** Optional area of the target service, checked against EXCLUDED_AREA_IDS (H13). */
  claveArea?: number | null;
};

/**
 * Hexagonal port for the Celaya SIAC municipal API (§4.4.1).
 * Exposes `mode: "siac" | "mock"` (plus `kind` alias for backwards compatibility).
 */
export interface MunicipalGateway {
  readonly mode: "siac" | "mock";
  readonly kind: "siac" | "mock";
  getAreas(): Promise<SiacArea[]>;
  getServiciosPorArea(claveArea: number): Promise<SiacServicio[]>;
  getColonias(): Promise<SiacColonia[]>;
  /** NOT idempotent on the SIAC side: callers must hold the COMMITTING CAS lock (§5.2). */
  registraReporte(input: RegistraReporteRequest): Promise<SiacRegistraReporteResult>;
  consultaEstatus(folio: number | string): Promise<SiacConsultaEstatusResult>;
}

/**
 * Runtime guardrail for `claveArea` (throws `SiacError` with `kind: "BLOCKED"` on `EXCLUDED_AREA_IDS` `19, 82, 123`).
 */
export function guardClaveArea(claveArea: unknown, operation = "ConsultaCatalogosSIAC"): number {
  const n = typeof claveArea === "number" ? claveArea : Number(String(claveArea ?? "").trim());
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new BlockedServiceError(operation, `claveArea must be a positive integer (received ${String(claveArea)})`);
  }
  if (EXCLUDED_AREA_IDS.has(n)) {
    throw new BlockedServiceError(operation, `claveArea ${n} is in EXCLUDED_AREA_IDS (19, 82, 123) per H13`);
  }
  return n;
}

/**
 * Double safety guardrail executed by every gateway BEFORE any network call (§4.4.1, H5/H13).
 * Throws `SiacError(kind: "BLOCKED")` on `DENYLIST_SERVICE_IDS` (`37, 39, 40, 59, 80`),
 * `EXCLUDED_AREA_IDS` (`19, 82, 123`), `claveColonia === 1`, or invalid schema fields.
 */
export function guardRegistraPayload(input: RegistraReporteRequest): SiacRegistraReporteInput {
  const operation = "RegistraReporteSIAC";
  const svc = Number(input.claveServicio);
  if (!Number.isSafeInteger(svc) || svc <= 0) {
    throw new BlockedServiceError(operation, `claveServicio must be a positive integer (received ${String(input.claveServicio)})`);
  }
  if (DENYLIST_SERVICE_IDS.has(svc)) {
    throw new BlockedServiceError(operation, `claveServicio ${svc} is in DENYLIST_SERVICE_IDS (paid/internal service blocked per H13)`);
  }
  if (EXCLUDED_AREA_SERVICE_IDS.has(svc)) {
    throw new BlockedServiceError(operation, `claveServicio ${svc} belongs to an excluded administrative area (19, 82, 123) per H13`);
  }
  if (input.claveArea !== undefined && input.claveArea !== null) {
    guardClaveArea(input.claveArea, operation);
  }
  const col = Number(input.claveColonia);
  if (!Number.isSafeInteger(col) || col <= 0 || BLOCKED_COLONIA_IDS.has(col)) {
    throw new BlockedServiceError(operation, "claveColonia=1 placeholder or non-positive colony is blocked (H5)");
  }

  const { claveArea: _ignored, ...rest } = input;
  const parsed = SiacRegistraReporteInputSchema.safeParse(rest);
  if (!parsed.success) {
    throw new BlockedServiceError(operation, `Invalid RegistraReporteSIAC payload: ${parsed.error.message}`);
  }
  return parsed.data;
}
