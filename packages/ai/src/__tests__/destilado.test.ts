import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runCascade, type CascadeDeps } from "../index.ts";
import { modeloAlumno, plegar, predecir, rasgos, type ModeloAlumno } from "../destilado/alumno.ts";

/** Modelo de juguete: los pesos reales viven en destilado/modelo.json. */
const juguete: ModeloAlumno = {
  version: 1,
  maestro: "prueba",
  etiquetas: ["ANIMAL_EN_VIA", "JUMAPA_AGUA", "NO_VALIDO"],
  sesgo: [0, 0, 0],
  pesos: { "w:perro": [[0, 4]], "w:tuberia": [[1, 4]], "w:grasias": [[2, 4]] },
  umbral: 0.6,
  stats: {},
};
const base: CascadeDeps = { strategy: "free_ensemble", primary: [], arbiters: [], judges: [] };
const texto = (t: string, distilled: ModeloAlumno | null) => runCascade({ inputMode: "TEXT_ONLY", transcript: t }, { ...base, distilled });

describe("@celaya/ai — clasificador destilado", () => {
  it("pliega la ortografía de mensaje para que las faltas comunes coincidan", () => {
    assert.equal(plegar("No SIRBE la lámpara, aki"), plegar("no sirve la lampara aki"));
    assert.equal(plegar("q pasó"), "ke paso");
    assert.ok(rasgos("hay un perro").includes("w:perro"));
  });

  it("decide solo cuando ningún modelo externo responde y la probabilidad pasa el umbral", async () => {
    const r = await texto("hay un perro tirado", juguete);
    assert.equal(r.ai.decision, "AUTO_SEND");
    assert.equal(r.ai.final.decididoPor, "DISTILLED");
    assert.equal(r.classification.subtipo, "ANIMAL_EN_VIA");
    assert.equal((await texto("se rompió una tuberia", juguete)).ai.decision, "REDIRECT_EXTERNAL");
  });

  it("nunca descarta solo: «no es un problema» se le pregunta al vecino", async () => {
    assert.equal((await texto("muchas grasias", juguete)).ai.decision, "MANUAL_LAST_RESORT");
    assert.equal((await texto("hay un perro tirado", null)).ai.decision, "MANUAL_LAST_RESORT", "apagado con distilled: null");
    assert.equal(predecir(juguete, "zzz"), null, "sin rasgos conocidos no opina");
  });

  it("el modelo empaquetado carga, usa solo etiquetas del catálogo y tiene umbral", () => {
    const m = modeloAlumno();
    if (!m) return;
    assert.ok(m.umbral > 0 && m.umbral < 1);
    assert.equal(m.sesgo.length, m.etiquetas.length);
    for (const pares of Object.values(m.pesos)) for (const [k] of pares) assert.ok(k >= 0 && k < m.etiquetas.length);
  });
});
