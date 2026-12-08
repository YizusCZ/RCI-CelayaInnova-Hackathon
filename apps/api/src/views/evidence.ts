import type { ReportRow } from "../db.ts";

const esc = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

const ESTADO_LABEL: Record<string, string> = {
  PENDING_COMMIT: "Enviando",
  COMMITTING: "Enviando",
  HALTED_FOR_CORRECTION: "En correccion",
  CORRECTED_READY: "Enviando",
  RECIBIDO: "Recibido",
  PENDIENTE_CANALIZACION: "Pendiente de canalizacion",
  EN_PROCESO: "En proceso",
  RESUELTO: "Resuelto",
  NO_PROCEDE: "No procede",
  NEEDS_RECONCILIATION: "En verificacion",
};

/**
 * SSR evidence sheet for municipal crews (`GET /e/:token`, §5.3): photo, objective observation,
 * AI technical summary, severity, folio, supporters and a link to the exact point. Zero PII.
 */
export function renderEvidencePage(r: ReportRow, photoUrl: string | null): string {
  const c = JSON.parse(r.classification_json) as {
    observacion_objetiva?: { entorno_visible?: string; objetos_detectados?: string[]; posible_captura_pantalla?: boolean };
    riesgos?: string[];
  };
  const obs = c.observacion_objetiva ?? {};
  const maps = `https://www.google.com/maps?q=${r.lat.toFixed(5)},${r.lng.toFixed(5)}`;
  const osm = `https://www.openstreetmap.org/?mlat=${r.lat.toFixed(5)}&mlon=${r.lng.toFixed(5)}#map=19/${r.lat.toFixed(5)}/${r.lng.toFixed(5)}`;
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Ficha ${esc(r.folio ? `#${r.folio}` : r.id)} · Celaya Reporta</title>
<style>
:root{color-scheme:light;--fg:#0f172a;--bg:#f4f6f8;--card:#fff;--muted:#5b6779;--accent:#911e3c;--gold:#c89f5a;--warn:#8a5a00}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:720px;margin:0 auto;padding:16px}article{background:var(--card);border-radius:20px;padding:20px;box-shadow:0 8px 24px #0f172a14,0 1px 3px #0f172a0a;border-top:4px solid var(--gold)}
h1{font-size:1.35rem;margin:.2rem 0 .4rem}.meta{color:var(--muted);font-size:.9rem}
img{width:100%;border-radius:10px;margin:12px 0;background:#0001}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 14px;margin:14px 0}dt{color:var(--muted)}dd{margin:0;font-weight:600}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;background:var(--accent);color:#fff;font-size:.85rem;font-weight:700}
.warn{color:var(--warn)}a.btn{display:inline-block;margin:6px 8px 0 0;padding:12px 18px;border-radius:16px;background:var(--accent);color:#fff;text-decoration:none;font-weight:700}
footer{color:var(--muted);font-size:.8rem;margin-top:14px}
</style></head><body><main><article>
<p class="meta">Ficha de evidencia para cuadrilla · Municipio de Celaya</p>
<h1>${esc(r.titulo)}</h1>
<p><span class="badge">${esc(ESTADO_LABEL[r.estado] ?? r.estado)}</span> ${r.folio ? `Folio SIAC <strong>#${r.folio}</strong>` : ""}</p>
${photoUrl ? `<img src="${esc(photoUrl)}" alt="Foto del reporte (sin metadatos)">` : `<p class="meta">Reporte sin fotografia (voz/texto).</p>`}
<dl>
<dt>Servicio</dt><dd>${esc(r.servicio ?? "Pendiente de canalizacion")}</dd>
<dt>Dependencia</dt><dd>${esc(r.dependencia ?? "-")}</dd>
<dt>Ubicacion</dt><dd>${esc(r.calle)} ${esc(r.numero)}, ${esc(r.colonia)}</dd>
<dt>Severidad</dt><dd>${esc(r.severidad)}/5 · urgencia ${esc(r.urgencia)}</dd>
<dt>Apoyos vecinales</dt><dd>${esc(r.apoyos)}</dd>
<dt>Riesgos</dt><dd>${esc((c.riesgos ?? []).join(", ") || "-")}</dd>
</dl>
<p><strong>Resumen tecnico (IA):</strong> ${esc(r.resumen)}</p>
${obs.entorno_visible ? `<p><strong>Observacion objetiva:</strong> ${esc(obs.entorno_visible)}${obs.objetos_detectados?.length ? ` (${esc(obs.objetos_detectados.join(", "))})` : ""}</p>` : ""}
${obs.posible_captura_pantalla ? `<p class="warn">Posible foto tomada a una pantalla: verificar en sitio.</p>` : ""}
<a class="btn" href="${maps}" rel="noopener">Abrir punto exacto</a><a class="btn" href="${osm}" rel="noopener">Ver en OpenStreetMap</a>
<footer>GPS ${r.lat.toFixed(5)}, ${r.lng.toFixed(5)} · Clasificado por IA (p=${r.p_calibrated.toFixed(2)}) · Sin datos personales del ciudadano.</footer>
</article></main></body></html>`;
}
