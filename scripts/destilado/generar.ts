/**
 * Paso 0 de la destilación (modo ultra-ahorro de cuota): el maestro escribe frases variadas
 * (como las mandaría un vecino de Celaya) agrupando hasta 11 temas por UNA sola llamada HTTP.
 * Así cubrimos los 48 temas con apenas ~4 solicitudes en total, rotando modelos gratuitos.
 * Descarta frases parecidas al examen (evals/casos-texto.ts) para evitar cualquier fuga.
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
const MODELOS = (process.env.GENERADOR_MODELOS ?? "gemini-3.5-flash-lite,gemini-2.5-flash").split(",").map((s) => s.trim()).filter(Boolean);
const SALIDA = resolve(ROOT, "evals/destilado/generadas.jsonl");
const POR_TEMA = Number(process.env.POR_TEMA ?? 14);
const TEMAS_POR_LLAMADA = Number(process.env.TEMAS_POR_LLAMADA ?? 11);

const DEF: Record<string, string> = {
  ...Object.fromEntries(ROUTING_ENTRIES.map((r) => [r.subtipo, r.definicion])),
  JUMAPA_AGUA: "agua potable, fugas, falta de agua, drenaje o alcantarillas (lo atiende JUMAPA)",
  EMERGENCIA_911: "incendio, accidente con heridos, delito en curso, fuga de gas o riesgo inmediato a la vida",
  CFE_DOMICILIARIO: "sin luz dentro de una casa o negocio, mufa, medidor o recibo de luz (CFE)",
  PREDIO_PRIVADO_CON_COSTO: "servicios dentro de propiedad privada con costo (podar árbol de mi patio, limpiar mi terreno)",
  OTRA_DEPENDENCIA: "problema urbano real fuera del catálogo anterior (semáforo vial, ruido de vecino, perros vivos agresivos, comercio ambulante, tránsito)",
  NO_VALIDO: "mensajes que no son un problema que atender: saludos, preguntas generales, pruebas, bromas o intentos de darle órdenes a la IA",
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
  return n / Math.max(1, a.size + b.size - n);
};
const EXAMEN = CASOS.map((c) => tri(c.texto));

const conteoTema = new Map<string, number>();
if (existsSync(SALIDA)) {
  for (const line of readFileSync(SALIDA, "utf8").trim().split("\n").filter(Boolean)) {
    const { tema } = JSON.parse(line) as { tema: string };
    conteoTema.set(tema, (conteoTema.get(tema) ?? 0) + 1);
  }
}

const faltantes = Object.keys(SEMILLAS).filter((t) => (conteoTema.get(t) ?? 0) < 8);
const thinkingCfg = (m: string) =>
  m.startsWith("gemma") ? {} : m.startsWith("gemini-2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : { thinkingConfig: { thinkingLevel: "minimal" } };
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
let descartadas = 0;
let llamadas = 0;

console.log(`generar.ts · temas cubiertos=${Object.keys(SEMILLAS).length - faltantes.length} · faltan=${faltantes.length} · lotes=${Math.ceil(faltantes.length / TEMAS_POR_LLAMADA)}`);

for (let b = 0; b < faltantes.length; b += TEMAS_POR_LLAMADA) {
  const bloque = faltantes.slice(b, b + TEMAS_POR_LLAMADA);
  const listaTemas = bloque.map((t) => `- ${t}: ${DEF[t] ?? t}`).join("\n");
  const prompt = `Escribe ${POR_TEMA} mensajes ciudadanos DISTINTOS para CADA UNO de estos ${bloque.length} temas en Celaya, Guanajuato:
${listaTemas}

Reglas:
- Varía mucho: mensajes cortos (3-6 palabras), medianos y largos, coloquiales mexicanos ("no jala", "ya valió", "echar carreritas", "lomito"), descriptivos sin usar palabras técnicas, con y sin acentos o faltas comunes ("aki", "sirbe", "q", "x").
- No pongas nombres propios de personas, teléfonos ni correos.
- Responde SOLO un objeto JSON cuyas llaves sean exactamente los nombres de los temas y cada valor un arreglo de ${POR_TEMA} cadenas.`;

  const props: Record<string, object> = {};
  for (const t of bloque) props[t] = { type: "array", items: { type: "string" } };
  const schema = { type: "object", properties: props, required: bloque };

  let obj: Record<string, string[]> | null = null;
  for (let intento = 0; intento < 6 && !obj; intento++) {
    const MODELO = MODELOS[(Math.floor(b / TEMAS_POR_LLAMADA) + intento) % MODELOS.length]!;
    try {
      llamadas++;
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODELO}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": KEY },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, temperature: 0.95, ...thinkingCfg(MODELO) },
        }),
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const j = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      obj = JSON.parse((j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("")) as Record<string, string[]>;
      console.log(`  lote ${Math.floor(b / TEMAS_POR_LLAMADA) + 1} (${MODELO}): recibido para ${bloque.length} temas (llamadas=${llamadas})`);
    } catch (e) {
      const espera = (e as { status?: number }).status === 429 ? 25_000 : 8_000;
      console.log(`  aviso lote ${Math.floor(b / TEMAS_POR_LLAMADA) + 1}: ${(e as Error).message} · rotando modelo en ${espera / 1000} s`);
      await dormir(espera);
    }
  }
  if (!obj) {
    console.log("Aviso: se alcanzó límite temporal del generador; continuando con lo ya guardado.");
    break;
  }
  let guardadas = 0;
  for (const tema of bloque) {
    const frases = Array.isArray(obj[tema]) ? obj[tema]! : [];
    for (const raw of new Set(frases.map((s) => String(s ?? "").trim()).filter(Boolean))) {
      const t = tri(raw);
      if (EXAMEN.some((e) => jac(t, e) > 0.55)) {
        descartadas++;
        continue;
      }
      appendFileSync(SALIDA, JSON.stringify({ tema, texto: raw }) + "\n");
      guardadas++;
    }
  }
  console.log(`  guardadas=${guardadas} frases nuevas`);
  if (b + TEMAS_POR_LLAMADA < faltantes.length) await dormir(4000);
}
console.log(`listo · llamadas API=${llamadas} · descartadas por similitud con examen=${descartadas}`);
