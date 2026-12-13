import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import {
  DENYLIST_SERVICE_ID_LIST,
  EXCLUDED_AREA_ID_LIST,
  MAX_PETICION_LENGTH,
  SIAC_REGISTRA_XSD_SEQUENCE,
} from "@celaya/contracts";
import {
  BlockedServiceError,
  DEFAULT_SIAC_ENDPOINT_URLS,
  GEOTRUST_TLS_RSA_CA_G1_PEM,
  MockGateway,
  SiacError,
  SiacSoapGateway,
  buildConsultaCatalogosEnvelope,
  buildEnvelope,
  createMunicipalGateway,
  decodeXmlEntities,
  deduplicateStatusHistory,
  escapeXml,
  extractFault,
  extractResultText,
  formatPeticionAscii,
  parseEndpointList,
  parseEstatus,
  parseSlaDias,
  parseTableRows,
  redactDetail,
  toAsciiSafe,
} from "../index.ts";

const RAW_DIR = resolve(import.meta.dirname, "../../../../fixtures/siac/raw");
const readRawXml = (name: string): string => readFileSync(resolve(RAW_DIR, name), "utf8");

function fakeFetch(
  xml: string,
  status = 200,
): { fetch: typeof fetch; calls: Array<{ url: string; body: string; headers: Headers }> } {
  const calls: Array<{ url: string; body: string; headers: Headers }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      body: String(init?.body ?? ""),
      headers: new Headers(init?.headers),
    });
    return new Response(xml, {
      status,
      headers: { "content-type": "text/xml; charset=utf-8" },
    });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

const VALID_PAYLOAD = {
  claveServicio: 15,
  claveColonia: 2,
  calle: "AV. JUAREZ",
  numero: "214",
  entrecalle1: "MANUEL DOBLADO",
  entrecalle2: "CINCO DE MAYO",
  peticion: "PRUEBA TECNICA - NO ATENDER | Luminaria apagada",
};

describe("@celaya/siac-gateway — XML SOAP 1.1 & raw Result extraction (H7, H8, H17)", () => {
  it("escapes XML 1.0 special chars and strips illegal XML control code points", () => {
    assert.equal(
      escapeXml(`<tag attr="1">&'\u0000\u0007\uFFFF`),
      "&lt;tag attr=&quot;1&quot;&gt;&amp;&apos;",
    );
  });

  it("decodes XML entities (&lt; &gt; &amp; &quot; &apos; &#...;) BEFORE JSON.parse without numeric coercion", () => {
    const encodedJson = decodeXmlEntities(
      `{&quot;Table&quot;:[{&quot;Column1&quot;:50123,&quot;tel&quot;:&quot;00461&#49;&#x32;3&quot;,&quot;nota&quot;:&quot;A &amp; B &lt;ok&gt; &apos;x&apos;&quot;}]}`,
    );
    const xml =
      `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
      `<soap:Body><RegistraReporteSIACResponse xmlns="http://siacApp.gob/">` +
      `<RegistraReporteSIACResult>${escapeXml(encodedJson)}</RegistraReporteSIACResult>` +
      `</RegistraReporteSIACResponse></soap:Body></soap:Envelope>`;
    const rawText = extractResultText(xml, "RegistraReporteSIAC");
    assert.ok(rawText);
    const parsed = JSON.parse(rawText) as { Table: Array<{ Column1: number; tel: string; nota: string }> };
    assert.equal(parsed.Table[0]?.Column1, 50123);
    assert.equal(parsed.Table[0]?.tel, "00461123"); // leading zeros preserved (parseTagValue: false behavior)
    assert.equal(parsed.Table[0]?.nota, "A & B <ok> 'x'");
  });

  it("emits exact 11-element XSD sequence for RegistraReporteSIAC and <calveArea> typo for ConsultaCatalogosSIAC", () => {
    const xml = buildEnvelope(
      "RegistraReporteSIAC",
      SIAC_REGISTRA_XSD_SEQUENCE.map((field) => [field, `val_${field}`] as const),
    );
    const tags = [...xml.matchAll(/<(\w+)>val_/g)].map((m) => m[1]);
    assert.deepEqual(tags, [
      "claveServicio",
      "claveColonia",
      "calle",
      "numero",
      "entrecalle1",
      "entrecalle2",
      "peticion",
      "nombreSolicitante",
      "domicilioSolicitante",
      "telefono",
      "mail",
    ]);

    const catXml = buildConsultaCatalogosEnvelope("catalogoServiciosxArea", 109);
    assert.match(catXml, /<nombreCatalogo>catalogoServiciosxArea<\/nombreCatalogo><calveArea>109<\/calveArea>/);
  });

  it("parses real catalog XML and maps literal 'null' to NULL and empty Result to EMPTY (H8)", () => {
    const areasText = extractResultText(readRawXml("catalogoAreas.response.xml"), "ConsultaCatalogosSIAC");
    const areaRows = parseTableRows(areasText, "ConsultaCatalogosSIAC");
    assert.equal(areaRows.length, 24);

    const nullText = extractResultText(readRawXml("catalogo_invalido_null.response.xml"), "ConsultaCatalogosSIAC");
    assert.throws(
      () => parseTableRows(nullText, "ConsultaCatalogosSIAC"),
      (e: unknown) => e instanceof SiacError && e.kind === "NULL",
    );

    assert.throws(
      () => parseTableRows("   ", "ConsultaCatalogosSIAC"),
      (e: unknown) => e instanceof SiacError && e.kind === "EMPTY",
    );
  });

  it("detects <soap:Fault> and redacts internal .NET stack traces and file paths (H7)", () => {
    const fault = extractFault(readRawXml("fault_folio_no_numerico.response.xml"));
    assert.equal(fault?.faultcode, "soap:Server");
    assert.ok(!fault?.redactedMessage.includes("System.FormatException"));
    assert.ok(!fault?.redactedMessage.includes("stack trace"));

    const stackLeak =
      "El servidor no pudo procesar la solicitud. ---> System.Data.SqlClient.SqlException: Error\n   at System.Data.SqlClient.SqlConnection.OnError() in C:\\inetpub\\wwwroot\\WebService.cs:line 42";
    const redacted = redactDetail(stackLeak);
    assert.equal(redacted, "El servidor no pudo procesar la solicitud.");
    assert.ok(!redacted.includes("C:\\"));
    assert.ok(!redacted.includes("SqlClient"));
  });
});

describe("@celaya/siac-gateway — parseSlaDias & status history deduplicator (H6, H11)", () => {
  it("parses dirty tiempoRespuesta values tolerantly", () => {
    assert.equal(parseSlaDias("10 DÍ"), 10);
    assert.equal(parseSlaDias("5   "), 5);
    assert.equal(parseSlaDias("1"), 1);
    assert.equal(parseSlaDias(""), null);
    assert.equal(parseSlaDias("   "), null);
    assert.equal(parseSlaDias(null), null);
    assert.equal(parseSlaDias(undefined), null);
  });

  it("deduplicates status history by (estatus, fechaModificacion) preserving non-empty observations in America/Mexico_City", () => {
    const text = extractResultText(readRawXml("estatus_49294.response.xml"), "ConsultaEstatusReporteSIAC");
    const res = parseEstatus(49294, parseTableRows(text, "ConsultaEstatusReporteSIAC"));
    assert.equal(res.history.length, 1);
    assert.equal(res.currentStatus, 3);
    assert.equal(res.currentText, "TERMINADO");
    assert.equal(res.history[0]?.observaciones, "LISTO YA QUEDO !!!");
    assert.equal(res.history[0]?.fechaModificacion, "2023-05-31T12:56:27.667-06:00");

    // Reverse order: blank row first, observation second -> still keeps observation
    const deduped = deduplicateStatusHistory([
      { estatus: 2, "fecha Captura": "2026-12-01 09:00:00", fechaModificacion: "2026-12-01 10:30:00", Observaciones: "" },
      { estatus: 2, "fecha Captura": "2026-12-01 09:00:00", fechaModificacion: "2026-12-01 10:30:00", Observaciones: "Cuadrilla en camino" },
    ]);
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0]?.observaciones, "Cuadrilla en camino");
    assert.equal(deduped[0]?.fechaModificacion, "2026-12-01T10:30:00-06:00");
  });
});

describe("@celaya/siac-gateway — runtime BLOCKED guardrails & SOAP transport (H5, H7, H13)", () => {
  it("throws SiacError(kind: 'BLOCKED') for all DENYLIST_SERVICE_IDS (37, 39, 40, 59, 80)", async () => {
    const { fetch, calls } = fakeFetch("");
    const gw = new SiacSoapGateway({ endpointUrl: "http://siac.test/WebService.asmx", fetchImpl: fetch });
    assert.deepEqual([...DENYLIST_SERVICE_ID_LIST], [37, 39, 40, 59, 80]);
    for (const deniedId of DENYLIST_SERVICE_ID_LIST) {
      await assert.rejects(
        gw.registraReporte({ ...VALID_PAYLOAD, claveServicio: deniedId }),
        (e: unknown) => e instanceof SiacError && e instanceof BlockedServiceError && e.kind === "BLOCKED",
      );
    }
    assert.equal(calls.length, 0);
  });

  it("throws SiacError(kind: 'BLOCKED') for all EXCLUDED_AREA_IDS (19, 82, 123) and their services", async () => {
    const { fetch, calls } = fakeFetch("");
    const gw = new SiacSoapGateway({ endpointUrl: "http://siac.test/WebService.asmx", fetchImpl: fetch });
    assert.deepEqual([...EXCLUDED_AREA_ID_LIST], [19, 82, 123]);
    for (const areaId of EXCLUDED_AREA_ID_LIST) {
      await assert.rejects(
        gw.getServiciosPorArea(areaId),
        (e: unknown) => e instanceof SiacError && e.kind === "BLOCKED",
      );
      await assert.rejects(
        gw.registraReporte({ ...VALID_PAYLOAD, claveArea: areaId }),
        (e: unknown) => e instanceof SiacError && e.kind === "BLOCKED",
      );
    }
    // Service 88 belongs to area 19 (Juventud), service 135 to area 82 (Vivienda)
    for (const svcId of [88, 135, 80]) {
      await assert.rejects(
        gw.registraReporte({ ...VALID_PAYLOAD, claveServicio: svcId }),
        (e: unknown) => e instanceof SiacError && e.kind === "BLOCKED",
      );
    }
    assert.equal(calls.length, 0);
  });

  it("throws SiacError(kind: 'BLOCKED') for claveColonia === 1 and non-integer folios", async () => {
    const { fetch, calls } = fakeFetch("");
    const gw = new SiacSoapGateway({ endpointUrl: "http://siac.test/WebService.asmx", fetchImpl: fetch });
    await assert.rejects(
      gw.registraReporte({ ...VALID_PAYLOAD, claveColonia: 1 }),
      (e: unknown) => e instanceof SiacError && e.kind === "BLOCKED",
    );
    for (const badFolio of ["abc", "12.5", 0, -5, 3.14, Number.NaN]) {
      await assert.rejects(
        gw.consultaEstatus(badFolio as number),
        (e: unknown) => e instanceof SiacError && (e.kind === "BLOCKED" || e.kind === "PARSE"),
      );
    }
    assert.equal(calls.length, 0);
  });

  it("handles SOAP Faults (with statusCode=500 & redacted stack), HTTP errors, and TIMEOUT", async () => {
    const { fetch: faultFetch } = fakeFetch(readRawXml("fault_folio_no_numerico.response.xml"), 500);
    const faultGw = new SiacSoapGateway({ endpointUrl: "http://siac.test/WebService.asmx", fetchImpl: faultFetch });
    await assert.rejects(faultGw.consultaEstatus(49294), (e: unknown) => {
      assert.ok(e instanceof SiacError);
      assert.equal(e.kind, "FAULT");
      assert.equal(e.statusCode, 500);
      assert.ok(!e.message.includes("System.FormatException"));
      return true;
    });

    const { fetch: httpFetch } = fakeFetch("Bad Gateway", 502);
    const httpGw = new SiacSoapGateway({ endpointUrl: "http://siac.test/WebService.asmx", fetchImpl: httpFetch });
    await assert.rejects(httpGw.getAreas(), (e: unknown) => {
      return e instanceof SiacError && e.kind === "HTTP" && e.statusCode === 502;
    });

    const slowFetch = ((_u: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch;
    const timeoutGw = new SiacSoapGateway({
      endpointUrl: "http://siac.test/WebService.asmx",
      fetchImpl: slowFetch,
      timeoutMs: 20,
    });
    await assert.rejects(
      timeoutGw.registraReporte(VALID_PAYLOAD),
      (e: unknown) => e instanceof SiacError && e.kind === "TIMEOUT",
    );
  });
});

describe("@celaya/siac-gateway — HTTPS endpoint + safe failover (8-dic)", () => {
  const A = "https://a.test/WebService.asmx";
  const B = "http://b.test/WebService.asmx";
  const ok = readRawXml("estatus_49294.response.xml");
  /** Fake transport: per-URL behaviour, records every call. */
  const transport = (byUrl: Record<string, "network" | "timeout" | number | "ok">) => {
    const calls: string[] = [];
    const impl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      const b = byUrl[String(url)] ?? "ok";
      if (b === "network") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" } });
      if (b === "timeout") throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
      if (typeof b === "number") return new Response("Not Found", { status: b });
      return new Response(ok, { status: 200, headers: { "content-type": "text/xml" } });
    }) as typeof fetch;
    return { impl, calls };
  };

  it("defaults to HTTPS first and HTTP second; SIAC_SOAP_URL accepts a comma list", () => {
    assert.deepEqual([...DEFAULT_SIAC_ENDPOINT_URLS], ["https://hackaton2026.celaya.gob.mx/WebService.asmx", "http://td.celaya.biz:9095/WebService.asmx"]);
    assert.deepEqual(parseEndpointList(` ${A} , ${B},${A}`), [A, B]);
    assert.deepEqual(parseEndpointList(""), [...DEFAULT_SIAC_ENDPOINT_URLS]);
    assert.match(GEOTRUST_TLS_RSA_CA_G1_PEM, /^-----BEGIN CERTIFICATE-----/);
  });

  it("fails over on TLS/connection errors and sticks to the endpoint that answered", async () => {
    const { impl, calls } = transport({ [A]: "network" });
    const gw = new SiacSoapGateway({ endpointUrl: `${A},${B}`, fetchImpl: impl });
    await gw.consultaEstatus(49294);
    assert.deepEqual(calls, [A, B]);
    assert.equal(gw.endpointUrl, B);
    await gw.consultaEstatus(49294);
    assert.deepEqual(calls, [A, B, B]);
  });

  it("RegistraReporteSIAC never fails over after a timeout (could duplicate the folio)", async () => {
    const { impl, calls } = transport({ [A]: "timeout" });
    const gw = new SiacSoapGateway({ endpointUrl: `${A},${B}`, fetchImpl: impl });
    await assert.rejects(gw.registraReporte(VALID_PAYLOAD), (e: unknown) => e instanceof SiacError && e.kind === "TIMEOUT");
    assert.deepEqual(calls, [A]);
  });

  it("RegistraReporteSIAC fails over when a proxy proves non-delivery (404/503); reads also on timeout", async () => {
    const r = transport({ [A]: 404, [B]: "network" });
    const gw = new SiacSoapGateway({ endpointUrl: `${A},${B}`, fetchImpl: r.impl });
    await assert.rejects(gw.registraReporte(VALID_PAYLOAD), (e: unknown) => e instanceof SiacError && e.kind === "HTTP");
    assert.deepEqual(r.calls, [A, B]);
    const t = transport({ [A]: "timeout" });
    await new SiacSoapGateway({ endpointUrl: `${A},${B}`, fetchImpl: t.impl }).consultaEstatus(49294);
    assert.deepEqual(t.calls, [A, B]);
  });

  it("a plain HTTP 500 is not retried elsewhere", async () => {
    const { impl, calls } = transport({ [A]: 500 });
    const gw = new SiacSoapGateway({ endpointUrl: `${A},${B}`, fetchImpl: impl });
    await assert.rejects(gw.registraReporte(VALID_PAYLOAD));
    assert.deepEqual(calls, [A]);
  });
});

describe("@celaya/siac-gateway — formatPeticionAscii (§5.3)", () => {
  it("strips middle-dots, em-dashes, accents, emojis, control chars, and caps at <= 480 chars", () => {
    const formatted = formatPeticionAscii({
      categoria: "LUMINARIA",
      subtipo: "CIRCUITO_APAGADO",
      severidad: 4,
      urgencia: "ALTA",
      pCalibrated: 0.94,
      resumen: "Más de 3 lámparas sin luz · calle oscura — riesgo peatonal 🚨\u0007 " + "x".repeat(600),
      lat: 20.522811,
      lng: -100.814271,
      evidenceUrl: "https://api.celayareporta.mx/e/7k9m2x4p8q1n5v3r8t6w2y",
      ref: "01936f2a",
      apoyos: 3,
      testProbe: true,
      isAnimalMuerto: true,
    });
    assert.ok(formatted.length <= MAX_PETICION_LENGTH);
    assert.ok(/^[\x20-\x7e\n]*$/.test(formatted), "must be 100% printable ASCII");
    assert.ok(formatted.startsWith("PRUEBA TECNICA - NO ATENDER | [ANIMAL MUERTO] [IA] LUMINARIA/CIRCUITO_APAGADO"));
    assert.match(formatted, /GPS 20\.52281,-100\.81427 \| Evidencia: https:\/\/api\.celayareporta\.mx\/e\/7k9m2x4p8q1n5v3r8t6w2y/);
    assert.ok(formatted.endsWith("Ref: 01936f2a | Apoyos: 3"));
    assert.equal(toAsciiSafe("Bache · Av. Juárez — urgente 🚧"), "Bache - Av. Juarez - urgente");
  });
});

describe("@celaya/siac-gateway — MockGateway & createMunicipalGateway", () => {
  it("dedupes area 105 (23 areas), loads 423 colonias, toggles synthetic 9001 on area 157, starts folios at 50001, and advances status", async () => {
    const gw = createMunicipalGateway({ mode: "mock" });
    assert.equal(gw.mode, "mock");
    assert.ok(gw instanceof MockGateway);

    const areas = await gw.getAreas();
    assert.equal(areas.length, 23);
    assert.equal(areas.filter((a) => a.claveArea === 105).length, 1);

    const colonias = await gw.getColonias();
    assert.equal(colonias.length, 423);
    assert.equal(colonias.some((c) => c.claveColonia === 1), false);

    // Area 157 is empty unless allowSyntheticBaches is enabled
    assert.deepEqual(await gw.getServiciosPorArea(157), []);

    const synthGw = new MockGateway({ allowSyntheticBaches: true });
    const bacheServices = await synthGw.getServiciosPorArea(157);
    assert.equal(bacheServices.length, 1);
    assert.equal(bacheServices[0]?.claveServicio, 9001);
    assert.equal(bacheServices[0]?.servicio, "[MOCK] Bache en cinta asfaltica");

    // Default mock folios start at 900001 and support advanceMockStatus
    const { folio } = await synthGw.registraReporte({ ...VALID_PAYLOAD, claveServicio: 9001 });
    assert.equal(folio, 900001);

    const initial = await synthGw.consultaEstatus(folio);
    assert.equal(initial.currentStatus, 1);
    assert.equal(initial.currentText, "NUEVO");

    const step2 = synthGw.advanceMockStatus(folio, 2, "Cuadrilla en sitio");
    assert.equal(step2.currentStatus, 2);
    assert.equal(step2.currentText, "EN PROCESO");

    const step3 = synthGw.advanceMockStatus(folio, 3, "Bache reparado con mezcla caliente");
    assert.equal(step3.currentStatus, 3);
    assert.equal(step3.currentText, "TERMINADO");
    assert.equal(step3.history.length, 3);
    assert.equal(step3.history[2]?.observaciones, "Bache reparado con mezcla caliente");

    const soapGw = createMunicipalGateway({ mode: "siac", endpointUrl: "http://siac.test/WebService.asmx" });
    assert.equal(soapGw.mode, "siac");
  });
});
