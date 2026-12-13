import type { BlindClassifyInput, ProviderVerdict } from "@celaya/contracts";
import { InvalidProviderOutputError, coerceClassification, extractJsonObject } from "../normalize.ts";
import { buildContrastivePrompt, buildResponseJsonSchema, buildSystemPrompt, buildUserText } from "../prompt.ts";
import { ProviderError, postJson, toBase64, type AIProvider } from "./base.ts";

export interface GeminiOptions {
  apiKey: string;
  model?: string;
  /**
   * Internal "thinking": `off` (2.5: thinkingBudget 0), `low` (3.x: thinkingLevel low) or `default`.
   * Thinking tokens share the output budget, so long thinking can truncate the JSON answer.
   */
  thinking?: "off" | "low" | "default";
  /**
   * Image token budget. `medium` (default) ≈ 530 tokens per photo vs ≈ 1 080 at full resolution,
   * with identical labels on the Celaya sample (bench 8-dic). `low` ≈ 260 tokens.
   */
  mediaResolution?: "low" | "medium" | "high" | "default";
  /** Enforce the JSON schema natively (responseJsonSchema) and drop it from the prompt. Default true. */
  nativeSchema?: boolean;
  maxOutputTokens?: number;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Google AI Studio (free tier, no card) — Stage 1 primary (§4.5.1). Uses native structured output
 * (`responseJsonSchema`), so the schema no longer travels in the prompt; the answer is still
 * coerced/validated with Zod. Stable system prompt first → implicit prefix caching on repeat calls.
 * Free-tier prompts may be reviewed by Google: never send PII or exact GPS here.
 */
export class GeminiProvider implements AIProvider {
  readonly id: string;
  readonly family: "google" | "google-gemma";
  readonly supportsImages = true;
  readonly costPerCallUsd = 0;
  private readonly opts: Required<GeminiOptions>;

  constructor(opts: GeminiOptions) {
    this.opts = {
      apiKey: opts.apiKey,
      model: opts.model ?? "gemini-2.5-flash",
      thinking: opts.thinking ?? "low",
      mediaResolution: opts.mediaResolution ?? "medium",
      nativeSchema: opts.nativeSchema ?? true,
      maxOutputTokens: opts.maxOutputTokens ?? 2048,
      baseUrl: opts.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta",
      fetchImpl: opts.fetchImpl ?? fetch,
    };
    this.id = `gemini:${this.opts.model}`;
    this.family = this.opts.model.startsWith("gemma") ? "google-gemma" : "google";
  }

  private thinkingConfig(): Record<string, unknown> {
    // Gemma rejects thinkingConfig (HTTP 400).
    if (this.opts.thinking === "default" || this.opts.model.startsWith("gemma")) return {};
    const is25 = this.opts.model.startsWith("gemini-2.5");
    if (is25) return { thinkingConfig: { thinkingBudget: this.opts.thinking === "off" ? 0 : 512 } };
    return { thinkingConfig: { thinkingLevel: this.opts.thinking === "off" ? "minimal" : "low" } };
  }

  async classify(input: BlindClassifyInput, opts: { signal: AbortSignal }): Promise<ProviderVerdict> {
    const started = performance.now();
    const hasImage = !!input.imageBytes;
    const base = buildSystemPrompt({ includeSchema: !this.opts.nativeSchema });
    const system = input.candidateSubtipos?.length ? `${base}\n\n${buildContrastivePrompt(input.candidateSubtipos)}` : base;
    const parts: unknown[] = [];
    if (input.imageBytes) {
      parts.push({ inline_data: { mime_type: input.mimeType ?? "image/jpeg", data: toBase64(input.imageBytes) } });
    }
    parts.push({ text: buildUserText({ ...input, hasImage }) });
    const json = (await postJson(
      this.id,
      `${this.opts.baseUrl}/models/${encodeURIComponent(this.opts.model)}:generateContent`,
      { "x-goog-api-key": this.opts.apiKey },
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.1,
          maxOutputTokens: this.opts.maxOutputTokens,
          ...(this.opts.nativeSchema ? { responseJsonSchema: buildResponseJsonSchema() } : {}),
          ...(hasImage && this.opts.mediaResolution !== "default" ? { mediaResolution: `MEDIA_RESOLUTION_${this.opts.mediaResolution.toUpperCase()}` } : {}),
          ...this.thinkingConfig(),
        },
      },
      opts.signal,
      this.opts.fetchImpl,
    )) as {
      candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
      promptFeedback?: { blockReason?: string };
    };
    if (json.promptFeedback?.blockReason) throw new ProviderError(this.id, "REFUSAL", `Blocked: ${json.promptFeedback.blockReason}`);
    const text = (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    try {
      const classification = coerceClassification(extractJsonObject(text));
      return { providerId: this.id, family: this.family, classification, latencyMs: Math.round(performance.now() - started) };
    } catch (err) {
      if (err instanceof InvalidProviderOutputError) throw new ProviderError(this.id, "INVALID_JSON", err.message);
      throw err;
    }
  }
}
