import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import {
  AIDecisionSchema,
  AIResponseBlockSchema,
  AIStrategySchema,
  AnilloSchema,
  BLOCKED_COLONIA_IDS,
  CategoriaSchema,
  ClassificationSchema,
  DENYLIST_SERVICE_IDS,
  DecididoPorSchema,
  EXCLUDED_AREA_IDS,
  FueraDeAlcanceSchema,
  InputModeSchema,
  InstallCreateRequestSchema,
  InstallCreateResponseSchema,
  LocationSourceSchema,
  MotivoInvalidoSchema,
  ObservacionObjetivaSchema,
  ReportCommitResponseSchema,
  ReportCorrectionRequestSchema,
  ReportCorrectionResponseSchema,
  ReportCreateMetaSchema,
  ReportCreateResponseSchema,
  ReportDetailResponseSchema,
  ReportHoldResponseSchema,
  ReportRoutingBlockSchema,
  ReportStateSchema,
  RoutingStatusSchema,
  SIAC_REGISTRA_XSD_SEQUENCE,
  SIAC_STATUS_CODE_TO_REPORT_STATE,
  SIAC_STATUS_CODE_TO_TEXT,
  SiacAreaSchema,
  SiacColoniaSchema,
  SiacFolioSchema,
  SiacRegistraReporteInputSchema,
  SiacServicioSchema,
  SiacStatusCodeSchema,
  UrgenciaSchema,
  canTransitionReportState,
  getClassificationJsonSchema,
  parseTiempoRespuestaDias,
  z,
} from "../index.ts";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../../fixtures/siac");

describe("@celaya/contracts — built-in zero-dep z engine", () => {
  it("supports primitives, coercions, objects (.strict/.passthrough/.partial/.extend), records, unions, discriminatedUnion, refine, and toJSONSchema", () => {
    const BaseObj = z.object({
      name: z.string().trim().min(2).max(20),
      email: z.string().email().optional(),
      site: z.string().url().nullable(),
      code: z.string().regex(/^[A-Z]{3}$/).default("CEL"),
      count: z.coerce.number().int().nonnegative(),
      extra: z.unknown().optional(),
      rawAny: z.any().optional(),
    });

    const parsed = BaseObj.parse({
      name: "  Celaya  ",
      site: null,
      count: "42",
      ignoredKey: true,
    });
    assert.equal(parsed.name, "Celaya");
    assert.equal(parsed.code, "CEL");
    assert.equal(parsed.count, 42);
    assert.equal("ignoredKey" in parsed, false);

    // .strict() rejects extra keys; .passthrough() preserves them
    assert.equal(BaseObj.strict().safeParse({ name: "Celaya", site: null, count: 1, bad: 1 }).success, false);
    const pass = BaseObj.passthrough().parse({ name: "Celaya", site: null, count: 1, keepMe: "yes" }) as Record<
      string,
      unknown
    >;
    assert.equal(pass.keepMe, "yes");

    // .partial() & .extend()
    const Extended = BaseObj.partial().extend({ active: z.boolean() });
    const extParsed = Extended.parse({ active: true });
    assert.equal(extParsed.active, true);

    // z.record() (1-arg and 2-arg) & z.discriminatedUnion()
    const Rec = z.record(z.string(), z.number().positive());
    assert.deepEqual(Rec.parse({ a: 1, b: 2 }), { a: 1, b: 2 });
    const RecSingle = z.record(z.boolean());
    assert.deepEqual(RecSingle.parse({ flag: true }), { flag: true });

    const EventUnion = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("ok"), folio: z.number().int().positive() }),
      z.object({ kind: z.literal("err"), reason: z.string().min(1) }),
    ]);
    assert.deepEqual(EventUnion.parse({ kind: "ok", folio: 100 }), { kind: "ok", folio: 100 });
    const badDisc = EventUnion.safeParse({ kind: "unknown" });
    assert.equal(badDisc.success, false);
    if (!badDisc.success) {
      assert.ok(badDisc.error.flatten().fieldErrors.kind);
    }

    const schemaJson = z.toJSONSchema(BaseObj);
    assert.equal(schemaJson.type, "object");
    assert.equal(schemaJson.$schema, "https://json-schema.org/draft/2020-12/schema");
  });
});

describe("@celaya/contracts — v3 canonical enums & safety guardrails", () => {
  it("defines exact InputMode and LocationSource enums (§5.1)", () => {
    assert.deepEqual(InputModeSchema.options, [
      "PHOTO_ONLY",
      "TEXT_ONLY",
      "AUDIO_ONLY",
      "PHOTO_AND_TEXT",
    ]);
    assert.deepEqual(LocationSourceSchema.options, [
      "DEVICE_GPS",
      "PHOTO_EXIF",
      "MANUAL_PIN",
      "DEMO_FALLBACK",
    ]);
  });

  it("defines Anillo, all 10 Categoria values, MotivoInvalido, FueraDeAlcance, and Urgencia (§5.1)", () => {
    assert.deepEqual(AnilloSchema.options, ["P0", "P1"]);
    assert.deepEqual(CategoriaSchema.options, [
      "LUMINARIA",
      "BACHE",
      "ARBOL",
      "BASURA_ESCOMBRO",
      "ANIMAL_MUERTO",
      "RECOLECCION",
      "FAUNA_RIESGO",
      "ESPACIO_PUBLICO",
      "TRANSPORTE_PUBLICO",
      "OTRO",
    ]);
    assert.equal(CategoriaSchema.options.length, 10);

    assert.equal(MotivoInvalidoSchema.parse(null), null);
    assert.equal(MotivoInvalidoSchema.parse("SELFIE_PERSONA"), "SELFIE_PERSONA");
    assert.throws(() => MotivoInvalidoSchema.parse("CAPTURA_PANTALLA"));

    assert.equal(FueraDeAlcanceSchema.parse(null), null);
    assert.equal(FueraDeAlcanceSchema.parse("JUMAPA_AGUA"), "JUMAPA_AGUA");
    assert.equal(
      FueraDeAlcanceSchema.parse("PREDIO_PRIVADO_CON_COSTO"),
      "PREDIO_PRIVADO_CON_COSTO",
    );

    assert.deepEqual(UrgenciaSchema.options, ["BAJA", "MEDIA", "ALTA", "CRITICA"]);
  });

  it("defines FSM ReportState, RoutingStatus, and SIAC status codes 1..4 (§5.2, §5.6)", () => {
    assert.deepEqual(ReportStateSchema.options, [
      "PENDING_COMMIT",
      "COMMITTING",
      "HALTED_FOR_CORRECTION",
      "CORRECTED_READY",
      "RECIBIDO",
      "PENDIENTE_CANALIZACION",
      "EN_PROCESO",
      "RESUELTO",
      "NO_PROCEDE",
      "NEEDS_RECONCILIATION",
    ]);
    assert.deepEqual(RoutingStatusSchema.options, [
      "ROUTED",
      "ROUTING_PENDING",
      "REDIRECT_EXTERNAL",
      "REJECTED",
    ]);

    for (const code of [1, 2, 3, 4] as const) {
      assert.equal(SiacStatusCodeSchema.parse(code), code);
    }
    assert.throws(() => SiacStatusCodeSchema.parse(0));
    assert.throws(() => SiacStatusCodeSchema.parse(5));

    assert.equal(SIAC_STATUS_CODE_TO_TEXT[1], "NUEVO");
    assert.equal(SIAC_STATUS_CODE_TO_REPORT_STATE[1], "RECIBIDO");
    assert.equal(SIAC_STATUS_CODE_TO_REPORT_STATE[2], "EN_PROCESO");
    assert.equal(SIAC_STATUS_CODE_TO_REPORT_STATE[3], "RESUELTO");
    assert.equal(SIAC_STATUS_CODE_TO_REPORT_STATE[4], "NO_PROCEDE");

    assert.equal(canTransitionReportState("PENDING_COMMIT", "COMMITTING"), true);
    assert.equal(canTransitionReportState("PENDING_COMMIT", "HALTED_FOR_CORRECTION"), true);
    assert.equal(canTransitionReportState("HALTED_FOR_CORRECTION", "COMMITTING"), false);
    assert.equal(canTransitionReportState("HALTED_FOR_CORRECTION", "CORRECTED_READY"), true);
    assert.equal(canTransitionReportState("CORRECTED_READY", "COMMITTING"), true);
    assert.equal(canTransitionReportState("COMMITTING", "NEEDS_RECONCILIATION"), true);
    assert.equal(canTransitionReportState("RESUELTO", "EN_PROCESO"), false);
  });

  it("enforces immutable DENYLIST_SERVICE_IDS, EXCLUDED_AREA_IDS, and BLOCKED_COLONIA_IDS (§5.4)", () => {
    assert.deepEqual([...DENYLIST_SERVICE_IDS], [37, 39, 40, 59, 80]);
    assert.deepEqual([...EXCLUDED_AREA_IDS], [19, 82, 123]);
    assert.deepEqual([...BLOCKED_COLONIA_IDS], [1]);
  });
});

describe("@celaya/contracts — Capture, Classification & AI Ensemble (§5.1)", () => {
  it("validates the exact ReportCreateMeta JSON payload from PLAN_IMPLEMENTACION.md §5.1", () => {
    const raw = {
      clientId: "01936f2a-7c1e-7b3a-9f10-4c2d8e5a1b77",
      inputMode: "PHOTO_AND_TEXT",
      location: {
        lat: 20.52281,
        lng: -100.81427,
        accuracyM: 11,
        source: "DEVICE_GPS",
      },
      transcript: "toda la cuadra tiene más de cuatro lámparas apagadas desde anoche",
      localPrior: {
        categoria: "LUMINARIA",
        subtipo: "CIRCUITO_APAGADO",
        fuente: "RULES",
      },
      capturedAt: "2026-12-08T19:42:10-06:00",
      accessibilityNoTimer: false,
      modoPruebaJurado: false,
      forceNew: false,
      locale: "es-MX",
    };

    const parsed = ReportCreateMetaSchema.parse(raw);
    assert.equal(parsed.clientId, raw.clientId);
    assert.equal(parsed.location.source, "DEVICE_GPS");
    assert.equal(parsed.localPrior?.subtipo, "CIRCUITO_APAGADO");
  });

  it("accepts PHOTO_ONLY with PHOTO_EXIF and rejects TEXT_ONLY without transcript", () => {
    const photoExif = ReportCreateMetaSchema.parse({
      clientId: "01936f2a-7c1e-7b3a-9f10-4c2d8e5a1b78",
      inputMode: "PHOTO_ONLY",
      location: {
        lat: 20.528,
        lng: -100.815,
        source: "PHOTO_EXIF",
      },
      capturedAt: "2026-12-14T11:15:00Z",
    });
    assert.equal(photoExif.accessibilityNoTimer, false);
    assert.equal(photoExif.locale, "es-MX");

    assert.throws(
      () =>
        ReportCreateMetaSchema.parse({
          clientId: "01936f2a-7c1e-7b3a-9f10-4c2d8e5a1b79",
          inputMode: "TEXT_ONLY",
          location: { lat: 20.52281, lng: -100.81427, source: "DEVICE_GPS" },
          transcript: "   ",
          capturedAt: "2026-12-14T11:15:00Z",
        }),
      /transcript/i,
    );
  });

  it("validates ClassificationSchema, posible_captura_pantalla judge rule, and z.toJSONSchema() (§5.1)", () => {
    const sample = {
      observacion_objetiva: {
        entorno_visible: "Vialidad urbana nocturna con hilera de postes metálicos sobre banqueta",
        objetos_detectados: [
          "4 postes de alumbrado consecutivos",
          "luminarias apagadas",
          "arroyo vehicular oscuro",
        ],
        condicion_iluminacion: "NOCTURNA_SIN_ALUMBRADO",
        obstruccion_vial: false,
        calidad_imagen: "CLARA",
        posible_captura_pantalla: true,
      },
      es_valido: true,
      motivo_invalido: null,
      fuera_de_alcance: null,
      anillo: "P0",
      categoria: "LUMINARIA",
      subtipo: "CIRCUITO_APAGADO",
      confianza: 0.95,
      alternativas: [
        { subtipo: "LAMPARA_APAGADA", confianza: 0.04 },
        { subtipo: "VIALIDAD_SIN_LUZ", confianza: 0.01 },
      ],
      severidad: 4,
      urgencia: "ALTA",
      riesgos: ["TRAMO_VIAL_SIN_VISIBILIDAD", "ZONA_OSCURA_PEATONAL"],
      resumen_tecnico:
        "Mas de 3 luminarias consecutivas sin servicio sobre banqueta; cuadra completa sin iluminacion nocturna.",
      titulo_ciudadano: "Circuito de alumbrado apagado",
      privacidad: {
        rostros_detectados: true,
        placas_detectadas: false,
        cajas_difuminado: [{ tipo: "ROSTRO", ymin: 120, xmin: 300, ymax: 240, xmax: 410 }],
      },
    };

    const parsed = ClassificationSchema.parse(sample);
    assert.equal(parsed.es_valido, true);
    assert.equal(parsed.observacion_objetiva.posible_captura_pantalla, true);
    assert.equal(
      ObservacionObjetivaSchema.parse(sample.observacion_objetiva).calidad_imagen,
      "CLARA",
    );

    const jsonSchema = getClassificationJsonSchema();
    assert.equal(jsonSchema.type, "object");
    assert.ok(jsonSchema.properties);
  });

  it("validates AIResponseBlockSchema from §5.1", () => {
    assert.deepEqual(AIStrategySchema.options, [
      "free_ensemble",
      "self_hosted",
      "enterprise_optional",
    ]);
    assert.ok(AIDecisionSchema.options.includes("AUTO_SEND_CONSENSUS"));
    assert.ok(DecididoPorSchema.options.includes("CONTRASTIVE_ARBITER"));

    const aiBlock = AIResponseBlockSchema.parse({
      strategy: "free_ensemble",
      decision: "AUTO_SEND",
      final: {
        anillo: "P0",
        categoria: "LUMINARIA",
        subtipo: "CIRCUITO_APAGADO",
        pRaw: 0.95,
        pCalibrated: 0.94,
        decididoPor: "CALIBRATED_PRIMARY",
      },
      stages: [
        { stage: 0, provider: "rules", subtipo: "CIRCUITO_APAGADO", p: 0.7, ms: 1 },
        {
          stage: 1,
          provider: "gemini:gemini-2.5-flash-free",
          subtipo: "CIRCUITO_APAGADO",
          p: 0.95,
          ms: 1480,
        },
        {
          stage: 2,
          provider: "calibrator:platt-v1",
          subtipo: "CIRCUITO_APAGADO",
          p: 0.94,
          ms: 1,
        },
      ],
      escalated: false,
      cacheHit: false,
      costUsd: 0,
    });

    assert.equal(aiBlock.final.pCalibrated, 0.94);
    assert.equal(aiBlock.stages.length, 3);
  });
});

describe("@celaya/contracts — BFF API endpoint contracts (§5.2, §5.6)", () => {
  it("validates POST /v1/installs request & response", () => {
    const req = InstallCreateRequestSchema.parse({ platform: "ios" });
    assert.equal(req.locale, "es-MX");

    const res = InstallCreateResponseSchema.parse({
      installId: "01936f2a-7c1e-7b3a-9f10-4c2d8e5a1b77",
      installToken: "01936f2a-7c1e-7b3a-9f10-4c2d8e5a1b77.1733708530.abcdef1234567890",
      issuedAt: "2026-12-08T19:42:10Z",
    });
    assert.ok(res.installId.includes("01936f2a"));
  });

  it("validates POST /v1/reports, /commit, /hold, /correction, and GET /v1/reports/:id", () => {
    const createRes = ReportCreateResponseSchema.parse({
      reportId: "rep_01936f2a7c1e",
      clientId: "01936f2a-7c1e-7b3a-9f10-4c2d8e5a1b77",
      estado: "PENDING_COMMIT",
      correctionWindowMs: 4000,
      commitAfter: "2026-12-08T19:42:17.200-06:00",
      ai: {
        strategy: "free_ensemble",
        decision: "AUTO_SEND",
        final: {
          anillo: "P0",
          categoria: "LUMINARIA",
          subtipo: "CIRCUITO_APAGADO",
          pRaw: 0.95,
          pCalibrated: 0.94,
          decididoPor: "CALIBRATED_PRIMARY",
        },
        stages: [{ stage: 1, provider: "gemini", subtipo: "CIRCUITO_APAGADO", p: 0.95, ms: 900 }],
        escalated: false,
        cacheHit: false,
        costUsd: 0,
      },
      routing: {
        status: "ROUTED",
        anillo: "P0",
        claveArea: 109,
        claveServicio: 3,
        servicio: "Circuito Apagado",
        dependencia: "DIRECCIÓN GENERAL DE SERVICIOS MUNICIPALES (CELAYA) - ALUMBRADO PÚBLICO",
        slaDias: 1,
      },
      place: {
        claveColonia: 2,
        colonia: "ZONA CENTRO",
        coloniaFuente: "POSTGIS_POLYGON",
        calle: "AV. JUAREZ",
        numero: "214",
        entrecalle1: "MANUEL DOBLADO",
        entrecalle2: "CINCO DE MAYO",
      },
      evidenceUrl: "https://api.celayareporta.mx/e/7k9m2x4p8q1n5v3r8t6w2y",
      duplicates: [],
    });
    assert.equal(createRes.routing.claveServicio, 3);

    // Rejects denylisted paid services and excluded administrative areas
    assert.throws(() =>
      ReportRoutingBlockSchema.parse({
        status: "ROUTED",
        anillo: "P0",
        claveArea: 105,
        claveServicio: 39,
        servicio: "COTIZACION",
        dependencia: "PARQUES",
        slaDias: 5,
      }),
    );
    assert.throws(() =>
      ReportRoutingBlockSchema.parse({
        status: "ROUTED",
        anillo: "P1",
        claveArea: 19,
        claveServicio: 100,
        servicio: "TALLER",
        dependencia: "JUVENTUD",
        slaDias: 5,
      }),
    );

    // Commit: RECIBIDO and BACHE PENDIENTE_CANALIZACION (H2)
    const commitOk = ReportCommitResponseSchema.parse({
      reportId: "rep_01936f2a7c1e",
      estado: "RECIBIDO",
      folio: 49412,
      slaDias: 1,
      venceEl: "2026-12-09",
    });
    assert.equal(commitOk.folio, 49412);

    const commitBache = ReportCommitResponseSchema.parse({
      reportId: "rep_bache_01",
      estado: "PENDIENTE_CANALIZACION",
      routingStatus: "ROUTING_PENDING",
      folio: null,
    });
    assert.equal(commitBache.folio, null);

    // Hold & Correction
    const holdRes = ReportHoldResponseSchema.parse({
      reportId: "rep_01936f2a7c1e",
      estado: "HALTED_FOR_CORRECTION",
      halted: true,
    });
    assert.equal(holdRes.halted, true);

    const corrReq = ReportCorrectionRequestSchema.parse({
      categoria: "LUMINARIA",
      subtipo: "LAMPARA_APAGADA",
    });
    assert.equal(corrReq.subtipo, "LAMPARA_APAGADA");

    const corrRes = ReportCorrectionResponseSchema.parse({
      reportId: "rep_01936f2a7c1e",
      estado: "RECIBIDO",
      routingStatus: "ROUTED",
      folio: 49413,
      routing: {
        status: "ROUTED",
        anillo: "P0",
        claveArea: 109,
        claveServicio: 15,
        servicio: "Lampara apagada",
        dependencia: "ALUMBRADO PÚBLICO",
        slaDias: 5,
      },
      slaDias: 5,
      venceEl: "2026-12-13",
    });
    assert.equal(corrRes.folio, 49413);

    // GET /v1/reports/:id (§5.6)
    const detail = ReportDetailResponseSchema.parse({
      reportId: "rep_01936f2a7c1e",
      folio: 49412,
      estado: "EN_PROCESO",
      estadoSiac: { codigo: 2, texto: "EN PROCESO" },
      slaDias: 1,
      venceEl: "2026-12-09",
      apoyos: 5,
      timeline: [
        { paso: "CAPTURADO", at: "2026-12-08T19:42:10-06:00", fuente: "APP", detalle: null },
        {
          paso: "CLASIFICADO_IA",
          at: "2026-12-08T19:42:12-06:00",
          fuente: "IA",
          detalle: "Circuito apagado | p=94% | calibrado",
        },
        {
          paso: "RECIBIDO",
          at: "2026-12-08T19:42:17-06:00",
          fuente: "SIAC",
          detalle: "Folio SIAC #49412",
        },
        {
          paso: "EN_PROCESO",
          at: "2026-12-09T08:30:00-06:00",
          fuente: "SIAC",
          detalle: "Cuadrilla asignada turno matutino",
        },
        { paso: "RESUELTO", at: null, fuente: null, detalle: null },
      ],
      observaciones: ["Cuadrilla asignada turno matutino"],
      ultimaConsultaSiac: "2026-12-09T08:40:00-06:00",
    });
    assert.equal(detail.timeline.length, 5);
  });
});

describe("@celaya/contracts — SIAC SOAP & real fixture verification (§2.2, §2.3, §5.3)", () => {
  it("validates 100% of rows in fixtures/siac/ snapshots without errors", () => {
    const areasJson = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "catalogoAreas.json"), "utf8"),
    ) as { catalogoAreas: unknown[] };
    assert.ok(areasJson.catalogoAreas.length >= 23);
    for (const row of areasJson.catalogoAreas) {
      assert.doesNotThrow(() => SiacAreaSchema.parse(row));
    }

    const serviciosJson = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "catalogoServiciosxArea.json"), "utf8"),
    ) as { catalogoServiciosxArea: Record<string, unknown[]> };
    let totalServices = 0;
    for (const rows of Object.values(serviciosJson.catalogoServiciosxArea)) {
      for (const row of rows) {
        const parsed = SiacServicioSchema.parse(row);
        const sla = parseTiempoRespuestaDias(parsed.tiempoRespuesta);
        assert.equal(sla === null || (Number.isInteger(sla) && sla > 0), true);
        totalServices += 1;
      }
    }
    assert.equal(totalServices, 147);

    const coloniasJson = JSON.parse(
      readFileSync(resolve(FIXTURES_DIR, "catalogoColonias.json"), "utf8"),
    ) as { catalogoColonias: unknown[] };
    assert.equal(coloniasJson.catalogoColonias.length, 423);
    for (const row of coloniasJson.catalogoColonias) {
      assert.doesNotThrow(() => SiacColoniaSchema.parse(row));
    }
  });

  it("parses dirty tiempoRespuesta strings (H11) and validates numeric folios (H7)", () => {
    assert.equal(parseTiempoRespuestaDias("5"), 5);
    assert.equal(parseTiempoRespuestaDias("10 DÍ"), 10);
    assert.equal(parseTiempoRespuestaDias("10   "), 10);
    assert.equal(parseTiempoRespuestaDias(""), null);
    assert.equal(parseTiempoRespuestaDias(null), null);

    assert.equal(SiacFolioSchema.parse("49294"), 49294);
    assert.throws(() => SiacFolioSchema.parse("abc"));
    assert.throws(() => SiacFolioSchema.parse(-1));
  });

  it("enforces strict 11-element XSD order and blocks denylisted services/colonies in RegistraReporteSIAC", () => {
    assert.deepEqual(SIAC_REGISTRA_XSD_SEQUENCE, [
      "claveServicio",
      "claveColonia",
      "calle",
      "numero",
      "entrecalle1",
      "entrecalle2",
      "peticion",
      "nombreSolicitante",
      "domicilioSolicitante",
      "telefono",
      "mail",
    ]);

    const valid = SiacRegistraReporteInputSchema.parse({
      claveServicio: 3,
      claveColonia: 2,
      calle: "AV. JUAREZ",
      numero: "214",
      entrecalle1: "MANUEL DOBLADO",
      entrecalle2: "CINCO DE MAYO",
      peticion: "[IA] LUMINARIA/CIRCUITO_APAGADO | SEV 4/5 | URG ALTA | p=0.94",
    });
    assert.equal(valid.nombreSolicitante, "CIUDADANO APP CELAYA REPORTA");
    assert.equal(valid.telefono, "0000000000");

    for (const blockedService of [37, 39, 40, 59, 80]) {
      assert.throws(() =>
        SiacRegistraReporteInputSchema.parse({
          claveServicio: blockedService,
          claveColonia: 2,
          calle: "AV. JUAREZ",
          peticion: "PRUEBA",
        }),
      );
    }

    assert.throws(() =>
      SiacRegistraReporteInputSchema.parse({
        claveServicio: 3,
        claveColonia: 1,
        calle: "AV. JUAREZ",
        peticion: "PRUEBA",
      }),
    );

    assert.throws(() =>
      SiacRegistraReporteInputSchema.parse({
        claveServicio: 3,
        claveColonia: 2,
        calle: "AV. JUAREZ",
        peticion: "X".repeat(481),
      }),
    );
  });
});
