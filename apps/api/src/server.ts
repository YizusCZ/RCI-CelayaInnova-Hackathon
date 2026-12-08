import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { createApp, type AppEnv } from "./app.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const envFile = resolve(ROOT, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env as AppEnv & { PORT?: string; HOST?: string; SWEEP_INTERVAL_MS?: string };
const app = createApp({ DATABASE_PATH: resolve(ROOT, ".data/celaya-reporta.db"), ...env });

/** Node ⇄ fetch adapter: the same `app.handle` can be deployed to Cloudflare Workers. */
async function nodeHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host ?? "localhost";
  const url = `http://${host}${req.url ?? "/"}`;
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const request = new Request(url, {
    method: req.method,
    headers: req.headers as Record<string, string>,
    ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}),
  } as RequestInit);
  const response = await app.handle(request);
  const headers: Record<string, string> = {};
  response.headers.forEach((v, k) => {
    headers[k] = v;
  });
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

export const server = createServer((req, res) => {
  nodeHandler(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end('{"error":"INTERNAL_ERROR"}');
  });
});

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(env.PORT ?? 3000);
  const host = env.HOST ?? "0.0.0.0";
  server.listen(port, host, () => {
    console.log(`@celaya/api listening on http://${host}:${port} (gateway=${app.gateway.kind}, ai=${app.cascade.strategy})`);
  });
  void app.catalog.refresh();
  // Local stand-in for the Workers Cron Trigger (*/10): orphan commits are swept every few seconds.
  const every = Number(env.SWEEP_INTERVAL_MS ?? 5000);
  const timer = setInterval(() => {
    app.service.sweep().catch((err) => console.error("sweep failed", err));
  }, every);
  timer.unref();
}
