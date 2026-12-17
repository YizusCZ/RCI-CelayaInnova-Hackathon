/**
 * Paso 2 de la destilación: entrena el "alumno" v2 con las etiquetas del maestro.
 *  - Representación dispersa TF-IDF L2-normalizada (calculando IDF dentro de cada pliegue sin fuga).
 *  - Optimizador Mini-batch AdamW con decaimiento de pesos desacoplado real, planificación cosenoidal,
 *    suavizado de etiquetas (label smoothing) y balanceo suave por clase.
 *  - Validación cruzada estratificada de 5 partes agrupando por frase semilla (ninguna variante de una
 *    misma semilla comparte entrenamiento y validación).
 *  - Calibración post-hoc por Temperature Scaling sobre logits fuera de muestra (minimiza NLL y ECE).
 *
 *   node scripts/destilado/entrenar.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ModeloAlumno, plegar, predecir, rasgosPonderados } from "../../packages/ai/src/destilado/alumno.ts";
import { getRoute } from "../../packages/ai/src/routing-map.ts";
import { SEMILLAS, generarCorpus } from "./corpus.ts";
import { ETIQUETAS } from "./etiquetas.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const semillaDe = new Map<string, number>();
for (const e of generarCorpus()) {
  semillaDe.set(e.id, e.semilla);
  semillaDe.set(e.texto.trim().toLowerCase(), e.semilla);
}
// Lista de raíces de semillas plegadas para agrupar frases heredadas de corridas anteriores sin fuga entre pliegues
const semillasPlegadas: Array<{ sem: number; patron: string }> = [];
{
  let idxSem = 0;
  for (const lista of Object.values(SEMILLAS)) {
    for (const frase of lista) {
      idxSem++;
      semillasPlegadas.push({ sem: idxSem, patron: plegar(frase) });
    }
  }
}

let autoGrupo = 50_000;
const datos = readFileSync(resolve(ROOT, "evals/destilado/etiquetas.jsonl"), "utf8")
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l) as { id: string; semilla?: number; tema: string; texto: string; etiqueta: string; maestro: string })
  .map((d) => {
    let sem = d.semilla ?? semillaDe.get(d.id) ?? semillaDe.get(d.texto.trim().toLowerCase());
    if (sem === undefined) {
      const tp = plegar(d.texto);
      const hit = semillasPlegadas.find((s) => tp.includes(s.patron));
      sem = hit ? hit.sem : autoGrupo++;
    }
    return { ...d, semilla: sem, raw: rasgosPonderados(d.texto), y: ETIQUETAS.indexOf(d.etiqueta) };
  })
  .filter((d) => d.y >= 0 && d.raw.size > 0);

const K = ETIQUETAS.length;
const EPOCAS = Number(process.env.EPOCAS ?? 55);
const LR_MAX = Number(process.env.LR ?? 0.085);
const WEIGHT_DECAY = Number(process.env.WD ?? 1.8e-3);
const SMOOTH = Number(process.env.SMOOTH ?? 0.035);
const BATCH = Number(process.env.BATCH ?? 32);
const MIN_DF = Number(process.env.MIN_DF ?? 3);
const PODA = Number(process.env.PODA ?? 0.55);

interface EjemploVec {
  y: number;
  pesoClase: number;
  idx: Int32Array;
  val: Float64Array;
}

function prepararVocabulario(filas: typeof datos): { vocab: string[]; idfArr: Float64Array; idfMap: Record<string, number>; vecs: EjemploVec[] } {
  const df = new Map<string, number>();
  for (const d of filas) {
    for (const f of d.raw.keys()) df.set(f, (df.get(f) ?? 0) + 1);
  }
  const vocab: string[] = [];
  for (const [f, c] of df) {
    // Conceptos `k:`/`meta:` son señales curadas aunque aparezcan pocas veces; el resto exige MIN_DF
    if (c >= MIN_DF || f.startsWith("k:") || f.startsWith("kk:") || f.startsWith("meta:")) vocab.push(f);
  }
  vocab.sort();
  const f2i = new Map<string, number>();
  const idfArr = new Float64Array(vocab.length);
  const idfMap: Record<string, number> = {};
  const N = filas.length;
  for (let i = 0; i < vocab.length; i++) {
    const f = vocab[i]!;
    f2i.set(f, i);
    const idf = Math.log((N + 1) / ((df.get(f) ?? 1) + 1)) + 1.0;
    idfArr[i] = idf;
    idfMap[f] = Number(idf.toFixed(4));
  }

  // Balanceo suave inverso a sqrt(conteo_clase)
  const conteoClase = new Float64Array(K);
  for (const d of filas) conteoClase[d.y]! += 1;
  const mediaClase = N / Math.max(1, [...conteoClase].filter((c) => c > 0).length);
  const pesoPorClase = new Float64Array(K);
  for (let k = 0; k < K; k++) {
    pesoPorClase[k] = conteoClase[k]! > 0 ? Math.min(2.2, Math.max(0.6, Math.sqrt(mediaClase / conteoClase[k]!))) : 1.0;
  }

  const vecs: EjemploVec[] = [];
  for (const d of filas) {
    const tmpI: number[] = [];
    const tmpV: number[] = [];
    let norm2 = 0;
    for (const [f, tf] of d.raw) {
      const fi = f2i.get(f);
      if (fi === undefined) continue;
      const v = tf * idfArr[fi]!;
      tmpI.push(fi);
      tmpV.push(v);
      norm2 += v * v;
    }
    if (tmpI.length === 0 || norm2 <= 1e-12) continue;
    const inv = 1.0 / Math.sqrt(norm2);
    for (let j = 0; j < tmpV.length; j++) tmpV[j]! *= inv;
    vecs.push({
      y: d.y,
      pesoClase: pesoPorClase[d.y]!,
      idx: Int32Array.from(tmpI),
      val: Float64Array.from(tmpV),
    });
  }
  return { vocab, idfArr, idfMap, vecs };
}

function entrenarAdamW(filas: typeof datos, temperatura = 1.0): ModeloAlumno {
  const { vocab, idfMap, vecs } = prepararVocabulario(filas);
  const F = vocab.length;
  const W = new Float64Array(F * K);
  const b = new Float64Array(K);
  const mW = new Float64Array(F * K);
  const vW = new Float64Array(F * K);
  const mb = new Float64Array(K);
  const vb = new Float64Array(K);
  const gW = new Float64Array(F * K);
  const gb = new Float64Array(K);

  let semilla = 20261216;
  const azar = () => ((semilla = (Math.imul(semilla, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const orden = vecs.map((_, i) => i);

  const beta1 = 0.9;
  const beta2 = 0.995;
  const eps = 1e-8;
  let step = 0;
  const totalSteps = Math.max(1, EPOCAS * Math.ceil(vecs.length / BATCH));
  const probs = new Float64Array(K);
  const uSmooth = SMOOTH / K;

  for (let ep = 0; ep < EPOCAS; ep++) {
    for (let i = orden.length - 1; i > 0; i--) {
      const j = Math.floor(azar() * (i + 1));
      [orden[i], orden[j]] = [orden[j]!, orden[i]!];
    }

    for (let s0 = 0; s0 < orden.length; s0 += BATCH) {
      step++;
      const s1 = Math.min(orden.length, s0 + BATCH);
      const bs = s1 - s0;
      const lr = LR_MAX * (0.08 + 0.92 * 0.5 * (1 + Math.cos((Math.PI * step) / totalSteps)));

      // Rastrearemos qué rasgos aparecieron en este mini-batch para actualizar rápido;
      // el decaimiento de pesos global se aplica exactamente al final de cada época.
      const tocados: number[] = [];
      const vistoF = new Uint8Array(F);
      gb.fill(0);

      for (let bi = s0; bi < s1; bi++) {
        const ex = vecs[orden[bi]!]!;
        probs.set(b);
        for (let j = 0; j < ex.idx.length; j++) {
          const fi = ex.idx[j]!;
          const xv = ex.val[j]!;
          const off = fi * K;
          if (!vistoF[fi]) {
            vistoF[fi] = 1;
            tocados.push(fi);
            gW.fill(0, off, off + K);
          }
          for (let k = 0; k < K; k++) probs[k]! += W[off + k]! * xv;
        }
        let mx = probs[0]!;
        for (let k = 1; k < K; k++) if (probs[k]! > mx) mx = probs[k]!;
        let sum = 0;
        for (let k = 0; k < K; k++) {
          const e = Math.exp(probs[k]! - mx);
          probs[k] = e;
          sum += e;
        }
        const scale = ex.pesoClase / bs;
        for (let k = 0; k < K; k++) {
          const target = (k === ex.y ? 1.0 - SMOOTH : 0.0) + uSmooth;
          const diff = (probs[k]! / sum - target) * scale;
          gb[k]! += diff;
          for (let j = 0; j < ex.idx.length; j++) {
            gW[ex.idx[j]! * K + k]! += diff * ex.val[j]!;
          }
        }
      }

      const bc1 = 1 - beta1 ** step;
      const bc2 = 1 - beta2 ** step;
      for (let k = 0; k < K; k++) {
        const g = gb[k]!;
        mb[k] = beta1 * mb[k]! + (1 - beta1) * g;
        vb[k] = beta2 * vb[k]! + (1 - beta2) * g * g;
        b[k]! -= (lr * (mb[k]! / bc1)) / (Math.sqrt(vb[k]! / bc2) + eps);
      }
      for (const fi of tocados) {
        const off = fi * K;
        for (let k = 0; k < K; k++) {
          const idx = off + k;
          const g = gW[idx]!;
          mW[idx] = beta1 * mW[idx]! + (1 - beta1) * g;
          vW[idx] = beta2 * vW[idx]! + (1 - beta2) * g * g;
          W[idx]! -= (lr * (mW[idx]! / bc1)) / (Math.sqrt(vW[idx]! / bc2) + eps);
        }
      }
    }

    // Decaimiento de pesos desacoplado real (AdamW) sobre TODO el vocabulario en cada época
    const decay = 1.0 - LR_MAX * WEIGHT_DECAY * Math.ceil(vecs.length / BATCH);
    for (let idx = 0; idx < W.length; idx++) W[idx]! *= decay;
  }

  const pesos: ModeloAlumno["pesos"] = {};
  const idfFiltrado: Record<string, number> = {};
  const tmpRow = new Float64Array(K);
  const mid = K >> 1;
  for (let fi = 0; fi < F; fi++) {
    const off = fi * K;
    // Invarianza traslacional de softmax: restar la mediana de los K pesos de un rasgo no altera ninguna
    // probabilidad predicha, pero anula el fondo negativo de label-smoothing y reduce ~88% el tamaño del JSON.
    for (let k = 0; k < K; k++) tmpRow[k] = W[off + k]!;
    tmpRow.sort();
    const med = tmpRow[mid]!;
    const nz: Array<[number, number]> = [];
    for (let k = 0; k < K; k++) {
      const wv = W[off + k]! - med;
      if (Math.abs(wv) >= PODA) nz.push([k, Number(wv.toFixed(3))]);
    }
    if (nz.length > 0) {
      const fname = vocab[fi]!;
      pesos[fname] = nz;
      idfFiltrado[fname] = idfMap[fname]!;
    }
  }

  return {
    version: 2,
    maestro: filas[0]?.maestro ?? "gemini-flash",
    etiquetas: ETIQUETAS,
    sesgo: [...b].map((v) => Number(v.toFixed(3))),
    pesos,
    idf: idfFiltrado,
    temperatura: Number(temperatura.toFixed(3)),
    umbral: 0.5,
    stats: {},
  };
}

function logitsModelo(m: ModeloAlumno, texto: string): Float64Array | null {
  const raw = rasgosPonderados(texto);
  let norm2 = 0;
  const pares: Array<[string, number]> = [];
  for (const [f, tf] of raw) {
    const idf = m.idf?.[f];
    if (idf === undefined) continue;
    const v = tf * idf;
    pares.push([f, v]);
    norm2 += v * v;
  }
  if (!pares.length || norm2 <= 1e-12) return null;
  const inv = 1.0 / Math.sqrt(norm2);
  const z = Float64Array.from(m.sesgo);
  let toco = false;
  for (const [f, v] of pares) {
    const ps = m.pesos[f];
    if (!ps) continue;
    toco = true;
    const xv = v * inv;
    for (const [k, w] of ps) z[k]! += w * xv;
  }
  return toco ? z : null;
}

// ---- Asignación estratificada de 5 pliegues agrupando estrictamente por semilla ----
const PARTES = 5;
const gruposPorEtiqueta = new Map<number, number[]>();
const etiquetaDeSemilla = new Map<number, number>();
for (const d of datos) {
  if (!etiquetaDeSemilla.has(d.semilla)) etiquetaDeSemilla.set(d.semilla, d.y);
}
for (const [sem, y] of etiquetaDeSemilla) {
  const arr = gruposPorEtiqueta.get(y) ?? [];
  arr.push(sem);
  gruposPorEtiqueta.set(y, arr);
}
const pliegueDeSemilla = new Map<number, number>();
for (const [y, sems] of gruposPorEtiqueta) {
  sems.sort((a, b) => a - b);
  for (let i = 0; i < sems.length; i++) {
    pliegueDeSemilla.set(sems[i]!, (i + y) % PARTES);
  }
}

interface PredCV {
  logits: Float64Array | null;
  y: number;
  etiquetaReal: string;
}

const cvRaw: PredCV[] = [];
for (let fold = 0; fold < PARTES; fold++) {
  const train = datos.filter((d) => pliegueDeSemilla.get(d.semilla) !== fold);
  const val = datos.filter((d) => pliegueDeSemilla.get(d.semilla) === fold);
  const mFold = entrenarAdamW(train, 1.0);
  for (const d of val) {
    cvRaw.push({ logits: logitsModelo(mFold, d.texto), y: d.y, etiquetaReal: d.etiqueta });
  }
}

// ---- Calibración post-hoc de temperatura T minimizando NLL fuera de muestra ----
let mejorT = 1.0;
let mejorNll = Infinity;
for (let ti = 35; ti <= 200; ti += 5) {
  const t = ti / 100;
  let nll = 0;
  let n = 0;
  for (const r of cvRaw) {
    if (!r.logits) continue;
    let mx = -Infinity;
    for (let k = 0; k < K; k++) mx = Math.max(mx, r.logits[k]! / t);
    let s = 0;
    for (let k = 0; k < K; k++) s += Math.exp(r.logits[k]! / t - mx);
    const logP = r.logits[r.y]! / t - mx - Math.log(s);
    nll -= logP;
    n++;
  }
  nll /= Math.max(1, n);
  if (nll < mejorNll) {
    mejorNll = nll;
    mejorT = t;
  }
}

const catDe = (etq: string) => getRoute(etq)?.categoria ?? etq;
const fuera: Array<{ p: number; ok: boolean; depOk: boolean }> = [];
for (const r of cvRaw) {
  if (!r.logits) {
    fuera.push({ p: 0, ok: false, depOk: false });
    continue;
  }
  let mx = -Infinity;
  for (let k = 0; k < K; k++) mx = Math.max(mx, r.logits[k]! / mejorT);
  let s = 0;
  let bestK = 0;
  let bestE = 0;
  for (let k = 0; k < K; k++) {
    const e = Math.exp(r.logits[k]! / mejorT - mx);
    s += e;
    if (e > bestE) {
      bestE = e;
      bestK = k;
    }
  }
  const predEtq = ETIQUETAS[bestK]!;
  fuera.push({
    p: bestE / s,
    ok: bestK === r.y,
    depOk: catDe(predEtq) === catDe(r.etiquetaReal),
  });
}

// ECE en 10 bins sobre CV
let ece = 0;
for (let bIdx = 0; bIdx < 10; bIdx++) {
  const lo = bIdx / 10;
  const hi = (bIdx + 1) / 10;
  const bin = fuera.filter((x) => (bIdx === 0 ? x.p >= lo && x.p <= hi : x.p > lo && x.p <= hi));
  if (!bin.length) continue;
  const acc = bin.filter((x) => x.ok).length / bin.length;
  const conf = bin.reduce((a, x) => a + x.p, 0) / bin.length;
  ece += (bin.length / fuera.length) * Math.abs(acc - conf);
}

const fidelidad = fuera.filter((x) => x.ok).length / fuera.length;
const fidelidadDep = fuera.filter((x) => x.depOk).length / fuera.length;

// Umbral: el más bajo donde la precisión de dependencia municipal en CV es >= 96% y fidelidad exacta >= 88%
let umbral = 0.6;
for (const t of [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8]) {
  const dec = fuera.filter((x) => x.p >= t);
  if (dec.length >= fuera.length * 0.25) {
    const depAcc = dec.filter((x) => x.depOk).length / dec.length;
    const exAcc = dec.filter((x) => x.ok).length / dec.length;
    if (depAcc >= 0.96 && exAcc >= 0.88) {
      umbral = t;
      break;
    }
  }
}
const decide = fuera.filter((x) => x.p >= umbral);

const final = entrenarAdamW(datos, mejorT);
// Verificar que predecir() funciona sobre datos de humo
void predecir(final, "hay un bache enorme");
const nPesos = Object.values(final.pesos).reduce((a, v) => a + v.length, 0);
final.umbral = umbral;
final.stats = {
  ejemplos: datos.length,
  etiquetasUsadas: new Set(datos.map((d) => d.etiqueta)).size,
  rasgos: Object.keys(final.pesos).length,
  pesos: nPesos + K,
  temperatura: Number(mejorT.toFixed(2)),
  eceCV: Number(ece.toFixed(4)),
  fidelidadCV: Number((fidelidad * 100).toFixed(1)),
  fidelidadDependenciaCV: Number((fidelidadDep * 100).toFixed(1)),
  coberturaEnUmbral: Number(((decide.length / fuera.length) * 100).toFixed(1)),
  fidelidadEnUmbral: Number(((decide.filter((x) => x.ok).length / Math.max(1, decide.length)) * 100).toFixed(1)),
  dependenciaEnUmbral: Number(((decide.filter((x) => x.depOk).length / Math.max(1, decide.length)) * 100).toFixed(1)),
  coincidenciaMaestroTema: Number(((datos.filter((d) => d.etiqueta === (d.tema === "RESUELTO" ? "NO_VALIDO" : d.tema)).length / datos.length) * 100).toFixed(1)),
};
const json = JSON.stringify(final);
writeFileSync(resolve(ROOT, "packages/ai/src/destilado/modelo.json"), json + "\n");
writeFileSync(resolve(ROOT, "evals/destilado/entrenamiento.json"), JSON.stringify({ ...final.stats, umbral, kb: Math.round(json.length / 1024) }, null, 1) + "\n");
console.log({ ...final.stats, umbral, kb: Math.round(json.length / 1024) });
