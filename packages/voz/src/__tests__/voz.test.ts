import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DETALLE_PENDIENTE,
  DETALLE_SIAC_SIN_RESPUESTA,
  ERROR_CIUDADANO,
  MENSAJE_REDIRECCION,
  MENSAJE_RUTEO,
  PASO_CIUDADANO,
  asegurarVoz,
  confirmacionEnvio,
  contarOraciones,
  cumpleVoz,
  preguntaFaltante,
  pushAvance,
  pushRecibido,
  revisarTexto,
  type ReglaId,
} from "../index.ts";

const reglas = (t: string, o?: Parameters<typeof revisarTexto>[1]): ReglaId[] => revisarTexto(t, o).map((h) => h.regla);

describe("@celaya/voz — revisor de las 7 reglas", () => {
  it("R1: detecta trato de usted y apodos", () => {
    assert.ok(reglas("Usted puede consultar su folio.").includes("R1_TRATO"));
    assert.ok(reglas("Listo amigo, ya quedó.").includes("R1_TRATO"));
    assert.ok(cumpleVoz("Puedes consultar tu folio en Mis reportes."));
  });

  it("R2: más de 2 oraciones; no corta en folios, decimales ni abreviaturas", () => {
    assert.equal(contarOraciones("Folio SIAC #49412. Av. Juárez No. 12, Col. Centro."), 2);
    assert.equal(contarOraciones("Confianza 3.5 puntos."), 1);
    assert.ok(reglas("Uno. Dos. Tres.").includes("R2_LONGITUD"));
    assert.ok(!reglas("Uno. ¿Dos?").includes("R2_LONGITUD"));
  });

  it("R3: muletillas de IA, sin importar acentos ni mayúsculas", () => {
    for (const t of ["Es importante destacar que ya llegó.", "En resumen, quedó.", "Estoy aquí para ayudarte.", "Lamento los inconvenientes.", "Tu aporte es muy valioso.", "Entiendo tu frustración."]) {
      assert.ok(reglas(t).includes("R3_MULETILLA"), t);
    }
  });

  it("R4: jerga de oficina con sugerencia ciudadana", () => {
    const h = revisarTexto("Radicamos tu incidencia; falta subsanar datos para gestionarla.");
    const sugerencias = h.filter((x) => x.regla === "R4_JERGA").map((x) => x.sugerencia);
    assert.deepEqual(sugerencias, ["enviar", "problema o reporte", "completar", "resolver"]);
  });

  it("R5: exclamaciones y emojis celebratorios", () => {
    assert.ok(reglas("¡Reporte enviado!").includes("R5_EXCLAMACION"));
    assert.ok(reglas("Reporte enviado 🎉").includes("R5_EXCLAMACION"));
    assert.ok(cumpleVoz("Reporte enviado."));
  });

  it("R6: una sola pregunta", () => {
    assert.ok(reglas("¿Dónde está? ¿Tiene número?").includes("R6_UNA_PREGUNTA"));
    assert.ok(cumpleVoz("¿El poste tiene un número pintado?"));
  });

  it("R7: promesas y plazos inventados; plazos del sistema se permiten", () => {
    assert.ok(reglas("Lo resolveremos a la brevedad.").includes("R7_PROMESA"));
    assert.ok(reglas("Quedará resuelto en 3 días.").includes("R7_PROMESA"));
    assert.ok(reglas("Respuesta en 2 días.").includes("R7_PROMESA"));
    assert.ok(cumpleVoz("Respuesta en 2 días.", { plazoDelSistema: true }));
    assert.throws(() => asegurarVoz("¡Listo!"));
  });
});

describe("@celaya/voz — mensajes canónicos cumplen la guía", () => {
  const todos: [string, string][] = [
    ...Object.entries(MENSAJE_RUTEO),
    ...Object.entries(MENSAJE_REDIRECCION),
    ...Object.entries(ERROR_CIUDADANO),
    ...Object.entries(PASO_CIUDADANO),
    ["DETALLE_PENDIENTE", DETALLE_PENDIENTE],
    ["DETALLE_SIAC_SIN_RESPUESTA", DETALLE_SIAC_SIN_RESPUESTA],
    ["pushRecibido", pushRecibido(49412).body],
    ...([1, 2, 3, 4] as const).flatMap((c) => {
      const p = pushAvance(49412, c, "Cuadrilla asignada turno matutino!");
      return [[`avance${c}.title`, p.title], [`avance${c}.body`, p.body]] as [string, string][];
    }),
    ["confirmacion", confirmacionEnvio(49412)],
  ];
  for (const [k, t] of todos) {
    it(k, () => assert.deepEqual(revisarTexto(t), [], t));
  }

  it("confirmación con fecha del SLA del sistema", () => {
    const t = confirmacionEnvio(49412, "2026-12-09");
    assert.match(t, /9 dic/);
    assert.deepEqual(revisarTexto(t, { plazoDelSistema: true }), []);
  });
});

describe("@celaya/voz — pregunta única cuando falta información", () => {
  it("rechazo de foto pide otra foto; texto pide qué y dónde", () => {
    assert.equal(preguntaFaltante({ estado: "NO_PROCEDE", routingStatus: "REJECTED", inputMode: "PHOTO_ONLY" }), "¿Puedes tomar otra foto donde se vea el daño?");
    assert.match(preguntaFaltante({ estado: "NO_PROCEDE", routingStatus: "REJECTED", inputMode: "TEXT_ONLY" }) ?? "", /calle/);
  });
  it("corrección manual pregunta según la categoría", () => {
    assert.match(preguntaFaltante({ estado: "HALTED_FOR_CORRECTION", categoria: "LUMINARIA" }) ?? "", /lámpara/);
    assert.equal(preguntaFaltante({ estado: "HALTED_FOR_CORRECTION", categoria: "OTRO" }), "¿Qué problema ves en la foto?");
    assert.equal(preguntaFaltante({ estado: "HALTED_FOR_CORRECTION", categoria: "OTRO", inputMode: "TEXT_ONLY" }), "¿Qué problema quieres reportar?");
  });
  it("sin faltantes no pregunta nada", () => {
    assert.equal(preguntaFaltante({ estado: "PENDING_COMMIT", routingStatus: "ROUTED", calle: "AV. JUAREZ" }), null);
  });
  it("toda pregunta posible cumple R6 y el resto de reglas", () => {
    const ctx = [
      { estado: "NO_PROCEDE", routingStatus: "REJECTED", inputMode: "PHOTO_ONLY" },
      { estado: "NO_PROCEDE", routingStatus: "REJECTED", inputMode: "AUDIO_ONLY" },
      ...["LUMINARIA", "BACHE", "ARBOL", "OTRO"].map((categoria) => ({ estado: "HALTED_FOR_CORRECTION", categoria })),
      { estado: "PENDING_COMMIT", routingStatus: "ROUTED", calle: "" },
    ];
    for (const c of ctx) {
      const q = preguntaFaltante(c);
      assert.ok(q && q.endsWith("?"));
      assert.deepEqual(revisarTexto(q), [], q);
    }
  });
});
