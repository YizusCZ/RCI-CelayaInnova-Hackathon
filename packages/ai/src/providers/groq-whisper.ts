import { ProviderError, type SpeechToText } from "./base.ts";

export interface GroqWhisperOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/** Groq Whisper (free tier) speech-to-text for AUDIO_ONLY / voice notes, Spanish (§4.5.1). */
export class GroqWhisper implements SpeechToText {
  readonly id: string;
  private readonly opts: Required<GroqWhisperOptions>;

  constructor(opts: GroqWhisperOptions) {
    this.opts = {
      apiKey: opts.apiKey,
      model: opts.model ?? "whisper-large-v3-turbo",
      baseUrl: opts.baseUrl ?? "https://api.groq.com/openai/v1",
      fetchImpl: opts.fetchImpl ?? fetch,
    };
    this.id = `groq-whisper:${this.opts.model}`;
  }

  async transcribe(audio: Uint8Array, mimeType: string, opts: { signal: AbortSignal }): Promise<string> {
    const ext = mimeType.includes("webm") ? "webm" : mimeType.includes("ogg") ? "ogg" : mimeType.includes("wav") ? "wav" : "m4a";
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), `nota.${ext}`);
    form.append("model", this.opts.model);
    form.append("language", "es");
    form.append("response_format", "json");
    let res: Response;
    try {
      res = await this.opts.fetchImpl(`${this.opts.baseUrl}/audio/transcriptions`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.opts.apiKey}` },
        body: form,
        signal: opts.signal,
      });
    } catch {
      throw new ProviderError(this.id, "TIMEOUT", "Whisper request failed");
    }
    if (res.status === 429) throw new ProviderError(this.id, "RATE_LIMIT", "Whisper rate limit", 429);
    if (!res.ok) throw new ProviderError(this.id, "HTTP", `Whisper HTTP ${res.status}`, res.status);
    const json = (await res.json()) as { text?: unknown };
    return typeof json.text === "string" ? json.text.trim() : "";
  }
}
