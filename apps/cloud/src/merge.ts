import type { DatabaseSync } from "node:sqlite";

const q = (id: string): string => `"${id.replaceAll('"', '""')}"`;

/**
 * Merges the database attached as `alias` into `main` (same schema). Used when two serverless instances
 * wrote to their own copies: rows are matched by primary key and the newer `updated_at` wins; tables keyed
 * by an autoincrement `id` (event logs) are merged by content, so the same event is never duplicated.
 * Rows that would break another UNIQUE constraint (e.g. a folio already taken) are skipped, never replaced.
 */
export function mergeAttached(db: DatabaseSync, alias: string): { inserted: number; updated: number } {
  let inserted = 0;
  let updated = 0;
  const tables = db
    .prepare(`SELECT name FROM ${q(alias)}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
    .all() as Array<{ name: string }>;
  db.exec("BEGIN");
  try {
    for (const { name } of tables) {
      const cols = db.prepare(`PRAGMA main.table_info(${q(name)})`).all() as Array<{ name: string; type: string; pk: number }>;
      if (cols.length === 0) continue;
      const remoteCols = new Set((db.prepare(`PRAGMA ${q(alias)}.table_info(${q(name)})`).all() as Array<{ name: string }>).map((c) => c.name));
      const shared = cols.filter((c) => remoteCols.has(c.name));
      const pk = shared.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
      const t = `main.${q(name)}`;
      const r = `${q(alias)}.${q(name)}`;
      const autoId = pk.length === 1 && pk[0] === "id" && /INT/i.test(shared.find((c) => c.name === "id")!.type);

      if (pk.length === 0 || autoId) {
        const data = shared.map((c) => c.name).filter((c) => c !== "id");
        const exists = db.prepare(`SELECT 1 FROM ${t} WHERE ${data.map((c) => `${q(c)} IS ?`).join(" AND ")} LIMIT 1`);
        const insert = db.prepare(`INSERT INTO ${t} (${data.map(q).join(", ")}) VALUES (${data.map(() => "?").join(", ")})`);
        for (const row of db.prepare(`SELECT ${data.map(q).join(", ")} FROM ${r}`).iterate() as Iterable<Record<string, never>>) {
          const values = data.map((c) => row[c]!);
          if (exists.get(...values)) continue;
          try {
            insert.run(...values);
            inserted++;
          } catch {
            /* violates another UNIQUE (dedupe_key): already merged */
          }
        }
        continue;
      }

      const hasUpdated = shared.some((c) => c.name === "updated_at");
      const where = pk.map((c) => `${q(c)} = ?`).join(" AND ");
      const local = db.prepare(`SELECT ${hasUpdated ? "updated_at" : "1"} AS u FROM ${t} WHERE ${where}`);
      const full = db.prepare(`SELECT ${shared.map((c) => q(c.name)).join(", ")} FROM ${r} WHERE ${where}`);
      const insert = db.prepare(`INSERT INTO ${t} (${shared.map((c) => q(c.name)).join(", ")}) VALUES (${shared.map(() => "?").join(", ")})`);
      const nonPk = shared.map((c) => c.name).filter((c) => !pk.includes(c));
      const update = nonPk.length
        ? db.prepare(`UPDATE ${t} SET ${nonPk.map((c) => `${q(c)} = ?`).join(", ")} WHERE ${where}`)
        : null;
      // Keys first (cheap): photo blobs are only read for rows that are actually missing or newer.
      const keys = db.prepare(`SELECT ${[...pk, ...(hasUpdated ? ["updated_at"] : [])].map(q).join(", ")} FROM ${r}`).all() as Array<Record<string, never>>;
      for (const key of keys) {
        const pkValues = pk.map((c) => key[c]!);
        const mine = local.get(...pkValues) as { u: string } | undefined;
        if (mine && !(hasUpdated && String(key.updated_at) > String(mine.u))) continue;
        const row = full.get(...pkValues) as Record<string, never>;
        try {
          if (!mine) {
            insert.run(...shared.map((c) => row[c.name]!));
            inserted++;
          } else if (update) {
            update.run(...nonPk.map((c) => row[c]!), ...pkValues);
            updated++;
          }
        } catch {
          /* would collide on another UNIQUE column: keep the local row */
        }
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return { inserted, updated };
}
