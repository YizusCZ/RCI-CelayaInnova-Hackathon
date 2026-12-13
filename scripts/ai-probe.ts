/**
 * Probes OpenAI-compatible vision models with real photos and prints the classification,
 * calibrated-ready confidence, latency and errors. Reads OPENCODE_API_KEY from .env.
 *
 * Usage: node scripts/ai-probe.ts <foto.jpg|"texto: ..."> [...] [--models=a,b,gemini:gemini-3.5-flash]
 * Models prefixed with `gemini:` use Google AI Studio (GEMINI_API_KEY); the rest go to OpenCode.
 */
import { existsSync, readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { GeminiProvider, OpenAICompatProvider, ProviderError, opencodeFamily, type AIProvider } from "@celaya/ai";

const ROOT = resolve(import.meta.dirname, "..");
if (existsSync(resolve(ROOT, ".env"))) process.loadEnvFile(resolve(ROOT, ".env"));
const key = process.env.OPENCODE_API_KEY ?? "";
const args = process.argv.slice(2);
const modelsArg = args.find((a) => a.startsWith("--models="));
const models = modelsArg
  ? modelsArg.slice(9).split(",")
  : ["deepseek-v4.1-flash-free", "mimo-v2.6-flash-free", "nemotron-3.5-super-vl-free", "hy4-flash-free"];
const inputs = args.filter((a) => !a.startsWith("--"));

for (const input of inputs) {
  const isText = input.startsWith("texto:");
  const label = isText ? input : input.split("/").pop();
  console.log(`\n=== ${label}`);
  const blind = isText
    ? { inputMode: "TEXT_ONLY" as const, transcript: input.slice(6).trim() }
    : {
        inputMode: "PHOTO_ONLY" as const,
        imageBytes: new Uint8Array(readFileSync(input)),
        mimeType: (extname(input).toLowerCase() === ".png" ? "image/png" : "image/jpeg") as "image/png" | "image/jpeg",
      };
  await Promise.all(
    models.map(async (model) => {
      const p: AIProvider = model.startsWith("gemini:")
        ? new GeminiProvider({ apiKey: process.env.GEMINI_API_KEY ?? "", model: model.slice(7).split("@")[0] ?? "", thinking: (model.split("@")[1] as "off" | "low" | "default" | undefined) ?? "low" })
        : new OpenAICompatProvider({
        id: `opencode:${model}`,
        family: opencodeFamily(model),
        baseUrl: process.env.OPENCODE_BASE_URL ?? "https://opencode.ai/inference/openai/v1",
        apiKey: key,
        model,
        maxTokens: 4000,
        ...(process.env.OPENCODE_REASONING_EFFORT ? { extraBody: { reasoning_effort: process.env.OPENCODE_REASONING_EFFORT } } : {}),
      });
      const t0 = performance.now();
      try {
        const v = await p.classify(blind, { signal: AbortSignal.timeout(Number(process.env.AI_TIMEOUT_MS ?? 60000)) });
        const c = v.classification;
        console.log(
          `  ${model.padEnd(28)} ${Math.round(performance.now() - t0)
            .toString()
            .padStart(6)} ms  ${c.categoria}/${c.subtipo}  conf=${c.confianza.toFixed(2)} alt=${c.alternativas[0]?.subtipo ?? "-"}:${(c.alternativas[0]?.confianza ?? 0).toFixed(2)} valido=${c.es_valido} fda=${c.fuera_de_alcance ?? "-"} calidad=${c.observacion_objetiva.calidad_imagen}`,
        );
        console.log(`  ${"".padEnd(36)} "${c.titulo_ciudadano}" — ${c.resumen_tecnico.slice(0, 110)}`);
      } catch (err) {
        const code = err instanceof ProviderError ? err.code : "ERROR";
        console.log(`  ${model.padEnd(28)} ${Math.round(performance.now() - t0).toString().padStart(6)} ms  FALLO ${code}: ${(err as Error).message.slice(0, 160)}`);
      }
    }),
  );
}
