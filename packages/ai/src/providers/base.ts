import type { BlindClassifyInput, ModelFamily, ProviderVerdict } from "@celaya/contracts";

/** OVERLOADED = transient 5xx ("high demand"): worth one quick retry and only a short cooldown. */
export type ProviderErrorCode = "TIMEOUT" | "RATE_LIMIT" | "OVERLOADED" | "HTTP" | "INVALID_JSON" | "REFUSAL" | "CONFIG";

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly providerId: string;
  readonly status: number | null;
  /** Server-advised wait (Retry-After), used to keep the circuit open as long as the provider asks. */
  readonly retryAfterMs: number | null;
  constructor(providerId: string, code: ProviderErrorCode, message: string, status: number | null = null, retryAfterMs: number | null = null) {
    super(message);
    this.name = "ProviderError";
    this.providerId = providerId;
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** AIProvider port (§4.4.2). Stage 2/3 receive the SAME blind input as Stage 1, never its prediction. */
export interface AIProvider {
  readonly id: string;
  readonly family: ModelFamily;
  readonly supportsImages: boolean;
  readonly costPerCallUsd: number;
  classify(input: BlindClassifyInput, opts: { signal: AbortSignal; systemPrompt?: string }): Promise<ProviderVerdict>;
}

export interface SpeechToText {
  readonly id: string;
  transcribe(audio: Uint8Array, mimeType: string, opts: { signal: AbortSignal }): Promise<string>;
}

export function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

/** Maps fetch/HTTP failures to ProviderError codes used by the circuit breaker. */
export async function postJson(
  providerId: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new ProviderError(providerId, "TIMEOUT", "Provider timed out");
    throw new ProviderError(providerId, "HTTP", "Network error calling provider");
  }
  if (res.status === 429) {
    const ra = Number(res.headers.get("retry-after"));
    throw new ProviderError(providerId, "RATE_LIMIT", "Provider rate limit (429)", 429, Number.isFinite(ra) && ra > 0 ? ra * 1000 : null);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) {
      throw new ProviderError(providerId, "OVERLOADED", `Provider HTTP ${res.status}: ${text.slice(0, 160)}`, res.status);
    }
    throw new ProviderError(providerId, "HTTP", `Provider HTTP ${res.status}: ${text.slice(0, 160)}`, res.status);
  }
  return res.json();
}
