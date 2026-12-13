import { ProviderError, postJson, toBase64, type SpeechToText } from "./base.ts";

export interface GeminiSpeechToTextOptions {
  apiKey: string;
  model?: string;
  /** Tried in order when the previous one is overloaded, rate-limited or slow. */
  fallbackModels?: string[];
  /** Per-model wait before moving on. Default 50 s (Gemini audio can take ~45 s at peak). */
  perModelTimeoutMs?: number;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Voice notes → text with Gemini (AI Studio free tier), used when no Groq Whisper key exists.
 * Audio goes inline (voice notes are ≤ 15 s, well under the 20 MB inline limit).
 */
export class GeminiSpeechToText implements SpeechToText {
  readonly id: string;
  private readonly opts: Required<GeminiSpeechToTextOptions>;

  constructor(opts: GeminiSpeechToTextOptions) {
    this.opts = {
      apiKey: opts.apiKey,
      model: opts.model ?? "gemini-2.5-flash",
      fallbackModels: opts.fallbackModels ?? ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"],
      perModelTimeoutMs: opts.perModelTimeoutMs ?? 50_000,
      baseUrl: opts.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta",
      fetchImpl: opts.fetchImpl ?? fetch,
    };
    this.id = `gemini-stt:${this.opts.model}`;
  }

  async transcribe(audio: Uint8Array, mimeType: string, opts: { signal: AbortSignal }): Promise<string> {
    const models = [...new Set([this.opts.model, ...this.opts.fallbackModels])];
    let last: unknown = null;
    for (const model of models) {
      if (opts.signal.aborted) break;
      try {
        return await this.once(model, audio, mimeType, AbortSignal.any([opts.signal, AbortSignal.timeout(this.opts.perModelTimeoutMs)]));
      } catch (err) {
        last = err;
        // Only transient trouble moves to the next model; a bad request would fail everywhere.
        if (!(err instanceof ProviderError) || !["OVERLOADED", "RATE_LIMIT", "TIMEOUT"].includes(err.code)) throw err;
      }
    }
    throw last instanceof ProviderError ? last : new ProviderError(this.id, "TIMEOUT", "No transcription model answered");
  }

  private async once(model: string, audio: Uint8Array, mimeType: string, signal: AbortSignal): Promise<string> {
    // Browsers report "audio/webm;codecs=opus"; Gemini wants the bare type.
    const mime = (mimeType.split(";")[0] || "audio/webm").trim();
    const json = (await postJson(
      this.id,
      `${this.opts.baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
      { "x-goog-api-key": this.opts.apiKey },
      {
        contents: [{
          role: "user",
          parts: [
            { inline_data: { mime_type: mime, data: toBase64(audio) } },
            { text: "Transcribe literalmente esta nota de voz en español de México. Responde solo con el texto dicho, sin comillas ni comentarios. Si no se entiende nada, responde vacío." },
          ],
        }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 400,
          thinkingConfig: model.startsWith("gemini-2.5") ? { thinkingBudget: 0 } : { thinkingLevel: "minimal" },
        },
      },
      signal,
      this.opts.fetchImpl,
    )) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; promptFeedback?: { blockReason?: string } };
    if (json.promptFeedback?.blockReason) throw new ProviderError(this.id, "REFUSAL", "Blocked");
    return (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim().replace(/^["“]|["”]$/g, "");
  }
}
