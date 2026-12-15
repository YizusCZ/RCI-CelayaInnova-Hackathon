import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openDatabase } from "../db.ts";
import { DbRateLimiter, contactKey, openContact, sealContact } from "../security.ts";

describe("@celaya/api — shared rate limits and sealed contact", () => {
  it("two instances sharing one database share the same budget", () => {
    const db = openDatabase(":memory:");
    let t = 1_000_000;
    const a = new DbRateLimiter(db, "report", [{ windowMs: 60_000, max: 2 }], () => t);
    const b = new DbRateLimiter(db, "report", [{ windowMs: 60_000, max: 2 }], () => t);
    assert.equal(a.check("inst-1"), 0);
    assert.equal(b.check("inst-1"), 0);
    assert.ok(a.check("inst-1") > 0, "third hit refused, whichever instance gets it");
    assert.equal(b.check("inst-2"), 0, "other keys unaffected");
    t += 61_000;
    assert.equal(a.check("inst-1"), 0, "window slides");
    a.prune();
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM rate_hits WHERE key = 'report:inst-1'").get() as { n: number }).n, 1);
  });

  it("sealed contact opens only with the same key and report id", () => {
    const k = contactKey("x".repeat(40));
    const sealed = sealContact(k, "rep_1", { telefono: "4611234567" });
    assert.ok(!sealed.includes("4611"));
    assert.deepEqual(openContact(k, "rep_1", sealed), { telefono: "4611234567" });
    assert.equal(openContact(k, "rep_2", sealed), null, "bound to its report");
    assert.equal(openContact(contactKey("y".repeat(40)), "rep_1", sealed), null, "other secret cannot read it");
  });
});
