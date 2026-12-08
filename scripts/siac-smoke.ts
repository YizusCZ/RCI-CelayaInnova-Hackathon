/**
 * READ-ONLY smoke test against the real SIAC test endpoint (PLAN §2.5 S6, Sprint 0).
 * Never calls RegistraReporteSIAC. Usage: node scripts/siac-smoke.ts [folio]
 */
import { SiacError, SiacSoapGateway } from "@celaya/siac-gateway";

const url = process.env.SIAC_SOAP_URL ?? "http://td.celaya.biz:9095/WebService.asmx";
const gw = new SiacSoapGateway({ baseUrl: url, timeoutMs: Number(process.env.SIAC_TIMEOUT_MS ?? 10000) });
const folio = process.argv[2] ?? "49294";

async function step<T>(label: string, fn: () => Promise<T>, show: (v: T) => string): Promise<boolean> {
  const t0 = performance.now();
  try {
    const v = await fn();
    console.log(`OK   ${label} (${Math.round(performance.now() - t0)} ms): ${show(v)}`);
    return true;
  } catch (err) {
    const kind = err instanceof SiacError ? err.kind : "ERROR";
    console.log(`FAIL ${label} (${Math.round(performance.now() - t0)} ms): ${kind} ${(err as Error).message}`);
    return false;
  }
}

console.log(`SIAC smoke test (read-only) → ${url}`);
const results = [
  await step("catalogoAreas", () => gw.getAreas(), (a) => `${a.length} areas unicas`),
  await step("catalogoServiciosxArea 109", () => gw.getServiciosPorArea(109), (s) => `${s.length} servicios (alumbrado)`),
  await step("catalogoServiciosxArea 157", () => gw.getServiciosPorArea(157), (s) => `${s.length} servicios (baches${s.length === 0 ? ": sigue vacio, H2" : ""})`),
  await step("catalogoColonias", () => gw.getColonias(), (c) => `${c.length} colonias validas`),
  await step(`ConsultaEstatus ${folio}`, () => gw.consultaEstatus(folio), (r) => `${r.currentText ?? "sin historial"} (${r.history.length} eventos)`),
];
process.exit(results.every(Boolean) ? 0 : 1);
