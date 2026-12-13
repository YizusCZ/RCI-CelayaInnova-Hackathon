/**
 * Master AI -> SIAC routing table (PLAN_IMPLEMENTACION.md v3 §5.4).
 *
 * Every entry with a non-null `claveServicio` is verified literally (servicio, descripcion,
 * tiempoRespuesta, Direccion/Departamento) against `fixtures/siac/catalogoServiciosxArea.json`
 * by `src/__tests__/ai.test.ts`. The 3 BACHE subtypes target area 157, which is empty in the
 * SIAC test snapshot (H2), so they resolve to `ROUTING_PENDING` unless synthetic baches are enabled.
 */
import type { Anillo, Categoria, SubtipoCanonico, Urgencia } from "@celaya/contracts";
import { BACHES_AREA_ID, MOCK_BACHES_SYNTHETIC_SERVICE_ID } from "@celaya/contracts";

export interface RouteEntry {
  readonly categoria: Categoria;
  readonly subtipo: SubtipoCanonico;
  readonly anillo: Anillo;
  readonly claveArea: number;
  /** null => ROUTING_PENDING (area 157 Baches has no active services in test SIAC, H2). */
  readonly claveServicio: number | null;
  /** Literal `servicio` string from catalogoServiciosxArea.json (including trailing spaces/NBSP). */
  readonly servicio: string | null;
  /** Literal `descripcion` string from the fixture. */
  readonly descripcion: string | null;
  /** Literal dirty `tiempoRespuesta` string from the fixture (H11). */
  readonly tiempoRespuestaRaw: string;
  /** Parsed SLA in natural days, null when empty (H11). */
  readonly slaDias: number | null;
  /** `${Direccion} - ${Departamento}` from the fixture. */
  readonly dependencia: string;
  /** Citizen-friendly title (Spanish). */
  readonly titulo: string;
  /** Operational definition used by prompts and the contrastive tie-breaker (ASCII-safe). */
  readonly definicion: string;
  readonly severidadBase: number;
  readonly urgenciaBase: Urgencia;
  readonly riesgosBase: readonly string[];
}

const DEP_ALUMBRADO = "DIRECCIÓN GENERAL DE SERVICIOS MUNICIPALES (CELAYA) - ALUMBRADO PÚBLICO";
const DEP_ASEO = "DIRECCIÓN GENERAL DE SERVICIOS MUNICIPALES (CELAYA) - ASEO PÚBLICO";
const DEP_PARQUES = "DIRECCIÓN GENERAL DE SERVICIOS MUNICIPALES (CELAYA) - PARQUES Y JARDINES";
const DEP_TRANSPORTE =
  "DIRECCIÓN GENERAL DE MOVILIDAD Y TRANSPORTE PÚBLICO (CELAYA) - ATENCIÓN CIUDADANA";
const DEP_BACHES = "REPORTE DE BACHES (AREA 157 ReportedeBaches)";

/**
 * Tolerant SLA parser for dirty `tiempoRespuesta` values ("1", "10 DÍ", "10   ", "", null) (H11).
 */
export function parseSlaDias(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const m = /^\s*(\d+)/.exec(String(raw));
  if (!m) return null;
  const n = Number.parseInt(m[1] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Canonical catalog normalization (H15): NFKD, strip diacritics, collapse [\s\u00a0]+, trim, upper.
 */
export function normalizeCatalogText(value: string | null | undefined): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\s\u00a0]+/g, " ")
    .trim()
    .toUpperCase();
}

interface RouteSpec {
  categoria: Categoria;
  subtipo: SubtipoCanonico;
  anillo: Anillo;
  claveArea: number;
  claveServicio: number | null;
  servicio: string | null;
  descripcion: string | null;
  tiempoRespuestaRaw: string;
  dependencia: string;
  titulo: string;
  definicion: string;
  severidadBase: number;
  urgenciaBase: Urgencia;
  riesgosBase: readonly string[];
}

function route(spec: RouteSpec): RouteEntry {
  return Object.freeze({ ...spec, riesgosBase: Object.freeze([...spec.riesgosBase]), slaDias: parseSlaDias(spec.tiempoRespuestaRaw) });
}

const ROUTES: readonly RouteEntry[] = [
  // ==========================================================================
  // ANILLO P0 — LUMINARIA (109 Alumbrado Publico)
  // ==========================================================================
  route({
    categoria: "LUMINARIA", subtipo: "CIRCUITO_APAGADO", anillo: "P0", claveArea: 109, claveServicio: 3,
    servicio: "Circuito Apagado", descripcion: "Más de 3 lámparas consecutivas", tiempoRespuestaRaw: "1",
    dependencia: DEP_ALUMBRADO, titulo: "Circuito de alumbrado apagado",
    definicion: "Mas de 3 lamparas consecutivas apagadas; cuadra o tramo completo sin alumbrado publico.",
    severidadBase: 4, urgenciaBase: "ALTA", riesgosBase: ["TRAMO_VIAL_SIN_VISIBILIDAD", "ZONA_OSCURA_PEATONAL"],
  }),
  route({
    categoria: "LUMINARIA", subtipo: "LAMPARA_APAGADA", anillo: "P0", claveArea: 109, claveServicio: 15,
    servicio: "Lampara apagada", descripcion: "Mantenimiento correctivo de lampara", tiempoRespuestaRaw: "5",
    dependencia: DEP_ALUMBRADO, titulo: "Lampara de alumbrado apagada",
    definicion: "Una sola lampara o luminaria publica fundida o que no enciende de noche.",
    severidadBase: 3, urgenciaBase: "MEDIA", riesgosBase: ["ZONA_OSCURA_PEATONAL"],
  }),
  route({
    categoria: "LUMINARIA", subtipo: "LAMPARA_PRENDE_APAGA", anillo: "P0", claveArea: 109, claveServicio: 18,
    servicio: "Lampara prende y apaga", descripcion: "Mantenimiento correctivo de lampara", tiempoRespuestaRaw: "5",
    dependencia: DEP_ALUMBRADO, titulo: "Lampara que prende y apaga",
    definicion: "Luminaria intermitente que parpadea, prende y se apaga sola.",
    severidadBase: 2, urgenciaBase: "MEDIA", riesgosBase: ["ILUMINACION_INTERMITENTE"],
  }),
  route({
    categoria: "LUMINARIA", subtipo: "LAMPARA_ENCENDIDA_DIA", anillo: "P0", claveArea: 109, claveServicio: 17,
    servicio: "Lampara encendida", descripcion: "Mantenimiento correctivo de lampara", tiempoRespuestaRaw: "2",
    dependencia: DEP_ALUMBRADO, titulo: "Lampara encendida de dia",
    definicion: "Luminaria publica que permanece encendida durante el dia (desperdicio de energia).",
    severidadBase: 1, urgenciaBase: "BAJA", riesgosBase: ["DESPERDICIO_ENERGIA"],
  }),
  route({
    categoria: "LUMINARIA", subtipo: "LAMPARA_POR_CAER", anillo: "P0", claveArea: 109, claveServicio: 27,
    servicio: "Lampara por caer", descripcion: "Lampara a punto de caer de poste", tiempoRespuestaRaw: "2",
    dependencia: DEP_ALUMBRADO, titulo: "Lampara a punto de caer",
    definicion: "Luminaria floja, colgando o desprendida parcialmente del brazo del poste.",
    severidadBase: 4, urgenciaBase: "ALTA", riesgosBase: ["CAIDA_DE_OBJETO", "RIESGO_PEATONAL"],
  }),
  route({
    categoria: "LUMINARIA", subtipo: "LAMPARA_SIN_CRISTAL", anillo: "P0", claveArea: 109, claveServicio: 6,
    servicio: "Colocación de cristal", descripcion: "Lámparas sin cristal", tiempoRespuestaRaw: "5",
    dependencia: DEP_ALUMBRADO, titulo: "Lampara sin cristal",
    definicion: "Luminaria con cristal o mica rota o ausente.",
    severidadBase: 2, urgenciaBase: "BAJA", riesgosBase: ["COMPONENTE_EXPUESTO"],
  }),
  route({
    categoria: "LUMINARIA", subtipo: "POSTE_DANADO", anillo: "P0", claveArea: 109, claveServicio: 21,
    servicio: "Poste dañado", descripcion: "Poste accidentado (chocado)", tiempoRespuestaRaw: "2",
    dependencia: DEP_ALUMBRADO, titulo: "Poste de alumbrado danado",
    definicion: "Poste de alumbrado chocado, roto, doblado o accidentado.",
    severidadBase: 4, urgenciaBase: "ALTA", riesgosBase: ["ESTRUCTURA_INESTABLE", "RIESGO_VEHICULAR"],
  }),
  route({
    categoria: "LUMINARIA", subtipo: "POSTE_LADEADO", anillo: "P0", claveArea: 109, claveServicio: 11,
    servicio: "Enderezar ancla", descripcion: "Poste ladeado", tiempoRespuestaRaw: "5",
    dependencia: DEP_ALUMBRADO, titulo: "Poste de alumbrado ladeado",
    definicion: "Poste de alumbrado inclinado o ladeado sin estar roto.",
    severidadBase: 3, urgenciaBase: "MEDIA", riesgosBase: ["ESTRUCTURA_INESTABLE"],
  }),
  route({
    categoria: "LUMINARIA", subtipo: "LINEA_COLGADA", anillo: "P0", claveArea: 109, claveServicio: 31,
    servicio: "Linea de alumbrado colgada", descripcion: "Calibración de línea", tiempoRespuestaRaw: "5",
    dependencia: DEP_ALUMBRADO, titulo: "Cable de alumbrado colgado",
    definicion: "Linea o cable de alumbrado publico colgando o suelto (sin chispas ni fuego).",
    severidadBase: 4, urgenciaBase: "ALTA", riesgosBase: ["RIESGO_ELECTRICO", "RIESGO_PEATONAL"],
  }),
  route({
    categoria: "LUMINARIA", subtipo: "VIALIDAD_SIN_LUZ", anillo: "P0", claveArea: 109, claveServicio: 153,
    servicio: "LUMINARIAS SIN FUNCIONAMIENTO EN CUALQUIER VIALIDAD",
    descripcion: "LUMINARIAS SIN FUNCIONAMIENTO EN CUALQUIER VIALIDAD", tiempoRespuestaRaw: "",
    dependencia: DEP_ALUMBRADO, titulo: "Vialidad sin alumbrado",
    definicion: "Avenida o vialidad principal con luminarias sin funcionamiento (respaldo de 109/3).",
    severidadBase: 3, urgenciaBase: "MEDIA", riesgosBase: ["TRAMO_VIAL_SIN_VISIBILIDAD"],
  }),
  // ==========================================================================
  // ANILLO P0 — BACHE (157 ReportedeBaches, vacio en pruebas H2)
  // ==========================================================================
  route({
    categoria: "BACHE", subtipo: "BACHE", anillo: "P0", claveArea: BACHES_AREA_ID, claveServicio: null,
    servicio: null, descripcion: null, tiempoRespuestaRaw: "", dependencia: DEP_BACHES, titulo: "Bache en la calle",
    definicion: "Hoyo o desprendimiento de la carpeta asfaltica en el arroyo vehicular.",
    severidadBase: 3, urgenciaBase: "MEDIA", riesgosBase: ["DANO_VEHICULAR", "RIESGO_MOTOCICLISTAS"],
  }),
  route({
    categoria: "BACHE", subtipo: "SOCAVON", anillo: "P0", claveArea: BACHES_AREA_ID, claveServicio: null,
    servicio: null, descripcion: null, tiempoRespuestaRaw: "", dependencia: DEP_BACHES, titulo: "Socavon en la vialidad",
    definicion: "Hundimiento profundo o socavon que abre la calle y expone el subsuelo.",
    severidadBase: 5, urgenciaBase: "CRITICA", riesgosBase: ["COLAPSO_VIAL", "RIESGO_VIDA"],
  }),
  route({
    categoria: "BACHE", subtipo: "HUNDIMIENTO_ASFALTO", anillo: "P0", claveArea: BACHES_AREA_ID, claveServicio: null,
    servicio: null, descripcion: null, tiempoRespuestaRaw: "", dependencia: DEP_BACHES, titulo: "Hundimiento del asfalto",
    definicion: "Asfalto hundido, levantado o cuarteado sin hoyo abierto.",
    severidadBase: 3, urgenciaBase: "MEDIA", riesgosBase: ["DANO_VEHICULAR"],
  }),
  // ==========================================================================
  // ANILLO P0 — ARBOL (105 Parques y Jardines)
  // ==========================================================================
  route({
    categoria: "ARBOL", subtipo: "ARBOL_CAIDO", anillo: "P0", claveArea: 105, claveServicio: 50,
    servicio: "ARBOLES CAIDOS", descripcion: "", tiempoRespuestaRaw: "1", dependencia: DEP_PARQUES,
    titulo: "Arbol caido en via publica", definicion: "Arbol derribado sobre calle, banqueta o area publica.",
    severidadBase: 4, urgenciaBase: "ALTA", riesgosBase: ["OBSTRUCCION_VIAL", "RIESGO_PEATONAL"],
  }),
  route({
    categoria: "ARBOL", subtipo: "ARBOL_EN_RIESGO", anillo: "P0", claveArea: 105, claveServicio: 42,
    servicio: "ARBOLES EN PELIGRO DE CAERSE", descripcion: "", tiempoRespuestaRaw: "2", dependencia: DEP_PARQUES,
    titulo: "Arbol en riesgo de caer", definicion: "Arbol publico inclinado, seco o agrietado con riesgo de caer.",
    severidadBase: 4, urgenciaBase: "ALTA", riesgosBase: ["CAIDA_DE_ARBOL"],
  }),
  route({
    categoria: "ARBOL", subtipo: "RAMAS_VISIBILIDAD", anillo: "P0", claveArea: 105, claveServicio: 43,
    servicio: "PODA DE ARBOLES TAPANDO VISIBILIDAD", descripcion: "", tiempoRespuestaRaw: "15", dependencia: DEP_PARQUES,
    titulo: "Ramas tapando la visibilidad", definicion: "Ramas de arbol publico que tapan semaforos, senales o luminarias.",
    severidadBase: 2, urgenciaBase: "MEDIA", riesgosBase: ["VISIBILIDAD_REDUCIDA"],
  }),
  route({
    categoria: "ARBOL", subtipo: "RAMAS_EN_VIA", anillo: "P0", claveArea: 105, claveServicio: 46,
    servicio: "RECOLECCION DE PODA EN AREAS VERDES COMUNES", descripcion: "", tiempoRespuestaRaw: "5", dependencia: DEP_PARQUES,
    titulo: "Ramas o restos de poda en la calle", definicion: "Ramas caidas o restos de poda abandonados en area publica.",
    severidadBase: 2, urgenciaBase: "BAJA", riesgosBase: ["OBSTRUCCION_PARCIAL"],
  }),
  // ==========================================================================
  // ANILLO P0 — BASURA_ESCOMBRO (106 Aseo Publico)
  // ==========================================================================
  route({
    categoria: "BASURA_ESCOMBRO", subtipo: "ESCOMBRO_ARTICULOS", anillo: "P0", claveArea: 106, claveServicio: 60,
    servicio: "SERVICIO DE RECOLECCION ESPECIAL (ARTICULOS VARIOS)", descripcion: "", tiempoRespuestaRaw: "2",
    dependencia: DEP_ASEO, titulo: "Escombro o articulos tirados",
    definicion: "Escombro, cascajo, muebles, colchones o articulos voluminosos abandonados en via publica.",
    severidadBase: 3, urgenciaBase: "MEDIA", riesgosBase: ["OBSTRUCCION_PARCIAL", "FOCO_INSALUBRE"],
  }),
  route({
    categoria: "BASURA_ESCOMBRO", subtipo: "BASURA_EN_VIA", anillo: "P0", claveArea: 106, claveServicio: 61,
    servicio: "SERVICIO DE BARRIDO MANUAL", descripcion: "", tiempoRespuestaRaw: "1",
    dependencia: DEP_ASEO, titulo: "Basura acumulada en la calle",
    definicion: "Basura suelta o bolsas acumuladas en calle, banqueta o esquina que requieren barrido.",
    severidadBase: 2, urgenciaBase: "MEDIA", riesgosBase: ["FOCO_INSALUBRE"],
  }),
  route({
    categoria: "BASURA_ESCOMBRO", subtipo: "TIRADERO_BALDIO", anillo: "P0", claveArea: 106, claveServicio: 57,
    servicio: "INSPECCION", descripcion: "INSPECCION A LOTES BALDIOS, CASAS HABITADAS Y COMERCIOS", tiempoRespuestaRaw: "5",
    dependencia: DEP_ASEO, titulo: "Tiradero clandestino en baldio",
    definicion: "Tiradero clandestino de basura en lote baldio ajeno que requiere inspeccion municipal.",
    severidadBase: 3, urgenciaBase: "MEDIA", riesgosBase: ["FOCO_INSALUBRE", "FAUNA_NOCIVA"],
  }),
  // ==========================================================================
  // ANILLO P0 — ANIMAL_MUERTO (106/62, supuesto H3)
  // ==========================================================================
  route({
    categoria: "ANIMAL_MUERTO", subtipo: "ANIMAL_EN_VIA", anillo: "P0", claveArea: 106, claveServicio: 62,
    servicio: "OTROS(Aseo Publico)", descripcion: "", tiempoRespuestaRaw: "1",
    dependencia: DEP_ASEO, titulo: "Animal muerto en via publica",
    definicion: "Cadaver de animal (perro, gato, ave, etc.) en calle, banqueta o area publica.",
    severidadBase: 3, urgenciaBase: "ALTA", riesgosBase: ["FOCO_INSALUBRE"],
  }),
  // ==========================================================================
  // ANILLO P0 — RECOLECCION (106 Aseo Publico)
  // ==========================================================================
  route({
    categoria: "RECOLECCION", subtipo: "NO_PASO_RUTA", anillo: "P0", claveArea: 106, claveServicio: 155,
    servicio: "REPORTAR NO PASO LA RUTA DE RECOLECCIÓN", descripcion: "REPORTAR NO PASO LA RUTA DE RECOLECCIÓN",
    tiempoRespuestaRaw: "", dependencia: DEP_ASEO, titulo: "No paso el camion de la basura",
    definicion: "El camion recolector no paso por la ruta o cuadra en el horario habitual.",
    severidadBase: 2, urgenciaBase: "MEDIA", riesgosBase: ["ACUMULACION_RESIDUOS"],
  }),
  route({
    categoria: "RECOLECCION", subtipo: "RECOLECCION_DOMICILIARIA", anillo: "P0", claveArea: 106, claveServicio: 58,
    servicio: "RECOLECCION DOMICILIARIA", descripcion: "", tiempoRespuestaRaw: "2",
    dependencia: DEP_ASEO, titulo: "Solicitud de recoleccion domiciliaria",
    definicion: "Solicitud de recoleccion de basura domestica ordinaria en un domicilio.",
    severidadBase: 2, urgenciaBase: "BAJA", riesgosBase: ["ACUMULACION_RESIDUOS"],
  }),
  route({
    categoria: "RECOLECCION", subtipo: "QUEJA_PERSONAL_ASEO", anillo: "P0", claveArea: 106, claveServicio: 156,
    servicio: "REPORTAR AL PERSONAL DE ASEO PUBLICO", descripcion: "REPORTAR AL PERSONAL DE ASEO PUBLICO",
    tiempoRespuestaRaw: "", dependencia: DEP_ASEO, titulo: "Queja sobre personal de aseo",
    definicion: "Queja por conducta del personal de recoleccion (cobros, propinas, maltrato).",
    severidadBase: 2, urgenciaBase: "BAJA", riesgosBase: [],
  }),
  // ==========================================================================
  // ANILLO P1 — FAUNA_RIESGO (105/149, menor ID de 149-152 H15)
  // ==========================================================================
  route({
    categoria: "FAUNA_RIESGO", subtipo: "ENJAMBRE_ABEJAS", anillo: "P1", claveArea: 105, claveServicio: 149,
    servicio: "RETIRO DE ENJAMBRES DE ABEJAS ", descripcion: "RETIRO DE ENJAMBRE DE ABEJAS EN VIALIDAD PUBLICA ",
    tiempoRespuestaRaw: "10 DÍ", dependencia: DEP_PARQUES, titulo: "Enjambre de abejas en via publica",
    definicion: "Enjambre o panal de abejas en arbol, poste o estructura de via publica.",
    severidadBase: 4, urgenciaBase: "ALTA", riesgosBase: ["PICADURAS", "RIESGO_ALERGICO"],
  }),
  // ==========================================================================
  // ANILLO P1 — ESPACIO_PUBLICO (105 Parques y Jardines)
  // ==========================================================================
  route({
    categoria: "ESPACIO_PUBLICO", subtipo: "JUEGOS_INFANTILES_DANADOS", anillo: "P1", claveArea: 105, claveServicio: 52,
    servicio: "MANTENIMIENTO DE JUEGOS", descripcion: "", tiempoRespuestaRaw: "5", dependencia: DEP_PARQUES,
    titulo: "Juegos infantiles danados", definicion: "Columpios, resbaladillas u otros juegos de parque rotos o peligrosos.",
    severidadBase: 3, urgenciaBase: "MEDIA", riesgosBase: ["RIESGO_INFANTIL"],
  }),
  route({
    categoria: "ESPACIO_PUBLICO", subtipo: "DESHIERBE_AREA_VERDE", anillo: "P1", claveArea: 105, claveServicio: 38,
    servicio: "LIMPIEZA DE AREA VERDE COMUN SOLO DESHIERBE", descripcion: "", tiempoRespuestaRaw: "15", dependencia: DEP_PARQUES,
    titulo: "Area verde con maleza", definicion: "Area verde comun publica con maleza o pasto crecido que requiere deshierbe.",
    severidadBase: 1, urgenciaBase: "BAJA", riesgosBase: ["FAUNA_NOCIVA"],
  }),
  route({
    categoria: "ESPACIO_PUBLICO", subtipo: "CAMELLON_DESCUIDADO", anillo: "P1", claveArea: 105, claveServicio: 41,
    servicio: "LIMPIEZA Y MANTENIMIENTO DE CAMELLONES.", descripcion: "", tiempoRespuestaRaw: "30", dependencia: DEP_PARQUES,
    titulo: "Camellon descuidado", definicion: "Camellon central descuidado, sucio o sin mantenimiento.",
    severidadBase: 1, urgenciaBase: "BAJA", riesgosBase: ["VISIBILIDAD_REDUCIDA"],
  }),
  route({
    categoria: "ESPACIO_PUBLICO", subtipo: "GRAFFITI_PUENTE", anillo: "P1", claveArea: 105, claveServicio: 48,
    servicio: "LIMPIEZA DE GRAFFITIS EN PUENTES", descripcion: "", tiempoRespuestaRaw: "15", dependencia: DEP_PARQUES,
    titulo: "Graffiti en puente", definicion: "Pintas o graffiti en puentes vehiculares o peatonales.",
    severidadBase: 1, urgenciaBase: "BAJA", riesgosBase: [],
  }),
  // ==========================================================================
  // ANILLO P1 — TRANSPORTE_PUBLICO (14/63-74 Movilidad)
  // ==========================================================================
  ...(
    [
      ["PARADA_NO_RESPETADA", 63, "NO REALIZA ASCENSO O DESCENSO EN PARADA AUTORIZADA", "Camion no respeta parada", "La unidad no se detiene a subir o bajar pasaje en parada autorizada."],
      ["MALTRATO_USUARIO", 64, "MALTRATO AL USUARIO", "Maltrato al usuario", "El conductor insulta, grita o maltrata a los usuarios."],
      ["EXCESO_VELOCIDAD", 65, "EXCESO DE VELOCIDAD", "Exceso de velocidad", "La unidad circula a exceso de velocidad o compitiendo."],
      ["EXCESO_VELOCIDAD_MANEJO", 66, "EL CONDUCTOR VIENE MANEJANDO MAL", "Conductor manejando mal", "El conductor maneja de forma imprudente (se pasa altos, usa celular)."],
      ["FALLA_SIBE_TARIFA", 67, "NO FUNCIONA SISTEMA SIBE", "Sistema SIBE no funciona", "El validador o sistema de pago SIBE de la unidad no funciona."],
      ["COBRO_TARIFA_INCORRECTA", 68, "NO SE COBRA LA TARIFA CORRECTA", "Cobro de tarifa incorrecta", "Se cobra una tarifa distinta a la autorizada."],
      ["SIN_RECARGAS_SIBE", 69, "NO HAY RECARGAS SIBE", "Sin recargas SIBE", "No hay recargas disponibles para la tarjeta SIBE."],
      ["RECHAZO_PAGO_PREFERENCIAL", 70, "EL CONDUCTOR NO ACEPTA PAGO PREFERENCIAL", "No aceptan pago preferencial", "El conductor no respeta la tarifa preferencial (estudiante, INAPAM)."],
      ["FALTA_CAMBIO_EFECTIVO", 71, "NO PROPORCIONAN CAMBIO (DINERO)", "No dan cambio", "El conductor no entrega cambio en efectivo."],
      ["CONDUCTOR_ACOMPANANTE", 72, "CONDUCTOR TRAE ACOMPAÑANTE", "Conductor con acompanante", "El conductor viaja con acompanante en la cabina."],
      ["CONDUCTOR_FUMANDO", 73, "CONDUCTOR VIENE FUMANDO", "Conductor fumando", "El conductor fuma mientras opera la unidad."],
      ["CAMBIO_RUTA", 74, "CONDUCTOR CAMBIA LA RUTA", "Unidad cambia la ruta", "La unidad se desvia o no cumple su ruta autorizada."],
    ] as const
  ).map(([subtipo, claveServicio, servicio, titulo, definicion]) =>
    route({
      categoria: "TRANSPORTE_PUBLICO", subtipo, anillo: "P1", claveArea: 14, claveServicio, servicio,
      descripcion: "", tiempoRespuestaRaw: "10", dependencia: DEP_TRANSPORTE, titulo, definicion,
      severidadBase: subtipo === "EXCESO_VELOCIDAD" || subtipo === "EXCESO_VELOCIDAD_MANEJO" ? 3 : 2,
      urgenciaBase: subtipo === "EXCESO_VELOCIDAD" || subtipo === "EXCESO_VELOCIDAD_MANEJO" ? "MEDIA" : "BAJA",
      riesgosBase: subtipo === "EXCESO_VELOCIDAD" || subtipo === "EXCESO_VELOCIDAD_MANEJO" ? ["RIESGO_VIAL"] : [],
    }),
  ),
];

/** Immutable map subtipo -> route (41 entries: 38 SIAC services + 3 BACHE ROUTING_PENDING). */
export const ROUTING_MAP: Readonly<Record<string, RouteEntry>> = Object.freeze(
  Object.fromEntries(ROUTES.map((r) => [r.subtipo, r])),
);

export const ROUTING_ENTRIES: readonly RouteEntry[] = Object.freeze([...ROUTES]);

/** Entries resolving to a concrete SIAC claveServicio (38). */
export const SIAC_ROUTED_ENTRIES: readonly RouteEntry[] = Object.freeze(
  ROUTES.filter((r) => r.claveServicio !== null),
);

/** Default subtype per category, used when a provider returns a valid category with unknown subtype. */
export const CATEGORY_DEFAULT_SUBTIPO: Readonly<Partial<Record<Categoria, SubtipoCanonico>>> = Object.freeze({
  LUMINARIA: "LAMPARA_APAGADA",
  BACHE: "BACHE",
  ARBOL: "ARBOL_EN_RIESGO",
  BASURA_ESCOMBRO: "BASURA_EN_VIA",
  ANIMAL_MUERTO: "ANIMAL_EN_VIA",
  RECOLECCION: "NO_PASO_RUTA",
  FAUNA_RIESGO: "ENJAMBRE_ABEJAS",
  ESPACIO_PUBLICO: "DESHIERBE_AREA_VERDE",
  TRANSPORTE_PUBLICO: "MALTRATO_USUARIO",
});

export function getRoute(subtipo: string | null | undefined): RouteEntry | undefined {
  if (!subtipo) return undefined;
  return ROUTING_MAP[subtipo];
}

export function isKnownSubtipo(subtipo: string | null | undefined): subtipo is SubtipoCanonico {
  return !!subtipo && Object.prototype.hasOwnProperty.call(ROUTING_MAP, subtipo);
}

export const SYNTHETIC_BACHE_ROUTE = Object.freeze({
  claveArea: BACHES_AREA_ID,
  claveServicio: MOCK_BACHES_SYNTHETIC_SERVICE_ID,
  servicio: "[MOCK] REPORTE DE BACHE SINTETICO (157/9001)",
});
