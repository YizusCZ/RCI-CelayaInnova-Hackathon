import { z } from "./z.ts";

/**
 * Two-ring taxonomy (§2.5 S4, §5.1, §5.4):
 * - P0: 6 mandatory categories in Contexto/Bases.md §4
 * - P1: Extended active free public services in SIAC (areas 105 and 14)
 */
export const AnilloSchema = z.enum(["P0", "P1"]);
export type Anillo = z.infer<typeof AnilloSchema>;

/**
 * All 10 canonical report categories (§5.1).
 */
export const CategoriaSchema = z.enum([
  "LUMINARIA",
  "BACHE",
  "ARBOL",
  "BASURA_ESCOMBRO",
  "ANIMAL_MUERTO",
  "RECOLECCION",
  "FAUNA_RIESGO",
  "ESPACIO_PUBLICO",
  "TRANSPORTE_PUBLICO",
  "OTRO",
]);
export type Categoria = z.infer<typeof CategoriaSchema>;

export const SUBTIPOS_P0 = [
  // LUMINARIA (109)
  "CIRCUITO_APAGADO",
  "LAMPARA_APAGADA",
  "LAMPARA_PRENDE_APAGA",
  "LAMPARA_ENCENDIDA_DIA",
  "LAMPARA_POR_CAER",
  "LAMPARA_SIN_CRISTAL",
  "POSTE_DANADO",
  "POSTE_LADEADO",
  "LINEA_COLGADA",
  "VIALIDAD_SIN_LUZ",
  // BACHE (157)
  "BACHE",
  "SOCAVON",
  "HUNDIMIENTO_ASFALTO",
  // ARBOL (105)
  "ARBOL_CAIDO",
  "ARBOL_EN_RIESGO",
  "RAMAS_VISIBILIDAD",
  "RAMAS_EN_VIA",
  // BASURA_ESCOMBRO (106)
  "ESCOMBRO_ARTICULOS",
  "BASURA_EN_VIA",
  "TIRADERO_BALDIO",
  // ANIMAL_MUERTO (106/62)
  "ANIMAL_EN_VIA",
  // RECOLECCION (106)
  "NO_PASO_RUTA",
  "RECOLECCION_DOMICILIARIA",
  "QUEJA_PERSONAL_ASEO",
] as const;

export const SUBTIPOS_P1 = [
  // FAUNA_RIESGO (105/149)
  "ENJAMBRE_ABEJAS",
  // ESPACIO_PUBLICO (105)
  "JUEGOS_INFANTILES_DANADOS",
  "DESHIERBE_AREA_VERDE",
  "CAMELLON_DESCUIDADO",
  "GRAFFITI_PUENTE",
  // TRANSPORTE_PUBLICO (14/63-74)
  "PARADA_NO_RESPETADA",
  "MALTRATO_USUARIO",
  "EXCESO_VELOCIDAD",
  "EXCESO_VELOCIDAD_MANEJO",
  "FALLA_SIBE_TARIFA",
  "COBRO_TARIFA_INCORRECTA",
  "SIN_RECARGAS_SIBE",
  "RECHAZO_PAGO_PREFERENCIAL",
  "FALTA_CAMBIO_EFECTIVO",
  "CONDUCTOR_ACOMPANANTE",
  "CONDUCTOR_FUMANDO",
  "CAMBIO_RUTA",
] as const;

export const SUBTIPOS_CANONICOS = [...SUBTIPOS_P0, ...SUBTIPOS_P1, "OTRO"] as const;
export const SubtipoCanonicoSchema = z.enum(SUBTIPOS_CANONICOS);
export type SubtipoCanonico = z.infer<typeof SubtipoCanonicoSchema>;

/**
 * Rejection reasons for non-incident submissions (§5.1).
 * Note: screen photos of real urban incidents during Dec 14 jury testing stay es_valido=true
 * and motivo_invalido=null while setting observacion_objetiva.posible_captura_pantalla=true.
 */
export const MotivoInvalidoCodeSchema = z.enum([
  "SIN_INCIDENCIA",
  "SELFIE_PERSONA",
  "IMAGEN_ININTELIGIBLE",
  "CONTENIDO_INAPROPIADO",
  "OBJETO_IRRELEVANTE",
]);
export type MotivoInvalidoCode = z.infer<typeof MotivoInvalidoCodeSchema>;

export const MotivoInvalidoSchema = MotivoInvalidoCodeSchema.nullable();
export type MotivoInvalido = z.infer<typeof MotivoInvalidoSchema>;

/**
 * Out-of-scope categories redirected cleanly without polluting SIAC (§5.1, §5.4).
 */
export const FueraDeAlcanceCodeSchema = z.enum([
  "JUMAPA_AGUA",
  "EMERGENCIA_911",
  "CFE_DOMICILIARIO",
  "PREDIO_PRIVADO_CON_COSTO",
  "OTRA_DEPENDENCIA",
]);
export type FueraDeAlcanceCode = z.infer<typeof FueraDeAlcanceCodeSchema>;

export const FueraDeAlcanceSchema = FueraDeAlcanceCodeSchema.nullable();
export type FueraDeAlcance = z.infer<typeof FueraDeAlcanceSchema>;

export const UrgenciaSchema = z.enum(["BAJA", "MEDIA", "ALTA", "CRITICA"]);
export type Urgencia = z.infer<typeof UrgenciaSchema>;

export const CondicionIluminacionSchema = z.enum([
  "DIURNA",
  "CREPUSCULAR",
  "NOCTURNA_CON_ALUMBRADO",
  "NOCTURNA_SIN_ALUMBRADO",
  "INTERIOR",
  "SIN_IMAGEN",
  "DESCONOCIDA",
]);
export type CondicionIluminacion = z.infer<typeof CondicionIluminacionSchema>;

export const CalidadImagenSchema = z.enum([
  "CLARA",
  "ACEPTABLE",
  "BORROSA",
  "OSCURA",
  "ININTELIGIBLE",
  "SIN_IMAGEN",
]);
export type CalidadImagen = z.infer<typeof CalidadImagenSchema>;

/**
 * Objective scene inventory generated BEFORE taxonomic inference to reduce VLM hallucinations
 * and feed visualClarity into calibrator.ts (§4.5.2, §5.1).
 */
export const ObservacionObjetivaSchema = z.object({
  entorno_visible: z.string(),
  objetos_detectados: z.array(z.string()),
  condicion_iluminacion: CondicionIluminacionSchema,
  obstruccion_vial: z.boolean(),
  calidad_imagen: CalidadImagenSchema,
  posible_captura_pantalla: z.boolean(),
});
export type ObservacionObjetiva = z.infer<typeof ObservacionObjetivaSchema>;

/**
 * Normalized bounding box (supports 0..1 floats or 0..1000 integer coordinates from Gemini)
 * for server-side face and license-plate blurring (§4.5.1, §5.1).
 */
export const CajaDifuminadoSchema = z.object({
  tipo: z.enum(["ROSTRO", "PLACA"]),
  ymin: z.number().min(0).max(1000),
  xmin: z.number().min(0).max(1000),
  ymax: z.number().min(0).max(1000),
  xmax: z.number().min(0).max(1000),
});
export type CajaDifuminado = z.infer<typeof CajaDifuminadoSchema>;

export const PrivacidadSchema = z.object({
  rostros_detectados: z.boolean(),
  placas_detectadas: z.boolean(),
  cajas_difuminado: z.array(CajaDifuminadoSchema),
});
export type Privacidad = z.infer<typeof PrivacidadSchema>;

export const AlternativaClasificacionSchema = z.object({
  subtipo: z.string().min(1),
  confianza: z.number().min(0).max(1),
});
export type AlternativaClasificacion = z.infer<typeof AlternativaClasificacionSchema>;

/**
 * Structured output schema shared with VLM responseSchema via z.toJSONSchema() (§5, §5.1).
 */
export const ClassificationSchema = z.object({
  observacion_objetiva: ObservacionObjetivaSchema,
  es_valido: z.boolean(),
  motivo_invalido: MotivoInvalidoSchema,
  fuera_de_alcance: FueraDeAlcanceSchema,
  anillo: AnilloSchema.nullable(),
  categoria: CategoriaSchema,
  subtipo: z.string().min(1),
  confianza: z.number().min(0).max(1),
  alternativas: z.array(AlternativaClasificacionSchema),
  severidad: z.number().int().min(1).max(5),
  urgencia: UrgenciaSchema,
  riesgos: z.array(z.string()),
  resumen_tecnico: z.string(),
  titulo_ciudadano: z.string(),
  privacidad: PrivacidadSchema,
});
export type Classification = z.infer<typeof ClassificationSchema>;

export function getClassificationJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(ClassificationSchema) as Record<string, unknown>;
}
