import { AIStrategySchema, type AIStrategy, type ModelFamily } from "@celaya/contracts";
import type { CascadeDeps } from "./cascade.ts";
import type { AIProvider, SpeechToText } from "./providers/base.ts";
import { GeminiProvider } from "./providers/gemini.ts";
import { GroqWhisper } from "./providers/groq-whisper.ts";
import { OpenAICompatProvider } from "./providers/openai-compat.ts";

export interface AIEnv {
  AI_STRATEGY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_THINKING?: string;
  /** Second Gemini model tried when the first answers 503/404 (high demand, retired model). "none" disables. */
  GEMINI_FALLBACK_MODEL?: string;
  GEMINI_MEDIA_RESOLUTION?: string;
  /** Text/voice reports skip the LLM when the es-MX lexicon is at least this sure (0 disables). */
  AI_RULES_SHORTCIRCUIT_P?: string;
  GROQ_API_KEY?: string;
  GROQ_VISION_MODEL?: string;
  GROQ_WHISPER_MODEL?: string;
  MISTRAL_API_KEY?: string;
  MISTRAL_VISION_MODEL?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_FREE_MODEL?: string;
  SELF_HOSTED_OPENAI_BASE_URL?: string;
  SELF_HOSTED_API_KEY?: string;
  SELF_HOSTED_MODEL?: string;
  ENTERPRISE_OPENAI_BASE_URL?: string;
  ENTERPRISE_API_KEY?: string;
  ENTERPRISE_MODEL?: string;
  OPENCODE_API_KEY?: string;
  OPENCODE_BASE_URL?: string;
  OPENCODE_PRIMARY_MODEL?: string;
  OPENCODE_ARBITER_MODEL?: string;
  OPENCODE_JUDGE_MODEL?: string;
  OPENCODE_REASONING_EFFORT?: string;
  AI_TAU?: string;
  AI_TIMEOUT_MS?: string;
}

const has = (v: string | undefined): v is string => typeof v === "string" && v.trim().length > 0;

/** Maps an OpenCode model id to its real model family (diversity between cascade stages). */
export function opencodeFamily(model: string): ModelFamily {
  const m = model.toLowerCase();
  if (m.startsWith("deepseek")) return "deepseek";
  if (m.startsWith("mimo")) return "xiaomi";
  if (m.startsWith("nemotron")) return "nvidia";
  if (m.startsWith("hy4") || m.startsWith("hunyuan")) return "tencent";
  if (m.startsWith("kimi")) return "moonshot";
  if (m.startsWith("jev")) return "typesafe";
  if (m.startsWith("claude")) return "anthropic";
  if (m.startsWith("gemini")) return "google";
  if (m.startsWith("mistral")) return "mistral";
  return "openrouter-open";
}

/**
 * Builds the provider pool for the 3-tier strategy (§1, §4.5). Only providers with credentials are
 * enabled; with no keys at all the cascade still works on rules.ts (§4.5.3 rule 5).
 */
export function buildCascadeDepsFromEnv(env: AIEnv, fetchImpl?: typeof fetch): Omit<CascadeDeps, "health" | "cache"> & { providers: AIProvider[] } {
  const parsed = AIStrategySchema.safeParse(env.AI_STRATEGY ?? "free_ensemble");
  const strategy: AIStrategy = parsed.success ? parsed.data : "free_ensemble";
  const f = fetchImpl ? { fetchImpl } : {};

  const geminiOpts = {
    ...(env.GEMINI_THINKING === "off" || env.GEMINI_THINKING === "low" || env.GEMINI_THINKING === "default" ? { thinking: env.GEMINI_THINKING } : {}),
    ...(env.GEMINI_MEDIA_RESOLUTION === "low" || env.GEMINI_MEDIA_RESOLUTION === "medium" || env.GEMINI_MEDIA_RESOLUTION === "high" || env.GEMINI_MEDIA_RESOLUTION === "default"
      ? { mediaResolution: env.GEMINI_MEDIA_RESOLUTION }
      : {}),
    ...f,
  };
  const gemini = has(env.GEMINI_API_KEY) ? new GeminiProvider({ apiKey: env.GEMINI_API_KEY, ...(has(env.GEMINI_MODEL) ? { model: env.GEMINI_MODEL } : {}), ...geminiOpts }) : null;
  const fallbackModel = env.GEMINI_FALLBACK_MODEL ?? "gemini-3.5-flash-lite";
  const geminiFallback =
    gemini && has(fallbackModel) && fallbackModel !== "none" && fallbackModel !== (env.GEMINI_MODEL ?? "gemini-2.5-flash")
      ? new GeminiProvider({ apiKey: env.GEMINI_API_KEY as string, model: fallbackModel, ...geminiOpts })
      : null;
  const groq = has(env.GROQ_API_KEY)
    ? new OpenAICompatProvider({ id: `groq:${env.GROQ_VISION_MODEL ?? "meta-llama/llama-4-scout-17b-16e-instruct"}`, family: "meta-groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: env.GROQ_API_KEY, model: env.GROQ_VISION_MODEL ?? "meta-llama/llama-4-scout-17b-16e-instruct", ...f })
    : null;
  const pixtral = has(env.MISTRAL_API_KEY)
    ? new OpenAICompatProvider({ id: `mistral:${env.MISTRAL_VISION_MODEL ?? "pixtral-12b-2409"}`, family: "mistral", baseUrl: "https://api.mistral.ai/v1", apiKey: env.MISTRAL_API_KEY, model: env.MISTRAL_VISION_MODEL ?? "pixtral-12b-2409", ...f })
    : null;
  const openrouter = has(env.OPENROUTER_API_KEY)
    ? new OpenAICompatProvider({ id: `openrouter:${env.OPENROUTER_FREE_MODEL ?? "xiaomi/mimo-v2.6-flash:free"}`, family: "openrouter-open", baseUrl: "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_FREE_MODEL ?? "xiaomi/mimo-v2.6-flash:free", jsonMode: false, ...f })
    : null;
  const selfHosted = has(env.SELF_HOSTED_OPENAI_BASE_URL) && has(env.SELF_HOSTED_MODEL)
    ? new OpenAICompatProvider({ id: `self-hosted:${env.SELF_HOSTED_MODEL}`, family: "self-hosted", baseUrl: env.SELF_HOSTED_OPENAI_BASE_URL, apiKey: env.SELF_HOSTED_API_KEY ?? "none", model: env.SELF_HOSTED_MODEL, jsonMode: false, ...f })
    : null;
  const enterprise = has(env.ENTERPRISE_OPENAI_BASE_URL) && has(env.ENTERPRISE_MODEL) && has(env.ENTERPRISE_API_KEY)
    ? new OpenAICompatProvider({ id: `enterprise:${env.ENTERPRISE_MODEL}`, family: "openrouter-open", baseUrl: env.ENTERPRISE_OPENAI_BASE_URL, apiKey: env.ENTERPRISE_API_KEY, model: env.ENTERPRISE_MODEL, ...f })
    : null;

  // OpenCode Zen ($0 models, OpenAI-compatible): DeepSeek V4.1 Flash → MiMo-V2.6-Flash → Nemotron VL by default.
  const ocBase = env.OPENCODE_BASE_URL ?? "https://opencode.ai/inference/openai/v1";
  const ocEffort = env.OPENCODE_REASONING_EFFORT;
  const oc = (model: string | undefined, fallback: string): OpenAICompatProvider | null => {
    if (!has(env.OPENCODE_API_KEY)) return null;
    const m = has(model) ? model : fallback;
    return new OpenAICompatProvider({
      id: `opencode:${m}`,
      family: opencodeFamily(m),
      baseUrl: ocBase,
      apiKey: env.OPENCODE_API_KEY,
      model: m,
      maxTokens: 4000,
      ...(has(ocEffort) ? { extraBody: { reasoning_effort: ocEffort } } : {}),
      ...f,
    });
  };
  const ocPrimary = oc(env.OPENCODE_PRIMARY_MODEL, "deepseek-v4.1-flash-free");
  const ocArbiter = oc(env.OPENCODE_ARBITER_MODEL, "mimo-v2.6-flash-free");
  const ocJudge = oc(env.OPENCODE_JUDGE_MODEL, "nemotron-3.5-super-vl-free");

  const nn = <T>(xs: (T | null)[]): T[] => xs.filter((x): x is T => x !== null);
  let primary: AIProvider[];
  let arbiters: AIProvider[];
  let judges: AIProvider[];
  if (strategy === "self_hosted" && selfHosted) {
    primary = [selfHosted];
    arbiters = nn([pixtral]);
    judges = [];
  } else if (strategy === "enterprise_optional" && enterprise) {
    primary = nn([enterprise, gemini, geminiFallback]);
    arbiters = nn([groq, gemini]);
    judges = nn([pixtral]);
  } else {
    // free_ensemble: Gemini → (failover) Groq → OpenRouter; arbiter Groq/OpenRouter; judge Pixtral.
    primary = nn([gemini, geminiFallback, ocPrimary, groq, openrouter]);
    arbiters = nn([groq, ocArbiter, openrouter, gemini, ocPrimary]);
    judges = nn([pixtral, ocJudge, openrouter]);
  }
  const stt: SpeechToText | null = has(env.GROQ_API_KEY) ? new GroqWhisper({ apiKey: env.GROQ_API_KEY, model: env.GROQ_WHISPER_MODEL, ...f }) : null;
  const tau = Number(env.AI_TAU);
  const timeoutMs = Number(env.AI_TIMEOUT_MS);
  const shortCircuit = env.AI_RULES_SHORTCIRCUIT_P === undefined || env.AI_RULES_SHORTCIRCUIT_P === "" ? null : Number(env.AI_RULES_SHORTCIRCUIT_P);
  return {
    strategy,
    primary,
    arbiters,
    judges,
    stt,
    providers: nn([gemini, geminiFallback, groq, pixtral, openrouter, ocPrimary, ocArbiter, ocJudge, selfHosted, enterprise]),
    ...(Number.isFinite(tau) && tau > 0 && tau < 1 ? { tau } : {}),
    ...(Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {}),
    ...(shortCircuit !== null && Number.isFinite(shortCircuit) ? { rulesShortCircuitP: shortCircuit } : {}),
  };
}
