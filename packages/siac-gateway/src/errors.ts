/**
 * Unified SIAC SOAP error taxonomy (§2.3 H7/H8, §4.4).
 * Internal .NET stack traces and server file paths are scrubbed before attaching to SiacError.
 */
export type SiacGatewayErrorKind =
  | "FAULT"
  | "EMPTY"
  | "NULL"
  | "HTTP"
  | "TIMEOUT"
  | "PARSE"
  | "BLOCKED";

export interface SiacErrorOptions {
  statusCode?: number | undefined;
  httpStatus?: number | null | undefined;
  operation?: string | undefined;
  detail?: string | null | undefined;
  cause?: unknown;
}

export interface SiacErrorInitObject extends SiacErrorOptions {
  kind: SiacGatewayErrorKind;
  message: string;
}

/**
 * Scrubs internal .NET ASMX exception chains, stack frames (`at System...` / `en System...`),
 * and Windows paths (`C:\...`) so server internals never leak to callers or logs (H7/H17).
 */
export function redactDetail(detail: string): string {
  const firstLine = detail.split(/\r?\n/)[0] ?? "";
  return firstLine
    .replace(/\s*--->\s*System\.[\s\S]*$/u, "")
    .replace(/\bSystem\.[A-Za-z0-9_.]+Exception:\s*/gu, "")
    .replace(/[A-Za-z]:\\[^\s]+/g, "[ruta-redactada]")
    .replace(/\s+(?:at|en)\s+[\w.`<>]+\(.*$/u, "")
    .replace(/\[stack trace[^\]]*\]/giu, "")
    .trim()
    .slice(0, 240);
}

export class SiacError extends Error {
  readonly kind: SiacGatewayErrorKind;
  readonly statusCode?: number;
  readonly httpStatus: number | null;
  readonly operation: string;
  readonly detail: string | null;

  constructor(
    kindOrInit: SiacGatewayErrorKind | SiacErrorInitObject,
    operationOrMessage?: string,
    messageOrOpts?: string | number | SiacErrorOptions,
    maybeOpts?: SiacErrorOptions,
  ) {
    let kind: SiacGatewayErrorKind;
    let operation = "SIAC";
    let message: string;
    let opts: SiacErrorOptions = {};

    if (typeof kindOrInit === "object" && kindOrInit !== null) {
      kind = kindOrInit.kind;
      message = kindOrInit.message;
      operation = kindOrInit.operation ?? "SIAC";
      opts = kindOrInit;
    } else if (typeof messageOrOpts === "string") {
      // 3-4 arg form: new SiacError(kind, operation, message, opts?)
      kind = kindOrInit;
      operation = operationOrMessage ?? "SIAC";
      message = messageOrOpts;
      opts = maybeOpts ?? {};
    } else {
      // 2-3 arg form: new SiacError(kind, message, statusCode | opts?)
      kind = kindOrInit;
      message = operationOrMessage ?? `SIAC ${kindOrInit} error`;
      if (typeof messageOrOpts === "number") {
        opts = { statusCode: messageOrOpts };
      } else if (messageOrOpts && typeof messageOrOpts === "object") {
        opts = messageOrOpts;
        if (messageOrOpts.operation) operation = messageOrOpts.operation;
      }
    }

    const cleanMessage = redactDetail(message) || `SIAC ${kind} error`;
    super(cleanMessage, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = "SiacError";
    this.kind = kind;

    const resolvedStatus = opts.statusCode ?? (opts.httpStatus ?? undefined);
    if (typeof resolvedStatus === "number" && Number.isFinite(resolvedStatus)) {
      this.statusCode = resolvedStatus;
      this.httpStatus = resolvedStatus;
    } else {
      this.httpStatus = null;
    }

    this.operation = operation;
    this.detail = opts.detail ? redactDetail(opts.detail) : null;
  }

  /** Safe, client-facing representation without server internals. */
  toPublic(): { error: "SIAC_ERROR"; kind: SiacGatewayErrorKind; operation: string } {
    return {
      error: "SIAC_ERROR",
      kind: this.kind,
      operation: this.operation,
    };
  }
}

/** Raised before any network call when a payload targets a denylisted service/area/colonia (H5/H13). */
export class BlockedServiceError extends SiacError {
  constructor(operationOrMessage: string, maybeMessage?: string) {
    if (maybeMessage !== undefined) {
      super("BLOCKED", operationOrMessage, maybeMessage);
    } else {
      super("BLOCKED", "SIAC", operationOrMessage);
    }
    this.name = "BlockedServiceError";
  }
}

export function isSiacError(err: unknown): err is SiacError {
  return err instanceof SiacError;
}
