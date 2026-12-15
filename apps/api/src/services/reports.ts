import {
  CORRECTION_WINDOW_MS,
  SIAC_STATUS_CODE_TO_REPORT_STATE,
  SIAC_STATUS_CODE_TO_TEXT,
  SiacFolioSchema,
  canTransitionReportState,
  type AIResponseBlock,
  type Classification,
  type DuplicateCandidate,
  type EphemeralContact,
  type ReportCommitResponse,
  type ReportCorrectionRequest,
  type ReportCorrectionResponse,
  type ReportCreateMeta,
  type ReportCreateResponse,
  type ReportDetailResponse,
  type ReportHoldResponse,
  type ReportRoutingBlock,
  type ReportState,
  type ReportSummaryItem,
  type ResolvedPlace,
  type SiacStatusCode,
  type TimelinePaso,
  type TimelineStep,
} from "@celaya/contracts";
import { getRoute, resolveRouting, runCascade, type CascadeDeps } from "@celaya/ai";
import type { GeoResolver } from "@celaya/geo";
import { SiacError, buildPeticion, type MunicipalGateway } from "@celaya/siac-gateway";
import { DETALLE_PENDIENTE, DETALLE_SIAC_SIN_RESPUESTA, preguntaFaltante, pushAvance, pushRecibido } from "@celaya/voz";
import type { Db, EventRow, ReportRow } from "../db.ts";
import { HttpError } from "../http.ts";
import { evidenceToken, reportId as newReportId, openContact, sealContact } from "../security.ts";
import type { CatalogService } from "./catalog.ts";
import { findDuplicate } from "./duplicates.ts";
import type { MediaRepository } from "./media.ts";
import type { PushService } from "./push.ts";

export interface ReportServiceDeps {
  db: Db;
  gateway: MunicipalGateway;
  geo: GeoResolver;
  catalog: CatalogService;
  cascade: CascadeDeps;
  push: PushService;
  media: MediaRepository;
  publicBaseUrl: string;
  /** Prefix every peticion with PRUEBA TECNICA - NO ATENDER (SIAC_TEST_PREFIX). */
  testPrefix: boolean;
  syntheticBaches: boolean;
  /**
   * Accept the demo location (DEMO_FALLBACK) and points outside Celaya, filed as test reports.
   * Off in production: a made-up location would merge unrelated reports as duplicates of one spot.
   */
  allowTestLocations?: boolean;
  /** AES-256 key for the opt-in citizen contact while it waits for the SIAC call (see security.ts). */
  contactKey: Buffer;
  correctionWindowMs?: number;
  pollIntervalMs?: number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  now?: () => number;
}

export interface MediaPart {
  bytes: Uint8Array;
  mime: string;
}

const OPEN_FOR_COMMIT: readonly ReportState[] = ["PENDING_COMMIT", "CORRECTED_READY"];
const DEDUP_MIN_P = 0.82;
const DEDUP_MIN_RULES_P = 0.7;
const MAX_SIAC_ATTEMPTS = 5;
const ABANDONED_HOLD_MS = 5 * 60_000;
const ACCESSIBLE_WINDOW_MS = 10 * 60_000;
const CONTACT_TTL_MS = 30 * 60_000;
/** While SIAC is down, probe it (read-only catalog call) with backoff: 30 s, 1 min, 2 min ... up to 10 min. */
const SIAC_PROBE_BASE_MS = 30_000;
const SIAC_PROBE_MAX_MS = 10 * 60_000;
/** HTTP status codes a proxy returns when the request never reached SIAC (same set the gateway fails over on). */
const SIAC_NOT_DELIVERED = new Set([404, 502, 503, 504]);

/** True when the error proves the request never reached SIAC (network/TLS error or proxy 404/502/503/504). */
function siacNotDelivered(err: unknown): boolean {
  if (!(err instanceof SiacError) || err.kind !== "HTTP") return false;
  return err.statusCode === undefined || err.statusCode === null || SIAC_NOT_DELIVERED.has(err.statusCode);
}

export interface SiacStatus {
  disponible: boolean;
  /** ISO time of the first failure of the current outage. */
  sinRespuestaDesde: string | null;
  fallosSeguidos: number;
  ultimoError: string | null;
  proximoIntento: string | null;
}

/** YYYY-MM-DD in America/Mexico_City (UTC-6). */
function mxDate(ms: number): string {
  return new Date(ms - 6 * 3600_000).toISOString().slice(0, 10);
}

export class ReportService {
  private readonly d: ReportServiceDeps;
  private readonly now: () => number;
  /**
   * SIAC outage tracker (process memory). While set, commits skip the SOAP call and queue the report
   * as PENDIENTE_CANALIZACION; the sweeper probes SIAC with backoff and flushes the queue when it answers.
   * Not-delivered failures do not count toward MAX_SIAC_ATTEMPTS, so a long outage never strands a report.
   */
  private siacOutage: { since: number; failures: number; lastError: string; nextProbeAt: number } | null = null;

  constructor(deps: ReportServiceDeps) {
    this.d = deps;
    this.now = deps.now ?? Date.now;
  }

  private iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }

  private log(msg: string, extra?: Record<string, unknown>): void {
    this.d.log?.(msg, extra);
  }

  siacStatus(): SiacStatus {
    const o = this.siacOutage;
    return {
      disponible: !o,
      sinRespuestaDesde: o ? this.iso(o.since) : null,
      fallosSeguidos: o?.failures ?? 0,
      ultimoError: o?.lastError ?? null,
      proximoIntento: o ? this.iso(o.nextProbeAt) : null,
    };
  }

  private markSiacDown(err: unknown): void {
    const t = this.now();
    const failures = (this.siacOutage?.failures ?? 0) + 1;
    const wait = Math.min(SIAC_PROBE_BASE_MS * 2 ** (failures - 1), SIAC_PROBE_MAX_MS);
    const lastError = err instanceof Error ? err.message : String(err);
    if (!this.siacOutage) this.log("siac.down", { error: lastError });
    this.siacOutage = { since: this.siacOutage?.since ?? t, failures, lastError, nextProbeAt: t + wait };
  }

  private markSiacUp(): void {
    if (this.siacOutage) this.log("siac.up", { downSince: this.iso(this.siacOutage.since), failures: this.siacOutage.failures });
    this.siacOutage = null;
  }

  /** True when SIAC may be called now. During an outage, probes it (read-only) once the backoff expires. */
  private async siacReady(): Promise<boolean> {
    if (!this.siacOutage) return true;
    if (this.now() < this.siacOutage.nextProbeAt) return false;
    try {
      await this.d.gateway.getAreas();
      this.markSiacUp();
      return true;
    } catch (err) {
      this.markSiacDown(err);
      return false;
    }
  }

  getRow(id: string): ReportRow | undefined {
    return this.d.db.prepare("SELECT * FROM reports WHERE id = ?").get(id) as ReportRow | undefined;
  }

  private requireRow(id: string, installId?: string): ReportRow {
    const row = this.getRow(id);
    if (!row) throw new HttpError(404, "REPORT_NOT_FOUND", "Report not found");
    if (installId && row.install_id !== installId) throw new HttpError(403, "NOT_OWNER", "This report belongs to another installation");
    return row;
  }

  private addEvent(reportIdValue: string, paso: TimelinePaso | string, fuente: "APP" | "IA" | "SIAC", detalle: string | null, at: string, dedupeKey?: string): boolean {
    const res = this.d.db
      .prepare("INSERT OR IGNORE INTO report_events (report_id, paso, fuente, detalle, at, dedupe_key) VALUES (?, ?, ?, ?, ?, ?)")
      .run(reportIdValue, paso, fuente, detalle, at, dedupeKey ?? null);
    return Number(res.changes) > 0;
  }

  evidenceUrl(token: string | null): string | null {
    return token ? `${this.d.publicBaseUrl.replace(/\/$/, "")}/e/${token}` : null;
  }

  private placeOf(row: ReportRow): ResolvedPlace {
    return {
      claveColonia: row.clave_colonia,
      colonia: row.colonia,
      coloniaFuente: row.colonia_fuente as ResolvedPlace["coloniaFuente"],
      calle: row.calle,
      numero: row.numero,
      entrecalle1: row.entrecalle1,
      entrecalle2: row.entrecalle2,
      ...(row.outside_municipality ? { outsideMunicipality: true } : {}),
    };
  }

  // ==========================================================================================
  // POST /v1/reports
  // ==========================================================================================
  async create(installId: string, meta: ReportCreateMeta, photo?: MediaPart, audio?: MediaPart): Promise<{ status: number; body: ReportCreateResponse }> {
    const prior = this.d.db.prepare("SELECT response_json FROM client_requests WHERE client_id = ?").get(meta.clientId) as { response_json: string } | undefined;
    if (prior) return { status: 200, body: JSON.parse(prior.response_json) as ReportCreateResponse };
    const allowTest = this.d.allowTestLocations ?? true;
    if (!allowTest && meta.location.source === "DEMO_FALLBACK") {
      throw new HttpError(422, "LOCATION_REQUIRED", "A real device or photo location is required");
    }

    const token = evidenceToken();
    const mime = (photo?.mime ?? "image/jpeg") as "image/jpeg" | "image/png" | "image/webp";
    const [geo, cascade] = await Promise.all([
      this.d.geo.resolve(meta.location.lat, meta.location.lng),
      runCascade(
        {
          inputMode: meta.inputMode,
          ...(photo ? { imageBytes: photo.bytes, mimeType: mime } : {}),
          ...(audio ? { audioBytes: audio.bytes, audioMimeType: audio.mime } : {}),
          ...(meta.transcript ? { transcript: meta.transcript } : {}),
        },
        this.d.cascade,
      ),
    ]);
    if (!allowTest && geo.outsideMunicipality) {
      throw new HttpError(422, "OUTSIDE_MUNICIPALITY", "The location is outside the municipality of Celaya");
    }
    const { classification, ai } = cascade;
    const routing = resolveRouting(classification, { catalog: this.d.catalog, syntheticBaches: this.d.syntheticBaches });
    const place = geo.place;
    const nowMs = this.now();

    // ---- Physics-aware deduplication (§5.5.2) ------------------------------------------------
    // A specific es-MX lexicon match (rules short-circuit, p >= 0.7) is as reliable as a calibrated VLM verdict here.
    const dedupConfident = ai.final.pCalibrated >= DEDUP_MIN_P || (ai.final.decididoPor === "RULES" && ai.final.pCalibrated >= DEDUP_MIN_RULES_P);
    if (!meta.forceNew && (routing.status === "ROUTED" || routing.status === "ROUTING_PENDING") && dedupConfident) {
      const dup = findDuplicate(this.d.db, {
        categoria: classification.categoria,
        subtipo: classification.subtipo,
        lat: meta.location.lat,
        lng: meta.location.lng,
        claveColonia: place.claveColonia,
        calle: place.calle,
        now: nowMs,
      });
      if (dup) {
        const existing = dup.row;
        if (existing.install_id !== installId) {
          const ins = this.d.db.prepare("INSERT OR IGNORE INTO supporters (report_id, install_id, created_at) VALUES (?, ?, ?)").run(existing.id, installId, this.iso());
          if (Number(ins.changes) > 0) this.d.db.prepare("UPDATE reports SET apoyos = apoyos + 1, updated_at = ? WHERE id = ?").run(this.iso(), existing.id);
        }
        const fresh = this.requireRow(existing.id);
        const body: ReportCreateResponse = {
          reportId: fresh.id,
          clientId: meta.clientId,
          estado: fresh.estado as ReportState,
          correctionWindowMs: 0,
          commitAfter: null,
          ai,
          classification,
          routing: JSON.parse(fresh.routing_json) as ReportRoutingBlock,
          place: this.placeOf(fresh),
          evidenceUrl: this.evidenceUrl(fresh.evidence_token),
          duplicates: [{ reportId: fresh.id, folio: fresh.folio, categoria: fresh.categoria as DuplicateCandidate["categoria"], subtipo: fresh.subtipo, distanceM: dup.distanceM, apoyos: fresh.apoyos, joined: true }],
          deduplicatedIntoReportId: fresh.id,
          ...(geo.outsideMunicipality ? { outsideMunicipality: true } : {}),
        };
        this.d.db.prepare("INSERT INTO client_requests (client_id, report_id, response_json, created_at) VALUES (?, ?, ?, ?)").run(meta.clientId, fresh.id, JSON.stringify(body), this.iso());
        return { status: 201, body };
      }
    }

    // ---- Initial FSM state ------------------------------------------------------------------
    let estado: ReportState;
    let commitAfter: string | null = null;
    let windowMs = 0;
    if (routing.status === "REDIRECT_EXTERNAL" || routing.status === "REJECTED") {
      estado = "NO_PROCEDE";
    } else if (ai.decision === "MANUAL_LAST_RESORT") {
      estado = "HALTED_FOR_CORRECTION"; // assisted selector, last resort only
    } else {
      estado = "PENDING_COMMIT";
      windowMs = meta.accessibilityNoTimer ? ACCESSIBLE_WINDOW_MS : (this.d.correctionWindowMs ?? CORRECTION_WINDOW_MS);
      commitAfter = this.iso(nowMs + windowMs + 1000);
    }

    const id = newReportId();
    const created = this.iso(nowMs);
    // Stored only for NEW reports (a joined duplicate reuses the existing evidence), once per hash.
    // EXIF is stripped on-device before upload (§5.1).
    // Rejected/redirected captures (selfies, out-of-scope) are not kept: less storage, less PII risk.
    if (photo && estado !== "NO_PROCEDE") this.d.media.put(token, photo.bytes, mime, created);
    this.d.db
      .prepare(
        `INSERT INTO reports (id, client_id, install_id, estado, routing_status, input_mode, categoria, subtipo, anillo, clave_area,
          clave_servicio, servicio, dependencia, sla_dias, clave_colonia, colonia, calle, numero, entrecalle1, entrecalle2,
          colonia_fuente, lat, lng, location_source, outside_municipality, titulo, resumen, severidad, urgencia, p_calibrated,
          classification_json, ai_json, routing_json, evidence_token, commit_after, modo_prueba, accessibility_no_timer,
          captured_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, meta.clientId, installId, estado, routing.status, meta.inputMode, classification.categoria, classification.subtipo,
        classification.anillo, routing.claveArea, routing.claveServicio, routing.servicio, routing.dependencia, routing.slaDias,
        place.claveColonia, place.colonia, place.calle, place.numero, place.entrecalle1, place.entrecalle2, place.coloniaFuente,
        meta.location.lat, meta.location.lng, meta.location.source, geo.outsideMunicipality ? 1 : 0, classification.titulo_ciudadano,
        classification.resumen_tecnico, classification.severidad, classification.urgencia, ai.final.pCalibrated,
        JSON.stringify(classification), JSON.stringify(ai), JSON.stringify(routing), token, commitAfter,
        meta.modoPruebaJurado || geo.outsideMunicipality ? 1 : 0, meta.accessibilityNoTimer ? 1 : 0, meta.capturedAt, created, created,
      );
    this.addEvent(id, "CAPTURADO", "APP", null, meta.capturedAt, `${id}|capturado`);
    this.addEvent(id, "CLASIFICADO_IA", "IA", `${classification.titulo_ciudadano} | p=${Math.round(ai.final.pCalibrated * 100)}% | ${ai.final.decididoPor}`, created, `${id}|ia`);
    if (meta.ephemeralContact && estado === "PENDING_COMMIT") {
      // Encrypted, so any instance can send it to SIAC; erased on send and after CONTACT_TTL_MS.
      const sealed = sealContact(this.d.contactKey, id, { contact: meta.ephemeralContact, expires: nowMs + CONTACT_TTL_MS });
      this.d.db.prepare("UPDATE reports SET contact_enc = ? WHERE id = ?").run(sealed, id);
    }

    const body: ReportCreateResponse = {
      reportId: id,
      clientId: meta.clientId,
      estado,
      correctionWindowMs: windowMs,
      commitAfter,
      ai,
      classification,
      routing,
      place,
      evidenceUrl: this.evidenceUrl(token),
      duplicates: [],
      ...(geo.outsideMunicipality ? { outsideMunicipality: true } : {}),
      pregunta: preguntaFaltante({
        estado,
        routingStatus: routing.status,
        categoria: classification.categoria,
        inputMode: meta.inputMode,
        calle: place.calle,
      }),
    };
    this.d.db.prepare("INSERT INTO client_requests (client_id, report_id, response_json, created_at) VALUES (?, ?, ?, ?)").run(meta.clientId, id, JSON.stringify(body), created);
    this.log("report.created", { id, estado, decision: ai.decision, subtipo: classification.subtipo, routing: routing.status });
    return { status: 201, body };
  }

  // ==========================================================================================
  // Commit: atomic CAS lock → single SIAC registration (§5.2)
  // ==========================================================================================
  private async commitLocked(id: string, allowFrom: readonly ReportState[]): Promise<ReportRow | null> {
    const placeholders = allowFrom.map(() => "?").join(",");
    const locked = this.d.db
      .prepare(
        `UPDATE reports SET estado = 'COMMITTING', commit_attempts = commit_attempts + 1, updated_at = ?
         WHERE id = ? AND estado IN (${placeholders}) AND folio IS NULL RETURNING *`,
      )
      .get(this.iso(), id, ...allowFrom) as ReportRow | undefined;
    if (!locked) return null; // someone else holds (or already finished) the commit

    const setState = (estado: ReportState, extra = "", ...params: unknown[]): ReportRow =>
      this.d.db.prepare(`UPDATE reports SET estado = ?, updated_at = ?${extra} WHERE id = ? RETURNING *`).get(estado, this.iso(), ...(params as never[]), id) as unknown as ReportRow;

    if (locked.routing_status !== "ROUTED" || locked.clave_servicio === null) {
      const row = setState("PENDIENTE_CANALIZACION");
      this.addEvent(id, "PENDIENTE_CANALIZACION", "APP", DETALLE_PENDIENTE, this.iso(), `${id}|pendiente`);
      return row;
    }

    // SIAC is known to be down and not due for a probe: queue without waiting on a dead endpoint.
    const queueForSiac = (): ReportRow => {
      const row = setState("PENDIENTE_CANALIZACION", ", commit_attempts = MAX(commit_attempts - 1, 0)");
      this.addEvent(id, "PENDIENTE_CANALIZACION", "APP", DETALLE_SIAC_SIN_RESPUESTA, this.iso(), `${id}|siac-espera`);
      return row;
    };
    if (this.siacOutage && this.now() < this.siacOutage.nextProbeAt) return queueForSiac();

    const contact = openContact<{ contact: EphemeralContact; expires: number }>(this.d.contactKey, id, locked.contact_enc);
    const peticion = buildPeticion({
      categoria: locked.categoria,
      subtipo: locked.subtipo,
      severidad: locked.severidad,
      urgencia: locked.urgencia,
      pCalibrated: locked.p_calibrated,
      resumen: locked.resumen,
      lat: locked.lat,
      lng: locked.lng,
      evidenceUrl: this.evidenceUrl(locked.evidence_token),
      ref: locked.client_id.slice(0, 8),
      apoyos: locked.apoyos,
      testPrefix: this.d.testPrefix || locked.modo_prueba === 1,
    });
    try {
      const { folio } = await this.d.gateway.registraReporte({
        claveServicio: locked.clave_servicio,
        claveArea: locked.clave_area,
        claveColonia: locked.clave_colonia,
        calle: locked.calle.slice(0, 100),
        numero: locked.numero || "S/N",
        entrecalle1: locked.entrecalle1,
        entrecalle2: locked.entrecalle2,
        peticion,
        ...(contact && contact.expires > this.now() ? contact.contact : {}),
      });
      this.markSiacUp();
      const row = setState("RECIBIDO", ", folio = ?, estado_siac_codigo = 1, contact_enc = NULL", folio);
      this.addEvent(id, "RECIBIDO", "SIAC", `Folio SIAC #${folio}`, this.iso(), `${id}|recibido`);
      const msg = pushRecibido(folio);
      void this.d.push.notifyReport(id, msg.title, msg.body);
      this.log("report.committed", { id, folio });
      return row;
    } catch (err) {
      const kind = err instanceof SiacError ? err.kind : "HTTP";
      this.log("report.commit_failed", { id, kind, message: err instanceof Error ? err.message : String(err) });
      if (kind === "TIMEOUT") return setState("NEEDS_RECONCILIATION"); // never retry blindly (§4.4.1)
      if (siacNotDelivered(err)) {
        this.markSiacDown(err);
        return queueForSiac(); // outage, not a rejection: does not use up an attempt
      }
      return setState("PENDIENTE_CANALIZACION"); // definite failure: sweeper retries later
    }
  }

  private commitResponse(row: ReportRow, alreadyCommitted?: boolean): ReportCommitResponse {
    const recibido = this.d.db.prepare("SELECT at FROM report_events WHERE report_id = ? AND paso = 'RECIBIDO' ORDER BY id LIMIT 1").get(row.id) as { at: string } | undefined;
    return {
      reportId: row.id,
      estado: row.estado as ReportState,
      routingStatus: row.routing_status as ReportCommitResponse["routingStatus"],
      folio: row.folio,
      slaDias: row.sla_dias,
      venceEl: row.sla_dias && recibido ? mxDate(Date.parse(recibido.at) + row.sla_dias * 86_400_000) : null,
      ...(alreadyCommitted ? { alreadyCommitted: true } : {}),
    };
  }

  async commit(id: string, installId: string): Promise<ReportCommitResponse> {
    this.requireRow(id, installId);
    const row = await this.commitLocked(id, OPEN_FOR_COMMIT);
    return row ? this.commitResponse(row) : this.commitResponse(this.requireRow(id), true);
  }

  hold(id: string, installId: string): ReportHoldResponse {
    this.requireRow(id, installId);
    const res = this.d.db
      .prepare("UPDATE reports SET estado = 'HALTED_FOR_CORRECTION', updated_at = ? WHERE id = ? AND estado = 'PENDING_COMMIT' RETURNING estado")
      .get(this.iso(), id) as { estado: string } | undefined;
    const row = this.requireRow(id);
    return { reportId: id, estado: row.estado as ReportState, halted: !!res || row.estado === "HALTED_FOR_CORRECTION", folio: row.folio };
  }

  async correct(id: string, installId: string, req: ReportCorrectionRequest): Promise<ReportCorrectionResponse> {
    this.hold(id, installId);
    const row = this.requireRow(id, installId);
    if (row.estado !== "HALTED_FOR_CORRECTION") {
      throw new HttpError(409, "ALREADY_SENT", "The report was already sent to SIAC and can no longer be corrected", { estado: row.estado, folio: row.folio });
    }
    const route = getRoute(req.subtipo);
    if (!route) throw new HttpError(400, "UNKNOWN_SUBTIPO", `Unknown subtipo ${req.subtipo}`);
    const prev = JSON.parse(row.classification_json) as Classification;
    const next: Classification = {
      ...prev,
      es_valido: true,
      motivo_invalido: null,
      fuera_de_alcance: null,
      categoria: route.categoria,
      subtipo: route.subtipo,
      anillo: route.anillo,
      titulo_ciudadano: route.titulo,
      severidad: route.severidadBase,
      urgencia: route.urgenciaBase,
      resumen_tecnico: `${route.titulo}. ${req.notas ? `Ciudadano: ${req.notas}. ` : ""}${prev.observacion_objetiva.entorno_visible ? `Observacion: ${prev.observacion_objetiva.entorno_visible}` : ""}`.trim(),
    };
    const routing = resolveRouting(next, { catalog: this.d.catalog, syntheticBaches: this.d.syntheticBaches });
    const ai = JSON.parse(row.ai_json) as AIResponseBlock;
    ai.final = { ...ai.final, categoria: next.categoria, subtipo: next.subtipo, anillo: next.anillo, decididoPor: "USER_CORRECTION", pCalibrated: 1 };
    const updated = this.d.db
      .prepare(
        `UPDATE reports SET estado = 'CORRECTED_READY', categoria = ?, subtipo = ?, anillo = ?, clave_area = ?, clave_servicio = ?,
           servicio = ?, dependencia = ?, sla_dias = ?, routing_status = ?, routing_json = ?, classification_json = ?, ai_json = ?,
           titulo = ?, resumen = ?, severidad = ?, urgencia = ?, p_calibrated = 1, updated_at = ?
         WHERE id = ? AND estado = 'HALTED_FOR_CORRECTION' RETURNING *`,
      )
      .get(next.categoria, next.subtipo, next.anillo, routing.claveArea, routing.claveServicio, routing.servicio, routing.dependencia,
        routing.slaDias, routing.status, JSON.stringify(routing), JSON.stringify(next), JSON.stringify(ai), next.titulo_ciudadano,
        next.resumen_tecnico, next.severidad, next.urgencia, this.iso(), id) as ReportRow | undefined;
    if (!updated) throw new HttpError(409, "CONCURRENT_UPDATE", "The report changed state concurrently");
    this.d.db.prepare("INSERT INTO corrections (report_id, from_subtipo, to_subtipo, notas, at) VALUES (?, ?, ?, ?, ?)").run(id, row.subtipo, next.subtipo, req.notas ?? null, this.iso());
    this.addEvent(id, "CLASIFICADO_IA", "APP", `Corregido por el ciudadano: ${route.titulo}`, this.iso(), `${id}|correccion|${Date.now()}`);
    const final = (await this.commitLocked(id, ["CORRECTED_READY"])) ?? this.requireRow(id);
    const c = this.commitResponse(final);
    return { reportId: id, estado: c.estado, routingStatus: final.routing_status as ReportCorrectionResponse["routingStatus"], folio: c.folio, routing, slaDias: c.slaDias, venceEl: c.venceEl };
  }

  // ==========================================================================================
  // Tracking (§5.6)
  // ==========================================================================================
  async pollStatus(row: ReportRow): Promise<ReportRow> {
    if (!row.folio) return row;
    const nowIso = this.iso();
    this.d.db.prepare("UPDATE reports SET last_polled_at = ? WHERE id = ?").run(nowIso, row.id);
    let res: Awaited<ReturnType<MunicipalGateway["consultaEstatus"]>>;
    try {
      res = await this.d.gateway.consultaEstatus(row.folio);
    } catch (err) {
      this.log("report.poll_failed", { id: row.id, message: err instanceof Error ? err.message : String(err) });
      return this.requireRow(row.id);
    }
    for (const h of res.history) {
      if (h.codigo === 1 && !h.observaciones) continue;
      const paso = SIAC_STATUS_CODE_TO_REPORT_STATE[h.codigo];
      this.addEvent(row.id, paso, "SIAC", h.observaciones, h.fechaModificacion ?? nowIso, `${row.id}|siac|${h.codigo}|${h.fechaModificacion ?? ""}`);
    }
    if (res.currentStatus) {
      const target = SIAC_STATUS_CODE_TO_REPORT_STATE[res.currentStatus];
      const current = row.estado as ReportState;
      if (target !== current && canTransitionReportState(current, target)) {
        this.d.db.prepare("UPDATE reports SET estado = ?, estado_siac_codigo = ?, updated_at = ? WHERE id = ?").run(target, res.currentStatus, nowIso, row.id);
        const obs = [...res.history].reverse().find((h) => h.codigo === res.currentStatus)?.observaciones ?? null;
        const msg = pushAvance(row.folio, res.currentStatus, obs);
        void this.d.push.notifyReport(row.id, msg.title, msg.body);
      }
    }
    return this.requireRow(row.id);
  }

  async detail(id: string, opts: { refresh?: boolean } = {}): Promise<ReportDetailResponse> {
    let row = this.requireRow(id);
    if (opts.refresh && row.folio && (!row.last_polled_at || this.now() - Date.parse(row.last_polled_at) > 60_000)) {
      row = await this.pollStatus(row);
    }
    return this.toDetail(row);
  }

  toDetail(row: ReportRow): ReportDetailResponse {
    const events = this.d.db.prepare("SELECT * FROM report_events WHERE report_id = ? ORDER BY at, id").all(row.id) as unknown as EventRow[];
    const first = (paso: string): EventRow | undefined => events.find((e) => e.paso === paso);
    const step = (paso: TimelinePaso, ev: EventRow | undefined): TimelineStep => ({
      paso,
      at: ev?.at ?? null,
      fuente: (ev?.fuente as TimelineStep["fuente"]) ?? null,
      detalle: ev?.detalle ?? null,
    });
    const recibido = first("RECIBIDO");
    const pendiente = first("PENDIENTE_CANALIZACION");
    const noProcede = first("NO_PROCEDE");
    const timeline: TimelineStep[] = [
      step("CAPTURADO", first("CAPTURADO")),
      step("CLASIFICADO_IA", first("CLASIFICADO_IA")),
      !recibido && (pendiente || row.estado === "PENDIENTE_CANALIZACION") ? step("PENDIENTE_CANALIZACION", pendiente) : step("RECIBIDO", recibido),
      step("EN_PROCESO", first("EN_PROCESO")),
      noProcede || row.estado === "NO_PROCEDE" ? step("NO_PROCEDE", noProcede) : step("RESUELTO", first("RESUELTO")),
    ];
    const observaciones = events.filter((e) => e.fuente === "SIAC" && e.detalle && !e.detalle.startsWith("Folio SIAC")).map((e) => e.detalle as string);
    const codigo = row.estado_siac_codigo as SiacStatusCode | null;
    return {
      reportId: row.id,
      folio: row.folio,
      estado: row.estado as ReportState,
      estadoSiac: codigo ? { codigo, texto: SIAC_STATUS_CODE_TO_TEXT[codigo] } : null,
      slaDias: row.sla_dias,
      venceEl: row.sla_dias && recibido ? mxDate(Date.parse(recibido.at) + row.sla_dias * 86_400_000) : null,
      apoyos: row.apoyos,
      timeline,
      observaciones,
      ultimaConsultaSiac: row.last_polled_at,
      categoria: row.categoria as ReportDetailResponse["categoria"],
      subtipo: row.subtipo,
      tituloCiudadano: row.titulo,
      resumenTecnico: row.resumen,
      routing: JSON.parse(row.routing_json) as ReportRoutingBlock,
      place: this.placeOf(row),
      location: { lat: row.lat, lng: row.lng },
      evidenceUrl: this.evidenceUrl(row.evidence_token),
      posibleCapturaPantalla: (JSON.parse(row.classification_json) as Classification).observacion_objetiva.posible_captura_pantalla,
      createdAt: row.created_at,
    };
  }

  list(installId: string): ReportSummaryItem[] {
    const rows = this.d.db
      .prepare(
        `SELECT * FROM reports WHERE install_id = ? OR id IN (SELECT report_id FROM supporters WHERE install_id = ?)
         ORDER BY created_at DESC LIMIT 100`,
      )
      .all(installId, installId) as unknown as ReportRow[];
    return rows.map((row) => {
      const d = this.toDetail(row);
      return {
        reportId: row.id,
        folio: row.folio,
        estado: row.estado as ReportState,
        routingStatus: row.routing_status as ReportSummaryItem["routingStatus"],
        categoria: row.categoria as ReportSummaryItem["categoria"],
        subtipo: row.subtipo,
        tituloCiudadano: row.titulo,
        colonia: row.colonia,
        calle: row.calle,
        location: { lat: row.lat, lng: row.lng },
        apoyos: row.apoyos,
        slaDias: row.sla_dias,
        venceEl: d.venceEl,
        evidenceUrl: d.evidenceUrl ?? null,
        createdAt: row.created_at,
      };
    });
  }

  /**
   * Own georeference layer (SIAC stores no coordinates, H10): GeoJSON for municipal GIS, QGIS or a
   * crew map. Public data only — never install/client ids or contact data. `bbox` = minLng,minLat,maxLng,maxLat.
   */
  geojson(opts: { abiertos?: boolean; bbox?: string | null; limit?: number } = {}): {
    type: "FeatureCollection";
    features: { type: "Feature"; geometry: { type: "Point"; coordinates: [number, number] }; properties: Record<string, unknown> }[];
  } {
    const where = ["estado NOT IN ('PENDING_COMMIT', 'COMMITTING', 'HALTED_FOR_CORRECTION', 'CORRECTED_READY')"];
    const params: (string | number)[] = [];
    if (opts.abiertos !== false) where.push("estado IN ('RECIBIDO', 'EN_PROCESO', 'PENDIENTE_CANALIZACION', 'NEEDS_RECONCILIATION')");
    const box = (opts.bbox ?? "").split(",").map(Number);
    if (box.length === 4 && box.every(Number.isFinite)) {
      where.push("lng BETWEEN ? AND ? AND lat BETWEEN ? AND ?");
      params.push(box[0]!, box[2]!, box[1]!, box[3]!);
    }
    const rows = this.d.db
      .prepare(`SELECT * FROM reports WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, Math.min(opts.limit ?? 1000, 5000)) as unknown as ReportRow[];
    const r5 = (n: number): number => Math.round(n * 1e5) / 1e5;
    return {
      type: "FeatureCollection",
      features: rows.map((row) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [r5(row.lng), r5(row.lat)] },
        properties: {
          folio: row.folio,
          estado: row.estado,
          categoria: row.categoria,
          subtipo: row.subtipo,
          titulo: row.titulo,
          severidad: row.severidad,
          apoyos: row.apoyos,
          colonia: row.colonia,
          calle: row.calle,
          dependencia: row.dependencia,
          prueba: row.modo_prueba === 1,
          creado: row.created_at,
          evidencia: this.evidenceUrl(row.evidence_token),
        },
      })),
    };
  }

  /** Tracks any folio: local reports get the full timeline; foreign folios come straight from SIAC. */
  async byFolio(folioInput: string): Promise<ReportDetailResponse> {
    const parsed = SiacFolioSchema.safeParse(folioInput);
    if (!parsed.success) throw new HttpError(400, "INVALID_FOLIO", "folio must be a positive integer");
    const row = this.d.db.prepare("SELECT * FROM reports WHERE folio = ?").get(parsed.data) as ReportRow | undefined;
    if (row) return this.detail(row.id, { refresh: true });
    const res = await this.d.gateway.consultaEstatus(parsed.data);
    if (!res.currentStatus) throw new HttpError(404, "FOLIO_NOT_FOUND", "SIAC has no report with that folio");
    const at = (codigo: number): string | null => res.history.find((h) => h.codigo === codigo)?.fechaModificacion ?? null;
    const first = res.history[0];
    const estado = SIAC_STATUS_CODE_TO_REPORT_STATE[res.currentStatus];
    return {
      reportId: `siac-${parsed.data}`,
      folio: parsed.data,
      estado,
      estadoSiac: { codigo: res.currentStatus, texto: SIAC_STATUS_CODE_TO_TEXT[res.currentStatus] },
      slaDias: null,
      venceEl: null,
      apoyos: 1,
      timeline: [
        { paso: "CAPTURADO", at: first?.fechaCaptura ?? null, fuente: first ? "SIAC" : null, detalle: null },
        { paso: "CLASIFICADO_IA", at: null, fuente: null, detalle: "Reporte registrado fuera de la app" },
        { paso: "RECIBIDO", at: first?.fechaCaptura ?? at(1), fuente: "SIAC", detalle: `Folio SIAC #${parsed.data}` },
        { paso: "EN_PROCESO", at: at(2), fuente: at(2) ? "SIAC" : null, detalle: null },
        res.currentStatus === 4
          ? { paso: "NO_PROCEDE", at: at(4), fuente: "SIAC", detalle: null }
          : { paso: "RESUELTO", at: at(3), fuente: at(3) ? "SIAC" : null, detalle: null },
      ],
      observaciones: res.history.map((h) => h.observaciones).filter((o): o is string => !!o),
      ultimaConsultaSiac: this.iso(),
    };
  }

  // ==========================================================================================
  // Cron sweeper + poller (§5.2 rule 5, §5.6)
  // ==========================================================================================
  async sweep(): Promise<{ committed: number; retried: number; rerouted: number; polled: number }> {
    const nowMs = this.now();
    const ids = (sql: string, ...p: unknown[]): string[] => (this.d.db.prepare(sql).all(...(p as never[])) as { id: string }[]).map((r) => r.id);
    let committed = 0;
    let retried = 0;
    let rerouted = 0;

    for (const id of ids("SELECT id FROM reports WHERE estado = 'PENDING_COMMIT' AND commit_after <= ?", this.iso(nowMs))) {
      if ((await this.commitLocked(id, ["PENDING_COMMIT"]))?.estado === "RECIBIDO") committed++;
    }
    for (const id of ids(
      "SELECT id FROM reports WHERE estado = 'HALTED_FOR_CORRECTION' AND accessibility_no_timer = 0 AND routing_status = 'ROUTED' AND updated_at <= ?",
      this.iso(nowMs - ABANDONED_HOLD_MS),
    )) {
      this.d.db.prepare("UPDATE reports SET estado = 'CORRECTED_READY', updated_at = ? WHERE id = ? AND estado = 'HALTED_FOR_CORRECTION'").run(this.iso(), id);
      if ((await this.commitLocked(id, ["CORRECTED_READY"]))?.estado === "RECIBIDO") committed++;
    }
    // Queued reports and status polling need SIAC: skip them (one cheap probe) while it is down.
    const siacUp = await this.siacReady();
    for (const id of !siacUp ? [] : ids(
      "SELECT id FROM reports WHERE estado = 'PENDIENTE_CANALIZACION' AND routing_status = 'ROUTED' AND commit_attempts < ? AND updated_at <= ?",
      MAX_SIAC_ATTEMPTS,
      this.iso(nowMs - 60_000),
    )) {
      if ((await this.commitLocked(id, ["PENDIENTE_CANALIZACION"]))?.estado === "RECIBIDO") retried++;
    }
    // ROUTING_PENDING (e.g. Baches with empty area 157): re-resolve against the refreshed catalog.
    await this.d.catalog.refresh();
    for (const row of (siacUp ? this.d.db.prepare("SELECT * FROM reports WHERE estado = 'PENDIENTE_CANALIZACION' AND routing_status = 'ROUTING_PENDING'").all() : []) as unknown as ReportRow[]) {
      const routing = resolveRouting(JSON.parse(row.classification_json) as Classification, { catalog: this.d.catalog, syntheticBaches: this.d.syntheticBaches });
      if (routing.status !== "ROUTED") continue;
      this.d.db
        .prepare("UPDATE reports SET routing_status = 'ROUTED', clave_area = ?, clave_servicio = ?, servicio = ?, dependencia = ?, sla_dias = ?, routing_json = ?, updated_at = ? WHERE id = ?")
        .run(routing.claveArea, routing.claveServicio, routing.servicio, routing.dependencia, routing.slaDias, JSON.stringify(routing), this.iso(), row.id);
      if ((await this.commitLocked(row.id, ["PENDIENTE_CANALIZACION"]))?.estado === "RECIBIDO") rerouted++;
    }

    const pollEvery = this.d.pollIntervalMs ?? 600_000;
    const toPoll = !siacUp ? [] : this.d.db
      .prepare(
        `SELECT * FROM reports WHERE estado IN ('RECIBIDO', 'EN_PROCESO') AND folio IS NOT NULL
         AND (last_polled_at IS NULL OR last_polled_at <= ?) ORDER BY last_polled_at IS NOT NULL, last_polled_at LIMIT 25`,
      )
      .all(this.iso(nowMs - pollEvery)) as unknown as ReportRow[];
    for (const row of toPoll) await this.pollStatus(row);
    // Rate-limit hits older than the longest window (24 h) are no longer needed.
    this.d.db.prepare("DELETE FROM rate_hits WHERE at < ?").run(nowMs - 24 * 3600_000);
    // Contact data never outlives its purpose: erase it once sent, closed or older than the TTL.
    this.d.db
      .prepare(
        `UPDATE reports SET contact_enc = NULL, updated_at = ? WHERE contact_enc IS NOT NULL
         AND (estado NOT IN ('PENDING_COMMIT', 'COMMITTING', 'CORRECTED_READY', 'HALTED_FOR_CORRECTION', 'PENDIENTE_CANALIZACION') OR created_at < ?)`,
      )
      .run(this.iso(nowMs), this.iso(nowMs - CONTACT_TTL_MS));
    return { committed, retried, rerouted, polled: toPoll.length };
  }
}
