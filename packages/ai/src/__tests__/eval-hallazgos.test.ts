import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyByRules, redactPII, runCascade, type CascadeDeps } from "../index.ts";

/** Regresiones de las fallas que encontró el banco de pruebas (scripts/eval.ts). */
const soloReglas: CascadeDeps = { strategy: "free_ensemble", primary: [], arbiters: [], judges: [] };
const texto = (t: string) => runCascade({ inputMode: "TEXT_ONLY", transcript: t }, soloReglas);

describe("@celaya/ai — hallazgos del banco de pruebas", () => {
  it("un problema ya resuelto o negado nunca se envía solo por coincidencia de palabras", async () => {
    for (const t of ["Ya arreglaron el bache de mi calle, gracias", "No es un bache, es solo una mancha de aceite", "Ya recogieron la basura que reporté ayer"]) {
      const r = await texto(t);
      assert.notEqual(r.ai.decision, "AUTO_SEND", t);
    }
    // Una fuga de agua sigue redirigiéndose aunque la frase tenga "ya no hay".
    assert.equal((await texto("ya no hay agua en la colonia, hay una fuga")).ai.decision, "REDIRECT_EXTERNAL");
  });

  it("teléfonos, correos y enlaces escritos en la descripción no llegan a SIAC", async () => {
    const r = await texto("Hay un árbol caído. Llámenme al 461 123 4567 o escriban a vecino@ejemplo.com, foto en https://x.co/a");
    const out = `${r.classification.titulo_ciudadano} ${r.classification.resumen_tecnico}`;
    assert.ok(!/4567|vecino@|https?:/.test(out), out);
    assert.equal(redactPII("Bache de 2 metros frente al numero 120"), "Bache de 2 metros frente al numero 120", "medidas y números de casa se conservan");
  });

  it("reconoce 'no pasa el carro de la basura'", () => {
    assert.equal(classifyByRules("ya van 3 dias q no pasa el carro de la basura")?.subtipo, "NO_PASO_RUTA");
  });
});
