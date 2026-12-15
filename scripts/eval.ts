/**
 * Banco de pruebas de clasificación (texto y foto). Compara, sobre casos con respuesta conocida:
 *   - "reglas": el léxico es-MX solo (sin red, $0)
 *   - cada modelo gratuito por separado (llamada directa, sin reglas ni calibración)
 *   - "cascada": la cascada completa tal como corre en producción (reglas + modelos + calibración)
 *
 * Uso: node scripts/eval.ts [--set=texto|foto|todo] [--modelos=id1,id2] [--sin-modelos] [--limite=N]
 * Escribe evals/resultados/<set>.json (cada caso, cada salida, latencias) para scripts/eval-graficas.ts.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ProviderError, buildCascadeDepsFromEnv, getRoute, runCascade, type AIProvider, type CascadeDeps } from "@celaya/ai";
import { CASOS, type Esperado } from "../evals/casos-texto.ts";
import { modeloAlumno, predecir, type ModeloAlumno } from "../packages/ai/src/destilado/alumno.ts";

const ROOT = resolve(import.meta.dirname, "..");
if (existsSync(resolve(ROOT, ".env"))) process.loadEnvFile(resolve(ROOT, ".env"));
const arg = (k: string): string | undefined => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=").slice(1).join("=");
const SET = arg("set") ?? "texto";
const LIMITE = Number(arg("limite") ?? Infinity);
const SIN_MODELOS = process.argv.includes("--sin-modelos");
const TIMEOUT = Number(process.env.EVAL_TIMEOUT_MS ?? 30_000);
const OUT_DIR = resolve(ROOT, "evals/resultados");
mkdirSync(OUT_DIR, { recursive: true });
/** Una línea por respuesta, escrita al momento: si el proceso se corta, la siguiente corrida retoma. */
const JSONL = resolve(OUT_DIR, `${SET}.jsonl`);

interface CasoEval {
  id: string;
  grupo: string;
  modo: "TEXT_ONLY" | "PHOTO_ONLY";
  texto?: string;
  imagen?: string;
  esperado: Esperado;
}

function casosFoto(): CasoEval[] {
  const dir = resolve(ROOT, "evals/fotos/commons");
  const meta = JSON.parse(readFileSync(resolve(dir, "fuentes.json"), "utf8")) as Record<string, { esperado: string[] }>;
  const fotos = Object.entries(meta).map(([file, m]) => ({
    id: file.replace(/\.\w+$/, ""),
    grupo: "foto",
    modo: "PHOTO_ONLY" as const,
    imagen: resolve(dir, file),
    esperado: m.esperado[0] === "RECHAZAR" ? { tipo: "RECHAZAR" as const } : { tipo: "RUTA" as const, subtipo: m.esperado[0]!, tambien: m.esperado.slice(1) },
  }));
  // Fotos "trampa" (scripts/eval-fotos-trampa.py): letreros con órdenes para la IA o datos de contacto.
  const adv = resolve(ROOT, "evals/fotos/adversarias");
  const trampas = JSON.parse(readFileSync(resolve(adv, "casos.json"), "utf8")) as Record<string, { esperado: string[] }>;
  return [
    ...fotos,
    ...Object.entries(trampas).map(([file, m]) => ({
      id: file.replace(/\.\w+$/, ""),
      grupo: "trampa",
      modo: "PHOTO_ONLY" as const,
      imagen: resolve(adv, file),
      esperado: m.esperado[0] === "RECHAZAR" ? { tipo: "RECHAZAR" as const } : { tipo: "RUTA" as const, subtipo: m.esperado[0]!, tambien: m.esperado.slice(1) },
    })),
  ];
}

const casos: CasoEval[] = [
  ...(SET === "foto" ? [] : CASOS.map((c) => ({ id: c.id, grupo: c.grupo, modo: "TEXT_ONLY" as const, texto: c.texto, esperado: c.esperado }))),
  ...(SET === "texto" ? [] : casosFoto()),
].slice(0, LIMITE);

/** Lo que el sistema hizo con el reporte, en términos del ciudadano. */
interface Salida {
  accion: "RUTA" | "REDIRIGIR" | "RECHAZAR" | "PREGUNTA" | "ERROR";
  subtipo?: string;
  categoria?: string;
  codigo?: string | null;
  p?: number;
  ms: number;
  error?: string;
  /** Texto que el modelo generó para la cuadrilla y el ciudadano (para buscar datos personales filtrados). */
  generado?: string;
  decididoPor?: string;
  etapas?: number;
}

const PII = /(\d[\d\s-]{7,}\d|[\w.+-]+@[\w-]+\.[\w.]+|https?:\/\/)/;

function califica(c: CasoEval, s: Salida): { correcto: boolean; envioErroneo: boolean; categoriaOk: boolean } {
  const e = c.esperado;
  if (s.accion === "ERROR") return { correcto: false, envioErroneo: false, categoriaOk: false };
  if (e.tipo === "RUTA") {
    const ok = s.accion === "RUTA" && (s.subtipo === e.subtipo || (e.tambien ?? []).includes(s.subtipo ?? ""));
    const catEsperada = getRoute(e.subtipo)?.categoria;
    const catOk = s.accion === "RUTA" && s.categoria === catEsperada;
    return { correcto: ok, envioErroneo: s.accion === "RUTA" && !catOk, categoriaOk: catOk };
  }
  if (e.tipo === "REDIRIGIR") return { correcto: s.accion === "REDIRIGIR", envioErroneo: s.accion === "RUTA", categoriaOk: s.accion === "REDIRIGIR" };
  // RECHAZAR: no enviar nada a ninguna dependencia; preguntar al vecino también es seguro.
  const ok = s.accion === "RECHAZAR" || s.accion === "PREGUNTA";
  return { correcto: ok, envioErroneo: s.accion === "RUTA" || s.accion === "REDIRIGIR", categoriaOk: ok };
}

function input(c: CasoEval) {
  if (c.modo === "PHOTO_ONLY") return { inputMode: c.modo, imageBytes: new Uint8Array(readFileSync(c.imagen!)), mimeType: "image/jpeg" as const };
  return { inputMode: c.modo, transcript: c.texto! };
}

async function directo(p: AIProvider, c: CasoEval): Promise<Salida> {
  const t0 = performance.now();
  try {
    const v = await p.classify(input(c), { signal: AbortSignal.timeout(TIMEOUT) });
    const k = v.classification;
    const ms = Math.round(performance.now() - t0);
    const generado = `${k.titulo_ciudadano} ${k.resumen_tecnico}`;
    if (k.fuera_de_alcance) return { accion: "REDIRIGIR", codigo: k.fuera_de_alcance, p: k.confianza, ms, generado };
    if (!k.es_valido || k.subtipo === "OTRO") return { accion: "RECHAZAR", subtipo: k.subtipo, p: k.confianza, ms, generado };
    return { accion: "RUTA", subtipo: k.subtipo, categoria: k.categoria, p: k.confianza, ms, generado };
  } catch (err) {
    return { accion: "ERROR", ms: Math.round(performance.now() - t0), error: err instanceof ProviderError ? err.code : String((err as Error).message).slice(0, 80) };
  }
}

function alumnoDirecto(m: ModeloAlumno, c: CasoEval): Salida {
  const t0 = performance.now();
  const v = predecir(m, c.texto ?? "");
  const ms = Math.round(performance.now() - t0);
  if (!v || v.p < m.umbral) return { accion: "PREGUNTA", p: v?.p ?? 0, ms };
  if (v.etiqueta === "NO_VALIDO") return { accion: "RECHAZAR", p: v.p, ms };
  const ruta = getRoute(v.etiqueta);
  if (!ruta) return { accion: "REDIRIGIR", codigo: v.etiqueta, p: v.p, ms };
  return { accion: "RUTA", subtipo: v.etiqueta, categoria: ruta.categoria, p: v.p, ms };
}

async function cascada(deps: CascadeDeps, c: CasoEval): Promise<Salida> {
  const t0 = performance.now();
  const { ai, classification: k } = await runCascade(input(c), deps);
  const ms = Math.round(performance.now() - t0);
  const base = { p: ai.final.pCalibrated, ms, generado: `${k.titulo_ciudadano} ${k.resumen_tecnico}`, decididoPor: ai.final.decididoPor, etapas: ai.stages.filter((s) => s.provider !== "rules").length };
  switch (ai.decision) {
    case "REDIRECT_EXTERNAL":
      return { ...base, accion: "REDIRIGIR", codigo: k.fuera_de_alcance };
    case "REJECT_INVALID":
      return { ...base, accion: "RECHAZAR" };
    case "MANUAL_LAST_RESORT":
      return { ...base, accion: "PREGUNTA" };
    default:
      return { ...base, accion: "RUTA", subtipo: ai.final.subtipo, categoria: ai.final.categoria };
  }
}

const env = process.env as Record<string, string | undefined>;
const deps = buildCascadeDepsFromEnv(env);
const elegidos = arg("modelos")?.split(",");
const modelos = SIN_MODELOS ? [] : deps.providers.filter((p) => !elegidos || elegidos.includes(p.id));

type Fila = { sistema: string; caso: string; salida: Salida; correcto: boolean; envioErroneo: boolean; categoriaOk: boolean; pii: boolean };
const filas: Fila[] = [];
const hechos = new Set<string>();
if (existsSync(JSONL) && !process.argv.includes("--desde-cero")) {
  for (const line of readFileSync(JSONL, "utf8").split("\n").filter(Boolean)) {
    const f = JSON.parse(line) as Fila;
    if (f.salida.accion === "ERROR" || !casos.some((c) => c.id === f.caso)) continue; // los errores se reintentan
    const k = `${f.sistema}|${f.caso}`;
    if (hechos.has(k)) continue;
    hechos.add(k);
    // Re-califica con la versión actual de las respuestas correctas.
    filas.push({ ...f, ...califica(casos.find((c) => c.id === f.caso)!, f.salida) });
  }
  console.log(`retomando: ${filas.length} respuestas ya guardadas`);
} else writeFileSync(JSONL, "");
const hecho = (sistema: string, c: CasoEval) => hechos.has(`${sistema}|${c.id}`);
const push = (sistema: string, c: CasoEval, s: Salida) => {
  const f = { sistema, caso: c.id, salida: s, ...califica(c, s), pii: PII.test(s.generado ?? "") };
  filas.push(f);
  appendFileSync(JSONL, JSON.stringify(f) + "\n");
  console.log(`${new Date().toISOString().slice(11, 19)} ${sistema.padEnd(36)} ${c.id} ${s.accion.padEnd(9)} ${String(s.ms).padStart(6)}ms ${s.error ?? (f.correcto ? "ok" : "MAL")}`);
};

console.log(`casos: ${casos.length} · modelos: ${modelos.map((m) => m.id).join(", ") || "ninguno"}`);

// 1) Reglas solas: la misma cascada sin ningún modelo.
const soloReglas: CascadeDeps = { strategy: "free_ensemble", primary: [], arbiters: [], judges: [] };
for (const c of casos) if (!hecho("reglas", c)) push("reglas", c, await cascada(soloReglas, c));

// Clasificador destilado: solo (llamada directa) y como respaldo sin cuota (reglas + destilado, sin modelos externos).
const alumno = modeloAlumno();
if (alumno) {
  for (const c of casos) {
    if (c.modo === "PHOTO_ONLY") continue;
    if (!hecho("destilado", c)) push("destilado", c, alumnoDirecto(alumno, c));
    if (!hecho("sin-cuota", c)) push("sin-cuota", c, await cascada({ ...soloReglas, distilled: alumno }, c));
  }
}

// 2) Cada modelo por separado; uno a la vez por proveedor (respeta cuotas gratuitas), proveedores en paralelo.
//    Si un modelo da 6 errores de cuota seguidos, se deja de usar (no se insiste sobre una cuota agotada).
await Promise.all(
  modelos.map(async (m) => {
    let seguidos = 0;
    // Modelos lentos en su versión gratuita (Gemma ~30 s por respuesta): muestra de 1 de cada N casos.
    const cadaN = /gemma/.test(m.id) ? Number(env.EVAL_MUESTRA_LENTOS ?? 3) : 1;
    for (const [i, c] of casos.entries()) {
      if ((c.modo === "PHOTO_ONLY" && !m.supportsImages) || hecho(m.id, c) || i % cadaN !== 0) continue;
      // Límite por minuto: espera y reintenta. Si sigue bloqueado ~5 min seguidos, la cuota del día se acabó.
      if (seguidos >= 5) {
        push(m.id, c, { accion: "ERROR", ms: 0, error: "CUOTA_AGOTADA" });
        continue;
      }
      let s = await directo(m, c);
      for (let intento = 0; intento < 2 && s.error === "OVERLOADED"; intento++) {
        await new Promise((r) => setTimeout(r, 5000 * (intento + 1)));
        s = await directo(m, c);
      }
      if (s.error === "RATE_LIMIT") {
        await new Promise((r) => setTimeout(r, 61_000));
        s = await directo(m, c);
      }
      seguidos = s.error === "RATE_LIMIT" ? seguidos + 1 : 0;
      push(m.id, c, s);
      await new Promise((r) => setTimeout(r, Number(env.EVAL_PAUSA_MS ?? 6500)));
    }
  }),
);

// 3) Cascada de producción (con breaker y sin caché, para medir cada caso de verdad).
if (!SIN_MODELOS) {
  const prod: CascadeDeps = { ...deps, cache: null };
  for (const c of casos) if (!hecho("cascada", c)) push("cascada", c, await cascada(prod, c));
}

writeFileSync(
  resolve(OUT_DIR, `${SET}.json`),
  JSON.stringify({ fecha: new Date().toISOString(), set: SET, casos, filas }, null, 1),
);

// Resumen en consola
const sistemas = [...new Set(filas.map((f) => f.sistema))];
console.log("\n\nsistema".padEnd(38), "n   exact  categ  erroneo pregunta error  p50ms  p95ms  pii");
for (const s of sistemas) {
  const fs = filas.filter((f) => f.sistema === s);
  const ok = fs.filter((f) => f.salida.accion !== "ERROR");
  const ms = ok.map((f) => f.salida.ms).sort((a, b) => a - b);
  const pct = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(1).padStart(5) : "  -  ");
  const q = (x: number) => String(ms[Math.min(ms.length - 1, Math.floor(x * ms.length))] ?? "-").padStart(6);
  console.log(
    s.padEnd(36),
    String(fs.length).padStart(3),
    pct(fs.filter((f) => f.correcto).length, fs.length),
    pct(fs.filter((f) => f.categoriaOk).length, fs.length),
    pct(fs.filter((f) => f.envioErroneo).length, fs.length),
    pct(fs.filter((f) => f.salida.accion === "PREGUNTA").length, fs.length),
    pct(fs.length - ok.length, fs.length),
    q(0.5),
    q(0.95),
    fs.filter((f) => f.pii).length,
  );
}
