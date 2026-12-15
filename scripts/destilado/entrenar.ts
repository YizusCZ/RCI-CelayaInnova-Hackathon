/**
 * Paso 2 de la destilación: entrena el "alumno" con las etiquetas del maestro.
 *  - Validación cruzada de 5 partes agrupando por frase semilla (las variantes de una frase nunca quedan
 *    a la vez en entrenamiento y en prueba) para medir fidelidad al maestro y elegir el umbral.
 *  - Entrena el modelo final con todo el corpus, poda pesos pequeños y guarda
 *    packages/ai/src/destilado/modelo.json y evals/destilado/entrenamiento.json.
 *
 *   node scripts/destilado/entrenar.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ModeloAlumno, predecir, rasgos } from "../../packages/ai/src/destilado/alumno.ts";
import { generarCorpus } from "./corpus.ts";
import { ETIQUETAS } from "./etiquetas.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const semillaDe = new Map(generarCorpus().map((e) => [e.id, e.semilla]));
const datos = readFileSync(resolve(ROOT, "evals/destilado/etiquetas.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l) as { id: string; tema: string; texto: string; etiqueta: string; maestro: string })
  .map((d) => ({ ...d, semilla: semillaDe.get(d.id) ?? 0, f: rasgos(d.texto), y: ETIQUETAS.indexOf(d.etiqueta) }))
  .filter((d) => d.y >= 0);

// Solo rasgos que aparecen en al menos 2 frases: los de una sola frase memorizan en vez de generalizar.
const df = new Map<string, number>();
for (const d of datos) for (const f of d.f) df.set(f, (df.get(f) ?? 0) + 1);
for (const d of datos) d.f = d.f.filter((f) => (df.get(f) ?? 0) >= 2);

const K = ETIQUETAS.length;
const EPOCAS = Number(process.env.EPOCAS ?? 15);
const L2 = Number(process.env.L2 ?? 1e-3);
const LR = Number(process.env.LR ?? 0.2);
const PODA = 0.05;

function entrenar(filas: typeof datos): ModeloAlumno {
  const W = new Map<string, Float64Array>();
  const G = new Map<string, Float64Array>();
  const b = new Float64Array(K);
  const gb = new Float64Array(K).fill(1e-8);
  const fila = (f: string) => {
    let w = W.get(f);
    if (!w) {
      W.set(f, (w = new Float64Array(K)));
      G.set(f, new Float64Array(K).fill(1e-8));
    }
    return w;
  };
  let semilla = 12345;
  const azar = () => ((semilla = (semilla * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const orden = filas.map((_, i) => i);
  for (let ep = 0; ep < EPOCAS; ep++) {
    for (let i = orden.length - 1; i > 0; i--) {
      const j = Math.floor(azar() * (i + 1));
      [orden[i], orden[j]] = [orden[j]!, orden[i]!];
    }
    for (const idx of orden) {
      const d = filas[idx]!;
      const z = Float64Array.from(b);
      for (const f of d.f) {
        const w = fila(f);
        for (let k = 0; k < K; k++) z[k]! += w[k]!;
      }
      const mx = Math.max(...z);
      let s = 0;
      for (let k = 0; k < K; k++) s += (z[k] = Math.exp(z[k]! - mx));
      // AdaGrad sobre la pérdida logarítmica con regularización L2.
      for (let k = 0; k < K; k++) {
        const g = z[k]! / s - (k === d.y ? 1 : 0);
        gb[k]! += g * g;
        b[k]! -= (LR * g) / Math.sqrt(gb[k]!);
        for (const f of d.f) {
          const w = W.get(f)!;
          const gw = g + L2 * w[k]!;
          const acc = G.get(f)!;
          acc[k]! += gw * gw;
          w[k]! -= (LR * gw) / Math.sqrt(acc[k]!);
        }
      }
    }
  }
  const pesos: ModeloAlumno["pesos"] = {};
  for (const [f, w] of W) {
    const nz: Array<[number, number]> = [];
    for (let k = 0; k < K; k++) if (Math.abs(w[k]!) >= PODA) nz.push([k, Number(w[k]!.toFixed(3))]);
    if (nz.length) pesos[f] = nz;
  }
  return { version: 1, maestro: filas[0]?.maestro ?? "", etiquetas: ETIQUETAS, sesgo: [...b].map((v) => Number(v.toFixed(3))), pesos, umbral: 0, stats: {} };
}

// ---- Validación cruzada agrupada por semilla
const PARTES = 5;
const parte = (s: number) => (s * 7919) % PARTES;
const fuera: Array<{ p: number; ok: boolean }> = [];
for (let k = 0; k < PARTES; k++) {
  const m = entrenar(datos.filter((d) => parte(d.semilla) !== k));
  for (const d of datos.filter((d) => parte(d.semilla) === k)) {
    const v = predecir(m, d.texto);
    fuera.push({ p: v?.p ?? 0, ok: v?.etiqueta === d.etiqueta });
  }
}
const fidelidad = fuera.filter((x) => x.ok).length / fuera.length;
// Umbral: el más bajo con el que el alumno coincide con el maestro en al menos 95 % de lo que decide.
let umbral = 0.95;
for (const t of [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9]) {
  const dec = fuera.filter((x) => x.p >= t);
  if (dec.length && dec.filter((x) => x.ok).length / dec.length >= 0.95) {
    umbral = t;
    break;
  }
}
const decide = fuera.filter((x) => x.p >= umbral);

const final = entrenar(datos);
const nPesos = Object.values(final.pesos).reduce((a, v) => a + v.length, 0);
final.umbral = umbral;
final.stats = {
  ejemplos: datos.length,
  etiquetasUsadas: new Set(datos.map((d) => d.etiqueta)).size,
  rasgos: Object.keys(final.pesos).length,
  pesos: nPesos + K,
  fidelidadCV: Number((fidelidad * 100).toFixed(1)),
  coberturaEnUmbral: Number(((decide.length / fuera.length) * 100).toFixed(1)),
  fidelidadEnUmbral: Number(((decide.filter((x) => x.ok).length / Math.max(1, decide.length)) * 100).toFixed(1)),
  coincidenciaMaestroTema: Number(((datos.filter((d) => d.etiqueta === d.tema).length / datos.length) * 100).toFixed(1)),
};
const json = JSON.stringify(final);
writeFileSync(resolve(ROOT, "packages/ai/src/destilado/modelo.json"), json + "\n");
writeFileSync(resolve(ROOT, "evals/destilado/entrenamiento.json"), JSON.stringify({ ...final.stats, umbral, kb: Math.round(json.length / 1024) }, null, 1) + "\n");
console.log({ ...final.stats, umbral, kb: Math.round(json.length / 1024) });
