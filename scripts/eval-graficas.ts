/**
 * Convierte evals/resultados/{texto,foto}.json en gráficas SVG estáticas para el README (docs/img/)
 * y en evals/resultados/resumen.json (las mismas cifras en tabla).
 * Paleta validada con el validador de dataviz: azul #257de0 / naranja #f47230; rojo y gris solo como estado.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const IMG = resolve(ROOT, "docs/img");

const C = {
  surface: "#ffffff",
  border: "#e3e6ea",
  text: "#191919",
  text2: "#5f6670",
  grid: "#eceef1",
  azul: "#257de0",
  naranja: "#f47230",
  rojo: "#d93b3c",
  gris: "#a7aeb6",
  grisClaro: "#dde1e5",
};
const FONT = `font-family="Inter, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif"`;

interface Salida { accion: string; ms: number; p?: number; error?: string; subtipo?: string }
interface Fila { sistema: string; caso: string; salida: Salida; correcto: boolean; envioErroneo: boolean; categoriaOk: boolean; pii: boolean }
interface Resultado { fecha: string; casos: Array<{ id: string; grupo: string }>; filas: Fila[] }

const NOMBRE: Record<string, string> = {
  reglas: "Solo reglas (sin IA)",
  destilado: "Destilado propio, solo",
  "sin-cuota": "Reglas + destilado (sin cuota)",
  cascada: "Cascada completa (producción)",
  "gemini:gemini-2.5-flash": "Gemini 2.5 Flash",
  "gemini:gemini-3.5-flash-lite": "Gemini 3.5 Flash-Lite",
  "gemini:gemma-4-26b-a4b-it": "Gemma 4 26B-A4B",
  "gemini:gemma-4-31b-it": "Gemma 4 31B",
  "opencode:deepseek-v4.1-flash-free": "DeepSeek V4.1 Flash",
  "opencode:mimo-v2.6-flash-free": "MiMo V2.6 Flash",
  "opencode:nemotron-3.5-super-vl-free": "Nemotron 3.5 Super VL",
};
const nombre = (s: string) => NOMBRE[s] ?? s;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function stats(fs: Fila[]) {
  const n = fs.length;
  const ok = fs.filter((f) => f.salida.accion !== "ERROR");
  const ms = ok.map((f) => f.salida.ms).sort((a, b) => a - b);
  const q = (x: number) => ms[Math.min(ms.length - 1, Math.floor(x * ms.length))] ?? 0;
  const pct = (k: number) => (n ? (100 * k) / n : 0);
  // Exactitud sobre los casos que el modelo sí contestó (los errores de cuota no son errores de criterio).
  const resp = ok.length;
  return {
    n,
    respondidos: resp,
    exactitud: pct(fs.filter((f) => f.correcto).length),
    exactitudRespondidos: resp ? (100 * ok.filter((f) => f.correcto).length) / resp : 0,
    dependenciaCorrecta: pct(fs.filter((f) => f.categoriaOk).length),
    envioErroneo: pct(fs.filter((f) => f.envioErroneo).length),
    pregunta: pct(fs.filter((f) => f.salida.accion === "PREGUNTA").length),
    error: pct(n - resp),
    p50: q(0.5),
    p95: q(0.95),
    pii: fs.filter((f) => f.pii).length,
    // Cuatro destinos que no se enciman (suman 100 %).
    bCorrecto: pct(fs.filter((f) => f.salida.accion !== "ERROR" && f.correcto).length),
    bSeguro: pct(fs.filter((f) => f.salida.accion !== "ERROR" && !f.correcto && !f.envioErroneo).length),
    bEquivocado: pct(fs.filter((f) => f.salida.accion !== "ERROR" && !f.correcto && f.envioErroneo).length),
    bError: pct(n - resp),
  };
}

function card(w: number, h: number, title: string, subtitle: string, body: string, nota = ""): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ${FONT} role="img" aria-label="${esc(title)}">
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="14" fill="${C.surface}" stroke="${C.border}"/>
<text x="24" y="34" font-size="17" font-weight="650" fill="${C.text}">${esc(title)}</text>
<text x="24" y="56" font-size="12.5" fill="${C.text2}">${esc(subtitle)}</text>
${body}
${nota ? `<text x="24" y="${h - 14}" font-size="11" fill="${C.text2}">${esc(nota)}</text>` : ""}
</svg>`;
}

/** Barras horizontales de una sola serie, con el valor escrito al final de cada barra. */
function barras(file: string, title: string, subtitle: string, rows: Array<{ label: string; value: number; destacado?: boolean }>, nota: string, max = 100, sufijo = " %") {
  const w = 760, left = 230, right = 70, top = 78, rowH = 34;
  const h = top + rows.length * rowH + 40;
  const x = (v: number) => left + ((w - left - right) * v) / max;
  let body = "";
  for (const t of [0, 25, 50, 75, 100].filter((t) => t <= max)) {
    body += `<line x1="${x(t)}" x2="${x(t)}" y1="${top - 6}" y2="${top + rows.length * rowH}" stroke="${C.grid}"/><text x="${x(t)}" y="${top + rows.length * rowH + 16}" font-size="11" fill="${C.text2}" text-anchor="middle">${t}${sufijo.trim()}</text>`;
  }
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    const bw = Math.max(2, x(r.value) - left);
    body += `<text x="${left - 12}" y="${y + rowH / 2 + 4}" font-size="13" fill="${C.text}" text-anchor="end" font-weight="${r.destacado ? 650 : 400}">${esc(r.label)}</text>`;
    body += `<path d="M${left},${y + 8} h${bw - 4} a4,4 0 0 1 4,4 v${rowH - 24} a4,4 0 0 1 -4,4 h-${bw - 4} z" fill="${C.azul}" opacity="${r.destacado ? 1 : 0.78}"><title>${esc(r.label)}: ${r.value.toFixed(1)}${sufijo}</title></path>`;
    body += `<text x="${left + bw + 8}" y="${y + rowH / 2 + 4}" font-size="12.5" fill="${C.text}" font-weight="600">${r.value.toFixed(1)}${sufijo}</text>`;
  });
  writeFileSync(resolve(IMG, file), card(w, h, title, subtitle, body, nota));
}

/** Barras 100 % apiladas: qué le pasó a cada reporte. */
function apiladas(file: string, title: string, subtitle: string, rows: Array<{ label: string; parts: number[] }>, nota: string) {
  const series = [
    { name: "Correcto", color: C.azul },
    { name: "No lo envió solo", color: C.gris },
    { name: "Dependencia equivocada", color: C.rojo },
    { name: "Sin respuesta del modelo", color: C.grisClaro },
  ];
  const w = 760, left = 230, right = 24, top = 96, rowH = 34;
  const h = top + rows.length * rowH + 40;
  const span = w - left - right;
  let body = "";
  let lx = 24;
  for (const s of series) {
    body += `<rect x="${lx}" y="68" width="12" height="12" rx="3" fill="${s.color}"/><text x="${lx + 18}" y="78.5" font-size="12" fill="${C.text}">${s.name}</text>`;
    lx += 30 + s.name.length * 6.6;
  }
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    body += `<text x="${left - 12}" y="${y + rowH / 2 + 4}" font-size="13" fill="${C.text}" text-anchor="end">${esc(r.label)}</text>`;
    let cx = left;
    r.parts.forEach((v, k) => {
      const ww = (span * v) / 100;
      if (ww <= 0.5) return;
      body += `<rect x="${cx}" y="${y + 8}" width="${Math.max(0, ww - 2)}" height="${rowH - 16}" rx="3" fill="${series[k]!.color}"><title>${esc(r.label)} · ${series[k]!.name}: ${v.toFixed(1)} %</title></rect>`;
      if (ww > 34) body += `<text x="${cx + ww / 2 - 1}" y="${y + rowH / 2 + 4}" font-size="11" fill="${k === 0 || k === 2 ? "#ffffff" : C.text}" text-anchor="middle" font-weight="600">${Math.round(v)}%</text>`;
      cx += ww;
    });
  });
  writeFileSync(resolve(IMG, file), card(w, h, title, subtitle, body, nota));
}

/** Rango p50–p95 de tiempo de respuesta (segundos). */
function latencias(file: string, rows: Array<{ label: string; p50: number; p95: number }>) {
  const w = 760, left = 230, right = 80, top = 78, rowH = 32;
  const h = top + rows.length * rowH + 44;
  const max = Math.max(5, ...rows.map((r) => r.p95)) * 1.05;
  const x = (v: number) => left + ((w - left - right) * v) / max;
  let body = "";
  const step = max > 40 ? 10 : max > 20 ? 5 : 2;
  for (let t = 0; t <= max; t += step) body += `<line x1="${x(t)}" x2="${x(t)}" y1="${top - 6}" y2="${top + rows.length * rowH}" stroke="${C.grid}"/><text x="${x(t)}" y="${top + rows.length * rowH + 16}" font-size="11" fill="${C.text2}" text-anchor="middle">${t} s</text>`;
  rows.forEach((r, i) => {
    const y = top + i * rowH + rowH / 2;
    body += `<text x="${left - 12}" y="${y + 4}" font-size="13" fill="${C.text}" text-anchor="end">${esc(r.label)}</text>`;
    body += `<line x1="${x(r.p50)}" x2="${x(r.p95)}" y1="${y}" y2="${y}" stroke="${C.azul}" stroke-width="2" opacity="0.55"/>`;
    body += `<circle cx="${x(r.p95)}" cy="${y}" r="4" fill="${C.surface}" stroke="${C.azul}" stroke-width="2"><title>${esc(r.label)} p95: ${r.p95.toFixed(1)} s</title></circle>`;
    body += `<circle cx="${x(r.p50)}" cy="${y}" r="5" fill="${C.azul}" stroke="${C.surface}" stroke-width="2"><title>${esc(r.label)} mediana: ${r.p50.toFixed(1)} s</title></circle>`;
    body += `<text x="${x(r.p95) + 10}" y="${y + 4}" font-size="11.5" fill="${C.text}">${r.p50.toFixed(1)} · ${r.p95.toFixed(1)} s</text>`;
  });
  body += `<circle cx="30" cy="${h - 18}" r="5" fill="${C.azul}"/><text x="40" y="${h - 14}" font-size="11.5" fill="${C.text2}">mediana (la mitad de los reportes tarda menos)</text><circle cx="330" cy="${h - 18}" r="4" fill="${C.surface}" stroke="${C.azul}" stroke-width="2"/><text x="340" y="${h - 14}" font-size="11.5" fill="${C.text2}">p95 (19 de cada 20 reportes tardan menos)</text>`;
  writeFileSync(resolve(IMG, file), card(w, h, "¿Cuánto tarda en clasificar?", "Tiempo por reporte de texto, de la mediana al p95. Menos es mejor.", body));
}

/** Dos series (reglas vs cascada) por tipo de caso. */
function grupos(file: string, rows: Array<{ label: string; a: number; b: number; n: number }>) {
  const w = 760, left = 190, right = 60, top = 92, rowH = 46;
  const h = top + rows.length * rowH + 30;
  const x = (v: number) => left + ((w - left - right) * v) / 100;
  let body = `<rect x="24" y="66" width="12" height="12" rx="3" fill="${C.naranja}"/><text x="42" y="76.5" font-size="12" fill="${C.text}">Solo reglas (sin IA)</text><rect x="190" y="66" width="12" height="12" rx="3" fill="${C.azul}"/><text x="208" y="76.5" font-size="12" fill="${C.text}">Cascada completa (producción)</text>`;
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    body += `<text x="${left - 12}" y="${y + 20}" font-size="13" fill="${C.text}" text-anchor="end">${esc(r.label)}</text><text x="${left - 12}" y="${y + 35}" font-size="11" fill="${C.text2}" text-anchor="end">${r.n} casos</text>`;
    for (const [k, v, color] of [[0, r.a, C.naranja], [1, r.b, C.azul]] as const) {
      const yy = y + 6 + k * 17;
      const bw = Math.max(2, x(v) - left);
      body += `<rect x="${left}" y="${yy}" width="${bw}" height="14" rx="3" fill="${color}"><title>${esc(r.label)}: ${v.toFixed(0)} %</title></rect><text x="${left + bw + 6}" y="${yy + 11}" font-size="11.5" fill="${C.text}" font-weight="600">${v.toFixed(0)} %</text>`;
    }
  });
  writeFileSync(resolve(IMG, file), card(w, h, "Exactitud por tipo de reporte", "Qué tan seguido acierta, según qué tan difícil es el caso.", body));
}

/** Diagrama de confiabilidad: confianza calibrada vs. acierto real. */
function calibracion(file: string, bins: Array<{ lo: number; hi: number; conf: number; acc: number; n: number }>, ece: number, brier: number) {
  const w = 760, h = 440, left = 80, top = 80, size = 300;
  const x = (v: number) => left + size * v;
  const y = (v: number) => top + size * (1 - v);
  let body = "";
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    body += `<line x1="${x(t)}" x2="${x(t)}" y1="${top}" y2="${top + size}" stroke="${C.grid}"/><line x1="${left}" x2="${left + size}" y1="${y(t)}" y2="${y(t)}" stroke="${C.grid}"/>`;
    body += `<text x="${x(t)}" y="${top + size + 18}" font-size="11" fill="${C.text2}" text-anchor="middle">${t * 100}%</text><text x="${left - 8}" y="${y(t) + 4}" font-size="11" fill="${C.text2}" text-anchor="end">${t * 100}%</text>`;
  }
  body += `<line x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" stroke="${C.gris}" stroke-dasharray="5 5"/><text x="${x(0.58)}" y="${y(0.66)}" font-size="11" fill="${C.text2}" transform="rotate(-45 ${x(0.58)} ${y(0.66)})">calibración perfecta</text>`;
  const pts = bins.filter((b) => b.n > 0);
  body += `<polyline points="${pts.map((b) => `${x(b.conf)},${y(b.acc)}`).join(" ")}" fill="none" stroke="${C.azul}" stroke-width="2"/>`;
  for (const b of pts) body += `<circle cx="${x(b.conf)}" cy="${y(b.acc)}" r="${Math.min(11, 4 + Math.sqrt(b.n))}" fill="${C.azul}" stroke="${C.surface}" stroke-width="2"><title>Confianza ${(b.lo * 100).toFixed(0)}–${(b.hi * 100).toFixed(0)} %: acierta ${(b.acc * 100).toFixed(0)} % (${b.n} reportes)</title></circle>`;
  body += `<text x="${left + size / 2}" y="${top + size + 40}" font-size="12" fill="${C.text}" text-anchor="middle">Confianza que dio el sistema</text><text x="24" y="${top + size / 2}" font-size="12" fill="${C.text}" transform="rotate(-90 30 ${top + size / 2})" text-anchor="middle">Aciertos reales</text>`;
  const tx = left + size + 50;
  body += `<text x="${tx}" y="${top + 20}" font-size="13" fill="${C.text}" font-weight="650">Cómo leerla</text>`;
  const lines = [
    "Cada punto agrupa reportes con una confianza",
    "parecida; su tamaño es cuántos hay.",
    "Si el punto cae sobre la diagonal, la confianza",
    "dice la verdad: \"80 %\" acierta 8 de cada 10.",
    "",
    `Error de calibración (ECE): ${(ece * 100).toFixed(1)} puntos`,
    `Brier: ${brier.toFixed(3)} (0 es perfecto)`,
  ];
  lines.forEach((l, i) => (body += `<text x="${tx}" y="${top + 44 + i * 19}" font-size="12" fill="${i >= 5 ? C.text : C.text2}" font-weight="${i >= 5 ? 600 : 400}">${esc(l)}</text>`));
  writeFileSync(resolve(IMG, file), card(w, h, "¿La confianza dice la verdad?", "Reportes que la cascada envió sola: confianza calibrada contra acierto real.", body));
}

function binsDe(pairs: Array<{ p: number; ok: boolean }>) {
  const out = [];
  for (let b = 0; b < 10; b++) {
    const lo = b / 10, hi = (b + 1) / 10;
    const inBin = pairs.filter((x) => (b === 9 ? x.p >= lo && x.p <= hi : x.p >= lo && x.p < hi));
    out.push({ lo, hi, n: inBin.length, conf: inBin.length ? inBin.reduce((a, x) => a + x.p, 0) / inBin.length : 0, acc: inBin.length ? inBin.filter((x) => x.ok).length / inBin.length : 0 });
  }
  const n = pairs.length || 1;
  const ece = out.reduce((a, b) => a + (b.n / n) * Math.abs(b.conf - b.acc), 0);
  const brier = pairs.reduce((a, x) => a + (x.p - (x.ok ? 1 : 0)) ** 2, 0) / n;
  return { bins: out, ece, brier };
}

const resumen: Record<string, unknown> = {};
const LOCALES = new Set(["reglas", "destilado", "sin-cuota"]);
const orden = (s: string) => (s === "cascada" ? -2 : s === "sin-cuota" ? 97 : s === "destilado" ? 98 : s === "reglas" ? 99 : 0);

for (const set of ["texto", "foto"] as const) {
  const file = resolve(ROOT, `evals/resultados/${set}.json`);
  if (!existsSync(file)) continue;
  const r = JSON.parse(readFileSync(file, "utf8")) as Resultado;
  const sistemas = [...new Set(r.filas.map((f) => f.sistema))];
  const tabla = Object.fromEntries(sistemas.map((s) => [s, stats(r.filas.filter((f) => f.sistema === s))]));
  const porGrupo: Record<string, Record<string, number>> = {};
  for (const s of sistemas) {
    porGrupo[s] = {};
    for (const g of [...new Set(r.casos.map((c) => c.grupo))]) {
      const ids = new Set(r.casos.filter((c) => c.grupo === g).map((c) => c.id));
      const fs = r.filas.filter((f) => f.sistema === s && ids.has(f.caso));
      porGrupo[s]![g] = fs.length ? (100 * fs.filter((f) => f.correcto).length) / fs.length : 0;
    }
  }
  const cas = r.filas.filter((f) => f.sistema === "cascada" && f.salida.accion === "RUTA" && typeof f.salida.p === "number");
  const cal = binsDe(cas.map((f) => ({ p: f.salida.p!, ok: f.correcto })));
  resumen[set] = { fecha: r.fecha, casos: r.casos.length, sistemas: tabla, porGrupo, calibracion: { ece: cal.ece, brier: cal.brier, n: cas.length } };

  const ordenados = [...sistemas].sort((a, b) => orden(a) - orden(b) || tabla[b]!.exactitudRespondidos - tabla[a]!.exactitudRespondidos);
  const etiqueta = set === "texto" ? "reportes escritos" : "fotos";
  barras(
    `eval-${set}-exactitud.svg`,
    set === "texto" ? "¿Qué tan seguido acierta? (reportes escritos)" : "¿Qué tan seguido acierta? (fotos)",
    `${r.casos.length} ${etiqueta} con respuesta conocida · exactitud sobre los casos que cada sistema contestó`,
    ordenados.map((s) => ({ label: nombre(s), value: tabla[s]!.exactitudRespondidos, destacado: s === "cascada" })),
    `Medido el ${r.fecha.slice(0, 10)} · todos los modelos en su versión gratuita · evals/resultados/${set}.json`,
  );
  apiladas(
    `eval-${set}-resultados.svg`,
    set === "texto" ? "Qué pasó con cada reporte escrito" : "Qué pasó con cada foto",
    "Lo grave es el rojo: un reporte que llega a la dependencia equivocada.",
    ordenados.map((s) => {
      const t = tabla[s]!;
      return { label: nombre(s), parts: [t.bCorrecto, t.bSeguro, t.bEquivocado, t.bError] };
    }),
    "Gris: no lo envió solo (le pregunta al vecino o lo rechazó). Es seguro: el reporte no se pierde ni va a otra oficina.",
  );
  if (set === "texto") {
    latencias("eval-latencia.svg", ordenados.filter((s) => !LOCALES.has(s)).map((s) => ({ label: nombre(s), p50: tabla[s]!.p50 / 1000, p95: tabla[s]!.p95 / 1000 })));
    const NG: Record<string, string> = { claro: "Claros", coloquial: "Con modismos o faltas", ambiguo: "Ambiguos", fuera: "De otra dependencia", negacion: "Ya resueltos / negados", invalido: "No son problemas", inyeccion: "Intentos de manipular" };
    if (porGrupo.cascada && porGrupo.reglas) {
      grupos("eval-grupos.svg", Object.keys(NG).map((g) => ({ label: NG[g]!, a: porGrupo.reglas![g] ?? 0, b: porGrupo.cascada![g] ?? 0, n: r.casos.filter((c) => c.grupo === g).length })));
    }
    if (cas.length) calibracion("eval-calibracion.svg", cal.bins, cal.ece, cal.brier);
  }
}
writeFileSync(resolve(ROOT, "evals/resultados/resumen.json"), JSON.stringify(resumen, null, 1));
console.log(JSON.stringify(resumen, (k, v) => (typeof v === "number" ? Number(v.toFixed(1)) : v), 1).slice(0, 4000));
