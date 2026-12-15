import { existsSync, readFileSync } from "node:fs";

/**
 * Corpus de entrenamiento para el clasificador destilado: frases semilla por tipo de problema, escritas
 * aparte del examen (evals/casos-texto.ts), combinadas con lugares, tiempos y ruido realista (sin acentos,
 * faltas de ortografía comunes, abreviaturas de mensaje). La etiqueta NO sale de aquí: la pone el modelo
 * maestro (scripts/destilado/maestro.ts). La semilla solo sirve para cubrir todos los temas.
 */

/** Semillas por tema (el tema solo guía la generación; el maestro decide la etiqueta final). */
export const SEMILLAS: Record<string, string[]> = {
  CIRCUITO_APAGADO: ["no prende ninguna lampara de la cuadra", "la calle completa se quedo sin alumbrado", "cinco luminarias seguidas sin funcionar", "todo el fraccionamiento oscuro por las noches, ninguna lampara sirve", "la privada entera sin luz publica desde la lluvia"],
  LAMPARA_APAGADA: ["la luminaria del poste no enciende", "foco del alumbrado fundido frente a la tienda", "la lampara de la esquina lleva dias sin prender", "se fundio el arbotante de afuera de mi casa", "el farol del jardin no da luz en la noche"],
  LAMPARA_PRENDE_APAGA: ["la lampara titila toda la noche", "la luminaria se apaga y se vuelve a prender a cada rato", "el foco de la calle parpadea sin parar", "la luz del poste va y viene cada minuto"],
  LAMPARA_ENCENDIDA_DIA: ["las lamparas siguen prendidas a mediodia", "la luminaria nunca se apaga ni de dia", "el alumbrado esta encendido en pleno sol", "a las dos de la tarde la lampara sigue prendida"],
  LAMPARA_POR_CAER: ["la lampara cuelga del poste nomas de un cable", "la luminaria esta floja y se mueve con el aire", "el brazo de la lampara se esta desprendiendo", "la carcasa del alumbrado esta a punto de caerse"],
  LAMPARA_SIN_CRISTAL: ["le quebraron la mica a la luminaria", "la lampara se quedo sin vidrio protector", "el cristal de la luminaria esta roto y se ve el foco"],
  POSTE_DANADO: ["un camion tumbo el poste del alumbrado", "el poste de luz esta quebrado de la base", "chocaron el poste y quedo doblado"],
  POSTE_LADEADO: ["el poste del alumbrado esta chueco", "el poste se esta inclinando hacia las casas", "el poste de la lampara esta de lado"],
  LINEA_COLGADA: ["hay cables del alumbrado tirados en la banqueta", "un cable de la lampara cuelga muy bajo", "el cableado del poste esta suelto"],
  VIALIDAD_SIN_LUZ: ["el bulevar esta sin alumbrado en todo el tramo", "la avenida principal completamente a oscuras", "las luminarias del periferico no sirven"],
  BACHE: ["hay un hoyo en el pavimento", "bache gigante a media calle", "la calle tiene un agujero donde caen las llantas", "el pavimento esta destrozado con hoyos", "se hizo un pozo en el asfalto frente al mercado"],
  SOCAVON: ["se abrio un hueco enorme en la calle y se ve el drenaje de abajo", "la calle se colapso y quedo un socavon", "hundimiento profundo que abrio la calle"],
  HUNDIMIENTO_ASFALTO: ["el asfalto se esta hundiendo en la orilla", "la calle esta sumida y cuarteada", "el pavimento se levanto y esta todo agrietado"],
  ARBOL_CAIDO: ["se derrumbo un arbol en la calle", "un arbol tumbado bloquea el paso", "el arbol del jardin se cayo sobre la banqueta", "con el aire se vino abajo un arbol"],
  ARBOL_EN_RIESGO: ["el arbol esta seco y se puede caer", "un arbol muy inclinado sobre los cables", "el tronco del arbol esta rajado y peligra", "una rama enorme a punto de caer sobre la gente"],
  RAMAS_VISIBILIDAD: ["las ramas tapan el letrero de alto", "el arbol no deja ver el semaforo", "las ramas cubren la lampara y no alumbra"],
  RAMAS_EN_VIA: ["dejaron las ramas de la poda en la calle", "hay ramas tiradas en la banqueta", "restos de poda abandonados en el parque"],
  ESCOMBRO_ARTICULOS: ["tiraron cascajo en la esquina", "dejaron un refrigerador viejo en la banqueta", "hay escombro de una obra en la calle", "abandonaron muebles y un colchon en el camellon", "llantas tiradas en el arroyo vehicular"],
  BASURA_EN_VIA: ["hay basura regada en la calle", "bolsas de basura amontonadas en la esquina", "la banqueta esta llena de desechos", "basura tirada por todo el parque"],
  TIRADERO_BALDIO: ["el lote baldio es un basurero", "la gente tira basura en el terreno abandonado", "tiradero clandestino en el baldio de la esquina"],
  ANIMAL_EN_VIA: ["hay un perro sin vida en la calle", "un gato muerto en la banqueta", "animal atropellado a media avenida", "un burro muerto en la orilla del camino"],
  NO_PASO_RUTA: ["no ha pasado el camion recolector", "el camion de la basura no vino hoy", "llevamos una semana sin que pase la basura", "no recogen la basura en mi calle"],
  RECOLECCION_DOMICILIARIA: ["quiero que pasen a recoger la basura de mi casa", "pido el servicio de recoleccion domiciliaria", "quisiera que el camion recolector pase a mi casa cada semana"],
  QUEJA_PERSONAL_ASEO: ["el de la basura nos pide dinero", "los recolectores son groseros con los vecinos", "el personal del camion cobra por llevarse la basura"],
  ENJAMBRE_ABEJAS: ["hay abejas en el arbol de la escuela", "se formo un panal en el poste", "un enjambre en la barda del parque"],
  JUEGOS_INFANTILES_DANADOS: ["el columpio del parque esta roto", "la resbaladilla tiene la lamina rota", "los juegos del parque estan peligrosos para los ninos"],
  DESHIERBE_AREA_VERDE: ["el parque esta lleno de hierba", "la maleza del jardin publico esta muy alta", "nadie corta el pasto del area verde"],
  CAMELLON_DESCUIDADO: ["el camellon esta abandonado y sucio", "el camellon de la avenida lleno de maleza y basura", "no le dan mantenimiento al camellon"],
  GRAFFITI_PUENTE: ["pintaron el puente vehicular con grafiti", "el puente peatonal esta lleno de pintas", "rayaron el paso a desnivel"],
  PARADA_NO_RESPETADA: ["el camion no se paro en la parada", "la ruta no levanta pasaje en la parada oficial", "el chofer no me bajo donde le pedi"],
  MALTRATO_USUARIO: ["el chofer le grito a una senora", "el conductor de la ruta trata mal a la gente", "el camionero me insulto"],
  EXCESO_VELOCIDAD: ["el camion de la ruta va volando", "la unidad iba compitiendo con otra ruta", "el micro va a toda velocidad por la avenida"],
  EXCESO_VELOCIDAD_MANEJO: ["el chofer se paso el alto", "el conductor maneja con el celular en la mano", "el chofer maneja muy imprudente"],
  FALLA_SIBE_TARIFA: ["no sirve el lector de la tarjeta en el camion", "el validador sibe esta descompuesto", "la maquina de la tarjeta del camion no funciona"],
  COBRO_TARIFA_INCORRECTA: ["me cobraron de mas en el camion", "el chofer cobra un pasaje mas caro", "nos cobran tarifa que no es la autorizada"],
  SIN_RECARGAS_SIBE: ["no puedo recargar mi tarjeta sibe", "no hay donde recargar la tarjeta del transporte"],
  RECHAZO_PAGO_PREFERENCIAL: ["no me aceptaron mi credencial de inapam", "el chofer no respeta el descuento de estudiante", "me cobraron completo siendo adulto mayor"],
  FALTA_CAMBIO_EFECTIVO: ["el chofer dice que no trae cambio", "no me regresaron el cambio en el camion"],
  CONDUCTOR_ACOMPANANTE: ["el chofer lleva a un amigo en la cabina", "el conductor va platicando con una acompanante junto a el"],
  CONDUCTOR_FUMANDO: ["el chofer va fumando en la unidad", "el conductor prendio un cigarro en el camion"],
  CAMBIO_RUTA: ["la ruta ya no pasa por su recorrido", "el camion se desvio de su ruta", "la unidad cambio el trayecto sin avisar"],
  JUMAPA_AGUA: ["se esta tirando el agua de una tuberia", "sale agua del registro de la calle", "no tenemos agua desde ayer", "la alcantarilla esta tapada", "huele a drenaje en toda la calle"],
  EMERGENCIA_911: ["hay un incendio en un lote", "un accidente con personas lesionadas", "estan asaltando en la esquina", "se escucharon disparos"],
  CFE_DOMICILIARIO: ["no hay luz en mi casa", "se fue la electricidad en mi negocio", "mi medidor de luz no funciona"],
  PREDIO_PRIVADO_CON_COSTO: ["quiero que corten un arbol dentro de mi casa", "cuanto cuesta podar el arbol de mi patio", "necesito limpiar mi terreno, cuanto cobran"],
  NO_VALIDO: ["buenos dias", "gracias por la app", "a que hora cierran", "quiero hablar con el presidente municipal", "prueba prueba", "jajaja", "como me registro", "cual es el telefono del ayuntamiento"],
  RESUELTO: ["ya repararon la lampara que reporte", "ya taparon el bache, muchas gracias", "ya se llevaron el escombro", "ya quitaron el perro muerto", "no es basura, son materiales de una obra que se usan hoy"],
};

const LUGARES = ["", "", "en la colonia Las Fuentes", "frente a la escuela", "en la calle Morelos", "cerca del mercado", "por el centro", "en mi cuadra", "junto a la iglesia", "en la esquina de mi casa", "sobre la avenida", "en el fraccionamiento"];
const TIEMPOS = ["", "", "desde hace una semana", "desde ayer", "ya tiene dias", "desde el lunes", "hace un mes"];
const CIERRES = ["", "", "por favor", "urge", "ya es un peligro", "ojala lo atiendan", "nadie hace nada"];
const INICIOS = ["", "", "", "oigan", "buenas,", "quiero reportar que", "les aviso que", "vecinos reportamos que"];

/** Generador pseudoaleatorio con semilla: el corpus es idéntico en cada corrida. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0) / 2 ** 32);
}

/** Ruido de mensaje de texto real: sin acentos, b/v, s/z/c, "q", "x", letras repetidas, sin espacios dobles. */
function ruido(t: string, r: () => number): string {
  let s = t;
  if (r() < 0.5) s = s.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  if (r() < 0.25) s = s.replace(/\bque\b/g, "q");
  if (r() < 0.2) s = s.replace(/\bpor\b/g, "x");
  if (r() < 0.2) s = s.replace(/v/g, "b");
  else if (r() < 0.15) s = s.replace(/b/g, "v");
  if (r() < 0.15) s = s.replace(/z/g, "s");
  if (r() < 0.12) s = s.replace(/ll/g, "y");
  if (r() < 0.1) s = s.replace(/h([aeiou])/g, "$1");
  if (r() < 0.3) s = s.toLowerCase();
  if (r() < 0.15) s = s.toUpperCase();
  return s.replace(/\s+/g, " ").trim();
}

export interface Ejemplo {
  id: string;
  tema: string;
  /** Índice de la frase semilla: las variantes de una misma semilla van juntas al separar datos de prueba. */
  semilla: number;
  texto: string;
}

export function generarCorpus(porSemilla = 4, seed = 20261215): Ejemplo[] {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
  const out: Ejemplo[] = [];
  const vistos = new Set<string>();
  let nSemilla = 0;
  for (const [tema, semillas] of Object.entries(SEMILLAS)) {
    for (const semilla of semillas) {
      nSemilla++;
      for (let k = 0; k < porSemilla; k++) {
        const partes = k === 0 ? [semilla] : [pick(INICIOS), semilla, pick(LUGARES), pick(TIEMPOS), pick(CIERRES)];
        const texto = ruido(partes.filter(Boolean).join(" "), r);
        const llave = texto.toLowerCase();
        if (vistos.has(llave)) continue;
        vistos.add(llave);
        out.push({ id: `e${String(out.length + 1).padStart(4, "0")}`, tema, semilla: nSemilla, texto });
      }
    }
  }
  // Frases escritas por el maestro (scripts/destilado/generar.ts): cada una es su propio grupo.
  const gen = new URL("../../evals/destilado/generadas.jsonl", import.meta.url);
  if (existsSync(gen)) {
    readFileSync(gen, "utf8").trim().split("\n").filter(Boolean).forEach((l, i) => {
      const { tema, texto } = JSON.parse(l) as { tema: string; texto: string };
      if (vistos.has(texto.toLowerCase())) return;
      vistos.add(texto.toLowerCase());
      out.push({ id: `g${String(i + 1).padStart(4, "0")}`, tema, semilla: 10_000 + i, texto });
    });
  }
  return out;
}
