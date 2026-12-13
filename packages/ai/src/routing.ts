import {
  DENYLIST_SERVICE_IDS,
  EXCLUDED_AREA_IDS,
  JUMAPA_PORTAL_URL,
  parseTiempoRespuestaDias,
  type Classification,
  type FueraDeAlcanceCode,
  type ReportRoutingBlock,
  type SiacServicio,
} from "@celaya/contracts";
import { MENSAJE_REDIRECCION, MENSAJE_RUTEO } from "@celaya/voz";
import { SYNTHETIC_BACHE_ROUTE, getRoute, normalizeCatalogText } from "./routing-map.ts";

export const EXTERNAL_REDIRECTS: Readonly<Record<FueraDeAlcanceCode, { url?: string; message: string }>> = {
  JUMAPA_AGUA: {
    url: JUMAPA_PORTAL_URL,
    message: MENSAJE_REDIRECCION.JUMAPA_AGUA,
  },
  EMERGENCIA_911: { url: "tel:911", message: MENSAJE_REDIRECCION.EMERGENCIA_911 },
  CFE_DOMICILIARIO: { url: "tel:071", message: MENSAJE_REDIRECCION.CFE_DOMICILIARIO },
  PREDIO_PRIVADO_CON_COSTO: {
    message: MENSAJE_REDIRECCION.PREDIO_PRIVADO_CON_COSTO,
  },
  OTRA_DEPENDENCIA: { message: MENSAJE_REDIRECCION.OTRA_DEPENDENCIA },
};

export interface RoutingCatalog {
  /** Current SIAC services for an area, or undefined if the catalog is not loaded (trust the map). */
  serviciosPorArea(claveArea: number): readonly SiacServicio[] | undefined;
}

export interface ResolveRoutingOptions {
  catalog?: RoutingCatalog;
  syntheticBaches?: boolean;
}

/**
 * Turns the final classification into a SIAC routing decision (§5.4). Guarantees:
 * never a denylisted service or excluded area; Baches (157 empty, H2) → ROUTING_PENDING;
 * IDs re-validated against the live catalog and re-resolved by normalized name if they changed (S3).
 */
export function resolveRouting(c: Classification, opts: ResolveRoutingOptions = {}): ReportRoutingBlock {
  const base = { anillo: c.anillo, claveArea: null, claveServicio: null, servicio: null, dependencia: null, slaDias: null };
  if (!c.es_valido) {
    return { ...base, status: "REJECTED", citizenMessage: MENSAJE_RUTEO.rechazado };
  }
  if (c.fuera_de_alcance) {
    const r = EXTERNAL_REDIRECTS[c.fuera_de_alcance];
    return {
      ...base,
      status: "REDIRECT_EXTERNAL",
      redirectTarget: c.fuera_de_alcance,
      ...(r.url ? { redirectUrl: r.url } : {}),
      citizenMessage: r.message,
    };
  }
  const route = getRoute(c.subtipo);
  if (!route) {
    return { ...base, status: "ROUTING_PENDING", citizenMessage: MENSAJE_RUTEO.sinRuta };
  }
  const pending = (msg: string): ReportRoutingBlock => ({
    status: "ROUTING_PENDING",
    anillo: route.anillo,
    claveArea: EXCLUDED_AREA_IDS.has(route.claveArea) ? null : route.claveArea,
    claveServicio: null,
    servicio: null,
    dependencia: route.dependencia,
    slaDias: null,
    citizenMessage: msg,
  });

  if (route.claveServicio === null) {
    // Baches: the moment SIAC publishes services in area 157, use them (the sweeper re-routes pending
    // reports with the refreshed catalog), preferring a service whose name mentions the problem.
    const liveArea = (opts.catalog?.serviciosPorArea(route.claveArea) ?? []).filter((s) => !DENYLIST_SERVICE_IDS.has(s.claveServicio));
    const real = liveArea.filter((s) => s.claveServicio !== SYNTHETIC_BACHE_ROUTE.claveServicio);
    if (real.length > 0) {
      const wanted = normalizeCatalogText(route.titulo).split(" ").filter((w) => w.length > 3);
      const best = real.find((s) => wanted.some((w) => normalizeCatalogText(s.servicio).includes(w))) ?? [...real].sort((a, b) => a.claveServicio - b.claveServicio)[0]!;
      return {
        status: "ROUTED",
        anillo: route.anillo,
        claveArea: route.claveArea,
        claveServicio: best.claveServicio,
        servicio: best.servicio.replace(/[\s ]+/g, " ").trim(),
        dependencia: route.dependencia,
        slaDias: parseTiempoRespuestaDias(best.tiempoRespuesta) ?? null,
      };
    }
    if (opts.syntheticBaches) {
      return {
        status: "ROUTED",
        anillo: route.anillo,
        claveArea: SYNTHETIC_BACHE_ROUTE.claveArea,
        claveServicio: SYNTHETIC_BACHE_ROUTE.claveServicio,
        servicio: SYNTHETIC_BACHE_ROUTE.servicio,
        dependencia: route.dependencia,
        slaDias: 5,
      };
    }
    return pending(MENSAJE_RUTEO.bachesSinServicio);
  }
  if (DENYLIST_SERVICE_IDS.has(route.claveServicio) || EXCLUDED_AREA_IDS.has(route.claveArea)) {
    return pending(MENSAJE_RUTEO.revisionManual);
  }

  let claveServicio: number = route.claveServicio;
  let servicioNombre = route.servicio ?? "";
  let slaDias = route.slaDias;
  const live = opts.catalog?.serviciosPorArea(route.claveArea);
  if (live) {
    const byId = live.find((s) => s.claveServicio === claveServicio);
    const byName = byId ?? live
      .filter((s) => normalizeCatalogText(s.servicio) === normalizeCatalogText(route.servicio))
      .sort((a, b) => a.claveServicio - b.claveServicio)[0];
    if (!byName || DENYLIST_SERVICE_IDS.has(byName.claveServicio)) {
      return pending(MENSAJE_RUTEO.servicioInactivo);
    }
    claveServicio = byName.claveServicio;
    servicioNombre = byName.servicio;
    slaDias = parseTiempoRespuestaDias(byName.tiempoRespuesta) ?? null;
  }
  return {
    status: "ROUTED",
    anillo: route.anillo,
    claveArea: route.claveArea,
    claveServicio,
    servicio: servicioNombre.replace(/[\s ]+/g, " ").trim(),
    dependencia: route.dependencia,
    slaDias,
  };
}
