import type { InputMode } from "./capture.ts";
import { AnilloSchema, CategoriaSchema, type Classification } from "./classification.ts";
import { z } from "./z.ts";

export const ModelFamilySchema = z.enum([
  "google",
  // Gemma (open weights, free of charge on the Gemini API even on paid keys): a different lineage than Gemini
  "google-gemma",
  "meta-groq",
  "mistral",
  "openrouter-open",
  "self-hosted",
  "distilled-vision",
  "rules",
  // Model families served through OpenCode Zen ($0 tier) and other aggregators
  "deepseek",
  "xiaomi",
  "nvidia",
  "tencent",
  "typesafe",
  "moonshot",
  "anthropic",
]);
export type ModelFamily = z.infer<typeof ModelFamilySchema>;

/**
 * 3-tier AI deployment strategy (§1, §5.1).
 */
export const AIStrategySchema = z.enum([
  "free_ensemble",
  "self_hosted",
  "enterprise_optional",
]);
export type AIStrategy = z.infer<typeof AIStrategySchema>;

/**
 * Autonomous routing decision emitted by the ensemble orchestrator (§5.1).
 */
export const AIDecisionSchema = z.enum([
  "AUTO_SEND",
  "AUTO_SEND_CONSENSUS",
  "AUTO_SEND_ARBITER",
  "REJECT_INVALID",
  "REDIRECT_EXTERNAL",
  "MANUAL_LAST_RESORT",
]);
export type AIDecision = z.infer<typeof AIDecisionSchema>;

/**
 * Audit attribution of which ensemble stage settled the final classification (§5.1).
 */
export const DecididoPorSchema = z.enum([
  "CALIBRATED_PRIMARY",
  "MULTI_FAMILY_CONSENSUS",
  "CONTRASTIVE_ARBITER",
  "RULES",
  "DISTILLED",
  "USER_CORRECTION",
]);
export type DecididoPor = z.infer<typeof DecididoPorSchema>;

export const AIFinalVerdictSchema = z.object({
  anillo: AnilloSchema.nullable(),
  categoria: CategoriaSchema,
  subtipo: z.string().min(1),
  pRaw: z.number().min(0).max(1),
  pCalibrated: z.number().min(0).max(1),
  decididoPor: DecididoPorSchema,
});
export type AIFinalVerdict = z.infer<typeof AIFinalVerdictSchema>;

export const AIStageTraceSchema = z.object({
  stage: z.number().int().min(0),
  provider: z.string().min(1),
  subtipo: z.string().nullable(),
  p: z.number().min(0).max(1).nullable(),
  ms: z.number().nonnegative(),
  errorCode: z.string().optional(),
});
export type AIStageTrace = z.infer<typeof AIStageTraceSchema>;

/**
 * Auditable `ai` block returned by the BFF on `POST /v1/reports` and `POST /v1/reports/classify` (§5.1).
 */
export const AIResponseBlockSchema = z.object({
  strategy: AIStrategySchema,
  decision: AIDecisionSchema,
  final: AIFinalVerdictSchema,
  stages: z.array(AIStageTraceSchema),
  escalated: z.boolean(),
  cacheHit: z.boolean(),
  costUsd: z.number().nonnegative(),
});
export type AIResponseBlock = z.infer<typeof AIResponseBlockSchema>;

export const CalibratorWeightsSchema = z.object({
  intercept: z.number(),
  top1Conf: z.number(),
  marginTop2: z.number(),
  rulesMatch: z.number(),
  rulesClash: z.number(),
  visualClarity: z.number(),
});
export type CalibratorWeights = z.infer<typeof CalibratorWeightsSchema>;

/**
 * Blind input contract for AIProvider (§4.4.2): Stage 2 NEVER receives Stage 1's prediction.
 */
export interface BlindClassifyInput {
  imageBytes?: Uint8Array;
  mimeType?: "image/jpeg" | "image/png" | "image/webp";
  transcript?: string;
  inputMode: InputMode;
  candidateSubtipos?: readonly string[];
}

export interface ProviderVerdict {
  providerId: string;
  family: ModelFamily;
  classification: Classification;
  latencyMs: number;
}
