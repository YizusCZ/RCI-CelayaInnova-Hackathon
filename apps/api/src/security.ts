import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/**
 * Anonymous installation identity (§4.4.3): token = base64url(installId.issuedAt).HMAC_SHA256.
 * No account, phone or e-mail is ever required.
 */
export function issueInstallToken(secret: string, installId = randomUUID(), issuedAt = new Date().toISOString()): { installId: string; installToken: string; issuedAt: string } {
  const payload = Buffer.from(`${installId}.${issuedAt}`).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return { installId, installToken: `${payload}.${sig}`, issuedAt };
}

export function verifyInstallToken(secret: string, token: string | null | undefined): string | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", secret).update(payload).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const decoded = Buffer.from(payload, "base64url").toString("utf8");
  const installId = decoded.slice(0, decoded.indexOf("."));
  return /^[0-9a-f-]{36}$/i.test(installId) ? installId : null;
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** 128-bit opaque token, 22 base64url chars (§5.3 ficha `/e/:token`). */
export function evidenceToken(): string {
  return randomBytes(16).toString("base64url");
}

export function reportId(): string {
  return `rep_${randomBytes(8).toString("hex")}`;
}

/** Sliding-window rate limiter keyed by installId (§4.4.3 rule 2). In-memory per process. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly rules: ReadonlyArray<{ windowMs: number; max: number }>;
  private readonly now: () => number;

  constructor(rules: ReadonlyArray<{ windowMs: number; max: number }>, now: () => number = Date.now) {
    this.rules = rules;
    this.now = now;
  }

  /** Returns seconds to wait, or 0 when the hit is allowed (and recorded). */
  check(key: string, multiplier = 1): number {
    const t = this.now();
    const longest = Math.max(...this.rules.map((r) => r.windowMs));
    const list = (this.hits.get(key) ?? []).filter((x) => t - x < longest);
    for (const rule of this.rules) {
      const inWindow = list.filter((x) => t - x < rule.windowMs);
      if (inWindow.length >= rule.max * multiplier) {
        const oldest = inWindow[0] ?? t;
        return Math.max(1, Math.ceil((rule.windowMs - (t - oldest)) / 1000));
      }
    }
    list.push(t);
    this.hits.set(key, list);
    return 0;
  }
}

/**
 * Same rules as RateLimiter, but the hits live in the database (`rate_hits`), so every instance
 * behind the load balancer counts against the same budget. Old hits are pruned by `prune()`.
 */
export class DbRateLimiter {
  private readonly db: DatabaseSync;
  private readonly rules: ReadonlyArray<{ windowMs: number; max: number }>;
  private readonly now: () => number;
  private readonly prefix: string;

  constructor(db: DatabaseSync, prefix: string, rules: ReadonlyArray<{ windowMs: number; max: number }>, now: () => number = Date.now) {
    this.db = db;
    this.prefix = prefix;
    this.rules = rules;
    this.now = now;
  }

  /** Returns seconds to wait, or 0 when the hit is allowed (and recorded). */
  check(key: string, multiplier = 1): number {
    const t = this.now();
    const k = `${this.prefix}:${key}`;
    for (const rule of this.rules) {
      const row = this.db.prepare("SELECT COUNT(*) AS n, MIN(at) AS oldest FROM rate_hits WHERE key = ? AND at > ?").get(k, t - rule.windowMs) as { n: number; oldest: number | null };
      if (Number(row.n) >= rule.max * multiplier) {
        const oldest = Number(row.oldest ?? t);
        return Math.max(1, Math.ceil((rule.windowMs - (t - oldest)) / 1000));
      }
    }
    this.db.prepare("INSERT INTO rate_hits (key, at) VALUES (?, ?)").run(k, t);
    return 0;
  }

  prune(): void {
    const longest = Math.max(...this.rules.map((r) => r.windowMs));
    this.db.prepare("DELETE FROM rate_hits WHERE key LIKE ? AND at < ?").run(`${this.prefix}:%`, this.now() - longest);
  }
}

/** 256-bit key for citizen contact data, derived from the server secret (never stored). */
export function contactKey(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "celaya-reporta", "ephemeral-contact-v1", 32));
}

/** AES-256-GCM: iv.tag.ciphertext (base64url). The report id is bound as AAD so a blob cannot be moved. */
export function sealContact(key: Buffer, reportIdValue: string, value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(reportIdValue));
  const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
}

export function openContact<T>(key: Buffer, reportIdValue: string, sealed: string | null | undefined): T | null {
  if (!sealed) return null;
  try {
    const [iv, tag, body] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
    if (!iv || !tag || !body) return null;
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAAD(Buffer.from(reportIdValue));
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString("utf8")) as T;
  } catch {
    return null;
  }
}
