export type { CalibratorWeights } from "@celaya/contracts";

/** Observable signals of a Stage 1 verdict fed to the logistic calibrator (§4.5.2). */
export interface CalibradoInput {
  /** Verbalized top-1 confidence. */
  c1: number;
  /** Verbalized confidence of the best alternative. */
  c2: number;
  /** rules.ts agrees with the VLM subtype/category. */
  rulesMatch: boolean;
  /** rules.ts matched something different. */
  rulesClash: boolean;
  /** q_visual in [0, 1]. */
  visualClarity: number;
}
