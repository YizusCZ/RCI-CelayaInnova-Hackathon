import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve } from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { MockGateway } from "@celaya/siac-gateway";
import { createApp, type AppEnv } from "../api/src/app.ts";
import { mergeAttached } from "./src/merge.ts";

/**
 * Cloud entrypoint (Vercel container / any Docker host): API + PWA in one process, no PC needed.
 *
 * Containers are stateless and scale to zero, so the SQLite file (reports, photos, events) lives in /tmp
 * and is snapshotted to Vercel Blob after every write; a cold start restores the latest snapshot first.
 * Without BLOB_READ_WRITE_TOKEN it still runs, keeping data only while the instance is warm.
 */
const ROOT = resolve(import.meta.dirname, "../..");
if (existsSync(resolve(ROOT, ".env"))) process.loadEnvFile(resolve(ROOT, ".env"));

const env = process.env as AppEnv & Record<string, string | undefined>;
const DB_PATH = env.CLOUD_DATABASE_PATH ?? "/tmp/celaya-reporta.db";
const WEB = resolve(ROOT, "apps/mobile/web");
const BLOB_TOKEN = env.BLOB_READ_WRITE_TOKEN?.trim() || "";
const BLOB_PATH = env.BLOB_SNAPSHOT_PATH ?? "snapshots/celaya-reporta.db";
const BLOB_API = env.VERCEL_BLOB_API_URL ?? "https://vercel.com/api/blob";
const storeId = BLOB_TOKEN.split("_")[3] ?? "";

const BLOB_URL = `https://${storeId.toLowerCase()}.private.blob.vercel-storage.com/${BLOB_PATH}?cache=0`;
let remoteEtag: string | null = null;

/** Latest snapshot from Blob; `null` when unchanged since `remoteEtag` (304) or absent. */
async function fetchSnapshot(conditional: boolean): Promise<{ bytes: Buffer; etag: string | null } | null> {
  const headers: Record<string, string> = { authorization: `Bearer ${BLOB_TOKEN}` };
  if (conditional && remoteEtag) headers["if-none-match"] = remoteEtag;
  const res = await fetch(BLOB_URL, { headers, signal: AbortSignal.timeout(15_000) });
  if (res.status === 304 || res.status === 404) return null;
  if (!res.ok) throw new Error(`snapshot GET ${res.status}`);
  return { bytes: Buffer.from(await res.arrayBuffer()), etag: res.headers.get("etag") };
}

if (BLOB_TOKEN && storeId) {
  try {
    const snap = await fetchSnapshot(false);
    if (snap) {
      writeFileSync(DB_PATH, snap.bytes);
      remoteEtag = snap.etag;
      console.log("cloud: snapshot restored");
    } else console.log("cloud: no snapshot yet, starting empty");
  } catch (err) {
    console.warn("cloud: snapshot restore error", err);
  }
}
const app = createApp({ ...env, DATABASE_PATH: DB_PATH });

// The mock SIAC keeps folios in memory: re-register the persisted ones so tracking and numbering survive cold starts.
function restoreMockFolios(): void {
  if (!(app.gateway instanceof MockGateway)) return;
  const rows = app.db.prepare("SELECT folio, created_at FROM reports WHERE folio IS NOT NULL").all() as Array<{ folio: number; created_at: string }>;
  app.gateway.restore(rows.map((r) => ({ folio: Number(r.folio), createdAt: Date.parse(r.created_at) })));
}
restoreMockFolios();

// ---- snapshots + cross-instance sync -------------------------------------------------------------
// Vercel may run several instances at once, each with its own /tmp copy. Before every save, and at most
// every PULL_EVERY ms before an API request, the instance pulls the shared snapshot (cheap 304 when nobody
// else wrote) and merges it, so all instances converge on the same reports.
const changes = app.db.prepare("SELECT total_changes() AS n");
const totalChanges = (): number => Number((changes.get() as { n: number }).n);
let savedChanges = totalChanges();
let snapshotTimer: NodeJS.Timeout | null = null;
let chain: Promise<unknown> = Promise.resolve();
let lastPull = Date.now();
const PULL_EVERY = Number(env.SNAPSHOT_PULL_MS ?? 2000);

/** Runs sync operations one at a time (the SQLite handle and the etag are shared state). */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

async function pullAndMerge(): Promise<void> {
  if (!BLOB_TOKEN) return;
  lastPull = Date.now();
  const snap = await fetchSnapshot(true);
  if (!snap) return;
  const file = `${DB_PATH}.remote`;
  writeFileSync(file, snap.bytes);
  try {
    app.db.exec(`ATTACH DATABASE '${file.replaceAll("'", "''")}' AS remote`);
    try {
      const { inserted, updated } = mergeAttached(app.db, "remote");
      if (inserted || updated) console.log(`cloud: merged snapshot (+${inserted}, ~${updated})`);
    } finally {
      app.db.exec("DETACH DATABASE remote");
    }
    remoteEtag = snap.etag;
    restoreMockFolios();
  } finally {
    unlinkSync(file);
  }
}

async function putSnapshot(): Promise<void> {
  const tmp = `${DB_PATH}.snap`;
  if (existsSync(tmp)) unlinkSync(tmp);
  app.db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
  try {
    const body = readFileSync(tmp);
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${BLOB_API}/?${new URLSearchParams({ pathname: BLOB_PATH })}`, {
        method: "PUT",
        body,
        headers: {
          authorization: `Bearer ${BLOB_TOKEN}`,
          "x-api-version": "13",
          "x-vercel-blob-store-id": storeId,
          "x-vercel-blob-access": "private",
          "x-add-random-suffix": "0",
          "x-allow-overwrite": "1",
          "x-content-type": "application/vnd.sqlite3",
          "x-content-length": String(body.byteLength),
          "x-cache-control-max-age": "60",
        },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        remoteEtag = ((await res.json()) as { etag?: string }).etag ?? null;
        return;
      }
      const detail = `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
      if (res.status < 500 || attempt >= 2) throw new Error(detail);
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}

async function saveSnapshot(): Promise<void> {
  if (!BLOB_TOKEN || totalChanges() === savedChanges) return;
  try {
    await pullAndMerge();
    const now = totalChanges();
    await putSnapshot();
    savedChanges = now;
  } catch (err) {
    console.warn("cloud: snapshot save failed", err);
  }
}

function scheduleSnapshot(delay = 800): void {
  if (!BLOB_TOKEN || snapshotTimer) return;
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null;
    void serial(saveSnapshot);
  }, delay);
}

async function flushSnapshot(): Promise<void> {
  if (snapshotTimer) {
    clearTimeout(snapshotTimer);
    snapshotTimer = null;
  }
  await serial(saveSnapshot);
}

/** Before serving an API request: catch up with writes made by other instances (throttled). */
async function freshen(): Promise<void> {
  if (!BLOB_TOKEN || Date.now() - lastPull < PULL_EVERY) return;
  await serial(pullAndMerge).catch((err) => console.warn("cloud: snapshot pull failed", err));
}

// ---- sweeper (commits orphan reports, polls status) ---------------------------------------------
const SWEEP_EVERY = Number(env.SWEEP_INTERVAL_MS ?? 5000);
let lastSweep = 0;
let sweeping = false;
function sweep(): void {
  if (sweeping || Date.now() - lastSweep < SWEEP_EVERY) return;
  sweeping = true;
  lastSweep = Date.now();
  app.service
    .sweep()
    .catch((err) => console.error("sweep failed", err))
    .finally(() => {
      sweeping = false;
      scheduleSnapshot();
    });
}
setInterval(sweep, SWEEP_EVERY).unref();

// ---- static PWA ------------------------------------------------------------------------------
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};
const staticCache = new Map<string, { etag: string; raw: Buffer; gz: Buffer | null }>();

function serveStatic(req: IncomingMessage, res: ServerResponse): void {
  const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  let file = resolve(WEB, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(WEB) || !existsSync(file) || statSync(file).isDirectory()) file = resolve(WEB, "index.html");
  let f = staticCache.get(file);
  if (!f) {
    const raw = readFileSync(file);
    const st = statSync(file);
    f = { etag: `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`, raw, gz: /\.(html|js|css|webmanifest|json|svg)$/.test(file) ? gzipSync(raw) : null };
    staticCache.set(file, f);
  }
  const headers: Record<string, string> = {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "cache-control": /\.(html|js|css|webmanifest)$/.test(file) ? "no-cache" : "public, max-age=604800",
    etag: f.etag,
    vary: "accept-encoding",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(self), microphone=(self), geolocation=(self)",
    // Only our own scripts run: an injected <script> or inline handler is refused by the browser.
    "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  };
  if (req.headers["if-none-match"] === f.etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const gzipOk = f.gz && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  if (gzipOk) headers["content-encoding"] = "gzip";
  res.writeHead(200, headers);
  res.end(gzipOk ? f.gz : f.raw);
}

// ---- API -------------------------------------------------------------------------------------
async function serveApi(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const proto = String(req.headers["x-forwarded-proto"] ?? "http").split(",")[0];
  const url = `${proto}://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  await freshen();
  const response = await app.handle(
    new Request(url, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}),
    } as RequestInit),
  );
  const headers: Record<string, string> = {};
  response.headers.forEach((v, k) => {
    headers[k] = v;
  });
  const body = Buffer.from(await response.arrayBuffer());
  // Persist before answering a write, so a scale-down right after the response cannot lose it.
  if (hasBody && response.status < 500) await flushSnapshot();
  res.writeHead(response.status, headers);
  res.end(body);
}

const server = createServer((req, res) => {
  sweep();
  const path = req.url ?? "/";
  const isApi = path.startsWith("/v1/") || path.startsWith("/e/") || path === "/health";
  (isApi ? serveApi(req, res) : Promise.resolve(serveStatic(req, res))).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end('{"error":"INTERNAL_ERROR"}');
  });
});

process.on("SIGTERM", () => {
  flushSnapshot().finally(() => process.exit(0));
});

const port = Number(env.PORT ?? 80);
server.listen(port, "0.0.0.0", () => {
  console.log(`cloud: listening on :${port} (gateway=${app.gateway.kind}, ai=${app.cascade.strategy}, snapshots=${BLOB_TOKEN ? "blob" : "off"})`);
  void app.catalog.refresh();
});
