import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { openDatabase } from "../../../api/src/db.ts";
import { mergeAttached } from "../merge.ts";

const report = (id: string, folio: number | null, estado: string, updated: string) => ({
  id, folio, estado, updated,
});

function insertReport(db: ReturnType<typeof openDatabase>, r: ReturnType<typeof report>): void {
  const cols = (db.prepare("PRAGMA table_info(reports)").all() as Array<{ name: string; notnull: number; dflt_value: unknown }>);
  const values: Record<string, unknown> = { id: r.id, folio: r.folio, estado: r.estado, updated_at: r.updated, created_at: r.updated, captured_at: r.updated };
  const names = cols.filter((c) => c.name in values || (c.notnull && c.dflt_value === null)).map((c) => c.name);
  const fill = (n: string, type: string) => (n in values ? values[n] : /INT|REAL/i.test(type) ? 0 : `${n}-${r.id}`);
  const types = Object.fromEntries((db.prepare("PRAGMA table_info(reports)").all() as Array<{ name: string; type: string }>).map((c) => [c.name, c.type]));
  db.prepare(`INSERT INTO reports (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...names.map((n) => fill(n, types[n]!) as never));
}

describe("cloud snapshot merge", () => {
  it("combines reports and events written by two instances without duplicates or folio clobbering", () => {
    const dir = join(tmpdir(), `merge-${process.pid}`);
    rmSync(dir, { recursive: true, force: true });
    const a = openDatabase(join(dir, "a.db"));
    const bPath = join(dir, "b.db");
    const b = openDatabase(bPath);
    insertReport(a, report("rep_shared", 900001, "RECIBIDO", "2026-12-12T10:00:00Z"));
    insertReport(b, report("rep_shared", 900001, "RESUELTO", "2026-12-12T11:00:00Z")); // newer on B
    insertReport(a, report("rep_only_a", 900002, "RECIBIDO", "2026-12-12T10:05:00Z"));
    insertReport(b, report("rep_only_b", 900003, "RECIBIDO", "2026-12-12T10:06:00Z"));
    insertReport(b, report("rep_clash", 900002, "RECIBIDO", "2026-12-12T10:07:00Z")); // same folio as A's row
    for (const db of [a, b]) db.prepare("INSERT INTO report_events (report_id, paso, fuente, at) VALUES ('rep_shared','RECIBIDO','APP','t1')").run();
    b.prepare("INSERT INTO report_events (report_id, paso, fuente, at) VALUES ('rep_shared','RESUELTO','SIAC','t2')").run();
    b.close();

    a.exec(`ATTACH DATABASE '${bPath}' AS remote`);
    mergeAttached(a, "remote");
    mergeAttached(a, "remote"); // idempotent
    a.exec("DETACH DATABASE remote");

    const rows = a.prepare("SELECT id, folio, estado FROM reports ORDER BY id").all() as Array<{ id: string; folio: number; estado: string }>;
    assert.deepEqual(rows.map((r) => r.id), ["rep_only_a", "rep_only_b", "rep_shared"]);
    assert.equal(rows.find((r) => r.id === "rep_shared")!.estado, "RESUELTO");
    assert.equal(rows.find((r) => r.id === "rep_only_a")!.folio, 900002);
    const events = a.prepare("SELECT paso FROM report_events ORDER BY at").all() as Array<{ paso: string }>;
    assert.deepEqual(events.map((e) => e.paso), ["RECIBIDO", "RESUELTO"]);
    a.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
