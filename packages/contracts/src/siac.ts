import {
  ANONYMOUS_SOLICITANTE_DEFAULTS,
  BLOCKED_COLONIA_IDS,
  DENYLIST_SERVICE_IDS,
  MAX_CALLE_LENGTH,
  MAX_PETICION_LENGTH,
} from "./constants.ts";
import type { ReportState } from "./fsm.ts";
import { z } from "./z.ts";

/**
 * Documented SIAC status codes in Manual_SIAC_API.pdf p. 5 (§2.2, §5.6):
 * 1: NUEVO -> RECIBIDO
 * 2: EN PROCESO -> EN_PROCESO
 * 3: TERMINADO -> RESUELTO
 * 4: NO PROCEDE -> NO_PROCEDE
 */
export const SiacStatusCodeSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);
export type SiacStatusCode = z.infer<typeof SiacStatusCodeSchema>;

export const CoercedSiacStatusCodeSchema = z.coerce.number().pipe(SiacStatusCodeSchema);

export const SiacStatusTextSchema = z.enum([
  "NUEVO",
  "EN PROCESO",
  "TERMINADO",
  "NO PROCEDE",
]);
export type SiacStatusText = z.infer<typeof SiacStatusTextSchema>;

export const SIAC_STATUS_CODE_TO_TEXT: Readonly<Record<SiacStatusCode, SiacStatusText>> = {
  1: "NUEVO",
  2: "EN PROCESO",
  3: "TERMINADO",
  4: "NO PROCEDE",
};

export const SIAC_STATUS_CODE_TO_REPORT_STATE: Readonly<
  Record<SiacStatusCode, Extract<ReportState, "RECIBIDO" | "EN_PROCESO" | "RESUELTO" | "NO_PROCEDE">>
> = {
  1: "RECIBIDO",
  2: "EN_PROCESO",
  3: "RESUELTO",
  4: "NO_PROCEDE",
};

/**
 * Strict numeric folio validator before building XML to prevent .NET HTTP 500 stack-trace leak (§2.3 H7, §5.6).
 */
export const SiacFolioSchema = z.coerce.number().int().positive();
export type SiacFolio = z.infer<typeof SiacFolioSchema>;

/**
 * Catalog schemas matching `ConsultaCatalogosSIAC` and `fixtures/siac/*.json` (§2.2, §2.3 H4/H5/H11/H15/H16).
 */
export const SiacAreaSchema = z.object({
  claveArea: z.coerce.number().int().positive(),
  nombre: z.string().min(1),
});
export type SiacArea = z.infer<typeof SiacAreaSchema>;

export const SiacServicioSchema = z.object({
  claveServicio: z.coerce.number().int().positive(),
  servicio: z.string().min(1),
  descripcion: z.string().default(""),
  tiempoRespuesta: z.string().nullable().default(""),
  Direccion: z.string().default(""),
  Departamento: z.string().default(""),
});
export type SiacServicio = z.infer<typeof SiacServicioSchema>;

/**
 * Raw colony entry directly from live SOAP (may include claveColonia=1 before sanitization).
 */
export const SiacRawColoniaSchema = z.object({
  claveColonia: z.coerce.number().int().positive(),
  Colonia: z.string().min(1),
});
export type SiacRawColonia = z.infer<typeof SiacRawColoniaSchema>;

/**
 * Validated SIAC colony entry rejecting placeholder claveColonia=1 (§2.3 H5).
 */
export const SiacColoniaSchema = SiacRawColoniaSchema.refine(
  (row) => !BLOCKED_COLONIA_IDS.has(row.claveColonia),
  {
    message: "claveColonia=1 ('SELECCIONE UNA COLONIA') is blocked per H5",
    path: ["claveColonia"],
  },
);
export type SiacColonia = z.infer<typeof SiacColoniaSchema>;

/**
 * Tolerant SLA parser for dirty `tiempoRespuesta` strings such as `""`, `"10 DÍ"`, `"10   "` (§2.3 H11).
 */
export function parseTiempoRespuestaDias(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = /^\s*(\d+)/.exec(raw);
  if (!match || !match[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Strict 11-element WSDL `<s:sequence>` order required by `.NET ASMX` `RegistraReporteSIAC` (§2.2, §2.3 H17, §4.4, §5.3).
 */
export const SIAC_REGISTRA_XSD_SEQUENCE = [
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
] as const;

export type SiacRegistraFieldName = (typeof SIAC_REGISTRA_XSD_SEQUENCE)[number];

/**
 * Validated payload for `RegistraReporteSIAC` enforcing DENYLIST_SERVICE_IDS, claveColonia <> 1,
 * and VARCHAR length caps (§4.4, §5.3, §5.4).
 */
export const SiacRegistraReporteInputSchema = z.object({
  claveServicio: z
    .number()
    .int()
    .positive()
    .refine((id) => !DENYLIST_SERVICE_IDS.has(id), {
      message: "claveServicio belongs to DENYLIST_SERVICE_IDS (paid/internal service blocked per H13)",
    }),
  claveColonia: z
    .number()
    .int()
    .positive()
    .refine((id) => !BLOCKED_COLONIA_IDS.has(id), {
      message: "claveColonia=1 placeholder is blocked per H5",
    }),
  calle: z.string().trim().min(1).max(MAX_CALLE_LENGTH),
  numero: z.string().trim().max(30).default("S/N"),
  entrecalle1: z.string().trim().max(MAX_CALLE_LENGTH).default(""),
  entrecalle2: z.string().trim().max(MAX_CALLE_LENGTH).default(""),
  peticion: z.string().trim().min(1).max(MAX_PETICION_LENGTH),
  nombreSolicitante: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .default(ANONYMOUS_SOLICITANTE_DEFAULTS.nombreSolicitante),
  domicilioSolicitante: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .default(ANONYMOUS_SOLICITANTE_DEFAULTS.domicilioSolicitante),
  telefono: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .default(ANONYMOUS_SOLICITANTE_DEFAULTS.telefono),
  mail: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .default(ANONYMOUS_SOLICITANTE_DEFAULTS.mail),
});
export type SiacRegistraReporteInput = z.infer<typeof SiacRegistraReporteInputSchema>;
export type SiacRegistraReporteInputRaw = z.input<typeof SiacRegistraReporteInputSchema>;

/**
 * Raw SOAP JSON row returned by `RegistraReporteSIACResult` (`{"Table":[{"Column1":49294}]}` per §2.5 S1).
 */
export const SiacRawRegistraRowSchema = z.object({
  Column1: z.coerce.number().int().positive(),
});

export const SiacRegistraReporteResultSchema = z.object({
  folio: z.number().int().positive(),
});
export type SiacRegistraReporteResult = z.infer<typeof SiacRegistraReporteResultSchema>;

/**
 * Normalized historical status row from `ConsultaEstatusReporteSIAC` (§2.3 H6, §5.6).
 */
export const SiacStatusHistoryItemSchema = z.object({
  codigo: SiacStatusCodeSchema,
  texto: SiacStatusTextSchema,
  fechaCaptura: z.string().nullable().default(null),
  fechaModificacion: z.string().nullable().default(null),
  observaciones: z.string().nullable().default(null),
});
export type SiacStatusHistoryItem = z.infer<typeof SiacStatusHistoryItemSchema>;

export const SiacConsultaEstatusResultSchema = z.object({
  folio: z.number().int().positive(),
  currentStatus: SiacStatusCodeSchema.nullable(),
  currentText: SiacStatusTextSchema.nullable(),
  history: z.array(SiacStatusHistoryItemSchema),
});
export type SiacConsultaEstatusResult = z.infer<typeof SiacConsultaEstatusResultSchema>;

/**
 * Unified SOAP error taxonomy (§2.3 H8, §4.4).
 */
export const SiacErrorKindSchema = z.enum([
  "FAULT",
  "EMPTY",
  "NULL",
  "HTTP",
  "TIMEOUT",
  "PARSE",
  "BLOCKED_SERVICE",
]);
export type SiacErrorKind = z.infer<typeof SiacErrorKindSchema>;
