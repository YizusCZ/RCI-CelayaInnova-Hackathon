import {
  SIAC_REGISTRA_XSD_SEQUENCE,
  type SiacRegistraReporteInput,
} from "@celaya/contracts";
import { redactDetail } from "./errors.ts";

/**
 * Dependency-free SOAP 1.1 envelope builder and raw `<*Result>` string extractor
 * for the SIAC `.NET ASMX` service (§2.3 H7/H8/H17, §5.3).
 */
export const SIAC_NAMESPACE = "http://siacApp.gob/" as const;
export const SOAP_ENV_NS = "http://schemas.xmlsoap.org/soap/envelope/" as const;

const XML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

/**
 * Escapes XML 1.0 special characters (`& < > " '`) and strips illegal XML 1.0 control code points.
 */
export function escapeXml(str: string): string {
  return String(str ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/[&<>"']/g, (ch) => XML_ESCAPES[ch] ?? ch);
}

/**
 * Decodes XML character entities (`&lt;`, `&gt;`, `&amp;`, `&quot;`, `&apos;`, `&#...;`, `&#x...;`)
 * BEFORE `JSON.parse()` so embedded JSON strings inside `<*Result>` parse losslessly (`parseTagValue: false`).
 */
export function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
    switch (ent) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        const code = ent.startsWith("#x")
          ? Number.parseInt(ent.slice(2), 16)
          : Number.parseInt(ent.slice(1), 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : "";
      }
    }
  });
}

/**
 * Builds a SOAP 1.1 envelope whose child elements are emitted in the exact order given
 * (`.NET XmlSerializer` silently drops out-of-sequence `<xsd:sequence>` nodes, H17).
 */
export function buildEnvelope(
  operation: string,
  orderedParams: ReadonlyArray<readonly [string, unknown]>,
): string {
  const body = orderedParams
    .map(([name, value]) => `<${name}>${escapeXml(String(value ?? ""))}</${name}>`)
    .join("");
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="${SOAP_ENV_NS}">` +
    `<soap:Body><${operation} xmlns="${SIAC_NAMESPACE}">${body}</${operation}></soap:Body>` +
    `</soap:Envelope>`
  );
}

export const buildSoapEnvelope = buildEnvelope;

/**
 * Emits the `ConsultaCatalogosSIAC` SOAP 1.1 envelope preserving the literal `<calveArea>` WSDL typo (§2.2).
 */
export function buildConsultaCatalogosEnvelope(
  nombreCatalogo: "catalogoAreas" | "catalogoServiciosxArea" | "catalogoColonias" | string,
  claveArea: number | string | null | undefined = "",
): string {
  return buildEnvelope("ConsultaCatalogosSIAC", [
    ["nombreCatalogo", nombreCatalogo],
    ["calveArea", claveArea === null || claveArea === undefined ? "" : String(claveArea)],
  ]);
}

/**
 * Emits the `RegistraReporteSIAC` SOAP 1.1 envelope in the strict 11-element XSD sequence (§2.2, H17):
 * `claveServicio`, `claveColonia`, `calle`, `numero`, `entrecalle1`, `entrecalle2`,
 * `peticion`, `nombreSolicitante`, `domicilioSolicitante`, `telefono`, `mail`.
 */
export function buildRegistraReporteEnvelope(payload: SiacRegistraReporteInput): string {
  const ordered = SIAC_REGISTRA_XSD_SEQUENCE.map(
    (field) => [field, String(payload[field] ?? "")] as const,
  );
  return buildEnvelope("RegistraReporteSIAC", ordered);
}

/**
 * Emits the `ConsultaEstatusReporteSIAC` SOAP 1.1 envelope with `<Column1>{folio}</Column1>`.
 */
export function buildConsultaEstatusEnvelope(folio: number): string {
  return buildEnvelope("ConsultaEstatusReporteSIAC", [["Column1", String(folio)]]);
}

export interface SoapFault {
  faultcode: string;
  faultstring: string;
  redactedMessage: string;
}

/**
 * Detects `<soap:Fault>` (or `<Fault>`) in a SOAP 1.1 response and computes a redacted message
 * with `.NET` stack traces and server paths removed (H7/H8).
 */
export function extractFault(xml: string): SoapFault | null {
  const fault = /<(?:\w+:)?Fault\b[^>]*>([\s\S]*?)<\/(?:\w+:)?Fault>/.exec(xml);
  if (!fault || fault[1] === undefined) return null;
  const code = /<(?:\w+:)?faultcode\b[^>]*>([\s\S]*?)<\/(?:\w+:)?faultcode>/.exec(fault[1])?.[1] ?? "";
  const str = /<(?:\w+:)?faultstring\b[^>]*>([\s\S]*?)<\/(?:\w+:)?faultstring>/.exec(fault[1])?.[1] ?? "";
  const faultcode = decodeXmlEntities(code).trim() || "soap:Server";
  const faultstring = decodeXmlEntities(str).trim();
  const redactedMessage = redactDetail(faultstring) || "Error interno en el servicio SOAP municipal";
  return { faultcode, faultstring, redactedMessage };
}

/**
 * Raw string extractor for `<{operation}Result>` (equivalent to `parseTagValue: false`):
 * never coerces numeric strings before JSON parsing, and decodes XML entities first.
 * Returns `null` when the `<*Result>` element is absent, or `""` for self-closing `<*Result />`.
 */
export function extractResultText(xml: string, operation?: string): string | null {
  if (operation) {
    const tag = `${operation}Result`;
    const match = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`).exec(xml);
    if (match) return decodeXmlEntities(match[1] ?? "");
    const selfClosing = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*/>`).test(xml);
    return selfClosing ? "" : null;
  }

  const genericMatch = /<(?:\w+:)?(\w+Result)\b[^>]*>([\s\S]*?)<\/(?:\w+:)?\1>/.exec(xml);
  if (genericMatch) return decodeXmlEntities(genericMatch[2] ?? "");
  const genericSelfClosing = /<(?:\w+:)?\w+Result\b[^>]*\/>/.test(xml);
  return genericSelfClosing ? "" : null;
}
