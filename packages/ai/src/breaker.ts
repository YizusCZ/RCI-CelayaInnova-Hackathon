import type { ProviderErrorCode } from "./providers/base.ts";

/**
 * Circuit breaker port (§4.5.3 rule 4). The in-memory implementation serves a single Node process;
 * the API can plug a DB-backed `provider_health` table so all instances share it.
 */
export interface ProviderHealth {
  isOpen(providerId: string): boolean;
  recordFailure(providerId: string, code: ProviderErrorCode, retryAfterMs?: number | null): void;
  recordSuccess(providerId: string): void;
  snapshot(): Record<string, { openUntil: number; failures: number }>;
}

export class MemoryProviderHealth implements ProviderHealth {
  private readonly state = new Map<string, { openUntil: number; failures: number }>();
  private readonly openMs: number;
  private readonly overloadMs: number;
  private readonly now: () => number;

  // Erasable syntax only (Node strip-types): no constructor parameter properties.
  constructor(openMs = 90_000, now: () => number = Date.now, overloadMs = 15_000) {
    this.openMs = openMs;
    this.now = now;
    this.overloadMs = overloadMs;
  }

  isOpen(providerId: string): boolean {
    return (this.state.get(providerId)?.openUntil ?? 0) > this.now();
  }

  recordFailure(providerId: string, code: ProviderErrorCode, retryAfterMs?: number | null): void {
    const s = this.state.get(providerId) ?? { openUntil: 0, failures: 0 };
    s.failures += 1;
    // "High demand" 503s are intermittent (bench 8-dic: same photo succeeds seconds later): short pause only.
    if (code === "OVERLOADED") {
      s.openUntil = this.now() + this.overloadMs;
      s.failures = 0;
      this.state.set(providerId, s);
      return;
    }
    // Rate limits / server errors open the circuit immediately; flaky JSON needs 3 strikes.
    if (code === "RATE_LIMIT" || code === "HTTP" || code === "CONFIG" || s.failures >= 3) {
      // Honor Retry-After (e.g. OpenCode free quota: hours), capped at 6 h.
      const wait = retryAfterMs && retryAfterMs > this.openMs ? Math.min(retryAfterMs, 6 * 3600_000) : this.openMs;
      s.openUntil = this.now() + wait;
      s.failures = 0;
    }
    this.state.set(providerId, s);
  }

  recordSuccess(providerId: string): void {
    this.state.set(providerId, { openUntil: 0, failures: 0 });
  }

  snapshot(): Record<string, { openUntil: number; failures: number }> {
    return Object.fromEntries([...this.state.entries()].map(([k, v]) => [k, { ...v }]));
  }
}
