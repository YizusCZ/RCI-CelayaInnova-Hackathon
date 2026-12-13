import type { CalibradoInput, CalibratorWeights } from "./calibrator-types.ts";

export type { CalibradoInput, CalibratorWeights } from "./calibrator-types.ts";

/**
 * Prior weights used until `fit-calibrator` runs on the dev split of the bake-off (§4.5.2, §4.5.4).
 * Chosen so that a clear, confident (c1≈0.95, margin≈0.9) primary verdict lands above τ=0.82, while
 * a hesitant one (c1≈0.7, c2≈0.2) or a lexical clash falls below and escalates to the blind arbiter.
 */
export const DEFAULT_CALIBRATOR_WEIGHTS: CalibratorWeights = Object.freeze({
  intercept: -4.0,
  top1Conf: 4.0,
  marginTop2: 2.0,
  rulesMatch: 1.0,
  rulesClash: 1.5,
  visualClarity: 1.0,
});

export const DEFAULT_TAU = 0.82 as const;

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

export function calibrateConfidence(f: CalibradoInput, w: CalibratorWeights = DEFAULT_CALIBRATOR_WEIGHTS): number {
  const logit =
    w.intercept +
    w.top1Conf * f.c1 +
    w.marginTop2 * Math.max(0, f.c1 - f.c2) +
    (f.rulesMatch ? w.rulesMatch : 0) -
    (f.rulesClash ? w.rulesClash : 0) +
    w.visualClarity * f.visualClarity;
  return Number(sigmoid(logit).toFixed(4));
}

/** Maps the objective image quality to q_visual ∈ [0, 1]. */
export function visualClarityScore(calidad: string | null | undefined): number {
  switch (calidad) {
    case "CLARA":
      return 1;
    case "ACEPTABLE":
      return 0.75;
    case "BORROSA":
    case "OSCURA":
      return 0.35;
    case "ININTELIGIBLE":
      return 0;
    default:
      return 0.6; // SIN_IMAGEN / unknown: text-only reports
  }
}

function features(f: CalibradoInput): number[] {
  return [1, f.c1, Math.max(0, f.c1 - f.c2), f.rulesMatch ? 1 : 0, f.rulesClash ? -1 : 0, f.visualClarity];
}

/**
 * Multivariate Platt scaling: L2-regularized logistic regression by batch gradient descent
 * on (features, correct?) pairs from the dev split (§4.5.4). Pure TS, deterministic.
 */
export function fitCalibrator(
  samples: ReadonlyArray<{ input: CalibradoInput; correct: boolean }>,
  opts: { epochs?: number; lr?: number; l2?: number; init?: CalibratorWeights } = {},
): CalibratorWeights {
  const init = opts.init ?? DEFAULT_CALIBRATOR_WEIGHTS;
  const w = [init.intercept, init.top1Conf, init.marginTop2, init.rulesMatch, init.rulesClash, init.visualClarity];
  const epochs = opts.epochs ?? 2000;
  const lr = opts.lr ?? 0.5;
  const l2 = opts.l2 ?? 0.01;
  const n = samples.length;
  if (n === 0) return { ...init };
  for (let e = 0; e < epochs; e++) {
    const grad = new Array<number>(w.length).fill(0);
    for (const s of samples) {
      const x = features(s.input);
      const p = sigmoid(x.reduce((acc, xi, i) => acc + xi * (w[i] ?? 0), 0));
      const err = p - (s.correct ? 1 : 0);
      for (let i = 0; i < w.length; i++) grad[i] = (grad[i] ?? 0) + err * (x[i] ?? 0);
    }
    for (let i = 0; i < w.length; i++) {
      const reg = i === 0 ? 0 : l2 * (w[i] ?? 0);
      w[i] = (w[i] ?? 0) - lr * ((grad[i] ?? 0) / n + reg);
    }
  }
  const [intercept = 0, top1Conf = 0, marginTop2 = 0, rulesMatch = 0, rulesClash = 0, visualClarity = 0] = w;
  return { intercept, top1Conf, marginTop2, rulesMatch, rulesClash, visualClarity };
}

/** Expected Calibration Error with equal-width bins (default 10, §4.5.4). */
export function expectedCalibrationError(pairs: ReadonlyArray<{ p: number; correct: boolean }>, bins = 10): number {
  if (pairs.length === 0) return 0;
  let ece = 0;
  for (let b = 0; b < bins; b++) {
    const lo = b / bins;
    const hi = (b + 1) / bins;
    const inBin = pairs.filter((x) => (b === bins - 1 ? x.p >= lo && x.p <= hi : x.p >= lo && x.p < hi));
    if (inBin.length === 0) continue;
    const conf = inBin.reduce((a, x) => a + x.p, 0) / inBin.length;
    const acc = inBin.filter((x) => x.correct).length / inBin.length;
    ece += (inBin.length / pairs.length) * Math.abs(conf - acc);
  }
  return Number(ece.toFixed(4));
}

export function brierScore(pairs: ReadonlyArray<{ p: number; correct: boolean }>): number {
  if (pairs.length === 0) return 0;
  return Number((pairs.reduce((a, x) => a + (x.p - (x.correct ? 1 : 0)) ** 2, 0) / pairs.length).toFixed(4));
}
