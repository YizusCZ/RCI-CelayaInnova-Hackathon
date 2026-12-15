import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  InstallCreateResponseSchema,
  ReportCommitResponseSchema,
  ReportCorrectionResponseSchema,
  ReportCreateResponseSchema,
  ReportDetailResponseSchema,
  ReportHoldResponseSchema,
  ReportListResponseSchema,
  type ReportCreateMetaInput,
} from "@celaya/contracts";
import { classificationFromRoute, type AIProvider } from "@celaya/ai";
import { GeoResolver, loadColoniaIndexFromFixture } from "@celaya/geo";
import { MockGateway, SiacError } from "@celaya/siac-gateway";
import { openDatabase } from "../db.ts";
import { createApp } from "../app.ts";

const BASE = "http://api.test";
const colonias = loadColoniaIndexFromFixture();

function setup(opts: { gateway?: MockGateway; providers?: AIProvider[]; clock?: { t: number } } = {}) {
  const clock = opts.clock ?? { t: Date.parse("2026-12-08T19:42:10.000Z") };
  const gateway = opts.gateway ?? new MockGateway({ now: () => clock.t, enProcesoAfterMs: 0, terminadoAfterMs: 0 });
  const app = createApp(
    { RATE_LIMIT_DISABLED: "true", DEMO_ADMIN_PIN: "2026", PUBLIC_BASE_URL: BASE, PUSH_DISABLED: "true", GEO_OFFLINE: "true" },
    {
      db: openDatabase(":memory:"),
      gateway,
      geo: new GeoResolver({ colonias, geocoder: null }),
      cascade: { strategy: "free_ensemble", primary: opts.providers ?? [], arbiters: [], judges: [] },
      now: () => clock.t,
      log: () => {},
    },
  );
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const init: RequestInit = { method, headers: { ...headers } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)["content-type"] = "application/json";
    }
    const res = await app.handle(new Request(`${BASE}${path}`, init));
    const text = await res.text();
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, data: data as Record<string, any>, headers: res.headers };
  };
  const install = async (): Promise<Record<string, string>> => {
    const r = await call("POST", "/v1/installs", { platform: "android" });
    assert.equal(r.status, 201);
    InstallCreateResponseSchema.parse(r.data);
    return { "x-install-token": r.data.installToken };
  };
  return { app, gateway, call, install, clock };
}

const meta = (over: Partial<ReportCreateMetaInput> = {}): ReportCreateMetaInput => ({
  clientId: randomUUID(),
  inputMode: "TEXT_ONLY",
  location: { lat: 20.52281, lng: -100.81427, source: "DEVICE_GPS", accuracyM: 8 },
  transcript: "La lámpara de la esquina está apagada desde hace una semana",
  capturedAt: "2026-12-08T19:42:05-06:00",
  ...over,
});

describe("@celaya/api — autonomous flow (§5.2)", () => {
  it("rejects calls without a valid install token", async () => {
    const { call } = setup();
    assert.equal((await call("POST", "/v1/reports", meta())).status, 401);
    assert.equal((await call("POST", "/v1/reports", meta(), { "x-install-token": "forged.token" })).status, 401);
  });

  it("TEXT_ONLY → PENDING_COMMIT → commit → RECIBIDO with a single SIAC registration", async () => {
    const { call, install, gateway } = setup();
    const h = await install();
    const created = await call("POST", "/v1/reports", meta(), h);
    assert.equal(created.status, 201);
    const body = ReportCreateResponseSchema.parse(created.data);
    assert.equal(body.estado, "PENDING_COMMIT");
    assert.equal(body.correctionWindowMs, 4000);
    assert.equal(body.routing.claveServicio, 15);
    assert.equal(body.ai.final.decididoPor, "RULES");
    assert.equal(body.place?.claveColonia, 2);

    const committed = await call("POST", `/v1/reports/${body.reportId}/commit`, undefined, h);
    const c = ReportCommitResponseSchema.parse(committed.data);
    assert.equal(c.estado, "RECIBIDO");
    assert.equal(c.folio, 900001);
    assert.equal(c.slaDias, 5);

    const again = ReportCommitResponseSchema.parse((await call("POST", `/v1/reports/${body.reportId}/commit`, undefined, h)).data);
    assert.equal(again.alreadyCommitted, true);
    assert.equal(gateway.registered.length, 1, "SIAC must be called exactly once");

    const sent = gateway.registered[0]?.payload;
    assert.ok(sent?.peticion.startsWith("PRUEBA TECNICA - NO ATENDER | [IA] LUMINARIA/LAMPARA_APAGADA"));
    assert.match(sent?.peticion ?? "", new RegExp(`Evidencia: ${BASE}/e/[A-Za-z0-9_-]{22}`));
    assert.equal(sent?.nombreSolicitante, "CIUDADANO APP CELAYA REPORTA");

    const detail = ReportDetailResponseSchema.parse((await call("GET", `/v1/reports/${body.reportId}`)).data);
    assert.deepEqual(detail.timeline.map((s) => s.paso), ["CAPTURADO", "CLASIFICADO_IA", "RECIBIDO", "EN_PROCESO", "RESUELTO"]);
    assert.equal(detail.timeline[2]?.detalle, "Folio SIAC #900001");
  });

  it("continues the mock folio sequence after a restart on the same database", async () => {
    const db = openDatabase(":memory:");
    const env = { RATE_LIMIT_DISABLED: "true", DEMO_ADMIN_PIN: "2026", PUBLIC_BASE_URL: BASE, PUSH_DISABLED: "true", GEO_OFFLINE: "true", MUNICIPAL_GATEWAY: "mock" };
    const boot = () => {
      const app = createApp(env, { db, geo: new GeoResolver({ colonias, geocoder: null }), cascade: { strategy: "free_ensemble", primary: [], arbiters: [], judges: [] }, log: () => {} });
      return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
        const res = await app.handle(new Request(`${BASE}${path}`, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : null }));
        return (await res.json()) as Record<string, any>;
      };
    };
    const folios: number[] = [];
    for (let i = 0; i < 2; i++) {
      const call = boot(); // a fresh process: new MockGateway, same SQLite file
      const h = { "x-install-token": (await call("POST", "/v1/installs", { platform: "web" })).installToken };
      const created = await call("POST", "/v1/reports", meta({ forceNew: true }), h);
      const c = await call("POST", `/v1/reports/${created.reportId}/commit`, undefined, h);
      assert.equal(c.estado, "RECIBIDO");
      folios.push(c.folio);
    }
    assert.deepEqual(folios, [900001, 900002]);
  });

  it("is idempotent per clientId", async () => {
    const { call, install } = setup();
    const h = await install();
    const m = meta();
    const a = await call("POST", "/v1/reports", m, h);
    const b = await call("POST", "/v1/reports", m, h);
    assert.equal(b.status, 200);
    assert.equal(b.data.reportId, a.data.reportId);
  });

  it("keeps the opt-in contact encrypted only until SIAC receives it", async () => {
    const { app, call, install, gateway } = setup();
    const h = await install();
    const r = await call("POST", "/v1/reports", meta({ ephemeralContact: { nombreSolicitante: "Maria Lopez", telefono: "4611234567" } }), h);
    const waiting = JSON.stringify(app.db.prepare("SELECT * FROM reports").all());
    assert.ok(!waiting.includes("Maria Lopez") && !waiting.includes("4611234567"), "encrypted at rest while it waits");
    assert.ok((app.db.prepare("SELECT contact_enc FROM reports").get() as { contact_enc: string | null }).contact_enc);
    await call("POST", `/v1/reports/${r.data.reportId}/commit`, undefined, h);
    assert.equal((app.db.prepare("SELECT contact_enc FROM reports").get() as { contact_enc: string | null }).contact_enc, null, "erased after sending");
    assert.equal(gateway.registered[0]?.payload.nombreSolicitante, "Maria Lopez");
    const dump = JSON.stringify(app.db.prepare("SELECT * FROM reports").all());
    assert.ok(!dump.includes("Maria Lopez") && !dump.includes("4611234567"));
  });

  it("Baches go to PENDIENTE_CANALIZACION without calling SIAC (H2)", async () => {
    const { call, install, gateway } = setup();
    const h = await install();
    const r = await call("POST", "/v1/reports", meta({ transcript: "hay un bache enorme en la avenida" }), h);
    assert.equal(r.data.routing.status, "ROUTING_PENDING");
    const c = await call("POST", `/v1/reports/${r.data.reportId}/commit`, undefined, h);
    assert.equal(c.data.estado, "PENDIENTE_CANALIZACION");
    assert.equal(c.data.folio, null);
    assert.equal(gateway.registered.length, 0);
    const detail = await call("GET", `/v1/reports/${r.data.reportId}`);
    assert.equal(detail.data.timeline[2].paso, "PENDIENTE_CANALIZACION");
  });

  it("JUMAPA water leaks are redirected and never sent to SIAC", async () => {
    const { call, install, gateway } = setup();
    const h = await install();
    const r = await call("POST", "/v1/reports", meta({ transcript: "hay una fuga de agua en la banqueta" }), h);
    const body = ReportCreateResponseSchema.parse(r.data);
    assert.equal(body.estado, "NO_PROCEDE");
    assert.equal(body.routing.status, "REDIRECT_EXTERNAL");
    assert.equal(body.routing.redirectUrl, "http://ventanillavirtual.jumapacelaya.gob.mx/noagua");
    assert.equal(gateway.registered.length, 0);
  });

  it("hold + correction re-routes and commits immediately", async () => {
    const { app, call, install, gateway } = setup();
    const h = await install();
    const r = await call("POST", "/v1/reports", meta(), h);
    const hold = ReportHoldResponseSchema.parse((await call("POST", `/v1/reports/${r.data.reportId}/hold`, undefined, h)).data);
    assert.equal(hold.estado, "HALTED_FOR_CORRECTION");
    const corr = await call("POST", `/v1/reports/${r.data.reportId}/correction`, { categoria: "LUMINARIA", subtipo: "CIRCUITO_APAGADO" }, h);
    const c = ReportCorrectionResponseSchema.parse(corr.data);
    assert.equal(c.estado, "RECIBIDO");
    assert.equal(c.routing.claveServicio, 3);
    assert.equal(gateway.registered[0]?.payload.claveServicio, 3);
    assert.equal((app.db.prepare("SELECT COUNT(*) AS n FROM corrections").get() as { n: number }).n, 1);
    const late = await call("POST", `/v1/reports/${r.data.reportId}/correction`, { categoria: "ARBOL", subtipo: "ARBOL_CAIDO" }, h);
    assert.equal(late.status, 409);
  });

  it("the sweeper commits orphans after the window (app closed / no network)", async () => {
    const clock = { t: Date.parse("2026-12-08T19:42:10.000Z") };
    const { app, call, install } = setup({ clock });
    const h = await install();
    const r = await call("POST", "/v1/reports", meta(), h);
    assert.equal((await app.service.sweep()).committed, 0, "must not commit inside the 4 s window");
    clock.t += 6000;
    assert.equal((await app.service.sweep()).committed, 1);
    assert.equal((await call("GET", `/v1/reports/${r.data.reportId}`)).data.estado, "RECIBIDO");
  });

  it("a timeout after sending goes to NEEDS_RECONCILIATION (never blind retry)", async () => {
    const gw = new MockGateway();
    gw.registraReporte = async () => {
      throw new SiacError("TIMEOUT", "RegistraReporteSIAC", "timeout");
    };
    const { call, install } = setup({ gateway: gw });
    const h = await install();
    const r = await call("POST", "/v1/reports", meta(), h);
    const c = await call("POST", `/v1/reports/${r.data.reportId}/commit`, undefined, h);
    assert.equal(c.data.estado, "NEEDS_RECONCILIATION");
  });

  it("a SIAC outage (502 / no connection) queues reports and sends them when SIAC comes back", async () => {
    const clock = { t: Date.parse("2026-12-15T17:40:00.000Z") };
    const gw = new MockGateway();
    const realRegistra = gw.registraReporte.bind(gw);
    const realAreas = gw.getAreas.bind(gw);
    let down = true;
    let registraCalls = 0;
    let probes = 0;
    gw.registraReporte = async (input) => {
      registraCalls++;
      if (down) throw new SiacError("HTTP", "RegistraReporteSIAC", "SIAC answered HTTP 502", { statusCode: 502 });
      return realRegistra(input);
    };
    const { app, call, install } = setup({ gateway: gw, clock });
    gw.getAreas = async () => {
      probes++;
      if (down) throw new SiacError("HTTP", "ConsultaCatalogosSIAC", "Network error reaching SIAC endpoint");
      return realAreas();
    };
    const h = await install();

    const r1 = await call("POST", "/v1/reports", meta(), h);
    const c1 = await call("POST", `/v1/reports/${r1.data.reportId}/commit`, undefined, h);
    assert.equal(c1.data.estado, "PENDIENTE_CANALIZACION");
    assert.equal(registraCalls, 1);
    const health = await call("GET", "/health");
    assert.equal(health.data.siac.disponible, false);

    // While SIAC is known down, a second report is queued without waiting on the dead endpoint.
    const r2 = await call("POST", "/v1/reports", meta({ transcript: "luminaria apagada", forceNew: true }), h);
    const c2 = await call("POST", `/v1/reports/${r2.data.reportId}/commit`, undefined, h);
    assert.equal(c2.data.estado, "PENDIENTE_CANALIZACION");
    assert.equal(registraCalls, 1, "no SOAP call during a known outage");
    const detail = await call("GET", `/v1/reports/${r2.data.reportId}`);
    assert.ok(JSON.stringify(detail.data).includes("no responde"), "the citizen sees why it is waiting");

    // A long outage: many sweeps, attempts are not used up.
    for (let i = 0; i < 12; i++) {
      clock.t += 11 * 60_000;
      await app.service.sweep();
    }
    assert.equal(registraCalls, 1, "sweeps only probe (read-only) while SIAC is down");
    assert.ok(probes >= 10);
    const row = app.db.prepare("SELECT commit_attempts FROM reports WHERE id = ?").get(r1.data.reportId) as { commit_attempts: number };
    assert.equal(row.commit_attempts, 0, "outage failures do not count toward the retry limit");

    // SIAC comes back: the next sweep flushes the queue and both reports get a folio.
    down = false;
    clock.t += 11 * 60_000;
    const s = await app.service.sweep();
    assert.equal(s.retried, 2);
    assert.equal((await call("GET", `/v1/reports/${r1.data.reportId}`)).data.estado, "RECIBIDO");
    assert.equal((await call("GET", `/v1/reports/${r2.data.reportId}`)).data.estado, "RECIBIDO");
    assert.equal((await call("GET", "/health")).data.siac.disponible, true);
  });
});

describe("@celaya/api — dedup, photos, evidence sheet and tracking", () => {
  it("joins a neighbor's open report instead of creating a new folio (+1 apoyo)", async () => {
    // Auto-merge requires pCalibrated >= 0.82, so use a confident (fake) VLM verdict.
    const confident: AIProvider = {
      id: "fake:vlm", family: "google", supportsImages: true, costPerCallUsd: 0,
      classify: async () => ({ providerId: "fake:vlm", family: "google", latencyMs: 1, classification: { ...classificationFromRoute("LAMPARA_APAGADA", { confianza: 0.97, hasImage: false }), alternativas: [{ subtipo: "OTRO", confianza: 0.01 }], observacion_objetiva: { entorno_visible: "", objetos_detectados: [], condicion_iluminacion: "NOCTURNA_SIN_ALUMBRADO", obstruccion_vial: false, calidad_imagen: "CLARA", posible_captura_pantalla: false } } }),
    };
    const { call, install, gateway } = setup({ providers: [confident] });
    const h1 = await install();
    const h2 = await install();
    const r1 = await call("POST", "/v1/reports", meta({ transcript: "luminaria apagada" }), h1);
    await call("POST", `/v1/reports/${r1.data.reportId}/commit`, undefined, h1);
    // ~5 m away, same category → merged (§5.5.2: 25 m / 14 days for point luminaires)
    const r2 = await call("POST", "/v1/reports", meta({ transcript: "foco apagado", location: { lat: 20.52285, lng: -100.81425, source: "DEVICE_GPS" } }), h2);
    const body = ReportCreateResponseSchema.parse(r2.data);
    assert.equal(body.deduplicatedIntoReportId, r1.data.reportId);
    assert.equal(body.duplicates[0]?.joined, true);
    assert.equal(body.duplicates[0]?.apoyos, 2);
    assert.equal(gateway.registered.length, 1, "no second SIAC folio");
    const list = ReportListResponseSchema.parse((await call("GET", "/v1/reports", undefined, h2)).data);
    assert.equal(list.items[0]?.reportId, r1.data.reportId, "supporters see the joined report in Mis reportes");
    // The same phone sending it again does not add a second support.
    const again = await call("POST", "/v1/reports", meta({ transcript: "sigue el foco apagado", location: { lat: 20.52284, lng: -100.81426, source: "DEVICE_GPS" } }), h2);
    assert.equal(again.data.deduplicatedIntoReportId, r1.data.reportId);
    assert.equal(again.data.duplicates[0]?.apoyos, 2, "one support per phone");
    // Nor does the original reporter.
    const own = await call("POST", "/v1/reports", meta({ transcript: "luminaria apagada" }), h1);
    assert.equal(own.data.duplicates[0]?.apoyos, 2);
    assert.equal(gateway.registered.length, 1);
    // forceNew lets the citizen insist it is a different problem
    const r3 = await call("POST", "/v1/reports", meta({ transcript: "otro foco", forceNew: true, location: { lat: 20.52285, lng: -100.81425, source: "DEVICE_GPS" } }), h2);
    assert.equal(r3.data.deduplicatedIntoReportId, undefined);
  });

  it("PHOTO_ONLY multipart → evidence sheet + photo served, unguessable token", async () => {
    const provider: AIProvider = {
      id: "fake:vlm", family: "google", supportsImages: true, costPerCallUsd: 0,
      classify: async (input) => {
        assert.ok(input.imageBytes && input.imageBytes.byteLength > 0);
        return { providerId: "fake:vlm", family: "google", latencyMs: 1, classification: { ...classificationFromRoute("ARBOL_CAIDO", { confianza: 0.96, hasImage: true }), alternativas: [{ subtipo: "RAMAS_EN_VIA", confianza: 0.02 }], observacion_objetiva: { entorno_visible: "Arbol sobre la banqueta", objetos_detectados: ["arbol"], condicion_iluminacion: "DIURNA", obstruccion_vial: true, calidad_imagen: "CLARA", posible_captura_pantalla: false } } };
      },
    };
    const { call, install } = setup({ providers: [provider] });
    const h = await install();
    const form = new FormData();
    form.append("meta", JSON.stringify(meta({ inputMode: "PHOTO_ONLY", transcript: undefined, location: { lat: 20.5301, lng: -100.8102, source: "PHOTO_EXIF" } })));
    form.append("photo", new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])], { type: "image/jpeg" }), "foto.jpg");
    const r = await call("POST", "/v1/reports", form, h);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const body = ReportCreateResponseSchema.parse(r.data);
    assert.equal(body.ai.decision, "AUTO_SEND");
    assert.equal(body.routing.claveServicio, 50);
    const token = body.evidenceUrl?.split("/e/")[1] ?? "";
    assert.equal(token.length, 22);
    const page = await call("GET", `/e/${token}`);
    assert.equal(page.status, 200);
    assert.match(String(page.data), /Arboles caidos|ARBOLES CAIDOS|rbol/i);
    assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
    const foto = await call("GET", `/e/${token}/foto`);
    assert.equal(foto.headers.get("content-type"), "image/jpeg");
    // Immutable + ETag: a repeat view costs a 304, not the photo again.
    const etag = foto.headers.get("etag") ?? "";
    assert.match(etag, /^"[0-9a-f]{32}"$/);
    assert.match(foto.headers.get("cache-control") ?? "", /immutable/);
    assert.equal((await call("GET", `/e/${token}/foto`, undefined, { "if-none-match": etag })).status, 304);

    // Same photo again as a distinct problem (forceNew): new token, but the bytes are stored once.
    const again = new FormData();
    again.append("meta", JSON.stringify(meta({ inputMode: "PHOTO_ONLY", transcript: undefined, forceNew: true, location: { lat: 20.5301, lng: -100.8102, source: "PHOTO_EXIF" } })));
    again.append("photo", new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])], { type: "image/jpeg" }), "foto.jpg");
    const r2 = await call("POST", "/v1/reports", again, h);
    assert.equal(r2.status, 201, JSON.stringify(r2.data));
    const token2 = (r2.data as { evidenceUrl: string }).evidenceUrl.split("/e/")[1] ?? "";
    assert.notEqual(token2, token);
    assert.equal((await call("GET", `/e/${token2}/foto`)).headers.get("etag"), etag);
    const state = await call("GET", "/v1/demo/state", undefined, { "x-demo-pin": "2026" });
    assert.deepEqual((state.data as { media: unknown }).media, { backend: "sqlite", files: 1, bytes: 9, links: 2 });

    // Own georeference layer: GeoJSON without install/client ids.
    const pending = await call("GET", "/v1/mapa.geojson?estado=todos");
    assert.equal((pending.data as { features: unknown[] }).features.length, 0); // drafts in the 4 s window stay off the map
    await call("POST", `/v1/reports/${body.reportId}/commit`, undefined, h);
    const geo = await call("GET", "/v1/mapa.geojson?estado=todos&bbox=-100.9,20.4,-100.7,20.6");
    const fc = geo.data as { type: string; features: { geometry: { coordinates: number[] }; properties: Record<string, unknown> }[] };
    assert.equal(fc.type, "FeatureCollection");
    assert.ok(fc.features.length >= 1);
    assert.deepEqual(fc.features[0]?.geometry.coordinates, [-100.8102, 20.5301]);
    assert.ok(!JSON.stringify(fc).includes("install"));
    const outside = await call("GET", "/v1/mapa.geojson?estado=todos&bbox=-99,19,-98,20");
    assert.equal((outside.data as { features: unknown[] }).features.length, 0);
  });

  it("rejects non-image uploads", async () => {
    const { call, install } = setup();
    const h = await install();
    const form = new FormData();
    form.append("meta", JSON.stringify(meta({ inputMode: "PHOTO_ONLY", transcript: undefined })));
    form.append("photo", new Blob(["<script>"], { type: "image/jpeg" }), "x.jpg");
    assert.equal((await call("POST", "/v1/reports", form, h)).status, 415);
  });

  it("demo advance + poller produce EN_PROCESO and RESUELTO with observations", async () => {
    const { call, install } = setup();
    const h = await install();
    const r = await call("POST", "/v1/reports", meta(), h);
    await call("POST", `/v1/reports/${r.data.reportId}/commit`, undefined, h);
    assert.equal((await call("POST", `/v1/demo/advance/${r.data.reportId}`, { codigo: 2 })).status, 403, "requires PIN");
    const p = { "x-demo-pin": "2026" };
    const d1 = await call("POST", `/v1/demo/advance/${r.data.reportId}`, { codigo: 2, observaciones: "Cuadrilla asignada" }, p);
    assert.equal(d1.data.estado, "EN_PROCESO");
    const d2 = ReportDetailResponseSchema.parse((await call("POST", `/v1/demo/advance/${r.data.reportId}`, { codigo: 3, observaciones: "Lampara reemplazada" }, p)).data);
    assert.equal(d2.estado, "RESUELTO");
    assert.deepEqual(d2.observaciones, ["Cuadrilla asignada", "Lampara reemplazada"]);
    assert.ok(d2.timeline[4]?.at);
    const byFolio = ReportDetailResponseSchema.parse((await call("GET", "/v1/reports/by-folio/900001")).data);
    assert.equal(byFolio.reportId, r.data.reportId);
  });

  it("validates folios before touching SOAP (H7) and exposes health", async () => {
    const { call } = setup();
    assert.equal((await call("GET", "/v1/reports/by-folio/abc")).status, 400);
    assert.equal((await call("GET", "/v1/reports/by-folio/123456")).status, 404);
    const health = await call("GET", "/health");
    assert.equal(health.data.gateway, "mock");
  });
});

describe("production hardening", () => {
  const deps = () => ({
    db: openDatabase(":memory:"),
    gateway: new MockGateway(),
    geo: new GeoResolver({ colonias, geocoder: null }),
    cascade: { strategy: "free_ensemble" as const, primary: [], arbiters: [], judges: [] },
    log: () => {},
  });
  const strong = "k".repeat(16) + randomUUID();

  it("refuses to start in production with a missing or published install-token secret", () => {
    assert.throws(() => createApp({ NODE_ENV: "production", GEO_OFFLINE: "true" }, deps()), /INSTALL_TOKEN_SECRET/);
    assert.throws(() => createApp({ NODE_ENV: "production", INSTALL_TOKEN_SECRET: "celaya-reporta-dev-hmac-secret-change-in-prod-xxxx", GEO_OFFLINE: "true" }, deps()), /INSTALL_TOKEN_SECRET/);
  });

  it("keeps the demo console closed in production when the PIN is short", async () => {
    const app = createApp({ NODE_ENV: "production", INSTALL_TOKEN_SECRET: strong, DEMO_ADMIN_PIN: "2026", GEO_OFFLINE: "true", PUSH_DISABLED: "true" }, deps());
    const res = await app.handle(new Request(`${BASE}/v1/demo/state`, { headers: { "x-demo-pin": "2026" } }));
    assert.equal(res.status, 403);
    const ok = createApp({ NODE_ENV: "production", INSTALL_TOKEN_SECRET: strong, DEMO_ADMIN_PIN: strong, GEO_OFFLINE: "true", PUSH_DISABLED: "true" }, deps());
    assert.equal((await ok.handle(new Request(`${BASE}/v1/demo/state`, { headers: { "x-demo-pin": strong } }))).status, 200);
  });

  it("in production, refuses made-up or out-of-town locations and gives no rate-limit bonus to the test flag", async () => {
    const app = createApp({ NODE_ENV: "production", INSTALL_TOKEN_SECRET: strong, GEO_OFFLINE: "true", PUSH_DISABLED: "true", PUBLIC_BASE_URL: BASE }, deps());
    const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
      const res = await app.handle(new Request(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } }));
      return { status: res.status, data: (await res.json()) as Record<string, any> };
    };
    const inst = await post("/v1/installs", { platform: "web" }, { "x-forwarded-for": "10.0.0.1" });
    const h = { "x-install-token": inst.data.installToken as string };
    const demo = await post("/v1/reports", meta({ location: { lat: 20.52281, lng: -100.81427, source: "DEMO_FALLBACK" } }), h);
    assert.equal(demo.status, 422);
    assert.equal(demo.data.error, "LOCATION_REQUIRED");
    assert.ok(String(demo.data.mensaje).includes("ubicación"));
    const far = await post("/v1/reports", meta({ location: { lat: 19.4326, lng: -99.1332, source: "DEVICE_GPS" } }), h);
    assert.equal(far.data.error, "OUTSIDE_MUNICIPALITY");

    // 5 attempts per 10 minutes (the 2 refused above count), even when the client claims to be in test mode.
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await post("/v1/reports", meta({ modoPruebaJurado: true, transcript: `bache numero ${i} en la calle`, forceNew: true }), h)).status);
    }
    assert.equal(statuses.filter((x) => x === 201).length, 3, `statuses: ${statuses}`);
    assert.equal(statuses.at(-1), 429);
  });

  it("caps new installs per network so supports cannot be inflated by reinstalling", async () => {
    const app = createApp({ NODE_ENV: "production", INSTALL_TOKEN_SECRET: strong, GEO_OFFLINE: "true", PUSH_DISABLED: "true" }, deps());
    const mk = (ip: string) => app.handle(new Request(`${BASE}/v1/installs`, { method: "POST", body: JSON.stringify({ platform: "web" }), headers: { "content-type": "application/json", "x-forwarded-for": ip } }));
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await mk("10.0.0.2")).status);
    assert.equal(codes.filter((c) => c === 201).length, 20);
    assert.equal(codes.at(-1), 429);
    assert.equal((await mk("10.0.0.3")).status, 201, "other networks are not affected");
  });
});
