import type { Categoria, FueraDeAlcanceCode, SubtipoCanonico } from "@celaya/contracts";
import { getRoute } from "../routing-map.ts";

/**
 * Stage 0 — deterministic Spanish (es-MX, Celaya) lexicon (§4.5.1). No network, < 2 ms.
 * Order matters: out-of-scope first, then the most specific subtypes, then generic ones.
 */
export interface RulesVerdict {
  categoria: Categoria;
  subtipo: SubtipoCanonico | "OTRO";
  fueraDeAlcance: FueraDeAlcanceCode | null;
  /** Prior strength of the lexical match (not a calibrated probability). */
  p: number;
  matched: string;
}

export function normalizeText(value: string | null | undefined): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const OUT_OF_SCOPE: ReadonlyArray<readonly [FueraDeAlcanceCode, RegExp]> = [
  ["EMERGENCIA_911", /\b(incendio|se esta quemando|fuego|explot\w*|herid\w*|lesionad\w*|balacera|disparos|asalt\w*|choque con heridos|accidente con)\b/],
  ["JUMAPA_AGUA", /\b(fuga de agua|fuga|no hay agua|sin agua|falta de agua|agua potable|drenaje|alcantarill\w*|coladera\w*|aguas negras|tuberia|jumapa|brota agua|se tira el agua)\b/],
  ["CFE_DOMICILIARIO", /\b((se fue|no hay|sin) (la )?luz (en|de) (mi|la) (casa|negocio|domicilio)|recibo de luz|medidor de luz|apagon en (mi|la) casa)\b/],
  ["PREDIO_PRIVADO_CON_COSTO", /\b((podar|poda|talar|tala|cortar|limpiar)\b.{0,40}\b(mi|en mi|de mi)\b.{0,12}\b(patio|casa|jardin|terreno|propiedad|lote)|cotiza\w*)\b/],
];

const SUBTIPO_RULES: ReadonlyArray<readonly [SubtipoCanonico, RegExp, number]> = [
  // Recolección (before transporte: "camion de la basura")
  ["NO_PASO_RUTA", /\b((camion|carro|ruta) de (la )?basura\b.{0,40}\bno (paso|ha pasado|vino|ha venido)|no (paso|pasa|ha pasado|vino|viene) (el )?(camion|carro) de (la )?basura|no (han )?recog\w* la basura)\b/, 0.75],
  ["QUEJA_PERSONAL_ASEO", /\b(recolector\w*|basurer\w*|personal de aseo)\b.{0,40}\b(grosero\w*|cobr\w*|propina|maltrat\w*)\b/, 0.7],
  ["RECOLECCION_DOMICILIARIA", /\b(recoleccion (domiciliaria|de basura)|pasen por la basura)\b/, 0.6],
  // Animal muerto
  ["ANIMAL_EN_VIA", /\b((perro|perrito|gato|animal|caballo|burro|vaca|rata)\w*\b.{0,25}\b(muert\w*|atropellad\w*|sin vida)|cadaver|animal muerto)\b/, 0.75],
  // Fauna
  ["ENJAMBRE_ABEJAS", /\b(enjambre|abejas|panal)\b/, 0.75],
  // Luminarias (specific first)
  ["CIRCUITO_APAGADO", /\b(toda la (calle|cuadra|colonia)\b.{0,30}\b(oscur\w*|sin luz|apagad\w*)|(varias|todas las|tres|3|cuatro|4) (lamparas|luminarias)\b.{0,20}\bapagad\w*|calle (completa )?(a oscuras|oscura|sin alumbrado))\b/, 0.75],
  ["LAMPARA_PRENDE_APAGA", /\b(prende y (se )?apaga|parpade\w*|intermitente)\b/, 0.75],
  ["LAMPARA_ENCENDIDA_DIA", /\b(prendida|encendida) (todo el dia|de dia|en el dia|en la manana)\b/, 0.75],
  ["LAMPARA_POR_CAER", /\b(lampara|luminaria|arbotante)\b.{0,25}\b(por caer|colgando|a punto de caer|se va a caer)\b/, 0.75],
  ["LINEA_COLGADA", /\b(cable|cables|linea)\b.{0,25}\b(colgad\w*|suelt\w*|caid\w*|tirad\w*)\b/, 0.7],
  ["POSTE_LADEADO", /\bposte\b.{0,20}\b(ladead\w*|inclinad\w*|chueco)\b/, 0.75],
  ["POSTE_DANADO", /\bposte\b.{0,25}\b(danad\w*|roto|chocad\w*|caido|quebrad\w*)\b/, 0.7],
  ["LAMPARA_SIN_CRISTAL", /\bsin (cristal|mica|vidrio)\b/, 0.7],
  ["LAMPARA_APAGADA", /\b((lampara|luminaria|foco|arbotante|alumbrado|farol)\w*\b.{0,45}\b(apagad\w*|fundid\w*|no (prende|sirve|funciona|enciende)|sin luz)|(apagad\w*|fundid\w*)\b.{0,20}\b(lampara|luminaria|foco)|no hay alumbrado)\b/, 0.7],
  // Baches
  ["SOCAVON", /\bsocav\w*\b/, 0.8],
  ["HUNDIMIENTO_ASFALTO", /\b(hundimiento|se hundio|hundid\w*)\b/, 0.7],
  ["BACHE", /\b(bache\w*|hoyo|agujero|pozo en la calle|cinta asfaltica|pavimento (roto|danado))\b/, 0.75],
  // Árboles
  ["ARBOL_CAIDO", /\b(arbol\w*\b.{0,20}\b(caid\w*|tirad\w*|derribad\w*|se cayo)|se cayo (un|el) arbol)\b/, 0.75],
  ["ARBOL_EN_RIESGO", /\b(arbol\w*\b.{0,30}\b(por caer|a punto de caer|inclinad\w*|riesgo|peligro)|rama\w*\b.{0,20}\b(por caer|a punto de caer|quebrad\w*|colgand\w*))\b/, 0.7],
  ["RAMAS_VISIBILIDAD", /\b(rama\w*|arbol\w*)\b.{0,30}\b(tapa\w*|obstruy\w*|no deja ver)\b/, 0.65],
  ["RAMAS_EN_VIA", /\b(ramas (tirad\w*|en la (calle|banqueta))|poda tirada)\b/, 0.65],
  // Basura y escombro
  ["ESCOMBRO_ARTICULOS", /\b(escombro\w*|cascajo|colchon\w*|muebles? (viejo|tirad\w*)|cacharro\w*|llantas)\b/, 0.7],
  ["TIRADERO_BALDIO", /\b(tiradero|basurero clandestino|baldio\b.{0,20}\bbasura)\b/, 0.7],
  ["BASURA_EN_VIA", /\b(basura|desechos|bolsas de basura)\b/, 0.6],
  // Espacio público
  ["JUEGOS_INFANTILES_DANADOS", /\b(juegos? (infantil\w*|del parque)\b.{0,20}\b(rot\w*|danad\w*)|columpio\w* rot\w*|resbaladilla)\b/, 0.7],
  ["GRAFFITI_PUENTE", /\b(graffiti\w*|grafiti\w*|pintas)\b/, 0.65],
  ["CAMELLON_DESCUIDADO", /\bcamellon\w*\b/, 0.6],
  ["DESHIERBE_AREA_VERDE", /\b(maleza|hierba (alta|crecid\w*)|zacate|deshierb\w*)\b/, 0.6],
  // Transporte público (after recolección)
  ["CONDUCTOR_FUMANDO", /\b(chofer|conductor|camionero)\b.{0,25}\bfuma\w*\b/, 0.75],
  ["EXCESO_VELOCIDAD", /\b(camion|ruta|chofer|conductor|micro\w*)\b.{0,40}\b(exceso de velocidad|muy rapido|a toda velocidad)\b/, 0.7],
  ["EXCESO_VELOCIDAD_MANEJO", /\b(chofer|conductor)\b.{0,30}\b(maneja (muy )?mal|imprudente)\b/, 0.65],
  ["MALTRATO_USUARIO", /\b(chofer|conductor|camionero)\b.{0,30}\b(grosero\w*|maltrat\w*|insult\w*)\b/, 0.7],
  ["PARADA_NO_RESPETADA", /\b(no (se )?(paro|detuvo|quiso parar)|no respeta (la )?parada)\b/, 0.65],
  ["CAMBIO_RUTA", /\bcambi\w* (de )?(la )?ruta\b/, 0.65],
  ["RECHAZO_PAGO_PREFERENCIAL", /\b(pago preferencial|tarifa preferencial|credencial de estudiante|inapam|tercera edad)\b/, 0.65],
  ["SIN_RECARGAS_SIBE", /\b(sin recargas?|no hay recargas?)\b/, 0.65],
  ["FALLA_SIBE_TARIFA", /\b(sibe|validador|tarjeta del camion)\b/, 0.6],
  ["COBRO_TARIFA_INCORRECTA", /\b(cobr\w* de mas|tarifa (incorrecta|equivocada))\b/, 0.6],
  ["FALTA_CAMBIO_EFECTIVO", /\bno (me )?(da|dio|dan) cambio\b/, 0.6],
  ["CONDUCTOR_ACOMPANANTE", /\b(chofer|conductor)\b.{0,30}\bacompanant\w*\b/, 0.6],
];

/** Returns the first matching verdict, or null when nothing in the lexicon applies. */
export function classifyByRules(transcript: string | null | undefined): RulesVerdict | null {
  const text = normalizeText(transcript);
  if (!text) return null;
  for (const [code, re] of OUT_OF_SCOPE) {
    const m = re.exec(text);
    if (m) return { categoria: "OTRO", subtipo: "OTRO", fueraDeAlcance: code, p: 0.8, matched: m[0] };
  }
  for (const [subtipo, re, p] of SUBTIPO_RULES) {
    const m = re.exec(text);
    if (!m) continue;
    const route = getRoute(subtipo);
    if (!route) continue;
    return { categoria: route.categoria, subtipo, fueraDeAlcance: null, p, matched: m[0] };
  }
  return null;
}
