/**
 * Paso 0 de la destilación: el maestro escribe frases variadas (como las mandaría un vecino de Celaya)
 * para cada tema. Así el alumno ve muchas formas de decir lo mismo, no solo variantes de una plantilla.
 * Descarta frases casi iguales a las del examen (evals/casos-texto.ts) para no medir con trampa.
 * Guarda evals/destilado/generadas.jsonl (se puede reanudar).
 *
 *   node scripts/destilado/generar.ts
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CASOS } from "../../evals/casos-texto.ts";
import { ROUTING_ENTRIES } from "../../packages/ai/src/routing-map.ts";
import { SEMILLAS } from "./corpus.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
if (existsSync(resolve(ROOT, ".env"))) process.loadEnvFile(resolve(ROOT, ".env"));
const KEY = process.env.GEMINI_API_KEY!;
const MODELO = process.env.GENERADOR_MODELO ?? "gemini-2.5-flash";
const SALIDA = resolve(ROOT, "evals/destilado/generadas.jsonl");
const POR_TEMA = 40;

const DEF: Record<string, string> = {
  ...Object.fromEntries(ROUTING_ENTRIES.map((r) => [r.subtipo, r.definicion])),
  JUMAPA_AGUA: "agua potable, fugas, falta de agua, drenaje o alcantarillas (lo atiende JUMAPA)",
  EMERGENCIA_911: "incendio, accidente con heridos, delito en curso o riesgo inmediato a la vida",
  CFE_DOMICILIARIO: "sin luz dentro de una casa o negocio, medidor o recibo de luz (CFE)",
  PREDIO_PRIVADO_CON_COSTO: "servicios dentro de propiedad privada que tienen costo (podar el árbol de mi casa, limpiar mi terreno)",
  NO_VALIDO: "mensajes que no son un problema que atender: saludos, preguntas generales, pruebas, quejas sin problema concreto",
  RESUELTO: "el vecino avisa que un problema YA se resolvió o aclara que algo NO es un problema (ya taparon el bache, ya recogieron la basura)",
};

const tri = (s: string) => {
  const t = ` ${s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, "")} `;
  const r = new Set<string>();
  for (let i = 0; i + 3 <= t.length; i++) r.add(t.slice(i, i + 3));
  return r;
};
const jac = (a: Set<string>, b: Set<string>) => {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
};
const EXAMEN = CASOS.map((c) => tri(c.texto));

const hechos = new Set(existsSync(SALIDA) ? readFileSync(SALIDA, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).tema as string) : []);
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
let descartadas = 0;

for (const tema of Object.keys(SEMILLAS)) {
  if (hechos.has(tema)) continue;
  const prompt = `Escribe ${POR_TEMA} mensajes DISTINTOS que un vecino de Celaya, Guanajuato, mandaría a una app del municipio sobre este tema:
"${DEF[tema] ?? tema}".
Varía mucho: largo (de 3 a 35 palabras), tono (formal, enojado, coloquial mexicano, señora mayor, joven), ortografía (algunos sin acentos, con faltas comunes, abreviaturas de mensaje), y menciona a veces calles, colonias o referencias genéricas de Celaya.
No uses nombres de personas, teléfonos ni correos. No repitas estructuras. Responde solo con un arreglo JSON de cadenas.`;
  let lista: string[] | null = null;
  for (let intento = 0; intento < 6 && !lista; intento++) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODELO}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": KEY },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", responseJsonSchema: { type: "array", items: { type: "string" } }, temperature: 1 },
        }),
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const j = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      lista = JSON.parse((j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("")) as string[];
    } catch (e) {
      const espera = (e as { status?: number }).status === 429 ? 61_000 : 10_000;
      console.log(`  ${tema}: ${(e as Error).message} · reintento en ${espera / 1000} s`);
      await dormir(espera);
    }
  }
  if (!lista) throw new Error("El generador no respondió; vuelve a correr (reanuda).");
  let n = 0;
  for (const texto of new Set(lista.map((t) => String(t).trim()).filter(Boolean))) {
    const t = tri(texto);
    if (EXAMEN.some((e) => jac(t, e) > 0.6)) {
      descartadas++;
      continue;
    }
    appendFileSync(SALIDA, JSON.stringify({ tema, texto }) + "\n");
    n++;
  }
  console.log(`${tema}: ${n} frases`);
  await dormir(5000);
}
console.log(`listo · descartadas por parecerse al examen: ${descartadas}`);
