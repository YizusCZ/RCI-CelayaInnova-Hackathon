import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../db.ts";

/**
 * Repositorio propio de evidencias (SIAC no recibe fotos ni coordenadas, H10).
 *
 * - Direccionado por contenido: cada foto se guarda UNA vez por su SHA-256, aunque llegue en
 *   reintentos del outbox, reenvíos o reportes repetidos. El token público de la ficha (/e/:token)
 *   solo apunta al hash; nunca se expone el hash como URL adivinable.
 * - Respaldo: SQLite (por defecto, cero infraestructura) o carpeta en disco (`EVIDENCE_DIR`), que puede
 *   montarse en un servidor municipal o un bucket sincronizado.
 * - Lectura compatible con la tabla `evidence` previa (bytes por token).
 */
export interface StoredMedia {
  sha256: string;
  mime: string;
  bytes: Uint8Array;
}

export class MediaRepository {
  private readonly db: Db;
  private readonly dir: string | null;

  constructor(db: Db, opts: { dir?: string | null } = {}) {
    this.db = db;
    this.dir = opts.dir ?? null;
    if (this.dir) mkdirSync(this.dir, { recursive: true });
  }

  get backend(): "sqlite" | "fs" {
    return this.dir ? "fs" : "sqlite";
  }

  private filePath(sha256: string): string {
    return join(this.dir as string, sha256.slice(0, 2), sha256);
  }

  /** Stores the bytes (once per hash) and links the public evidence token to them. */
  put(token: string, bytes: Uint8Array, mime: string, at: string): { sha256: string; deduplicated: boolean } {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const known = this.db.prepare("SELECT 1 FROM media WHERE sha256 = ?").get(sha256);
    if (!known) {
      if (this.dir) {
        const path = this.filePath(sha256);
        mkdirSync(join(this.dir, sha256.slice(0, 2)), { recursive: true });
        if (!existsSync(path)) writeFileSync(path, bytes);
      }
      this.db
        .prepare("INSERT OR IGNORE INTO media (sha256, mime, size, bytes, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(sha256, mime, bytes.byteLength, this.dir ? null : bytes, at);
    }
    this.db.prepare("INSERT OR IGNORE INTO evidence_media (token, sha256) VALUES (?, ?)").run(token, sha256);
    return { sha256, deduplicated: !!known };
  }

  has(token: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM evidence_media WHERE token = ?").get(token) || !!this.db.prepare("SELECT 1 FROM evidence WHERE token = ?").get(token);
  }

  get(token: string): StoredMedia | undefined {
    const row = this.db
      .prepare("SELECT m.sha256 AS sha256, m.mime AS mime, m.bytes AS bytes FROM evidence_media e JOIN media m ON m.sha256 = e.sha256 WHERE e.token = ?")
      .get(token) as { sha256: string; mime: string; bytes: Uint8Array | null } | undefined;
    if (row) {
      if (row.bytes) return { sha256: row.sha256, mime: row.mime, bytes: row.bytes };
      if (this.dir && existsSync(this.filePath(row.sha256))) return { sha256: row.sha256, mime: row.mime, bytes: new Uint8Array(readFileSync(this.filePath(row.sha256))) };
      return undefined;
    }
    const legacy = this.db.prepare("SELECT mime, bytes FROM evidence WHERE token = ?").get(token) as { mime: string; bytes: Uint8Array } | undefined;
    if (!legacy) return undefined;
    return { sha256: createHash("sha256").update(legacy.bytes).digest("hex"), mime: legacy.mime, bytes: legacy.bytes };
  }

  stats(): { files: number; bytes: number; links: number } {
    const m = this.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM media").get() as { n: number; b: number };
    const l = this.db.prepare("SELECT COUNT(*) AS n FROM evidence_media").get() as { n: number };
    return { files: Number(m.n), bytes: Number(m.b), links: Number(l.n) };
  }
}
