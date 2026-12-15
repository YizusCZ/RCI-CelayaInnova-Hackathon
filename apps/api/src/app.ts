import {
  InstallCreateRequestSchema,
  ReportCorrectionRequestSchema,
  ReportCreateMetaSchema,
  type SiacStatusCode,
} from "@celaya/contracts";
import {
  MemoryAICache,
  MemoryProviderHealth,
  ROUTING_ENTRIES,
  buildCascadeDepsFromEnv,
  type AIEnv,
  type CascadeDeps,
} from "@celaya/ai";
import { GeoResolver, MemoryGeoCache, ReverseGeocoder, loadColoniaIndexFromFixture } from "@celaya/geo";
import { MockGateway, createGatewayFromEnv, type GatewayEnv, type MunicipalGateway } from "@celaya/siac-gateway";
import { openDatabase, type Db, type ReportRow } from "./db.ts";
import { errorCiudadano } from "@celaya/voz";
import { HttpError, Router, errorResponse, json, readJson } from "./http.ts";
import { DbRateLimiter, contactKey, issueInstallToken, safeEqual, verifyInstallToken } from "./security.ts";
import { CatalogService } from "./services/catalog.ts";
import { MediaRepository } from "./services/media.ts";
import { PushService } from "./services/push.ts";
import { ReportService, type MediaPart } from "./services/reports.ts";
import { renderEvidencePage } from "./views/evidence.ts";

export type AppEnv = AIEnv &
  GatewayEnv & {
    PUBLIC_BASE_URL?: string;
    DATABASE_PATH?: string;
    INSTALL_TOKEN_SECRET?: string;
    DEMO_ADMIN_PIN?: string;
    NODE_ENV?: string;
    SIAC_TEST_PREFIX?: string;
    GEO_OFFLINE?: string;
    PHOTON_BASE_URL?: string;
    NOMINATIM_BASE_URL?: string;
    NOMINATIM_USER_AGENT?: string;
    RATE_LIMIT_DISABLED?: string;
    CORRECTION_WINDOW_MS?: string;
    POLL_INTERVAL_MS?: string;
    MOCK_EN_PROCESO_AFTER_MS?: string;
    MOCK_TERMINADO_AFTER_MS?: string;
    PUSH_DISABLED?: string;
    /** Folder for the evidence repository; empty = stored inside SQLite. */
    EVIDENCE_DIR?: string;
  };

export interface AppOverrides {
  db?: Db;
  gateway?: MunicipalGateway;
  geo?: GeoResolver;
  cascade?: CascadeDeps;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_AUDIO_BYTES = 3 * 1024 * 1024;

function sniffImage(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) return "image/webp";
  return null;
}

async function fileToPart(value: FormDataEntryValue | null, max: number, kind: "photo" | "audio"): Promise<MediaPart | undefined> {
  if (!value || typeof value === "string") return undefined;
  if (value.size === 0) return undefined;
  if (value.size > max) throw new HttpError(413, "PAYLOAD_TOO_LARGE", `${kind} exceeds ${Math.round(max / 1048576)} MB`);
  const bytes = new Uint8Array(await value.arrayBuffer());
  if (kind === "photo") {
    const mime = sniffImage(bytes);
    if (!mime) throw new HttpError(415, "UNSUPPORTED_MEDIA", "photo must be JPEG, PNG or WebP");
    return { bytes, mime };
  }
  return { bytes, mime: value.type || "audio/m4a" };
}

function b64Part(b64: unknown, mime: unknown, max: number, kind: "photo" | "audio"): MediaPart | undefined {
  if (typeof b64 !== "string" || !b64) return undefined;
  const bytes = new Uint8Array(Buffer.from(b64.replace(/^data:[^;]+;base64,/, ""), "base64"));
  if (bytes.byteLength > max) throw new HttpError(413, "PAYLOAD_TOO_LARGE", `${kind} too large`);
  if (kind === "photo") {
    const sniffed = sniffImage(bytes);
    if (!sniffed) throw new HttpError(415, "UNSUPPORTED_MEDIA", "photo must be JPEG, PNG or WebP");
    return { bytes, mime: sniffed };
  }
  return { bytes, mime: typeof mime === "string" ? mime : "audio/m4a" };
}

export function createApp(env: AppEnv, overrides: AppOverrides = {}) {
  const log = overrides.log ?? ((msg: string, extra?: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra })));
  const db = overrides.db ?? openDatabase(env.DATABASE_PATH ?? ".data/celaya-reporta.db");
  const gateway =
    overrides.gateway ??
    createGatewayFromEnv(env, {
      // The SQLite file outlives the process: continue the mock folio sequence instead of reusing 900001.
      firstFolio: Math.max(900001, (((db.prepare("SELECT MAX(folio) AS f FROM reports").get() as { f: number | null } | undefined)?.f ?? 0) + 1)),
      ...(env.MOCK_EN_PROCESO_AFTER_MS ? { enProcesoAfterMs: Number(env.MOCK_EN_PROCESO_AFTER_MS) } : {}),
      ...(env.MOCK_TERMINADO_AFTER_MS ? { terminadoAfterMs: Number(env.MOCK_TERMINADO_AFTER_MS) } : {}),
    });
  const geo =
    overrides.geo ??
    new GeoResolver({
      colonias: loadColoniaIndexFromFixture(),
      geocoder:
        env.GEO_OFFLINE === "true"
          ? null
          : new ReverseGeocoder({
              ...(env.PHOTON_BASE_URL ? { photonBaseUrl: env.PHOTON_BASE_URL } : {}),
              ...(env.NOMINATIM_BASE_URL ? { nominatimBaseUrl: env.NOMINATIM_BASE_URL } : {}),
              ...(env.NOMINATIM_USER_AGENT ? { userAgent: env.NOMINATIM_USER_AGENT } : {}),
              ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
              cache: new MemoryGeoCache(),
            }),
    });
  const health = new MemoryProviderHealth();
  const built = buildCascadeDepsFromEnv(env, overrides.fetchImpl);
  const cascade: CascadeDeps = overrides.cascade ?? { ...built, health, cache: new MemoryAICache() };
  const catalog = new CatalogService(gateway);
  const push = new PushService(db, { enabled: env.PUSH_DISABLED !== "true", ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}) });
  const media = new MediaRepository(db, { dir: env.EVIDENCE_DIR?.trim() || null });
  const publicBaseUrl = env.PUBLIC_BASE_URL ?? "http://localhost:3000";
  const production = env.NODE_ENV === "production";
  const secret = env.INSTALL_TOKEN_SECRET?.trim() || (production ? "" : "celaya-reporta-dev-hmac-secret-change-in-prod");
  // In production a missing, short or published secret would let anyone mint install tokens: refuse to start.
  if (production && (secret.length < 32 || secret.startsWith("celaya-reporta-dev"))) {
    throw new Error("INSTALL_TOKEN_SECRET must be a random value of at least 32 characters in production");
  }
  // The demo console (status simulation) stays off in production unless its PIN is long and random.
  const demoPinValue = env.DEMO_ADMIN_PIN?.trim() ?? "";
  const demoEnabled = demoPinValue.length > 0 && (!production || demoPinValue.length >= 24);
  const service = new ReportService({
    db,
    gateway,
    geo,
    catalog,
    cascade,
    push,
    media,
    publicBaseUrl,
    testPrefix: env.SIAC_TEST_PREFIX !== "false",
    // Demo-only: the synthetic 157/9001 service never reaches the real SIAC.
    syntheticBaches: env.SIAC_SYNTHETIC_BACHES === "true" && gateway instanceof MockGateway,
    allowTestLocations: !production || demoEnabled,
    contactKey: contactKey(secret),
    ...(env.CORRECTION_WINDOW_MS ? { correctionWindowMs: Number(env.CORRECTION_WINDOW_MS) } : {}),
    ...(env.POLL_INTERVAL_MS ? { pollIntervalMs: Number(env.POLL_INTERVAL_MS) } : {}),
    log,
    ...(overrides.now ? { now: overrides.now } : {}),
  });
  // Stored in the database so every cloud instance shares the same budget.
  const clock = overrides.now ?? Date.now;
  const limiter = new DbRateLimiter(db, "report", [
    { windowMs: 10 * 60_000, max: 5 },
    { windowMs: 24 * 3600_000, max: 25 },
  ], clock);
  // Each install counts as one neighbor's support on a shared report: cap new installs per network
  // so nobody inflates "apoyos" by reinstalling. Generous enough for a school or office behind one NAT.
  const installLimiter = new DbRateLimiter(db, "install", [
    { windowMs: 3600_000, max: 20 },
    { windowMs: 24 * 3600_000, max: 60 },
  ], clock);
  const clientIp = (req: Request): string =>
    req.headers.get("x-real-ip")?.trim() || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";

  const auth = (req: Request): string => {
    const installId = verifyInstallToken(secret, req.headers.get("x-install-token"));
    if (!installId) throw new HttpError(401, "INVALID_INSTALL_TOKEN", "Missing or invalid X-Install-Token");
    return installId;
  };
  const demoPin = (req: Request): void => {
    if (!demoEnabled || !safeEqual(req.headers.get("x-demo-pin") ?? "", demoPinValue)) throw new HttpError(403, "DEMO_PIN_REQUIRED", "Invalid X-Demo-Pin");
  };

  const router = new Router()
    .on("GET", "/health", () =>
      json({
        ok: true,
        service: "@celaya/api",
        gateway: gateway.kind,
        aiStrategy: cascade.strategy,
        aiProviders: [...new Set([...cascade.primary, ...cascade.arbiters, ...cascade.judges].map((p) => p.id))],
        speechToText: cascade.stt?.id ?? null,
        catalogLoaded: catalog.loaded,
        catalogError: catalog.lastError,
        siac: service.siacStatus(),
      }),
    )
    .on("POST", "/v1/installs", async (req) => {
      if (env.RATE_LIMIT_DISABLED !== "true") {
        const wait = installLimiter.check(clientIp(req));
        if (wait > 0) throw new HttpError(429, "RATE_LIMITED", "Too many installs from this network", { retryAfterSeconds: wait });
      }
      const parsed = InstallCreateRequestSchema.safeParse((await readJson(req)) ?? {});
      if (!parsed.success) throw new HttpError(400, "VALIDATION_ERROR", parsed.error.message);
      const issued = issueInstallToken(secret);
      db.prepare("INSERT INTO installs (id, platform, expo_push_token, locale, created_at) VALUES (?, ?, ?, ?, ?)").run(
        issued.installId,
        parsed.data.platform,
        parsed.data.expoPushToken ?? null,
        parsed.data.locale,
        issued.issuedAt,
      );
      return json(issued, 201);
    })
    .on("GET", "/v1/catalog/categorias", () =>
      json({
        items: ROUTING_ENTRIES.map((r) => ({ categoria: r.categoria, subtipo: r.subtipo, anillo: r.anillo, titulo: r.titulo, ruteable: r.claveServicio !== null || (env.SIAC_SYNTHETIC_BACHES === "true" && gateway instanceof MockGateway) })),
      }),
    )
    .on("POST", "/v1/reports", async (req) => {
      const installId = auth(req);
      const ctype = req.headers.get("content-type") ?? "";
      let rawMeta: unknown;
      let photo: MediaPart | undefined;
      let audio: MediaPart | undefined;
      if (ctype.includes("multipart/form-data")) {
        const form = await req.formData();
        const metaText = form.get("meta");
        if (typeof metaText !== "string") throw new HttpError(400, "VALIDATION_ERROR", "multipart field 'meta' (JSON) is required");
        try {
          rawMeta = JSON.parse(metaText);
        } catch {
          throw new HttpError(400, "INVALID_JSON", "'meta' is not valid JSON");
        }
        photo = await fileToPart(form.get("photo"), MAX_PHOTO_BYTES, "photo");
        audio = await fileToPart(form.get("audio"), MAX_AUDIO_BYTES, "audio");
      } else {
        const body = ((await readJson(req, 12 * 1024 * 1024)) ?? {}) as Record<string, unknown>;
        rawMeta = body.meta ?? body;
        photo = b64Part(body.photoBase64, null, MAX_PHOTO_BYTES, "photo");
        audio = b64Part(body.audioBase64, body.audioMime, MAX_AUDIO_BYTES, "audio");
      }
      const meta = ReportCreateMetaSchema.safeParse(rawMeta);
      if (!meta.success) throw new HttpError(400, "VALIDATION_ERROR", meta.error.message);
      if (meta.data.inputMode !== "TEXT_ONLY" && meta.data.inputMode !== "AUDIO_ONLY" && !photo) {
        throw new HttpError(400, "VALIDATION_ERROR", `inputMode ${meta.data.inputMode} requires a photo`);
      }
      if (meta.data.inputMode === "AUDIO_ONLY" && !audio && !meta.data.transcript) {
        throw new HttpError(400, "VALIDATION_ERROR", "AUDIO_ONLY requires an audio file or a transcript");
      }
      if (env.RATE_LIMIT_DISABLED !== "true") {
        // Only presentations get extra room (several reports in a row); a client flag alone never does.
        const wait = limiter.check(installId, demoEnabled && meta.data.modoPruebaJurado ? 4 : 1);
        if (wait > 0) throw new HttpError(429, "RATE_LIMITED", "Too many reports from this install", { retryAfterSeconds: wait });
      }
      const res = await service.create(installId, meta.data, photo, audio);
      return json(res.body, res.status);
    })
    .on("GET", "/v1/reports", (req) => json({ items: service.list(auth(req)) }))
    .on("GET", "/v1/reports/by-folio/:folio", async (_req, p) => json(await service.byFolio(p.folio ?? "")))
    .on("GET", "/v1/reports/:id", async (_req, p, url) => json(await service.detail(p.id ?? "", { refresh: url.searchParams.get("refresh") === "1" })))
    .on("POST", "/v1/reports/:id/commit", async (req, p) => json(await service.commit(p.id ?? "", auth(req))))
    .on("POST", "/v1/reports/:id/hold", (req, p) => json(service.hold(p.id ?? "", auth(req))))
    .on("POST", "/v1/reports/:id/correction", async (req, p) => {
      const installId = auth(req);
      const parsed = ReportCorrectionRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) throw new HttpError(400, "VALIDATION_ERROR", parsed.error.message);
      return json(await service.correct(p.id ?? "", installId, parsed.data));
    })
    .on("GET", "/e/:token", (_req, p) => {
      const row = db.prepare("SELECT * FROM reports WHERE evidence_token = ?").get(p.token ?? "") as ReportRow | undefined;
      if (!row) return new Response("Ficha no encontrada", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
      const hasPhoto = media.has(p.token ?? "");
      return new Response(renderEvidencePage(row, hasPhoto ? `/e/${p.token}/foto` : null), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=300",
          "x-robots-tag": "noindex, nofollow",
          // The crew sheet runs no script at all and cannot be framed.
          "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        },
      });
    })
    .on("GET", "/e/:token/foto", (req, p) => {
      const ev = media.get(p.token ?? "");
      if (!ev) return new Response("Not found", { status: 404 });
      // A token always maps to the same bytes: immutable cache + ETag (304 instead of re-sending the photo).
      const etag = `"${ev.sha256.slice(0, 32)}"`;
      const headers = { etag, "cache-control": "public, max-age=31536000, immutable", "x-robots-tag": "noindex" };
      if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
      return new Response(new Uint8Array(ev.bytes), { headers: { ...headers, "content-type": ev.mime } });
    })
    .on("GET", "/v1/mapa.geojson", (_req, _p, url) => json(service.geojson({ abiertos: url.searchParams.get("estado") !== "todos", bbox: url.searchParams.get("bbox") })))
    .on("GET", "/v1/demo/state", (req) => {
      demoPin(req);
      const counts = db.prepare("SELECT estado, COUNT(*) AS n FROM reports GROUP BY estado").all();
      return json({ gateway: gateway.kind, siac: service.siacStatus(), siacEndpoint: "endpointUrl" in gateway ? gateway.endpointUrl : null, strategy: cascade.strategy, breaker: cascade.health?.snapshot() ?? {}, counts, pushSent: push.sent.length, media: { backend: media.backend, ...media.stats() } });
    })
    .on("POST", "/v1/demo/sweep", async (req) => {
      demoPin(req);
      return json(await service.sweep());
    })
    .on("POST", "/v1/demo/advance/:id", async (req, p) => {
      demoPin(req);
      const body = ((await readJson(req)) ?? {}) as { codigo?: number; observaciones?: string };
      const row = service.getRow(p.id ?? "");
      if (!row?.folio) throw new HttpError(404, "REPORT_NOT_FOUND", "Report without folio");
      if (!(gateway instanceof MockGateway)) throw new HttpError(409, "MOCK_ONLY", "Status simulation is only available with MUNICIPAL_GATEWAY=mock");
      const codigo = Number(body.codigo ?? 2);
      if (![2, 3, 4].includes(codigo)) throw new HttpError(400, "VALIDATION_ERROR", "codigo must be 2, 3 or 4");
      gateway.setStatus(row.folio, codigo as SiacStatusCode, body.observaciones ?? null);
      await service.pollStatus(row);
      return json(service.toDetail(service.getRow(row.id) as ReportRow));
    });

  const handle = async (req: Request): Promise<Response> => {
    try {
      return await router.handle(req);
    } catch (err) {
      if (err instanceof HttpError) return errorResponse(err);
      log("http.unhandled", { message: err instanceof Error ? err.message : String(err) });
      return json({ error: "INTERNAL_ERROR", message: "Internal error", mensaje: errorCiudadano("INTERNAL_ERROR") }, 500);
    }
  };

  return { handle, service, db, gateway, catalog, cascade, push, media };
}
