import { ROUTING_ENTRIES } from "../../packages/ai/src/routing-map.ts";

/** Etiquetas del alumno: los 41 tipos del catálogo, las 5 instancias externas y "no es un problema". */
export const FUERA = ["JUMAPA_AGUA", "EMERGENCIA_911", "CFE_DOMICILIARIO", "PREDIO_PRIVADO_CON_COSTO", "OTRA_DEPENDENCIA"] as const;
export const ETIQUETAS: string[] = [...ROUTING_ENTRIES.map((r) => r.subtipo as string), ...FUERA, "NO_VALIDO"];
