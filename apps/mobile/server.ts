import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { networkInterfaces } from "node:os";
import { extname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { generateQrSvg, getLanIps } from "../../scripts/send-to-phone.ts";

/**
 * Serves the mobile PWA (apps/mobile/web) and reverse-proxies the BFF under the same origin
 * (`/v1/*`, `/e/*`, `/health`), so a phone on the LAN only needs http://<pc-ip>:8081.
 */
const ROOT = resolve(import.meta.dirname, "../..");
if (existsSync(resolve(ROOT, ".env"))) process.loadEnvFile(resolve(ROOT, ".env"));

const WEB = resolve(import.meta.dirname, "web");
const port = Number(process.env.MOBILE_PORT ?? 8081);
const api = new URL(process.env.API_INTERNAL_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff2": "font/woff2",
};

function proxy(req: IncomingMessage, res: ServerResponse): void {
  const upstream = httpRequest(
    { hostname: api.hostname, port: api.port, path: req.url, method: req.method, headers: { ...req.headers, host: api.host } },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
    res.end('{"error":"API_UNAVAILABLE","message":"El servidor de reportes no responde"}');
  });
  req.pipe(upstream);
}

// In-memory cache of static files: ETag (304 on revalidation) + gzip for text, rebuilt when the file changes.
const staticCache = new Map<string, { mtimeMs: number; etag: string; raw: Buffer; gz: Buffer | null }>();
function cachedFile(file: string) {
  const st = statSync(file);
  const hit = staticCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit;
  const raw = readFileSync(file);
  const text = /\.(html|js|css|webmanifest|json|svg)$/.test(file);
  const entry = { mtimeMs: st.mtimeMs, etag: `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`, raw, gz: text ? gzipSync(raw, { level: 6 }) : null };
  staticCache.set(file, entry);
  return entry;
}

function serveStatic(req: IncomingMessage, res: ServerResponse): void {
  const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  let file = resolve(WEB, `.${path === "/" ? "/index.html" : path}`);
  if (!file.startsWith(WEB) || !existsSync(file) || statSync(file).isDirectory()) file = resolve(WEB, "index.html");
  const f = cachedFile(file);
  const headers: Record<string, string> = {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    // html/js/css revalidate every time (cheap 304 via ETag) so a redesign reaches phones at once; images and fonts are cached.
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

const APK_PATH = resolve(ROOT, "apps/android/build/celaya-reporta.apk");

function handle(req: IncomingMessage, res: ServerResponse): void {
  const path = req.url ?? "/";
  if (path === "/qr.svg") {
    const ip = getLanIps()[0];
    const target = ip ? `http://${ip}:${port}` : `http://localhost:${port}`;
    res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
    res.end(generateQrSvg(target));
    return;
  }
  if (path === "/celaya-reporta.apk" && existsSync(APK_PATH)) {
    const bytes = readFileSync(APK_PATH);
    res.writeHead(200, {
      "content-type": "application/vnd.android.package-archive",
      "content-disposition": 'attachment; filename="celaya-reporta.apk"',
      "content-length": String(bytes.byteLength),
      "cache-control": "no-store",
    });
    res.end(bytes);
    return;
  }
  if (path.startsWith("/v1/") || path.startsWith("/e/") || path === "/health") return proxy(req, res);
  return serveStatic(req, res);
}

export const server = createServer(handle);

/**
 * Self-signed certificate for the LAN HTTPS listener. Over Wi-Fi the phone needs HTTPS so the page is a
 * secure context (GPS, microphone). The Android shell pins this exact certificate's SHA-256, so the key
 * is generated once and reused; delete apps/mobile/.certs to rotate it (then rebuild the APK).
 */
function lanCertificate(): { key: Buffer; cert: Buffer } | undefined {
  const dir = resolve(import.meta.dirname, ".certs");
  const key = resolve(dir, "key.pem");
  const cert = resolve(dir, "cert.pem");
  if (!existsSync(key) || !existsSync(cert)) {
    const ips = Object.values(networkInterfaces()).flat().filter((i) => i && i.family === "IPv4").map((i) => `IP:${i!.address}`);
    try {
      mkdirSync(dir, { recursive: true });
      execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
        "-keyout", key, "-out", cert, "-days", "825", "-subj", "/CN=Celaya Reporta LAN",
        "-addext", `subjectAltName=DNS:localhost,${ips.join(",")}`], { stdio: "ignore" });
    } catch {
      console.warn("@celaya/mobile: openssl unavailable, HTTPS listener disabled");
      return undefined;
    }
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const host = process.env.HOST ?? "0.0.0.0";
  server.listen(port, host, () => {
    console.log(`@celaya/mobile PWA on http://${host}:${port} (API proxied to ${api.origin})`);
  });
  const tls = process.env.MOBILE_HTTPS === "0" ? undefined : lanCertificate();
  if (tls) {
    const httpsPort = Number(process.env.MOBILE_HTTPS_PORT ?? 8443);
    createHttpsServer(tls, handle).listen(httpsPort, host, () => {
      console.log(`@celaya/mobile PWA on https://${host}:${httpsPort} (self-signed, pinned by the Android app)`);
    });
  }
}
