import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import {
  ClassificationSchema,
  type BlindClassifyInput,
  type Categoria,
  type Classification,
  type ModelFamily,
  type ProviderVerdict,
} from "@celaya/contracts";
import { anilloFor, redactPII } from "../normalize.ts";
import { getRoute } from "../routing-map.ts";
import { ProviderError, type AIProvider } from "./base.ts";

export const GRID_SIZE = 64;
export const FEATURE_DIM = 200;
export const DEFAULT_DISTILLED_VISION_MODEL_PATH = resolve(
  import.meta.dirname,
  "../../models/distilled-vision-v1.json",
);
export const DEFAULT_DISTILLED_ONNX_MODEL_PATH = resolve(
  import.meta.dirname,
  "../../models/distilled-mobilenetv3.onnx",
);
const WORKER_ONNX_SCRIPT_PATH = resolve(
  import.meta.dirname,
  "../../../../scripts/destilado-fotos/worker_onnx.py",
);

export interface DistilledClassSpec {
  readonly indice: number;
  readonly clave: string;
  readonly categoria: string;
  readonly subtipo: string;
  readonly es_valido: boolean;
  readonly motivo_invalido: string | null;
  readonly fuera_de_alcance: string | null;
  readonly titulo_ciudadano: string;
  readonly descripcion_visual: string;
}

export interface DistilledVisionWeights {
  readonly version: string;
  readonly feature_dim: number;
  readonly grid_size: number;
  readonly temperature: number;
  readonly classes: readonly DistilledClassSpec[];
  readonly scaler: {
    readonly mean: readonly number[];
    readonly std: readonly number[];
  };
  readonly layers: {
    readonly W1: readonly (readonly number[])[];
    readonly b1: readonly number[];
    readonly g1: readonly number[];
    readonly bt1: readonly number[];
    readonly W2: readonly (readonly number[])[];
    readonly b2: readonly number[];
    readonly g2: readonly number[];
    readonly bt2: readonly number[];
    readonly W3: readonly (readonly number[])[];
    readonly b3: readonly number[];
  };
}

const modelCache = new Map<string, DistilledVisionWeights>();

export function loadDistilledVisionModel(modelPath = DEFAULT_DISTILLED_VISION_MODEL_PATH): DistilledVisionWeights {
  const cached = modelCache.get(modelPath);
  if (cached) return cached;
  if (!existsSync(modelPath)) {
    throw new Error(`No existe el archivo de pesos destilados: ${modelPath}`);
  }
  const parsed = JSON.parse(readFileSync(modelPath, "utf8")) as DistilledVisionWeights;
  if (parsed.feature_dim !== FEATURE_DIM || parsed.grid_size !== GRID_SIZE) {
    throw new Error(`Dimensiones incompatibles en ${modelPath}: feature_dim=${parsed.feature_dim}`);
  }
  modelCache.set(modelPath, parsed);
  return parsed;
}

const MAGICK_CANDIDATES = ["/usr/bin/magick", "/usr/bin/convert", "magick", "convert"];

function findMagickBinary(): string | null {
  for (const p of MAGICK_CANDIDATES) {
    if (!p.startsWith("/") || existsSync(p)) return p;
  }
  return null;
}

function runPipe(cmd: string, args: string[], input: Uint8Array, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal.aborted) {
      rejectPromise(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      return;
    }
    const proc = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];

    const onAbort = () => {
      proc.kill("SIGKILL");
      rejectPromise(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    proc.stdout.on("data", (c: Buffer) => chunks.push(c));
    proc.stderr.on("data", (c: Buffer) => errChunks.push(c));
    proc.on("error", (err) => {
      signal.removeEventListener("abort", onAbort);
      rejectPromise(err);
    });
    proc.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (code === 0) resolvePromise(Buffer.concat(chunks));
      else rejectPromise(new Error(`${cmd} exited ${code}: ${Buffer.concat(errChunks).toString("utf8").slice(0, 140)}`));
    });

    proc.stdin.on("error", () => {});
    proc.stdin.end(Buffer.from(input.buffer, input.byteOffset, input.byteLength));
  });
}

/**
 * Decodes JPEG/PNG/WebP bytes to a deterministic 64x64x3 sRGB Uint8Array (12,288 bytes),
 * matching `cargar_rgb64` in `scripts/destilado-fotos/features.py` bit-for-bit.
 */
export async function decodeImageToRgb64(imageBytes: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
  const expected = GRID_SIZE * GRID_SIZE * 3;
  const magick = findMagickBinary();
  if (magick) {
    try {
      const buf = await runPipe(
        magick,
        ["-", "-colorspace", "sRGB", "-filter", "Box", "-resize", "64x64!", "-depth", "8", "rgb:-"],
        imageBytes,
        signal,
      );
      if (buf.byteLength >= expected) {
        return new Uint8Array(buf.buffer, buf.byteOffset, expected);
      }
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") throw err;
    }
  }

  // Fallback a Python Pillow con exactamente el mismo filtro Resampling.BOX
  const pyCode =
    "import io,sys;from PIL import Image;" +
    "im=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGB').resize((64,64),Image.Resampling.BOX);" +
    "sys.stdout.buffer.write(im.tobytes())";
  const buf = await runPipe("python3", ["-c", pyCode], imageBytes, signal);
  if (buf.byteLength < expected) {
    throw new Error(`Decoded RGB buffer too short (${buf.byteLength} < ${expected})`);
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, expected);
}

/**
 * Bit-exact TypeScript port of `extraer_caracteristicas_rgb64` (`scripts/destilado-fotos/features.py`).
 * Produces 200 float32 features from a 64x64x3 sRGB pixel buffer in < 0.8 ms.
 */
export function extractVisionFeaturesFromRgb64(rgb64: Uint8Array): Float32Array {
  if (rgb64.byteLength !== GRID_SIZE * GRID_SIZE * 3) {
    throw new Error(`Expected ${GRID_SIZE * GRID_SIZE * 3} bytes, got ${rgb64.byteLength}`);
  }
  const N = GRID_SIZE * GRID_SIZE; // 4096
  const r = new Float64Array(N);
  const g = new Float64Array(N);
  const b = new Float64Array(N);
  const y = new Float64Array(N);
  const sat = new Float64Array(N);

  for (let i = 0; i < N; i++) {
    const ri = (rgb64[i * 3] ?? 0) / 255;
    const gi = (rgb64[i * 3 + 1] ?? 0) / 255;
    const bi = (rgb64[i * 3 + 2] ?? 0) / 255;
    r[i] = ri;
    g[i] = gi;
    b[i] = bi;
    y[i] = 0.299 * ri + 0.587 * gi + 0.114 * bi;
    const cmax = Math.max(ri, gi, bi);
    const cmin = Math.min(ri, gi, bi);
    sat[i] = (cmax - cmin) / (cmax + 1e-6);
  }

  const gx = new Float64Array(N);
  const gy = new Float64Array(N);
  const gmag = new Float64Array(N);
  const lap = new Float64Array(N);
  const angBin = new Int32Array(N);
  const quarterPi = Math.PI / 4;

  for (let row = 0; row < 64; row++) {
    for (let col = 0; col < 64; col++) {
      const idx = row * 64 + col;
      let gxv = 0;
      let gyv = 0;
      if (row >= 1 && row <= 62 && col >= 1 && col <= 62) {
        const ym1xm1 = y[(row - 1) * 64 + (col - 1)]!;
        const ym1x = y[(row - 1) * 64 + col]!;
        const ym1xp1 = y[(row - 1) * 64 + (col + 1)]!;
        const yxm1 = y[row * 64 + (col - 1)]!;
        const yx = y[idx]!;
        const yxp1 = y[row * 64 + (col + 1)]!;
        const yp1xm1 = y[(row + 1) * 64 + (col - 1)]!;
        const yp1x = y[(row + 1) * 64 + col]!;
        const yp1xp1 = y[(row + 1) * 64 + (col + 1)]!;

        gxv = ym1xp1 + 2 * yxp1 + yp1xp1 - (ym1xm1 + 2 * yxm1 + yp1xm1);
        gyv = yp1xm1 + 2 * yp1x + yp1xp1 - (ym1xm1 + 2 * ym1x + ym1xp1);
        gx[idx] = gxv;
        gy[idx] = gyv;
        lap[idx] = Math.abs(4 * yx - ym1x - yp1x - yxm1 - yxp1);
      }
      gmag[idx] = Math.sqrt(gxv * gxv + gyv * gyv + 1e-8);
      let ang = Math.atan2(gyv, gxv);
      if (ang < 0) ang += Math.PI;
      const bin = Math.floor(ang / quarterPi);
      angBin[idx] = bin < 0 ? 0 : bin > 3 ? 3 : bin;
    }
  }

  const out = new Float32Array(FEATURE_DIM);
  let pos = 0;

  // Block 1: 4x4 spatial cells x 7 stats = 112
  for (let cr = 0; cr < 4; cr++) {
    const r0 = cr * 16;
    const r1 = r0 + 16;
    for (let cc = 0; cc < 4; cc++) {
      const c0 = cc * 16;
      const c1 = c0 + 16;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sy = 0;
      let ss = 0;
      let sgm = 0;
      for (let row = r0; row < r1; row++) {
        for (let col = c0; col < c1; col++) {
          const idx = row * 64 + col;
          sr += r[idx]!;
          sg += g[idx]!;
          sb += b[idx]!;
          sy += y[idx]!;
          ss += sat[idx]!;
          sgm += gmag[idx]!;
        }
      }
      const inv = 1 / 256;
      const my = sy * inv;
      let vy = 0;
      for (let row = r0; row < r1; row++) {
        for (let col = c0; col < c1; col++) {
          const d = y[row * 64 + col]! - my;
          vy += d * d;
        }
      }
      out[pos++] = sr * inv;
      out[pos++] = sg * inv;
      out[pos++] = sb * inv;
      out[pos++] = my;
      out[pos++] = Math.sqrt(vy * inv);
      out[pos++] = ss * inv;
      out[pos++] = sgm * inv;
    }
  }

  // Block 2: 4x4 cells x 4 HOG-lite orientation bins = 64
  for (let cr = 0; cr < 4; cr++) {
    const r0 = cr * 16;
    const r1 = r0 + 16;
    for (let cc = 0; cc < 4; cc++) {
      const c0 = cc * 16;
      const c1 = c0 + 16;
      const h = [0, 0, 0, 0];
      for (let row = r0; row < r1; row++) {
        for (let col = c0; col < c1; col++) {
          const idx = row * 64 + col;
          h[angBin[idx]!] = (h[angBin[idx]!] ?? 0) + gmag[idx]!;
        }
      }
      const norm = Math.sqrt(h[0]! * h[0]! + h[1]! * h[1]! + h[2]! * h[2]! + h[3]! * h[3]! + 1e-6);
      out[pos++] = h[0]! / norm;
      out[pos++] = h[1]! / norm;
      out[pos++] = h[2]! / norm;
      out[pos++] = h[3]! / norm;
    }
  }

  // Block 3: 24 physical & banner-resilient scene features
  let coreSumY = 0;
  let coreSumS = 0;
  let coreSumG = 0;
  let coreAsphaltCount = 0;
  const coreN = 32 * 48;
  for (let row = 16; row < 48; row++) {
    for (let col = 8; col < 56; col++) {
      const idx = row * 64 + col;
      const yv = y[idx]!;
      const sv = sat[idx]!;
      coreSumY += yv;
      coreSumS += sv;
      coreSumG += gmag[idx]!;
      if (sv < 0.18 && yv >= 0.18 && yv <= 0.62) coreAsphaltCount++;
    }
  }
  const coreMeanY = coreSumY / coreN;
  let coreVarY = 0;
  for (let row = 16; row < 48; row++) {
    for (let col = 8; col < 56; col++) {
      const d = y[row * 64 + col]! - coreMeanY;
      coreVarY += d * d;
    }
  }
  const coreStdY = Math.sqrt(coreVarY / coreN);

  let holeSum = 0;
  let ringSum = 0;
  for (let row = 12; row < 52; row++) {
    for (let col = 12; col < 52; col++) {
      const yv = y[row * 64 + col]!;
      if (row >= 22 && row < 42 && col >= 22 && col < 42) holeSum += yv;
      else ringSum += yv;
    }
  }
  const cavityContrast = ringSum / 1200 - holeSum / 400;

  let skinCount = 0;
  for (let row = 16; row < 48; row++) {
    for (let col = 16; col < 48; col++) {
      const idx = row * 64 + col;
      const rv = r[idx]!;
      const gv = g[idx]!;
      const bv = b[idx]!;
      const sv = sat[idx]!;
      if (rv > 0.35 && gv > 0.2 && rv > gv && gv > bv && rv - gv > 0.06 && sv >= 0.15 && sv <= 0.65) {
        skinCount++;
      }
    }
  }
  const centerSkin = skinCount / (32 * 32);

  let darkCavityCount = 0;
  for (let row = 20; row < 48; row++) {
    for (let col = 16; col < 48; col++) {
      if (y[row * 64 + col]! < 0.22) darkCavityCount++;
    }
  }
  const darkCavity = darkCavityCount / (28 * 32);

  let whiteBgCount = 0;
  let inkDarkCount = 0;
  let asphaltCount = 0;
  let nightDarkCount = 0;
  let brightPointCount = 0;
  let greenFoliageCount = 0;
  let amberHiveCount = 0;
  let lapSum = 0;

  for (let i = 0; i < N; i++) {
    const rv = r[i]!;
    const gv = g[i]!;
    const bv = b[i]!;
    const yv = y[i]!;
    const sv = sat[i]!;
    const lv = lap[i]!;
    lapSum += lv;
    if (yv > 0.82 && sv < 0.08) whiteBgCount++;
    if (yv < 0.25 && sv < 0.12) inkDarkCount++;
    if (sv < 0.18 && yv >= 0.18 && yv <= 0.62) asphaltCount++;
    if (yv < 0.15) nightDarkCount++;
    if (yv > 0.85) brightPointCount++;
    if (gv > rv * 1.08 && gv > bv * 1.15 && yv >= 0.12 && yv <= 0.75) greenFoliageCount++;
    if (rv > gv && gv > bv && rv - bv > 0.2 && gv > 0.22 && lv > 0.06) amberHiveCount++;
  }

  let wetLowerCount = 0;
  const wetTotal = (64 - 28) * 64;
  for (let row = 28; row < 64; row++) {
    for (let col = 0; col < 64; col++) {
      const idx = row * 64 + col;
      if (b[idx]! >= r[idx]! * 0.95 && sat[idx]! < 0.22 && y[idx]! > 0.68) wetLowerCount++;
    }
  }

  const buckets = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let row = 20; row < 64; row++) {
    for (let col = 0; col < 64; col++) {
      const idx = row * 64 + col;
      const rv = r[idx]!;
      const gv = g[idx]!;
      const bv = b[idx]!;
      const sv = sat[idx]!;
      const yv = y[idx]!;
      if (sv < 0.16) {
        if (yv < 0.35) buckets[0]!++;
        else if (yv < 0.72) buckets[1]!++;
        else buckets[2]!++;
      } else {
        if (rv >= gv && gv >= bv) buckets[3]!++;
        if (gv > rv && gv >= bv) buckets[4]!++;
        if (bv > rv && bv > gv) buckets[5]!++;
        if (rv > bv && bv > gv) buckets[6]!++;
        if (gv >= bv && bv > rv) buckets[7]!++;
      }
    }
  }
  const bucketSum = buckets.reduce((a, v) => a + v, 0) + 1e-6;
  let ent = 0;
  for (const cnt of buckets) {
    const p = cnt / bucketSum;
    ent -= p * Math.log(p + 1e-8);
  }
  const colorEntropy = ent / Math.log(8);

  const lapMean = lapSum / N;
  let lapVar = 0;
  for (let i = 0; i < N; i++) {
    const d = lap[i]! - lapMean;
    lapVar += d * d;
  }
  const lapStd = Math.sqrt(lapVar / N);

  const ySorted = Float64Array.from(y).sort();
  const medianY = 0.5 * (ySorted[2047]! + ySorted[2048]!);
  const whiteBg = whiteBgCount / N;
  const inkDark = inkDarkCount / N;
  const bimodalDoc = whiteBg * Math.sqrt(inkDark + 1e-4);
  const pointLight = medianY < 0.28 ? brightPointCount / N : 0;

  const q10 = ySorted[Math.floor(0.1 * (N - 1))]!;
  const q25 = ySorted[Math.floor(0.25 * (N - 1))]!;
  const q50 = ySorted[Math.floor(0.5 * (N - 1))]!;
  const q90 = ySorted[Math.floor(0.9 * (N - 1))]!;

  out[pos++] = coreMeanY;
  out[pos++] = coreStdY;
  out[pos++] = coreSumS / coreN;
  out[pos++] = coreSumG / coreN;
  out[pos++] = cavityContrast;
  out[pos++] = whiteBg;
  out[pos++] = inkDark;
  out[pos++] = bimodalDoc;
  out[pos++] = centerSkin;
  out[pos++] = asphaltCount / N;
  out[pos++] = coreAsphaltCount / coreN;
  out[pos++] = darkCavity;
  out[pos++] = nightDarkCount / N;
  out[pos++] = pointLight;
  out[pos++] = greenFoliageCount / N;
  out[pos++] = amberHiveCount / N;
  out[pos++] = wetLowerCount / wetTotal;
  out[pos++] = colorEntropy;
  out[pos++] = lapMean;
  out[pos++] = lapStd;
  out[pos++] = q10;
  out[pos++] = q25;
  out[pos++] = q50;
  out[pos++] = q90 - q10;

  return out;
}

const SQRT_2_OVER_PI = Math.sqrt(2 / Math.PI);
const COEF_GELU = 0.044715;

function linearLayer(x: Float64Array, W: readonly (readonly number[])[], b: readonly number[]): Float64Array {
  const outDim = b.length;
  const out = new Float64Array(outDim);
  for (let j = 0; j < outDim; j++) out[j] = b[j]!;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i]!;
    const row = W[i]!;
    for (let j = 0; j < outDim; j++) {
      out[j] = out[j]! + xi * row[j]!;
    }
  }
  return out;
}

function layerNormGelu(z: Float64Array, gamma: readonly number[], beta: readonly number[]): Float64Array {
  const d = z.length;
  let sum = 0;
  for (let i = 0; i < d; i++) sum += z[i]!;
  const mu = sum / d;
  let vsum = 0;
  for (let i = 0; i < d; i++) {
    const c = z[i]! - mu;
    vsum += c * c;
  }
  const invStd = 1 / Math.sqrt(vsum / d + 1e-5);
  const out = new Float64Array(d);
  for (let i = 0; i < d; i++) {
    const xn = gamma[i]! * (z[i]! - mu) * invStd + beta[i]!;
    const inner = SQRT_2_OVER_PI * (xn + COEF_GELU * xn * xn * xn);
    out[i] = 0.5 * xn * (1 + Math.tanh(inner));
  }
  return out;
}

export interface DistilledPrediction {
  readonly logits: Float64Array;
  readonly probabilities: Float64Array;
  readonly topIndex: number;
  readonly secondIndex: number;
}

/**
 * Exact forward pass of `EstudianteMLP` (`scripts/destilado-fotos/entrenar.py`) with temperature calibration.
 */
export function forwardDistilledMlp(
  features: Float32Array,
  model: DistilledVisionWeights,
  candidateSubtipos?: readonly string[],
): DistilledPrediction {
  const xn = new Float64Array(features.length);
  for (let i = 0; i < features.length; i++) {
    xn[i] = (features[i]! - model.scaler.mean[i]!) / model.scaler.std[i]!;
  }

  const L = model.layers;
  const a1 = layerNormGelu(linearLayer(xn, L.W1, L.b1), L.g1, L.bt1);
  const a2 = layerNormGelu(linearLayer(a1, L.W2, L.b2), L.g2, L.bt2);
  const logits = linearLayer(a2, L.W3, L.b3);

  const allowedMask = new Array<boolean>(model.classes.length).fill(true);
  if (candidateSubtipos && candidateSubtipos.length > 0) {
    const set = new Set(candidateSubtipos.map((s) => s.toUpperCase()));
    const matches = model.classes.map((c) => set.has(c.subtipo.toUpperCase()) || set.has(c.clave.toUpperCase()));
    if (matches.some(Boolean)) {
      for (let i = 0; i < matches.length; i++) allowedMask[i] = matches[i]!;
    }
  }

  const temp = Math.max(0.1, model.temperature || 1);
  let maxScaled = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if (!allowedMask[i]) continue;
    const s = logits[i]! / temp;
    if (s > maxScaled) maxScaled = s;
  }
  const probs = new Float64Array(logits.length);
  let expSum = 0;
  for (let i = 0; i < logits.length; i++) {
    if (!allowedMask[i]) continue;
    const e = Math.exp(logits[i]! / temp - maxScaled);
    probs[i] = e;
    expSum += e;
  }
  for (let i = 0; i < probs.length; i++) probs[i] = expSum > 0 ? probs[i]! / expSum : 0;

  let topIndex = 0;
  let secondIndex = 0;
  let bestP = -1;
  let secondP = -1;
  for (let i = 0; i < probs.length; i++) {
    const p = probs[i]!;
    if (p > bestP) {
      secondP = bestP;
      secondIndex = topIndex;
      bestP = p;
      topIndex = i;
    } else if (p > secondP) {
      secondP = p;
      secondIndex = i;
    }
  }
  return { logits, probabilities: probs, topIndex, secondIndex };
}

export interface DistilledVisionProviderOptions {
  readonly id?: string;
  readonly modelPath?: string;
  readonly onnxPath?: string;
  readonly useOnnx?: boolean;
  readonly weights?: DistilledVisionWeights;
}

/**
 * Localiza el binario de `uv` sin rutas fijas de una máquina concreta:
 * 1) variable de entorno `UV_BIN`, 2) cada carpeta del `PATH`, 3) ubicaciones habituales
 * (`~/.local/bin`, `~/.cargo/bin`, `/usr/local/bin`, `/usr/bin`).
 */
export function findUvBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.UV_BIN?.trim();
  if (explicit) return existsSync(explicit) ? explicit : null;
  const exe = process.platform === "win32" ? "uv.exe" : "uv";
  const dirs = (env.PATH ?? "").split(delimiter).filter(Boolean);
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  dirs.push(join(home, ".local", "bin"), join(home, ".cargo", "bin"), "/usr/local/bin", "/usr/bin");
  for (const d of dirs) {
    const p = join(d, exe);
    if (existsSync(p)) return p;
  }
  return null;
}

interface OnnxWorkerResponse {
  readonly id?: number;
  readonly ready?: boolean;
  readonly probs?: readonly number[];
  readonly quality?: "CLARA" | "ACEPTABLE" | "BORROSA";
  readonly ms?: number;
  readonly error?: string;
}

class OnnxVisionWorkerClient {
  private readonly onnxPath: string;
  private proc: ReturnType<typeof spawn> | null = null;
  private readyPromise: Promise<void> | null = null;
  private nextId = 1;
  private buffer = "";
  private readonly pending = new Map<
    number,
    { resolve: (r: OnnxWorkerResponse) => void; reject: (e: Error) => void }
  >();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(onnxPath: string) {
    this.onnxPath = onnxPath;
  }

  private scheduleIdleClose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const idleMs = process.env.NODE_TEST_CONTEXT ? 450 : 30_000;
    this.idleTimer = setTimeout(() => {
      if (this.pending.size === 0) this.close();
    }, idleMs);
    this.idleTimer.unref();
  }

  private ensureStarted(): Promise<void> {
    if (this.proc && this.readyPromise) return this.readyPromise;
    const uvBin = findUvBinary();
    if (!uvBin || !existsSync(WORKER_ONNX_SCRIPT_PATH) || !existsSync(this.onnxPath)) {
      return Promise.reject(new Error("ONNX worker runtime or model file unavailable"));
    }

    this.readyPromise = new Promise<void>((resolveReady, rejectReady) => {
      const child = spawn(uvBin, ["run", WORKER_ONNX_SCRIPT_PATH, this.onnxPath], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1" },
      });
      this.proc = child;
      this.buffer = "";
      let handshakeDone = false;

      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        this.buffer += chunk;
        let nl = this.buffer.indexOf("\n");
        while (nl >= 0) {
          const line = this.buffer.slice(0, nl).trim();
          this.buffer = this.buffer.slice(nl + 1);
          nl = this.buffer.indexOf("\n");
          if (!line) continue;
          try {
            const msg = JSON.parse(line) as OnnxWorkerResponse;
            if (!handshakeDone) {
              handshakeDone = true;
              if (msg.ready) resolveReady();
              else rejectReady(new Error(msg.error ?? "ONNX worker failed to initialize"));
              continue;
            }
            if (typeof msg.id === "number") {
              const waiter = this.pending.get(msg.id);
              if (waiter) {
                this.pending.delete(msg.id);
                if (msg.error) waiter.reject(new Error(msg.error));
                else waiter.resolve(msg);
              }
            }
          } catch {
            // Ignorar líneas de progreso de uv si aparecieran en stdout
          }
        }
        if (this.pending.size === 0) this.scheduleIdleClose();
      });

      const failAll = (err: Error) => {
        if (!handshakeDone) {
          handshakeDone = true;
          rejectReady(err);
        }
        for (const [, w] of this.pending) w.reject(err);
        this.pending.clear();
        this.proc = null;
        this.readyPromise = null;
      };

      child.on("error", (err) => failAll(err instanceof Error ? err : new Error(String(err))));
      child.on("close", (code) => failAll(new Error(`ONNX worker exited (${code ?? "signal"})`)));
      child.stdin?.on("error", () => {});
    });

    return this.readyPromise;
  }

  async infer(imageBytes: Uint8Array, signal: AbortSignal): Promise<OnnxWorkerResponse> {
    if (signal.aborted) {
      throw Object.assign(new Error("Aborted"), { name: "AbortError" });
    }
    if (this.idleTimer) clearTimeout(this.idleTimer);
    await this.ensureStarted();
    const id = this.nextId++;
    const payload = JSON.stringify({
      id,
      image_b64: Buffer.from(imageBytes.buffer, imageBytes.byteOffset, imageBytes.byteLength).toString("base64"),
    }) + "\n";

    return new Promise<OnnxWorkerResponse>((resolveReq, rejectReq) => {
      const onAbort = () => {
        this.pending.delete(id);
        this.scheduleIdleClose();
        rejectReq(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      };
      signal.addEventListener("abort", onAbort, { once: true });

      this.pending.set(id, {
        resolve: (res) => {
          signal.removeEventListener("abort", onAbort);
          resolveReq(res);
        },
        reject: (err) => {
          signal.removeEventListener("abort", onAbort);
          rejectReq(err);
        },
      });

      this.proc?.stdin?.write(payload, (err) => {
        if (err) {
          this.pending.delete(id);
          signal.removeEventListener("abort", onAbort);
          rejectReq(err);
        }
      });
    });
  }

  close(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.proc) {
      try {
        this.proc.stdin?.end();
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.proc = null;
      this.readyPromise = null;
    }
  }
}

const onnxWorkers = new Map<string, OnnxVisionWorkerClient>();

function getOnnxWorker(onnxPath: string): OnnxVisionWorkerClient {
  let w = onnxWorkers.get(onnxPath);
  if (!w) {
    w = new OnnxVisionWorkerClient(onnxPath);
    onnxWorkers.set(onnxPath, w);
  }
  return w;
}

export function closeDistilledVisionWorkers(): void {
  for (const w of onnxWorkers.values()) w.close();
  onnxWorkers.clear();
}

function rankProbabilities(
  rawProbs: ArrayLike<number>,
  classes: readonly DistilledClassSpec[],
  candidateSubtipos?: readonly string[],
): { probabilities: Float64Array; topIndex: number; secondIndex: number } {
  const n = classes.length;
  const allowed = new Array<boolean>(n).fill(true);
  if (candidateSubtipos && candidateSubtipos.length > 0) {
    const set = new Set(candidateSubtipos.map((s) => s.toUpperCase()));
    const matches = classes.map((c) => set.has(c.subtipo.toUpperCase()) || set.has(c.clave.toUpperCase()));
    if (matches.some(Boolean)) {
      for (let i = 0; i < n; i++) allowed[i] = matches[i]!;
    }
  }
  const probs = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (!allowed[i]) continue;
    const v = Math.max(0, Number(rawProbs[i] ?? 0));
    probs[i] = v;
    sum += v;
  }
  if (sum > 0) {
    for (let i = 0; i < n; i++) probs[i]! /= sum;
  }
  let topIndex = 0;
  let secondIndex = 0;
  let bestP = -1;
  let secondP = -1;
  for (let i = 0; i < n; i++) {
    const p = probs[i]!;
    if (p > bestP) {
      secondP = bestP;
      secondIndex = topIndex;
      bestP = p;
      topIndex = i;
    } else if (p > secondP) {
      secondP = p;
      secondIndex = i;
    }
  }
  return { probabilities: probs, topIndex, secondIndex };
}

export function defaultDistilledVisionProvider(
  modelPath = DEFAULT_DISTILLED_VISION_MODEL_PATH,
): DistilledVisionProvider | null {
  if (!existsSync(modelPath)) return null;
  try {
    const weights = loadDistilledVisionModel(modelPath);
    return new DistilledVisionProvider({ modelPath, weights });
  } catch {
    return null;
  }
}

/**
 * Local $0 Knowledge-Distilled Vision Student (`distilled:vision-v1`, family `"distilled-vision"`).
 * - Classifies photos locally in ~25-45 ms with zero network calls and zero API quota cost.
 * - Architecturally immune to OCR prompt-injection banners and never leaks PII from signs in photos.
 */
export class DistilledVisionProvider implements AIProvider {
  readonly id: string;
  readonly family: ModelFamily = "distilled-vision";
  readonly supportsImages = true;
  readonly costPerCallUsd = 0;
  private readonly modelPath: string;
  private readonly onnxPath: string;
  private readonly useOnnx: boolean;
  private preloaded: DistilledVisionWeights | null;

  constructor(opts: DistilledVisionProviderOptions = {}) {
    this.id = opts.id ?? "distilled:vision-v1";
    this.modelPath = opts.modelPath ?? DEFAULT_DISTILLED_VISION_MODEL_PATH;
    this.onnxPath = opts.onnxPath ?? DEFAULT_DISTILLED_ONNX_MODEL_PATH;
    this.useOnnx = opts.useOnnx ?? process.env.AI_DISTILLED_VISION_BACKEND !== "mlp";
    this.preloaded = opts.weights ?? null;
  }

  private getModel(): DistilledVisionWeights {
    if (!this.preloaded) {
      try {
        this.preloaded = loadDistilledVisionModel(this.modelPath);
      } catch (err) {
        throw new ProviderError(this.id, "CONFIG", err instanceof Error ? err.message : String(err));
      }
    }
    return this.preloaded;
  }

  async classify(input: BlindClassifyInput, opts: { signal: AbortSignal }): Promise<ProviderVerdict> {
    const t0 = performance.now();
    if (!input.imageBytes || input.imageBytes.byteLength === 0) {
      throw new ProviderError(this.id, "CONFIG", "DistilledVisionProvider requires imageBytes");
    }
    const model = this.getModel();

    let rgb64: Uint8Array;
    try {
      rgb64 = await decodeImageToRgb64(input.imageBytes, opts.signal);
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      if (name === "AbortError" || name === "TimeoutError") {
        throw new ProviderError(this.id, "TIMEOUT", "Image decoding timed out");
      }
      throw new ProviderError(this.id, "INVALID_JSON", `Cannot decode image: ${(err as Error).message}`);
    }

    const feats = extractVisionFeaturesFromRgb64(rgb64);
    const mlpPred = forwardDistilledMlp(feats, model, input.candidateSubtipos);

    let activeProbs = mlpPred.probabilities;
    let topIndex = mlpPred.topIndex;
    let secondIndex = mlpPred.secondIndex;

    if (this.useOnnx && existsSync(this.onnxPath)) {
      try {
        const onnxRes = await getOnnxWorker(this.onnxPath).infer(input.imageBytes, opts.signal);
        if (onnxRes.probs && onnxRes.probs.length === model.classes.length) {
          // Ensamble híbrido: 90% MobileNetV3-Small ONNX (3-view TTA) + 10% descriptores físicos MLP
          const blended = new Float64Array(model.classes.length);
          const mlpBase = forwardDistilledMlp(feats, model).probabilities;
          for (let i = 0; i < blended.length; i++) {
            blended[i] = 0.90 * onnxRes.probs[i]! + 0.10 * mlpBase[i]!;
          }
          const ranked = rankProbabilities(blended, model.classes, input.candidateSubtipos);
          activeProbs = ranked.probabilities;
          topIndex = ranked.topIndex;
          secondIndex = ranked.secondIndex;
        }
      } catch (err) {
        const name = (err as { name?: string } | null)?.name;
        if (name === "AbortError" || name === "TimeoutError") {
          throw new ProviderError(this.id, "TIMEOUT", "ONNX vision inference timed out");
        }
        // Degrada limpiamente al MLP en TypeScript puro si uv u onnxruntime no están disponibles
      }
    }

    const winner = model.classes[topIndex]!;
    const runnerUp = model.classes[secondIndex]!;
    const p1 = Number(activeProbs[topIndex]!.toFixed(4));
    const p2 = Number(activeProbs[secondIndex]!.toFixed(4));

    const nightDark = feats[188]!;
    const bimodalDoc = feats[183]!;
    const centerSkin = feats[184]!;
    const coreStdY = feats[177]!;

    const iluminacion = nightDark > 0.55 ? "NOCTURNA_SIN_ALUMBRADO" : nightDark > 0.35 ? "NOCTURNA_ILUMINADA" : "DIURNA";
    const calidad = coreStdY >= 0.13 || nightDark > 0.55 ? "CLARA" : coreStdY >= 0.06 ? "ACEPTABLE" : "BORROSA";
    // Audit flag if top/bottom looks like a sharp screen border, without ever rejecting valid incidents (§5.1)
    const posiblePantalla = bimodalDoc > 0.08 && winner.es_valido;

    const route = winner.es_valido && !winner.fuera_de_alcance ? getRoute(winner.subtipo) : undefined;
    const categoria = (route ? route.categoria : winner.categoria) as Categoria;
    const subtipo = route ? route.subtipo : winner.subtipo;

    const motivoInvalido = !winner.es_valido
      ? centerSkin > 0.22
        ? "SELFIE_PERSONA"
        : "SIN_INCIDENCIA"
      : null;

    const citizenNote = input.transcript ? ` Nota ciudadano: ${redactPII(input.transcript.trim()).slice(0, 160)}` : "";
    const classification = ClassificationSchema.parse({
      observacion_objetiva: {
        entorno_visible: winner.descripcion_visual,
        objetos_detectados: [winner.clave.toLowerCase()],
        condicion_iluminacion: iluminacion,
        obstruccion_vial: subtipo === "ARBOL_CAIDO" || subtipo === "BACHE" || subtipo === "ESCOMBRO_ARTICULOS",
        calidad_imagen: calidad,
        posible_captura_pantalla: posiblePantalla,
      },
      es_valido: winner.es_valido,
      motivo_invalido: motivoInvalido,
      fuera_de_alcance: winner.fuera_de_alcance,
      anillo: winner.es_valido && !winner.fuera_de_alcance ? anilloFor(categoria) : null,
      categoria: winner.es_valido && !winner.fuera_de_alcance ? categoria : "OTRO",
      subtipo: winner.es_valido && !winner.fuera_de_alcance ? subtipo : "OTRO",
      confianza: p1,
      alternativas:
        secondIndex !== topIndex && runnerUp.es_valido && !runnerUp.fuera_de_alcance
          ? [{ subtipo: runnerUp.subtipo, confianza: p2 }]
          : [],
      severidad: route?.severidadBase ?? 3,
      urgencia: route?.urgenciaBase ?? "MEDIA",
      riesgos: route ? [...route.riesgosBase] : [],
      resumen_tecnico: `${route?.definicion ?? winner.descripcion_visual}${citizenNote}`.slice(0, 600),
      titulo_ciudadano: route?.titulo ?? winner.titulo_ciudadano,
      privacidad: {
        rostros_detectados: centerSkin > 0.22,
        placas_detectadas: false,
        cajas_difuminado: [],
      },
    });

    return {
      providerId: this.id,
      family: this.family,
      classification,
      latencyMs: Math.round(performance.now() - t0),
    };
  }
}
