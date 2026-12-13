import { CategoriaSchema } from "./classification.ts";
import { z } from "./z.ts";

/**
 * Supported citizen capture modalities (§2.1, §5.1).
 */
export const InputModeSchema = z.enum([
  "PHOTO_ONLY",
  "TEXT_ONLY",
  "AUDIO_ONLY",
  "PHOTO_AND_TEXT",
]);
export type InputMode = z.infer<typeof InputModeSchema>;

/**
 * Provenance of capture coordinates; PHOTO_EXIF is extracted on-device BEFORE stripping EXIF (§5.1).
 */
export const LocationSourceSchema = z.enum([
  "DEVICE_GPS",
  "PHOTO_EXIF",
  "MANUAL_PIN",
  "DEMO_FALLBACK",
]);
export type LocationSource = z.infer<typeof LocationSourceSchema>;

export const CaptureLocationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().nonnegative().optional(),
  source: LocationSourceSchema,
});
export type CaptureLocation = z.infer<typeof CaptureLocationSchema>;

export const LocalPriorSchema = z.object({
  categoria: CategoriaSchema,
  subtipo: z.string().min(1),
  fuente: z.enum(["RULES", "USER"]).default("RULES"),
});
export type LocalPrior = z.infer<typeof LocalPriorSchema>;

/**
 * Optional citizen contact block held ONLY in ephemeral request memory to populate RegistraReporteSIAC;
 * NEVER persisted in Postgres and NEVER sent to AI providers (§5.1, §5.7).
 */
export const EphemeralContactSchema = z.object({
  nombreSolicitante: z.string().trim().min(1).max(120).optional(),
  domicilioSolicitante: z.string().trim().min(1).max(200).optional(),
  telefono: z.string().trim().min(7).max(20).optional(),
  mail: z.email().max(120).optional(),
});
export type EphemeralContact = z.infer<typeof EphemeralContactSchema>;

/**
 * Metadata payload (`meta` field in multipart/form-data or JSON body) for `POST /v1/reports` (§5.1).
 */
export const ReportCreateMetaSchema = z
  .object({
    clientId: z.uuid(),
    inputMode: InputModeSchema,
    location: CaptureLocationSchema,
    transcript: z.string().max(2000).optional(),
    localPrior: LocalPriorSchema.optional(),
    capturedAt: z.iso.datetime({ offset: true }),
    accessibilityNoTimer: z.boolean().default(false),
    modoPruebaJurado: z.boolean().default(false),
    forceNew: z.boolean().default(false),
    locale: z.string().min(2).max(16).default("es-MX"),
    ephemeralContact: EphemeralContactSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.inputMode === "TEXT_ONLY" && (!val.transcript || val.transcript.trim().length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["transcript"],
        message: "transcript is required when inputMode is TEXT_ONLY",
      });
    }
  });
export type ReportCreateMeta = z.infer<typeof ReportCreateMetaSchema>;
export type ReportCreateMetaInput = z.input<typeof ReportCreateMetaSchema>;
