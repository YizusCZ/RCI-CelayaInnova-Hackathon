import type { MunicipalGateway } from "./gateway.ts";
import { MockGateway, type MockGatewayOptions } from "./mock.ts";
import { DEFAULT_SIAC_ENDPOINT_URL, SiacSoapGateway } from "./soap.ts";

export const SIAC_GATEWAY_PACKAGE = "@celaya/siac-gateway" as const;

export * from "./errors.ts";
export * from "./xml.ts";
export * from "./parse.ts";
export * from "./gateway.ts";
export * from "./soap.ts";
export * from "./mock.ts";
export * from "./peticion.ts";
export * from "./trust.ts";

export interface CreateMunicipalGatewayOptions {
  mode?: "siac" | "mock" | undefined;
  endpointUrl?: string | undefined;
  allowSyntheticBaches?: boolean | undefined;
  timeoutMs?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  firstFolio?: number | undefined;
  fixturesDir?: string | undefined;
}

/**
 * Factory creating either `SiacSoapGateway` (`mode: "siac"`) or `MockGateway` (`mode: "mock"`).
 * Defaults to `process.env.MUNICIPAL_GATEWAY` (`"mock"` when unset).
 */
export function createMunicipalGateway(opts: CreateMunicipalGatewayOptions = {}): MunicipalGateway {
  const envMode =
    typeof process !== "undefined" ? process.env.MUNICIPAL_GATEWAY?.toLowerCase() : undefined;
  const resolvedMode = opts.mode ?? (envMode === "siac" ? "siac" : "mock");

  if (resolvedMode === "siac") {
    const envUrl = typeof process !== "undefined" ? process.env.SIAC_SOAP_URL : undefined;
    const envTimeout = typeof process !== "undefined" ? process.env.SIAC_TIMEOUT_MS : undefined;
    return new SiacSoapGateway({
      endpointUrl: opts.endpointUrl ?? envUrl ?? DEFAULT_SIAC_ENDPOINT_URL,
      timeoutMs: opts.timeoutMs ?? (envTimeout ? Number(envTimeout) : 8000),
      fetchImpl: opts.fetchImpl,
    });
  }

  const envSynth =
    typeof process !== "undefined" ? process.env.SIAC_SYNTHETIC_BACHES === "true" : false;
  return new MockGateway({
    allowSyntheticBaches: opts.allowSyntheticBaches ?? envSynth,
    firstFolio: opts.firstFolio,
    fixturesDir: opts.fixturesDir,
  });
}

export interface GatewayEnv {
  MUNICIPAL_GATEWAY?: string;
  SIAC_SOAP_URL?: string;
  SIAC_TIMEOUT_MS?: string;
  SIAC_SYNTHETIC_BACHES?: string;
}

/** Backwards-compatible factory accepting an explicit env bag (`MUNICIPAL_GATEWAY=siac|mock`). */
export function createGatewayFromEnv(
  env: GatewayEnv,
  mockOpts: MockGatewayOptions = {},
): MunicipalGateway {
  if ((env.MUNICIPAL_GATEWAY ?? "mock").toLowerCase() === "siac") {
    return new SiacSoapGateway({
      endpointUrl: env.SIAC_SOAP_URL ?? DEFAULT_SIAC_ENDPOINT_URL,
      timeoutMs: Number(env.SIAC_TIMEOUT_MS ?? 8000),
    });
  }
  return new MockGateway({
    allowSyntheticBaches: env.SIAC_SYNTHETIC_BACHES === "true",
    ...mockOpts,
  });
}
