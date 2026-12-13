import type {
  SiacArea,
  SiacColonia,
  SiacConsultaEstatusResult,
  SiacRegistraReporteResult,
  SiacServicio,
} from "@celaya/contracts";
import { SiacError } from "./errors.ts";
import { trustSiacIntermediateCa } from "./trust.ts";
import {
  guardClaveArea,
  guardRegistraPayload,
  type MunicipalGateway,
  type RegistraReporteRequest,
} from "./gateway.ts";
import {
  guardFolio,
  parseAreas,
  parseColonias,
  parseEstatus,
  parseRegistraFolio,
  parseServicios,
  parseTableRows,
} from "./parse.ts";
import {
  SIAC_NAMESPACE,
  buildConsultaCatalogosEnvelope,
  buildConsultaEstatusEnvelope,
  buildRegistraReporteEnvelope,
  extractFault,
  extractResultText,
} from "./xml.ts";

/** HTTPS endpoint published by the organizers on 8-dic-2026 (needs the bundled intermediate, see trust.ts). */
export const SIAC_HTTPS_ENDPOINT_URL = "https://hackaton2026.celaya.gob.mx/WebService.asmx" as const;
/** Original HTTP endpoint; both stay active, so it is the automatic fallback. */
export const SIAC_HTTP_ENDPOINT_URL = "http://td.celaya.biz:9095/WebService.asmx" as const;
export const DEFAULT_SIAC_ENDPOINT_URLS: readonly string[] = [SIAC_HTTPS_ENDPOINT_URL, SIAC_HTTP_ENDPOINT_URL];
export const DEFAULT_SIAC_ENDPOINT_URL = DEFAULT_SIAC_ENDPOINT_URLS.join(",");

/** "a, b" → ["a", "b"] (SIAC_SOAP_URL accepts a comma-separated failover list). */
export function parseEndpointList(value: string | readonly string[] | undefined | null): string[] {
  const list = (Array.isArray(value) ? value : String(value ?? "").split(",")).map((u) => u.trim()).filter(Boolean);
  return list.length ? [...new Set(list)] : [...DEFAULT_SIAC_ENDPOINT_URLS];
}

const READ_ONLY_OPERATIONS = new Set(["ConsultaCatalogosSIAC", "ConsultaEstatusReporteSIAC"]);
/** Gateway/proxy answers that prove the SOAP call never reached SIAC: safe to try the next endpoint. */
const NOT_DELIVERED_STATUS = new Set([404, 502, 503, 504]);

export interface SiacSoapGatewayOptions {
  /** One URL or a comma-separated failover list. Default: HTTPS, then HTTP. */
  endpointUrl?: string | undefined;
  endpointUrls?: readonly string[] | undefined;
  baseUrl?: string | undefined;
  timeoutMs?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
}

/**
 * SOAP 1.1 client for `http://td.celaya.biz:9095/WebService.asmx` (§4.4.1, §5.3).
 * Enforces strict XSD sequence order, runtime guardrails (`BLOCKED`), and `.NET` fault redaction.
 */
export class SiacSoapGateway implements MunicipalGateway {
  readonly mode = "siac" as const;
  readonly kind = "siac" as const;
  readonly endpointUrls: readonly string[];
  readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  /** Index of the last endpoint that answered: later calls start there (sticky failover). */
  private preferred = 0;

  constructor(opts: SiacSoapGatewayOptions = {}) {
    this.endpointUrls = parseEndpointList(opts.endpointUrls ?? opts.endpointUrl ?? opts.baseUrl);
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    if (this.endpointUrls.some((u) => u.startsWith("https://hackaton2026.celaya.gob.mx"))) trustSiacIntermediateCa();
  }

  /** Endpoint currently in use. */
  get endpointUrl(): string {
    return this.endpointUrls[this.preferred] ?? this.endpointUrls[0]!;
  }

  get baseUrl(): string {
    return this.endpointUrl;
  }

  async getAreas(): Promise<SiacArea[]> {
    const xml = buildConsultaCatalogosEnvelope("catalogoAreas", "");
    const text = await this.sendSoap("ConsultaCatalogosSIAC", xml);
    return parseAreas(parseTableRows(text, "ConsultaCatalogosSIAC"));
  }

  async getServiciosPorArea(claveArea: number): Promise<SiacServicio[]> {
    const area = guardClaveArea(claveArea, "ConsultaCatalogosSIAC");
    const xml = buildConsultaCatalogosEnvelope("catalogoServiciosxArea", area);
    const text = await this.sendSoap("ConsultaCatalogosSIAC", xml);
    return parseServicios(parseTableRows(text, "ConsultaCatalogosSIAC"));
  }

  async getColonias(): Promise<SiacColonia[]> {
    const xml = buildConsultaCatalogosEnvelope("catalogoColonias", "");
    const text = await this.sendSoap("ConsultaCatalogosSIAC", xml);
    return parseColonias(parseTableRows(text, "ConsultaCatalogosSIAC"));
  }

  async registraReporte(input: RegistraReporteRequest): Promise<SiacRegistraReporteResult> {
    const payload = guardRegistraPayload(input);
    const xml = buildRegistraReporteEnvelope(payload);
    const text = await this.sendSoap("RegistraReporteSIAC", xml);
    const folio = parseRegistraFolio(parseTableRows(text, "RegistraReporteSIAC"), "RegistraReporteSIAC");
    return { folio };
  }

  async consultaEstatus(folioInput: number | string): Promise<SiacConsultaEstatusResult> {
    const folio = guardFolio(folioInput, "ConsultaEstatusReporteSIAC");
    const xml = buildConsultaEstatusEnvelope(folio);
    const text = await this.sendSoap("ConsultaEstatusReporteSIAC", xml);
    return parseEstatus(folio, parseTableRows(text, "ConsultaEstatusReporteSIAC"));
  }

  /**
   * Tries each endpoint starting with the last one that worked. Failover rules keep
   * RegistraReporteSIAC idempotent: it only moves on when the request provably never reached SIAC
   * (connection/TLS error or 404/502/503/504 from a proxy), never after a timeout.
   * Read-only operations also fail over on timeouts.
   */
  private async sendSoap(operation: string, envelopeXml: string): Promise<string | null> {
    const n = this.endpointUrls.length;
    let lastError: unknown;
    for (let i = 0; i < n; i++) {
      const idx = (this.preferred + i) % n;
      try {
        const text = await this.sendSoapTo(this.endpointUrls[idx]!, operation, envelopeXml);
        this.preferred = idx;
        return text;
      } catch (err) {
        lastError = err;
        if (!(err instanceof SiacError)) throw err;
        const notDelivered = err.kind === "HTTP" && (err.statusCode === undefined || err.statusCode === null || NOT_DELIVERED_STATUS.has(err.statusCode));
        const readTimeout = err.kind === "TIMEOUT" && READ_ONLY_OPERATIONS.has(operation);
        if (!notDelivered && !readTimeout) throw err;
      }
    }
    throw lastError;
  }

  private async sendSoapTo(endpointUrl: string, operation: string, envelopeXml: string): Promise<string | null> {
    let res: Response;
    try {
      res = await this.fetchImpl(endpointUrl, {
        method: "POST",
        headers: {
          "content-type": "text/xml; charset=utf-8",
          soapaction: `"${SIAC_NAMESPACE}${operation}"`,
        },
        body: envelopeXml,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      const name = (cause as { name?: string } | null)?.name;
      if (name === "TimeoutError" || name === "AbortError") {
        throw new SiacError("TIMEOUT", operation, `SIAC did not answer within ${this.timeoutMs} ms`, {
          cause,
        });
      }
      throw new SiacError("HTTP", operation, "Network error reaching SIAC endpoint", { cause });
    }

    let responseXml: string;
    try {
      responseXml = await res.text();
    } catch (cause) {
      throw new SiacError("TIMEOUT", operation, "SIAC response stream was interrupted", {
        cause,
        statusCode: res.status,
      });
    }

    const fault = extractFault(responseXml);
    if (fault) {
      throw new SiacError(
        "FAULT",
        operation,
        `SOAP Fault ${fault.faultcode}: ${fault.redactedMessage}`,
        {
          statusCode: res.status,
          detail: fault.redactedMessage,
        },
      );
    }

    if (!res.ok) {
      throw new SiacError("HTTP", operation, `SIAC answered HTTP ${res.status}`, {
        statusCode: res.status,
      });
    }

    if (responseXml.trim() === "") {
      throw new SiacError("EMPTY", operation, `SIAC returned an empty HTTP body for ${operation}`, {
        statusCode: res.status,
      });
    }

    return extractResultText(responseXml, operation);
  }
}
