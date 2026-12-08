import type { Db } from "../db.ts";

/** Expo Push ($0, no card). Sends to the report owner and every supporter with a push token. */
export class PushService {
  private readonly db: Db;
  private readonly fetchImpl: typeof fetch;
  private readonly enabled: boolean;
  readonly sent: { to: string; title: string; body: string }[] = [];

  constructor(db: Db, opts: { fetchImpl?: typeof fetch; enabled?: boolean } = {}) {
    this.db = db;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.enabled = opts.enabled ?? true;
  }

  async notifyReport(reportId: string, title: string, body: string): Promise<void> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT i.expo_push_token AS token FROM installs i
         WHERE i.expo_push_token IS NOT NULL AND (
           i.id = (SELECT install_id FROM reports WHERE id = ?)
           OR i.id IN (SELECT install_id FROM supporters WHERE report_id = ?))`,
      )
      .all(reportId, reportId) as { token: string }[];
    const messages = rows
      .map((r) => r.token)
      .filter((t) => /^Expo(nent)?PushToken\[.+\]$/.test(t))
      .map((to) => ({ to, title, body, sound: "default", data: { reportId } }));
    for (const m of messages) this.sent.push({ to: m.to, title, body });
    if (!this.enabled || messages.length === 0) return;
    try {
      await this.fetchImpl("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(messages),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // Push is best-effort; the timeline is always available via GET /v1/reports/:id.
    }
  }
}
