import { AIResponseBlockSchema } from "./ai.ts";
import { ReportCreateMetaSchema } from "./capture.ts";
import {
  AnilloSchema,
  CategoriaSchema,
  ClassificationSchema,
  FueraDeAlcanceCodeSchema,
} from "./classification.ts";
import {
  BLOCKED_COLONIA_IDS,
  DENYLIST_SERVICE_IDS,
  EXCLUDED_AREA_IDS,
} from "./constants.ts";
import { ReportStateSchema, RoutingStatusSchema } from "./fsm.ts";
import { SiacStatusCodeSchema, SiacStatusTextSchema } from "./siac.ts";
import { z } from "./z.ts";

// ============================================================================
// 1. POST /v1/installs — Anonymous HMAC device installation token (§4.4.3, §5.7)
// ============================================================================

export const InstallPlatformSchema = z.enum(["ios", "android", "web"]);
export type InstallPlatform = z.infer<typeof InstallPlatformSchema>;

export const InstallCreateRequestSchema = z.object({
  platform: InstallPlatformSchema,
  expoPushToken: z.string().trim().min(1).max(256).optional(),
  locale: z.string().min(2).max(16).default("es-MX"),
});
export type InstallCreateRequest = z.infer<typeof InstallCreateRequestSchema>;
export type InstallCreateRequestInput = z.input<typeof InstallCreateRequestSchema>;

export const InstallCreateResponseSchema = z.object({
  installId: z.uuid(),
  installToken: z.string().min(16),
  issuedAt: z.iso.datetime({ offset: true }),
});
export type InstallCreateResponse = z.infer<typeof InstallCreateResponseSchema>;

// ============================================================================
// 2. Shared Geo Place, Routing & Deduplication Blocks (§5.2, §5.4, §5.5)
// ============================================================================

export const ColoniaFuenteSchema = z.enum([
  "POSTGIS_POLYGON",
  "PHOTON_GEOCACHE",
  "NOMINATIM_GEOCACHE",
  "CANONICAL_OVERRIDE",
  "TRGM_FUZZY",
  "DEMO_FALLBACK",
]);
export type ColoniaFuente = z.infer<typeof ColoniaFuenteSchema>;

export const ResolvedPlaceSchema = z.object({
  claveColonia: z
    .number()
    .int()
    .positive()
    .refine((id) => !BLOCKED_COLONIA_IDS.has(id), {
      message: "claveColonia=1 placeholder is blocked per H5",
    }),
  colonia: z.string().min(1),
  coloniaFuente: ColoniaFuenteSchema,
  calle: z.string().min(1),
  numero: z.string().default("S/N"),
  entrecalle1: z.string().default(""),
  entrecalle2: z.string().default(""),
  outsideMunicipality: z.boolean().optional(),
});
export type ResolvedPlace = z.infer<typeof ResolvedPlaceSchema>;

export const ReportRoutingBlockSchema = z.object({
  status: RoutingStatusSchema,
  anillo: AnilloSchema.nullable(),
  claveArea: z
    .number()
    .int()
    .positive()
    .refine((id) => !EXCLUDED_AREA_IDS.has(id), {
      message: "claveArea is in EXCLUDED_AREA_IDS (19, 82, 123)",
    })
    .nullable(),
  claveServicio: z
    .number()
    .int()
    .positive()
    .refine((id) => !DENYLIST_SERVICE_IDS.has(id), {
      message: "claveServicio is in DENYLIST_SERVICE_IDS (37, 39, 40, 59, 80)",
    })
    .nullable(),
  servicio: z.string().nullable(),
  dependencia: z.string().nullable(),
  slaDias: z.number().int().positive().nullable(),
  redirectTarget: FueraDeAlcanceCodeSchema.optional(),
  redirectUrl: z.string().optional(),
  citizenMessage: z.string().optional(),
});
export type ReportRoutingBlock = z.infer<typeof ReportRoutingBlockSchema>;

export const DuplicateCandidateSchema = z.object({
  reportId: z.string().min(1),
  folio: z.number().int().positive().nullable(),
  categoria: CategoriaSchema,
  subtipo: z.string().min(1),
  distanceM: z.number().nonnegative().nullable(),
  apoyos: z.number().int().positive(),
  joined: z.boolean().default(false),
});
export type DuplicateCandidate = z.infer<typeof DuplicateCandidateSchema>;

// ============================================================================
// 3. POST /v1/reports — Autonomous classification & PENDING_COMMIT draft (§5.1, §5.2)
// ============================================================================

/**
 * Request contract for `POST /v1/reports`: `meta` JSON validated with ReportCreateMetaSchema
 * (either inside multipart/form-data alongside optional `photo`/`audio` files, or direct JSON).
 */
export const ReportCreateRequestSchema = ReportCreateMetaSchema;
export type ReportCreateRequest = z.infer<typeof ReportCreateRequestSchema>;
export type ReportCreateRequestInput = z.input<typeof ReportCreateRequestSchema>;

export const ReportCreateResponseSchema = z.object({
  reportId: z.string().min(1),
  clientId: z.uuid(),
  estado: ReportStateSchema,
  correctionWindowMs: z.number().int().nonnegative(),
  commitAfter: z.iso.datetime({ offset: true }).nullable(),
  ai: AIResponseBlockSchema,
  classification: ClassificationSchema.optional(),
  routing: ReportRoutingBlockSchema,
  place: ResolvedPlaceSchema.nullable(),
  evidenceUrl: z.url().nullable(),
  duplicates: z.array(DuplicateCandidateSchema),
  deduplicatedIntoReportId: z.string().nullable().optional(),
  outsideMunicipality: z.boolean().optional(),
  /** Una sola pregunta concreta cuando falta información (guía de voz R6, `@celaya/voz`). */
  pregunta: z.string().nullable().optional(),
});
export type ReportCreateResponse = z.infer<typeof ReportCreateResponseSchema>;

// ============================================================================
// 4. POST /v1/reports/:id/commit — Atomic CAS lock -> SIAC registration (§5.2)
// ============================================================================

export const ReportCommitRequestSchema = z
  .object({
    immediate: z.boolean().optional(),
  })
  .optional();
export type ReportCommitRequest = z.infer<typeof ReportCommitRequestSchema>;

export const ReportCommitResponseSchema = z.object({
  reportId: z.string().min(1),
  estado: ReportStateSchema,
  routingStatus: RoutingStatusSchema.optional(),
  folio: z.number().int().positive().nullable(),
  slaDias: z.number().int().positive().nullable().default(null),
  venceEl: z.string().nullable().default(null),
  alreadyCommitted: z.boolean().optional(),
});
export type ReportCommitResponse = z.infer<typeof ReportCommitResponseSchema>;

// ============================================================================
// 5. POST /v1/reports/:id/hold — Pause 4s window when user taps "Corregir" (§5.2)
// ============================================================================

export const ReportHoldRequestSchema = z
  .object({
    reason: z.string().max(120).optional(),
  })
  .optional();
export type ReportHoldRequest = z.infer<typeof ReportHoldRequestSchema>;

export const ReportHoldResponseSchema = z.object({
  reportId: z.string().min(1),
  estado: ReportStateSchema,
  halted: z.boolean(),
  folio: z.number().int().positive().nullable().optional(),
});
export type ReportHoldResponse = z.infer<typeof ReportHoldResponseSchema>;

// ============================================================================
// 6. POST /v1/reports/:id/correction — Human category/subtipo override (§5.2)
// ============================================================================

export const ReportCorrectionRequestSchema = z.object({
  categoria: CategoriaSchema,
  subtipo: z.string().min(1),
  notas: z.string().max(300).optional(),
});
export type ReportCorrectionRequest = z.infer<typeof ReportCorrectionRequestSchema>;

export const ReportCorrectionResponseSchema = z.object({
  reportId: z.string().min(1),
  estado: ReportStateSchema,
  routingStatus: RoutingStatusSchema,
  folio: z.number().int().positive().nullable(),
  routing: ReportRoutingBlockSchema,
  slaDias: z.number().int().positive().nullable().default(null),
  venceEl: z.string().nullable().default(null),
});
export type ReportCorrectionResponse = z.infer<typeof ReportCorrectionResponseSchema>;

// ============================================================================
// 7. GET /v1/reports/:id & GET /v1/reports — Citizen tracking timeline (§5.6)
// ============================================================================

export const TimelinePasoSchema = z.enum([
  "CAPTURADO",
  "CLASIFICADO_IA",
  "RECIBIDO",
  "PENDIENTE_CANALIZACION",
  "EN_PROCESO",
  "RESUELTO",
  "NO_PROCEDE",
]);
export type TimelinePaso = z.infer<typeof TimelinePasoSchema>;

export const TimelineFuenteSchema = z.enum(["APP", "IA", "SIAC"]);
export type TimelineFuente = z.infer<typeof TimelineFuenteSchema>;

export const TimelineStepSchema = z.object({
  paso: TimelinePasoSchema,
  at: z.iso.datetime({ offset: true }).nullable(),
  fuente: TimelineFuenteSchema.nullable(),
  detalle: z.string().nullable(),
});
export type TimelineStep = z.infer<typeof TimelineStepSchema>;

export const EstadoSiacSchema = z.object({
  codigo: SiacStatusCodeSchema,
  texto: SiacStatusTextSchema,
});
export type EstadoSiac = z.infer<typeof EstadoSiacSchema>;

export const ReportDetailResponseSchema = z.object({
  reportId: z.string().min(1),
  folio: z.number().int().positive().nullable(),
  estado: ReportStateSchema,
  estadoSiac: EstadoSiacSchema.nullable(),
  slaDias: z.number().int().positive().nullable(),
  venceEl: z.string().nullable(),
  apoyos: z.number().int().positive(),
  timeline: z.array(TimelineStepSchema),
  observaciones: z.array(z.string()),
  ultimaConsultaSiac: z.iso.datetime({ offset: true }).nullable(),
  // Optional enriched metadata for mobile detail & map views
  categoria: CategoriaSchema.optional(),
  subtipo: z.string().optional(),
  tituloCiudadano: z.string().optional(),
  resumenTecnico: z.string().optional(),
  routing: ReportRoutingBlockSchema.optional(),
  place: ResolvedPlaceSchema.nullable().optional(),
  location: z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .optional(),
  evidenceUrl: z.url().nullable().optional(),
  posibleCapturaPantalla: z.boolean().optional(),
  createdAt: z.iso.datetime({ offset: true }).optional(),
});
export type ReportDetailResponse = z.infer<typeof ReportDetailResponseSchema>;

export const ReportSummaryItemSchema = z.object({
  reportId: z.string().min(1),
  folio: z.number().int().positive().nullable(),
  estado: ReportStateSchema,
  routingStatus: RoutingStatusSchema,
  categoria: CategoriaSchema,
  subtipo: z.string().min(1),
  tituloCiudadano: z.string(),
  colonia: z.string().nullable(),
  calle: z.string().nullable(),
  location: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  apoyos: z.number().int().positive(),
  slaDias: z.number().int().positive().nullable(),
  venceEl: z.string().nullable(),
  evidenceUrl: z.url().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type ReportSummaryItem = z.infer<typeof ReportSummaryItemSchema>;

export const ReportListResponseSchema = z.object({
  items: z.array(ReportSummaryItemSchema),
});
export type ReportListResponse = z.infer<typeof ReportListResponseSchema>;
