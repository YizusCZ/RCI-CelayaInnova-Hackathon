import type {
  AIDecision,
  AIResponseBlock,
  AIStageTrace,
  AIStrategy,
  BlindClassifyInput,
  CalibratorWeights,
  Classification,
  DecididoPor,
  InputMode,
  ProviderVerdict,
} from "@celaya/contracts";
import { MemoryProviderHealth, type ProviderHealth } from "./breaker.ts";
import { DEFAULT_CALIBRATOR_WEIGHTS, DEFAULT_TAU, calibrateConfidence, visualClarityScore } from "./calibrator.ts";
import { anilloFor, classificationFromRoute, redactPII } from "./normalize.ts";
import { ProviderError, type AIProvider, type SpeechToText } from "./providers/base.ts";
import { classifyByRules, normalizeText, type RulesVerdict } from "./providers/rules.ts";
import { getRoute } from "./routing-map.ts";
import { predecir, type ModeloAlumno } from "./destilado/alumno.ts";
import type { FueraDeAlcanceCode } from "@celaya/contracts";

export interface CascadeInput {
  inputMode: InputMode;
  imageBytes?: Uint8Array;
  mimeType?: "image/jpeg" | "image/png" | "image/webp";
  audioBytes?: Uint8Array;
  audioMimeType?: string;
  transcript?: string;
}

export interface CascadeResult {
  ai: AIResponseBlock;
  classification: Classification;
  /** Citizen text actually used (typed, or Whisper output). */
  transcript: string | null;
}

export interface AICache {
  get(key: string): Promise<CascadeResult | undefined> | CascadeResult | undefined;
  set(key: string, value: CascadeResult): Promise<void> | void;
}

export class MemoryAICache implements AICache {
  private readonly map = new Map<string, { at: number; value: CascadeResult }>();
  private readonly ttlMs: number;
  constructor(ttlMs = 24 * 3600_000) {
    this.ttlMs = ttlMs;
  }
  get(key: string): CascadeResult | undefined {
    const hit = this.map.get(key);
    if (!hit || Date.now() - hit.at > this.ttlMs) return undefined;
    return structuredClone(hit.value);
  }
  set(key: string, value: CascadeResult): void {
    if (this.map.size > 2000) this.map.clear();
    this.map.set(key, { at: Date.now(), value: structuredClone(value) });
  }
}

export interface CascadeDeps {
  strategy: AIStrategy;
  /** Stage 1, tried in failover order. */
  primary: readonly AIProvider[];
  /** Stage 2 blind arbiters (a different family than the Stage 1 winner is required). */
  arbiters: readonly AIProvider[];
  /** Stage 3 contrastive judges. */
  judges: readonly AIProvider[];
  stt?: SpeechToText | null;
  health?: ProviderHealth;
  cache?: AICache | null;
  tau?: number;
  weights?: CalibratorWeights;
  timeoutMs?: number;
  /**
   * Text/voice-only reports whose lexical match is at least this strong are decided by rules.ts
   * without any LLM call ($0, < 5 ms). 0 disables. Default 0.7: specific lexicon entries only (generic "basura", "camellon" stay at 0.6).
   */
  rulesShortCircuitP?: number;
  /** Below this calibrated p, a verdict that no arbiter could confirm goes to the citizen. Default 0.5. */
  minUnconfirmedP?: number;
  /** Pause before the single retry after a 503 "high demand". Default 600 ms. */
  overloadRetryDelayMs?: number;
  /**
   * Total wall-clock budget for all LLM calls of one report. Once spent, no new provider is tried and
   * the cascade decides with what it has (rules / best verdict). Default 40 s: free models can be slow.
   */
  budgetMs?: number;
  /** Speech-to-text wait (separate from budgetMs: audio models can be much slower). Default 55 s. */
  sttTimeoutMs?: number;
  /**
   * Text classifier distilled from a large model (destilado/alumno.ts). Runs in-process ($0, no quota) and
   * is only consulted when no external model answered and the lexicon was not enough. null disables it.
   */
  distilled?: ModeloAlumno | null;
  /**
   * Photo classifier distilled via Python KD (providers/distilled-vision.ts). Runs locally ($0, no network,
   * no quota) when an image is present and no external VLM answered. null disables it.
   */
  distilledVision?: AIProvider | null;
  /** Minimum calibrated probability for distilledVision to decide without asking the citizen. Default 0.65. */
  distilledVisionThreshold?: number;
}

const EXTERNOS: ReadonlySet<string> = new Set<FueraDeAlcanceCode>(["JUMAPA_AGUA", "EMERGENCIA_911", "CFE_DOMICILIARIO", "PREDIO_PRIVADO_CON_COSTO", "OTRA_DEPENDENCIA"]);

/** Phrases that flip the meaning of a lexical match ("ya arreglaron el bache", "no es un bache"). */
const NEGATION = /\b(ya (lo |la |los |las )?(arreglaron|repararon|quitaron|recogieron|taparon|compusieron|atendieron)|no es (un|una|el|la)|ya no (hay|esta))\b/;

interface Scored {
  verdict: ProviderVerdict;
  p: number;
}

export async function cacheKey(input: CascadeInput, transcript: string | null): Promise<string> {
  const enc = new TextEncoder();
  const parts = [
    input.imageBytes ?? new Uint8Array(),
    enc.encode(`::${normalizeText(transcript)}::${input.inputMode}`),
  ];
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const buf = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    buf.set(p, off);
    off += p.byteLength;
  }
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Buffer.from(digest).toString("hex");
}

function rulesClassification(rules: RulesVerdict, hasImage: boolean, transcript: string | null): Classification {
  const c = classificationFromRoute(rules.subtipo, { confianza: rules.p, hasImage, transcript: transcript ?? undefined });
  if (rules.fueraDeAlcance) {
    return { ...c, categoria: "OTRO", subtipo: "OTRO", anillo: null, fuera_de_alcance: rules.fueraDeAlcance, titulo_ciudadano: "Fuera de alcance municipal" };
  }
  return c;
}

/**
 * Multi-family $0 ensemble without confirmation bias (§4.5.2):
 * Stage 0 rules (+ Whisper) → Stage 1 primary VLM + logistic calibration → Stage 2 blind arbiter of
 * another family (same raw input, never Stage 1's output) → Stage 3 contrastive judge on the top-2.
 * Degrades to rules / MANUAL_LAST_RESORT without ever losing the report (§4.5.3 rule 5).
 */
export async function runCascade(input: CascadeInput, deps: CascadeDeps): Promise<CascadeResult> {
  const health = deps.health ?? new MemoryProviderHealth();
  const tau = deps.tau ?? DEFAULT_TAU;
  const weights = deps.weights ?? DEFAULT_CALIBRATOR_WEIGHTS;
  const timeoutMs = deps.timeoutMs ?? 6000;
  let deadline = performance.now() + (deps.budgetMs ?? 40_000);
  const stages: AIStageTrace[] = [];
  let costUsd = 0;
  const hasImage = !!input.imageBytes && input.imageBytes.byteLength > 0;

  // ---- Stage 0a: speech-to-text -------------------------------------------------------------
  let transcript: string | null = input.transcript?.trim() ? input.transcript.trim() : null;
  if (!transcript && input.audioBytes && input.audioBytes.byteLength > 0 && deps.stt) {
    const t0 = performance.now();
    try {
      transcript = (await deps.stt.transcribe(input.audioBytes, input.audioMimeType ?? "audio/m4a", { signal: AbortSignal.timeout(deps.sttTimeoutMs ?? 55_000) })) || null;
      stages.push({ stage: 0, provider: deps.stt.id, subtipo: null, p: null, ms: Math.round(performance.now() - t0) });
    } catch (err) {
      stages.push({ stage: 0, provider: deps.stt.id, subtipo: null, p: null, ms: Math.round(performance.now() - t0), errorCode: err instanceof ProviderError ? err.code : "HTTP" });
    }
  }

  // The classification budget starts after transcription.
  deadline = performance.now() + (deps.budgetMs ?? 40_000);

  // ---- Stage 0b: lexical prior ---------------------------------------------------------------
  const t0 = performance.now();
  // "Ya arreglaron el bache" / "no es un bache": the lexicon match describes something that is NOT a
  // current problem, so it must never route the report by itself (the models still see the text).
  const negated = NEGATION.test(normalizeText(transcript));
  const lexical = classifyByRules(transcript);
  const rules = negated && lexical && !lexical.fueraDeAlcance ? null : lexical;
  stages.push({ stage: 0, provider: "rules", subtipo: lexical?.subtipo ?? null, p: lexical?.p ?? null, ms: Math.round(performance.now() - t0) });

  const finish = (raw: Classification, decision: AIDecision, decididoPor: DecididoPor, pRaw: number, pCal: number, escalated: boolean, cacheHit = false): CascadeResult => {
    // Defense in depth: whatever a model wrote, contact data never reaches SIAC or the crew sheet.
    const classification = { ...raw, titulo_ciudadano: redactPII(raw.titulo_ciudadano), resumen_tecnico: redactPII(raw.resumen_tecnico) };
    return {
    classification,
    transcript,
    ai: {
      strategy: deps.strategy,
      decision,
      final: {
        anillo: classification.anillo ?? anilloFor(classification.categoria),
        categoria: classification.categoria,
        subtipo: classification.subtipo,
        pRaw: Number(pRaw.toFixed(4)),
        pCalibrated: Number(pCal.toFixed(4)),
        decididoPor,
      },
      stages,
      escalated,
      cacheHit,
      costUsd: Number(costUsd.toFixed(6)),
    },
  };
  };

  // Out-of-scope keywords (JUMAPA, 911, CFE, predio privado) short-circuit without spending quota.
  if (rules?.fueraDeAlcance) {
    return finish(rulesClassification(rules, hasImage, transcript), "REDIRECT_EXTERNAL", "RULES", rules.p, rules.p, false);
  }

  // Confident text/voice report: the lexicon already knows the SIAC service, so skip the LLM.
  const shortCircuitP = deps.rulesShortCircuitP ?? 0.7;
  if (shortCircuitP > 0 && !hasImage && rules && getRoute(rules.subtipo) && rules.p >= shortCircuitP) {
    return finish(rulesClassification(rules, hasImage, transcript), "AUTO_SEND", "RULES", rules.p, rules.p, false);
  }

  const key = deps.cache ? await cacheKey(input, transcript) : null;
  if (key && deps.cache) {
    const hit = await deps.cache.get(key);
    if (hit) {
      return { ...hit, transcript: hit.transcript ?? transcript, ai: { ...hit.ai, cacheHit: true, costUsd: 0, stages: [...stages, { stage: 1, provider: "cache:sha256", subtipo: hit.classification.subtipo, p: hit.ai.final.pCalibrated, ms: 0 }] } };
    }
  }

  const blind: BlindClassifyInput = {
    inputMode: input.inputMode,
    ...(hasImage && input.imageBytes ? { imageBytes: input.imageBytes, mimeType: input.mimeType ?? "image/jpeg" } : {}),
    ...(transcript ? { transcript } : {}),
  };

  const tryProviders = async (list: readonly AIProvider[], stage: number, avoidFamilies: ReadonlySet<string>, extra?: Partial<BlindClassifyInput>): Promise<ProviderVerdict | null> => {
    for (const provider of list) {
      if (avoidFamilies.has(provider.family) || health.isOpen(provider.id)) continue;
      const left = deadline - performance.now();
      if (left < 1500) break;
      if (hasImage && !provider.supportsImages && input.inputMode === "PHOTO_ONLY") continue;
      const started = performance.now();
      try {
        const call = () => provider.classify({ ...blind, ...extra }, { signal: AbortSignal.timeout(Math.max(1000, Math.min(timeoutMs, deadline - performance.now()))) });
        // One quick retry on transient overload (503 "high demand") before failing over: the same
        // request usually succeeds within a second, and it keeps the best model in the loop.
        const verdict = await call().catch(async (err: unknown) => {
          if (!(err instanceof ProviderError && err.code === "OVERLOADED") || deadline - performance.now() < 3000) throw err;
          stages.push({ stage, provider: provider.id, subtipo: null, p: null, ms: Math.round(performance.now() - started), errorCode: "OVERLOADED" });
          await new Promise((r) => setTimeout(r, deps.overloadRetryDelayMs ?? 600));
          return call();
        });
        health.recordSuccess(provider.id);
        costUsd += provider.costPerCallUsd;
        stages.push({ stage, provider: provider.id, subtipo: verdict.classification.subtipo, p: verdict.classification.confianza, ms: Math.round(performance.now() - started) });
        return verdict;
      } catch (err) {
        const code = err instanceof ProviderError ? err.code : "HTTP";
        health.recordFailure(provider.id, code, err instanceof ProviderError ? err.retryAfterMs : null);
        stages.push({ stage, provider: provider.id, subtipo: null, p: null, ms: Math.round(performance.now() - started), errorCode: code });
      }
    }
    return null;
  };

  const score = (v: ProviderVerdict): number => {
    const c = v.classification;
    const c2 = c.alternativas[0]?.confianza ?? 0;
    const rulesMatch = !!rules && (rules.subtipo === c.subtipo || rules.categoria === c.categoria);
    const rulesClash = !!rules && !rulesMatch;
    return calibrateConfidence({ c1: c.confianza, c2, rulesMatch, rulesClash, visualClarity: hasImage ? visualClarityScore(c.observacion_objetiva.calidad_imagen) : visualClarityScore("SIN_IMAGEN") }, weights);
  };

  const store = async (r: CascadeResult): Promise<CascadeResult> => {
    if (key && deps.cache && r.ai.decision !== "MANUAL_LAST_RESORT") await deps.cache.set(key, r);
    return r;
  };

  const fallbackWithoutAI = async (): Promise<CascadeResult> => {
    if (rules && getRoute(rules.subtipo)) {
      return finish(rulesClassification(rules, hasImage, transcript), "AUTO_SEND", "RULES", rules.p, rules.p, false);
    }
    const alumno = deps.distilled && transcript ? predecir(deps.distilled, transcript) : null;
    if (alumno) stages.push({ stage: 0, provider: "distilled", subtipo: alumno.etiqueta, p: Number(alumno.p.toFixed(4)), ms: 0 });
    if (alumno && alumno.p >= deps.distilled!.umbral) {
      if (EXTERNOS.has(alumno.etiqueta)) {
        const c = classificationFromRoute("OTRO", { confianza: alumno.p, hasImage, transcript: transcript ?? undefined });
        return finish({ ...c, anillo: null, fuera_de_alcance: alumno.etiqueta as FueraDeAlcanceCode, titulo_ciudadano: "Fuera de alcance municipal" }, "REDIRECT_EXTERNAL", "DISTILLED", alumno.p, alumno.p, false);
      }
      if (getRoute(alumno.etiqueta)) {
        const c = classificationFromRoute(alumno.etiqueta, { confianza: alumno.p, hasImage, transcript: transcript ?? undefined });
        return finish(c, "AUTO_SEND", "DISTILLED", alumno.p, alumno.p, false);
      }
      // NO_VALIDO ("ya lo arreglaron", saludos): nunca se descarta solo; se le pregunta al vecino.
    }
    if (hasImage && deps.distilledVision) {
      const tDv = performance.now();
      try {
        const dv = await deps.distilledVision.classify(blind, { signal: AbortSignal.timeout(Math.min(timeoutMs, 4000)) });
        const kc = dv.classification;
        stages.push({ stage: 0, provider: deps.distilledVision.id, subtipo: kc.subtipo, p: kc.confianza, ms: Math.round(performance.now() - tDv) });
        const minP = deps.distilledVisionThreshold ?? 0.65;
        if (kc.confianza >= minP) {
          if (kc.fuera_de_alcance) {
            return store(finish(kc, "REDIRECT_EXTERNAL", "DISTILLED", kc.confianza, kc.confianza, false));
          }
          if (!kc.es_valido) {
            return store(finish(kc, "REJECT_INVALID", "DISTILLED", kc.confianza, kc.confianza, false));
          }
          if (kc.subtipo !== "OTRO" && getRoute(kc.subtipo)) {
            return store(finish(kc, "AUTO_SEND", "DISTILLED", kc.confianza, kc.confianza, false));
          }
        }
      } catch (err) {
        stages.push({ stage: 0, provider: deps.distilledVision.id, subtipo: null, p: null, ms: Math.round(performance.now() - tDv), errorCode: err instanceof ProviderError ? err.code : "CONFIG" });
      }
    }
    const manual = classificationFromRoute("OTRO", { confianza: 0, hasImage, transcript: transcript ?? undefined });
    return finish(manual, "MANUAL_LAST_RESORT", "RULES", 0, 0, false);
  };

  // Nothing to look at (e.g. a voice note nobody could transcribe): ask the citizen, spend no quota.
  if (!hasImage && !transcript) return await fallbackWithoutAI();

  // ---- Stage 1: primary ---------------------------------------------------------------------
  const v1 = await tryProviders(deps.primary, 1, new Set());
  if (!v1) return await fallbackWithoutAI();
  const c1 = v1.classification;
  const p1 = score(v1);
  const rulesSupportsProblem = !!rules && !!getRoute(rules.subtipo);

  if (c1.fuera_de_alcance && !rulesSupportsProblem) {
    return store(finish(c1, "REDIRECT_EXTERNAL", "CALIBRATED_PRIMARY", c1.confianza, p1, false));
  }
  const clash = !!rules && rules.subtipo !== c1.subtipo && rules.categoria !== c1.categoria;
  if (!c1.es_valido && !rulesSupportsProblem) {
    return store(finish(c1, "REJECT_INVALID", "CALIBRATED_PRIMARY", c1.confianza, p1, false));
  }
  if (c1.es_valido && !c1.fuera_de_alcance && c1.subtipo !== "OTRO" && p1 >= tau && !clash) {
    return store(finish(c1, "AUTO_SEND", "CALIBRATED_PRIMARY", c1.confianza, p1, false));
  }

  // ---- Stage 2: blind arbiter of a different family ------------------------------------------
  const v2 = await tryProviders(deps.arbiters, 2, new Set([v1.family]));
  const pickByRulesOrPrimary = (): CascadeResult => {
    if (rules && getRoute(rules.subtipo) && (clash || !c1.es_valido || c1.subtipo === "OTRO")) {
      return finish(rulesClassification(rules, hasImage, transcript), "AUTO_SEND", "RULES", rules.p, rules.p, true);
    }
    // Without a second opinion, a weak verdict is a guess: ask the citizen (one tap) instead of
    // filing it with the wrong dependency.
    if (c1.subtipo === "OTRO" || p1 < (deps.minUnconfirmedP ?? 0.5)) return finish(c1, "MANUAL_LAST_RESORT", "CALIBRATED_PRIMARY", c1.confianza, p1, true);
    return finish(c1, "AUTO_SEND", "CALIBRATED_PRIMARY", c1.confianza, p1, true);
  };
  if (!v2) return store(pickByRulesOrPrimary());
  const p2 = score(v2);
  const c2 = v2.classification;

  if (c2.subtipo === c1.subtipo && c1.subtipo !== "OTRO" && c1.es_valido && c2.es_valido) {
    const pCons = Math.max(p1, p2, 1 - (1 - p1) * (1 - p2));
    return store(finish(p2 > p1 ? c2 : c1, "AUTO_SEND_CONSENSUS", "MULTI_FAMILY_CONSENSUS", Math.max(c1.confianza, c2.confianza), pCons, true));
  }

  // ---- Stage 3: contrastive judge restricted to the two disputed definitions -----------------
  const candidates = [...new Set([c1.subtipo, c2.subtipo].filter((s) => s !== "OTRO" && getRoute(s)))];
  if (candidates.length === 2) {
    const v3 = await tryProviders(deps.judges, 3, new Set([v1.family, v2.family]), { candidateSubtipos: candidates });
    if (v3 && candidates.includes(v3.classification.subtipo)) {
      const p3 = score(v3);
      const winner = v3.classification.subtipo === c1.subtipo ? { v: v1, p: p1 } : { v: v2, p: p2 };
      const pArb = 1 - (1 - winner.p) * (1 - p3);
      return store(finish(winner.v.classification, "AUTO_SEND_ARBITER", "CONTRASTIVE_ARBITER", winner.v.classification.confianza, pArb, true));
    }
  }
  // No judge available: lexical agreement breaks the tie, otherwise the better calibrated verdict.
  const scored: Scored[] = [
    { verdict: v1, p: p1 },
    { verdict: v2, p: p2 },
  ].filter((s) => s.verdict.classification.es_valido && s.verdict.classification.subtipo !== "OTRO");
  const byRules = rules ? scored.find((s) => s.verdict.classification.subtipo === rules.subtipo || s.verdict.classification.categoria === rules.categoria) : undefined;
  const best = byRules ?? scored.sort((a, b) => b.p - a.p)[0];
  if (!best) return store(pickByRulesOrPrimary());
  return store(finish(best.verdict.classification, "AUTO_SEND", byRules ? "RULES" : "CALIBRATED_PRIMARY", best.verdict.classification.confianza, best.p, true));
}
