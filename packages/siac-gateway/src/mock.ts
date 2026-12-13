import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ANONYMOUS_SOLICITANTE_DEFAULTS,
  BACHES_AREA_ID,
  MOCK_BACHES_SYNTHETIC_SERVICE_ID,
  SIAC_STATUS_CODE_TO_TEXT,
  type SiacArea,
  type SiacColonia,
  type SiacConsultaEstatusResult,
  type SiacRegistraReporteInput,
  type SiacRegistraReporteResult,
  type SiacServicio,
  type SiacStatusCode,
  type SiacStatusHistoryItem,
} from "@celaya/contracts";
import { SiacError } from "./errors.ts";
import {
  guardClaveArea,
  guardRegistraPayload,
  type MunicipalGateway,
  type RegistraReporteRequest,
} from "./gateway.ts";
import {
  MEXICO_CITY_OFFSET,
  deduplicateStatusHistory,
  guardFolio,
  parseAreas,
  parseColonias,
  parseServicios,
} from "./parse.ts";

export const DEFAULT_FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures/siac");
export const DEFAULT_MOCK_FIRST_FOLIO = 900_001 as const;

export interface MockGatewayOptions {
  fixturesDir?: string | undefined;
  /** Exposes synthetic `[MOCK] Bache en cinta asfaltica` (`9001`) on area `157` (H2). */
  allowSyntheticBaches?: boolean | undefined;
  /** Backwards-compatible alias for `allowSyntheticBaches`. */
  syntheticBaches?: boolean | undefined;
  /** Optional timed status progression in ms (`0` = disabled by default). */
  enProcesoAfterMs?: number | undefined;
  terminadoAfterMs?: number | undefined;
  /** Starting mock folio in memory (defaults to `50001`). */
  firstFolio?: number | undefined;
  now?: (() => number) | undefined;
}

export interface MockReportRecord {
  folio: number;
  payload: SiacRegistraReporteInput;
  createdAt: number;
  manual: SiacStatusHistoryItem[];
}

function mexicoCityIso(ms: number): string {
  const shifted = new Date(ms - 6 * 3600_000).toISOString().replace("Z", "");
  return `${shifted}${MEXICO_CITY_OFFSET}`;
}

/**
 * Deterministic in-memory `MunicipalGateway` backed by the real SIAC snapshots in `fixtures/siac/` (§4.4.1):
 * - Deduplicates area `105` per H4 (`23` unique areas)
 * - Exposes `[MOCK] Bache en cinta asfaltica` (`9001`) on area `157` ONLY when `allowSyntheticBaches` is enabled
 * - Stores mock folios starting at `50001` in memory
 * - Exposes `advanceMockStatus(folio, codigo, observacion?)` for `/demo` live status transitions
 */
export class MockGateway implements MunicipalGateway {
  readonly mode = "mock" as const;
  readonly kind = "mock" as const;
  readonly registered: MockReportRecord[] = [];
  allowSyntheticBaches: boolean;

  private readonly areas: SiacArea[];
  private readonly servicios: Map<number, SiacServicio[]>;
  private readonly colonias: SiacColonia[];
  private readonly enProcesoAfterMs: number;
  private readonly terminadoAfterMs: number;
  private readonly now: () => number;
  private nextFolio: number;

  constructor(opts: MockGatewayOptions = {}) {
    const dir = opts.fixturesDir ?? DEFAULT_FIXTURES_DIR;
    const readJsonFile = (file: string): Record<string, unknown> =>
      JSON.parse(readFileSync(resolve(dir, file), "utf8")) as Record<string, unknown>;

    this.areas = parseAreas(
      readJsonFile("catalogoAreas.json").catalogoAreas as Record<string, unknown>[],
    );
    const rawByArea = readJsonFile("catalogoServiciosxArea.json").catalogoServiciosxArea as Record<
      string,
      Record<string, unknown>[]
    >;
    this.servicios = new Map(
      Object.entries(rawByArea).map(([k, rows]) => [Number(k), parseServicios(rows)]),
    );
    this.colonias = parseColonias(
      readJsonFile("catalogoColonias.json").catalogoColonias as Record<string, unknown>[],
    );

    this.allowSyntheticBaches = Boolean(opts.allowSyntheticBaches ?? opts.syntheticBaches ?? false);
    this.enProcesoAfterMs = opts.enProcesoAfterMs ?? 0;
    this.terminadoAfterMs = opts.terminadoAfterMs ?? 0;
    this.now = opts.now ?? Date.now;
    this.nextFolio = opts.firstFolio ?? DEFAULT_MOCK_FIRST_FOLIO;
  }

  setAllowSyntheticBaches(enabled: boolean): void {
    this.allowSyntheticBaches = enabled;
  }

  async getAreas(): Promise<SiacArea[]> {
    return this.areas.map((a) => ({ ...a }));
  }

  async getServiciosPorArea(claveArea: number): Promise<SiacServicio[]> {
    const area = guardClaveArea(claveArea, "ConsultaCatalogosSIAC");
    const rows = (this.servicios.get(area) ?? []).map((s) => ({ ...s }));
    if (area === BACHES_AREA_ID && this.allowSyntheticBaches && rows.length === 0) {
      rows.push({
        claveServicio: MOCK_BACHES_SYNTHETIC_SERVICE_ID,
        servicio: "[MOCK] Bache en cinta asfaltica",
        descripcion: "Servicio sintetico exclusivo para modo demostracion; area 157 vacia en SIAC de pruebas (H2)",
        tiempoRespuesta: "3",
        Direccion: "DIRECCION GENERAL DE OBRAS PUBLICAS (MOCK)",
        Departamento: "BACHEO Y MANTENIMIENTO VIAL",
      });
    }
    return rows;
  }

  async getColonias(): Promise<SiacColonia[]> {
    return this.colonias.map((c) => ({ ...c }));
  }

  async registraReporte(input: RegistraReporteRequest): Promise<SiacRegistraReporteResult> {
    const payload = guardRegistraPayload(input);
    const known = [...this.servicios.values()].some((list) =>
      list.some((s) => s.claveServicio === payload.claveServicio),
    );
    const isSyntheticBache =
      this.allowSyntheticBaches && payload.claveServicio === MOCK_BACHES_SYNTHETIC_SERVICE_ID;

    if (!known && !isSyntheticBache) {
      throw new SiacError(
        "PARSE",
        "RegistraReporteSIAC",
        `Unknown claveServicio ${payload.claveServicio} in mock catalog`,
      );
    }
    if (!this.colonias.some((c) => c.claveColonia === payload.claveColonia)) {
      throw new SiacError(
        "PARSE",
        "RegistraReporteSIAC",
        `Unknown claveColonia ${payload.claveColonia} in mock catalog`,
      );
    }

    const folio = this.nextFolio++;
    this.registered.push({
      folio,
      payload,
      createdAt: this.now(),
      manual: [],
    });
    return { folio };
  }

  /**
   * Re-registers folios already persisted in SQLite (e.g. after a serverless cold start), keeping their
   * original creation time so the timed status progression continues, and moves the folio counter past them.
   */
  restore(records: ReadonlyArray<{ folio: number; createdAt: number }>): void {
    for (const { folio, createdAt } of records) {
      if (!Number.isSafeInteger(folio) || this.registered.some((r) => r.folio === folio)) continue;
      this.registered.push({
        folio,
        createdAt: Number.isFinite(createdAt) ? createdAt : this.now(),
        manual: [],
        payload: {
          claveServicio: 15,
          claveColonia: 2,
          calle: "AV. JUAREZ",
          numero: "S/N",
          entrecalle1: "",
          entrecalle2: "",
          peticion: "[MOCK] Folio restaurado",
          ...ANONYMOUS_SOLICITANTE_DEFAULTS,
        },
      });
      if (folio >= this.nextFolio) this.nextFolio = folio + 1;
    }
  }

  async consultaEstatus(folioInput: number | string): Promise<SiacConsultaEstatusResult> {
    const folio = guardFolio(folioInput, "ConsultaEstatusReporteSIAC");
    const report = this.registered.find((r) => r.folio === folio);
    if (!report) {
      return { folio, currentStatus: null, currentText: null, history: [] };
    }
    return this.buildStatusResult(report);
  }

  /**
   * Advances or sets a mock folio's SIAC status (`1: NUEVO`, `2: EN PROCESO`, `3: TERMINADO`, `4: NO PROCEDE`)
   * so `/demo` can simulate live tracking transitions immediately.
   */
  advanceMockStatus(
    folioInput: number,
    codigo: 1 | 2 | 3 | 4,
    observacion?: string,
  ): SiacConsultaEstatusResult {
    const folio = guardFolio(folioInput, "ConsultaEstatusReporteSIAC");
    if (codigo !== 1 && codigo !== 2 && codigo !== 3 && codigo !== 4) {
      throw new SiacError("PARSE", "ConsultaEstatusReporteSIAC", `Invalid SIAC status code: ${String(codigo)}`);
    }

    let report = this.registered.find((r) => r.folio === folio);
    if (!report) {
      // Support advancing folios persisted in SQLite across dev server restarts
      const createdAt = this.now() - 1_000;
      report = {
        folio,
        createdAt,
        manual: [],
        payload: {
          claveServicio: 15,
          claveColonia: 2,
          calle: "AV. JUAREZ",
          numero: "S/N",
          entrecalle1: "",
          entrecalle2: "",
          peticion: "[MOCK] Folio restaurado",
          ...ANONYMOUS_SOLICITANTE_DEFAULTS,
        },
      };
      this.registered.push(report);
      if (folio >= this.nextFolio) {
        this.nextFolio = folio + 1;
      }
    }

    const stepOffsetMs = report.manual.length + 1;
    const capturaIso = mexicoCityIso(report.createdAt);
    const modIso = mexicoCityIso(this.now() + stepOffsetMs);
    const obsClean = typeof observacion === "string" && observacion.trim() ? observacion.trim() : null;

    report.manual.push({
      codigo,
      texto: SIAC_STATUS_CODE_TO_TEXT[codigo],
      fechaCaptura: capturaIso,
      fechaModificacion: modIso,
      observaciones: obsClean,
    });

    return this.buildStatusResult(report);
  }

  /** Backwards-compatible helper returning `true` when an existing in-memory folio was updated. */
  setStatus(folio: number, codigo: SiacStatusCode, observaciones: string | null = null): boolean {
    const exists = this.registered.some((r) => r.folio === folio);
    if (!exists) return false;
    this.advanceMockStatus(folio, codigo, observaciones ?? undefined);
    return true;
  }

  private buildStatusResult(report: MockReportRecord): SiacConsultaEstatusResult {
    const captura = mexicoCityIso(report.createdAt);
    const rawRows: Record<string, unknown>[] = [
      {
        estatus: 1,
        "fecha Captura": captura,
        fechaModificacion: captura,
        Observaciones: "",
      },
    ];

    const elapsed = this.now() - report.createdAt;
    if (this.enProcesoAfterMs > 0 && elapsed >= this.enProcesoAfterMs) {
      rawRows.push({
        estatus: 2,
        "fecha Captura": captura,
        fechaModificacion: mexicoCityIso(report.createdAt + this.enProcesoAfterMs),
        Observaciones: "[MOCK] Cuadrilla asignada",
      });
    }
    if (this.terminadoAfterMs > 0 && elapsed >= this.terminadoAfterMs) {
      rawRows.push({
        estatus: 3,
        "fecha Captura": captura,
        fechaModificacion: mexicoCityIso(report.createdAt + this.terminadoAfterMs),
        Observaciones: "[MOCK] Atendido por cuadrilla",
      });
    }

    for (const item of report.manual) {
      rawRows.push({
        estatus: item.codigo,
        "fecha Captura": item.fechaCaptura ?? captura,
        fechaModificacion: item.fechaModificacion,
        Observaciones: item.observaciones ?? "",
      });
    }

    const history = deduplicateStatusHistory(rawRows);
    const last = history.at(-1) ?? null;
    return {
      folio: report.folio,
      currentStatus: last?.codigo ?? null,
      currentText: last?.texto ?? null,
      history,
    };
  }
}
