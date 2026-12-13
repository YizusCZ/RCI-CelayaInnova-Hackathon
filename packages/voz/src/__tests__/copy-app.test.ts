import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { MENSAJE_RUTEO, preguntaFaltante, revisarTexto, type ReglaId } from "../index.ts";

const WEB = resolve(import.meta.dirname, "../../../../apps/mobile/web");

/** Literales de texto visibles: cadenas (JS) o nodos de texto (HTML) con al menos dos palabras. */
function literales(src: string, html: boolean): string[] {
  const patron = html ? />([^<>]+)</g : /"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
  const out: string[] = [];
  for (const m of src.matchAll(patron)) {
    const t = (m[1] ?? m[2] ?? "").replace(/\$\{[^}]*\}/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (/[=;{}]|=>/.test(t.replace(/&\w+;/g, ""))) continue; // código, no texto
    if (/[a-záéíóúñ]{2,} [a-záéíóúñ]{2,}/i.test(t) || /¡|[a-záéíóú]!/i.test(t)) out.push(t);
  }
  return out;
}

// R2 y R6 se validan en los mensajes completos (mensajes.ts); aquí se cuidan las reglas por palabra.
const REGLAS_POR_PALABRA: readonly ReglaId[] = ["R1_TRATO", "R3_MULETILLA", "R4_JERGA", "R5_EXCLAMACION", "R7_PROMESA"];

describe("@celaya/voz — textos visibles de la app móvil", () => {
  for (const file of ["app.js", "index.html"]) {
    it(`${file} no rompe la guía de voz`, () => {
      const src = readFileSync(resolve(WEB, file), "utf8");
      const fallas = literales(src, file.endsWith(".html"))
        .map((t) => ({ t, h: revisarTexto(t, { plazoDelSistema: true }).filter((x) => REGLAS_POR_PALABRA.includes(x.regla)) }))
        .filter((x) => x.h.length);
      assert.deepEqual(fallas, []);
    });
  }

  it("rechazo + pregunta única quedan en 2 oraciones con una sola pregunta", () => {
    for (const inputMode of ["PHOTO_ONLY", "TEXT_ONLY"]) {
      const t = `${MENSAJE_RUTEO.rechazado} ${preguntaFaltante({ estado: "NO_PROCEDE", routingStatus: "REJECTED", inputMode })}`;
      assert.deepEqual(revisarTexto(t), [], t);
    }
  });
});
