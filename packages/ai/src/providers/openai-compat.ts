import type { BlindClassifyInput, ModelFamily, ProviderVerdict } from "@celaya/contracts";
import { InvalidProviderOutputError, coerceClassification, extractJsonObject } from "../normalize.ts";
import { buildContrastivePrompt, buildSystemPrompt, buildUserText } from "../prompt.ts";
import { ProviderError, postJson, toBase64, type AIProvider } from "./base.ts";

export interface OpenAICompatOptions {
  id: string;
  family: ModelFamily;
  baseUrl: string;
  apiKey: string;
  model: string;
  supportsImages?: boolean;
  /** Some free endpoints reject `response_format`; disable to rely on prompt + coercion. */
  jsonMode?: boolean;
  extraHeaders?: Record<string, string>;
  /** Extra provider-specific body fields (e.g. `reasoning_effort`). */
  extraBody?: Record<string, unknown>;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
  costPerCallUsd?: number;
}

/**
 * Chat Completions client for every OpenAI-compatible $0 endpoint (§4.5.1): Groq (Llama Vision),
 * Mistral (Pixtral), OpenRouter `:free`, and self-hosted vLLM/Ollama (Nivel 2) or enterprise (Nivel 3).
 */
export class OpenAICompatProvider implements AIProvider {
  readonly id: string;
  readonly family: ModelFamily;
  readonly supportsImages: boolean;
  readonly costPerCallUsd: number;
  private readonly opts: OpenAICompatOptions;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAICompatOptions) {
    this.opts = opts;
    this.id = opts.id;
    this.family = opts.family;
    this.supportsImages = opts.supportsImages ?? true;
    this.costPerCallUsd = opts.costPerCallUsd ?? 0;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async classify(input: BlindClassifyInput, opts: { signal: AbortSignal }): Promise<ProviderVerdict> {
    const started = performance.now();
    const hasImage = !!input.imageBytes && this.supportsImages;
    const system = input.candidateSubtipos?.length
      ? `${buildSystemPrompt()}\n\n${buildContrastivePrompt(input.candidateSubtipos)}`
      : buildSystemPrompt();
    const userParts: unknown[] = [{ type: "text", text: buildUserText({ ...input, hasImage }) }];
    if (hasImage && input.imageBytes) {
      userParts.push({
        type: "image_url",
        image_url: { url: `data:${input.mimeType ?? "image/jpeg"};base64,${toBase64(input.imageBytes)}` },
      });
    }
    const body: Record<string, unknown> = {
      model: this.opts.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: userParts },
      ],
      max_tokens: this.opts.maxTokens ?? 1400,
      temperature: 0.1,
      ...(this.opts.extraBody ?? {}),
    };
    if (this.opts.jsonMode !== false) body.response_format = { type: "json_object" };
    const json = (await postJson(
      this.id,
      `${this.opts.baseUrl.replace(/\/$/, "")}/chat/completions`,
      { authorization: `Bearer ${this.opts.apiKey}`, ...(this.opts.extraHeaders ?? {}) },
      body,
      opts.signal,
      this.fetchImpl,
    )) as { choices?: { message?: { content?: unknown; refusal?: unknown } }[] };
    const msg = json.choices?.[0]?.message;
    if (msg?.refusal) throw new ProviderError(this.id, "REFUSAL", "Provider refused");
    const content = typeof msg?.content === "string" ? msg.content : "";
    try {
      const classification = coerceClassification(extractJsonObject(content));
      return { providerId: this.id, family: this.family, classification, latencyMs: Math.round(performance.now() - started) };
    } catch (err) {
      if (err instanceof InvalidProviderOutputError) throw new ProviderError(this.id, "INVALID_JSON", err.message);
      throw err;
    }
  }
}
