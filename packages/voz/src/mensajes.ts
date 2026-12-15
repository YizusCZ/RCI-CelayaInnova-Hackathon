/**
 * Mensajes canónicos para la ciudadanía. Cada función devuelve texto que ya cumple `revisarTexto`
 * (ver pruebas). Ningún mensaje promete plazos: solo se menciona una fecha cuando el sistema la da
 * (SLA del catálogo SIAC → `venceEl`).
 */

export interface MensajePush {
  title: string;
  body: string;
}

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** "2026-12-09" → "9 dic". */
export function fechaCorta(isoDia: string): string {
  const [, m, d] = isoDia.split("-").map(Number);
  return m && d ? `${d} ${MESES[m - 1]}` : isoDia;
}

// ------------------------------------------------------------------ Envío a SIAC --------------

export function pushRecibido(folio: number): MensajePush {
  return { title: "Reporte recibido", body: `Tu reporte quedó registrado en SIAC con el folio #${folio}.` };
}

export type CodigoSiac = 1 | 2 | 3 | 4;

const AVANCE: Record<CodigoSiac, { title: string; body: (folio: number) => string }> = {
  1: { title: "Reporte recibido", body: (f) => `El folio #${f} está registrado en SIAC.` },
  2: { title: "Tu reporte está en proceso", body: (f) => `La dependencia ya trabaja en el folio #${f}.` },
  3: { title: "Tu reporte se marcó como resuelto", body: (f) => `SIAC marca el folio #${f} como terminado.` },
  4: { title: "Tu reporte no procede", body: (f) => `SIAC marca el folio #${f} como no procedente.` },
};

/** Push de cambio de estatus; agrega la observación de la dependencia si viene en SIAC. */
export function pushAvance(folio: number, codigo: CodigoSiac, observacion?: string | null): MensajePush {
  const a = AVANCE[codigo];
  const obs = observacion?.replace(/\s+/g, " ").replace(/[.!¡]+$/, "").trim();
  return { title: a.title, body: obs ? `${a.body(folio)} Nota de la dependencia: ${obs.slice(0, 120)}.` : a.body(folio) };
}

/** Texto bajo el folio. La fecha solo aparece si el sistema la calculó con el SLA del catálogo. */
export function confirmacionEnvio(folio: number, venceEl?: string | null): string {
  return venceEl
    ? `Folio SIAC #${folio}. El catálogo de SIAC marca respuesta antes del ${fechaCorta(venceEl)}.`
    : `Folio SIAC #${folio}.`;
}

// ------------------------------------------------------------------ Ruteo --------------------

export const MENSAJE_RUTEO = {
  /** Se acompaña de `preguntaFaltante()`: entre ambos, máximo 2 oraciones y una pregunta. */
  rechazado: "No vemos un problema en la vía pública en lo que enviaste.",
  sinRuta: "Tu reporte queda guardado con foto y ubicación. Falta asignarle una dependencia en SIAC.",
  bachesSinServicio: "SIAC todavía no tiene un servicio activo para baches. Tu reporte queda guardado con foto y ubicación.",
  revisionManual: "Este tipo de reporte necesita revisión de una persona antes de enviarse a SIAC. Tu reporte queda guardado.",
  servicioInactivo: "Ese servicio no está activo hoy en el catálogo de SIAC. Tu reporte queda guardado con foto y ubicación.",
} as const;

export const MENSAJE_REDIRECCION = {
  JUMAPA_AGUA: "Las fugas de agua y el drenaje los atiende JUMAPA. Te llevamos a su ventanilla oficial.",
  EMERGENCIA_911: "Esto parece una emergencia. Llama al 911 ahora.",
  CFE_DOMICILIARIO: "Los cortes de luz en domicilios los atiende CFE en el 071.",
  PREDIO_PRIVADO_CON_COSTO: "Los trabajos dentro de un predio particular tienen costo y se piden en ventanilla municipal. No lo enviamos a SIAC para evitarte un cobro.",
  OTRA_DEPENDENCIA: "Este problema lo atiende otra dependencia, así que no lo enviamos a SIAC.",
} as const;

// ------------------------------------------------------------------ Línea de tiempo ----------

export const PASO_CIUDADANO: Record<string, string> = {
  CAPTURADO: "Enviado desde tu teléfono",
  CLASIFICADO_IA: "Clasificado automáticamente",
  RECIBIDO: "Recibido en SIAC",
  PENDIENTE_CANALIZACION: "Guardado, sin dependencia asignada",
  EN_PROCESO: "En proceso",
  RESUELTO: "Resuelto",
  NO_PROCEDE: "No procede",
};

export const DETALLE_PENDIENTE = "SIAC aún no tiene un servicio activo para este reporte.";

/** SIAC caído: el reporte queda en cola y el sweeper lo envía al volver (sin prometer plazo). */
export const DETALLE_SIAC_SIN_RESPUESTA = "El sistema del municipio no responde por ahora. Tu reporte queda guardado y se envía solo en cuanto vuelva.";

// ------------------------------------------------------------------ Errores para la app -------

/** Código de error del API → texto que puede leer la ciudadanía. */
export const ERROR_CIUDADANO: Record<string, string> = {
  RATE_LIMITED: "Enviaste varios reportes seguidos. Intenta de nuevo en un momento.",
  INTERNAL_ERROR: "Algo falló de nuestro lado. Si tu reporte ya se había creado, sigue guardado.",
  INVALID_INSTALL_TOKEN: "Tu teléfono perdió la sesión con el servicio. Vuelve a abrir la app.",
  NOT_OWNER: "Este reporte se envió desde otro teléfono.",
  REPORT_NOT_FOUND: "No encontramos ese reporte.",
  FOLIO_NOT_FOUND: "SIAC no tiene un reporte con ese folio. ¿Lo copiaste completo?",
  INVALID_FOLIO: "El folio solo lleva números, por ejemplo 49294.",
  ALREADY_SENT: "El reporte ya se envió a SIAC, así que ya no se puede cambiar.",
  CONCURRENT_UPDATE: "El reporte cambió mientras lo corregías. Ábrelo de nuevo para ver su estado.",
  PAYLOAD_TOO_LARGE: "El archivo pesa demasiado. Toma la foto de nuevo o graba una nota más corta.",
  UNSUPPORTED_MEDIA: "Esa imagen no se puede leer. Usa una foto JPG o PNG.",
  VALIDATION_ERROR: "Falta un dato para enviar el reporte. ¿Agregaste una foto, una nota de voz o una descripción?",
  INVALID_JSON: "No pudimos leer el reporte. Intenta enviarlo de nuevo.",
  UNKNOWN_SUBTIPO: "Esa opción ya no está disponible. Elige otra de la lista.",
  LOCATION_REQUIRED: "Necesitamos la ubicación del problema. Activa el GPS o toma la foto en el lugar.",
  OUTSIDE_MUNICIPALITY: "Esa ubicación está fuera de Celaya. Este servicio solo recibe reportes del municipio.",
};

export function errorCiudadano(codigo: string): string {
  return ERROR_CIUDADANO[codigo] ?? ERROR_CIUDADANO.INTERNAL_ERROR!;
}

// ------------------------------------------------------------------ Pregunta única (R6) -------

export interface ContextoPregunta {
  estado: string;
  routingStatus?: string | null;
  categoria?: string | null;
  inputMode?: string | null;
  /** Calle resuelta por geo; vacía o genérica si no se pudo resolver. */
  calle?: string | null;
}

/**
 * Cuando falta información, devuelve UNA pregunta concreta (R6); `null` si no falta nada.
 * Solo pregunta lo que la app puede responder en ese momento (otra foto, elegir el tipo, la calle).
 */
export function preguntaFaltante(c: ContextoPregunta): string | null {
  if (c.routingStatus === "REJECTED") {
    return c.inputMode === "TEXT_ONLY" || c.inputMode === "AUDIO_ONLY"
      ? "¿Qué está dañado y en qué calle está?"
      : "¿Puedes tomar otra foto donde se vea el daño?";
  }
  if (c.estado === "HALTED_FOR_CORRECTION") {
    if (c.categoria === "LUMINARIA") return "¿La lámpara está apagada, prende y apaga o está dañada?";
    if (c.categoria === "BACHE") return "¿Es un bache, un socavón o un hundimiento?";
    if (c.categoria === "ARBOL") return "¿El árbol está caído o a punto de caer?";
    return c.inputMode === "TEXT_ONLY" || c.inputMode === "AUDIO_ONLY" ? "¿Qué problema quieres reportar?" : "¿Qué problema ves en la foto?";
  }
  if (c.routingStatus === "ROUTED" && !c.calle?.trim()) return "¿En qué calle está el problema?";
  return null;
}
