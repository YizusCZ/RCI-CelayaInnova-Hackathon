import {
  BLOCKED_COLONIA_IDS,
  CELAYA_DEMO_FALLBACK_LOCATION,
  MAX_CALLE_LENGTH,
  type ColoniaFuente,
  type ResolvedPlace,
} from "@celaya/contracts";
import {
  ColoniaIndex,
  extractFromHintText,
  loadColoniaIndexFromFixture,
} from "./colonias.ts";
import { isInsideCelayaGeofence } from "./geofence.ts";
import { ReverseGeocoder } from "./reverse-geocode.ts";
import { matchSpatialZone } from "./zones.ts";

export const GEO_PACKAGE = "@celaya/geo" as const;

export * from "./geohash.ts";
export * from "./geofence.ts";
export * from "./zones.ts";
export * from "./colonias.ts";
export * from "./reverse-geocode.ts";

function upperClean(value: string | null | undefined, max: number): string {
  return String(value ?? "")
    .replace(/[\s\u00a0]+/g, " ")
    .trim()
    .toUpperCase()
    .slice(0, max);
}

function buildDemoFallbackPlace(outsideMunicipality: boolean): ResolvedPlace {
  return {
    claveColonia: CELAYA_DEMO_FALLBACK_LOCATION.claveColonia,
    colonia: CELAYA_DEMO_FALLBACK_LOCATION.colonia,
    coloniaFuente: "DEMO_FALLBACK",
    calle: "AV. JUAREZ",
    numero: "S/N",
    entrecalle1: "MANUEL DOBLADO",
    entrecalle2: "CINCO DE MAYO",
    ...(outsideMunicipality ? { outsideMunicipality: true } : {}),
  };
}

function ensureSafeColonia(place: ResolvedPlace): ResolvedPlace {
  if (BLOCKED_COLONIA_IDS.has(place.claveColonia) || place.claveColonia <= 0) {
    return {
      ...place,
      claveColonia: CELAYA_DEMO_FALLBACK_LOCATION.claveColonia,
      colonia: CELAYA_DEMO_FALLBACK_LOCATION.colonia,
      coloniaFuente: "DEMO_FALLBACK",
    };
  }
  return place;
}

export interface ResolvePlaceInput {
  lat: number;
  lng: number;
  coloniasCatalog?: ReadonlyArray<{ claveColonia: number; Colonia: string }> | undefined;
  hintText?: string | undefined;
  enableNetworkGeocode?: boolean | undefined;
  geocoder?: ReverseGeocoder | null | undefined;
}

const defaultSharedGeocoder = new ReverseGeocoder();

/**
 * 3-layer `$0` deterministic GeoResolver (`resolvePlace`, §5.5):
 * - Layer 1: Municipal geofence `11007` check (`outsideMunicipality: true` -> `DEMO_FALLBACK`).
 * - Layer 2: Built-in spatial zones for 30 major Celaya urban & rural settlements (`POSTGIS_POLYGON`).
 * - Layer 3: `hintText` extraction + optional OSM reverse geocode + `COLONIA_CANONICAL_OVERRIDES`
 *   + prefix-stripping trigram/token matcher over all 423 real SIAC colonies, NEVER returning `claveColonia = 1`.
 */
export async function resolvePlace(input: ResolvePlaceInput): Promise<ResolvedPlace> {
  // Layer 1: Geofence check
  if (!isInsideCelayaGeofence(input.lat, input.lng)) {
    return buildDemoFallbackPlace(true);
  }

  const index = input.coloniasCatalog
    ? new ColoniaIndex(input.coloniasCatalog)
    : loadColoniaIndexFromFixture();

  const hint = extractFromHintText(input.hintText, index);
  const spatial = matchSpatialZone(input.lat, input.lng);
  const validSpatialZone =
    spatial && index.byId(spatial.zone.claveColonia) ? spatial.zone : null;

  const activeGeocoder =
    input.geocoder !== undefined
      ? input.geocoder
      : input.enableNetworkGeocode
        ? defaultSharedGeocoder
        : null;
  const osmAddr = activeGeocoder
    ? await activeGeocoder.reverse(input.lat, input.lng).catch(() => null)
    : null;

  const resolvedCalle =
    hint.calle ??
    (osmAddr?.street ? upperClean(osmAddr.street, MAX_CALLE_LENGTH) : null) ??
    validSpatialZone?.calle ??
    "SIN NOMBRE DE CALLE";
  const resolvedNumero =
    hint.numero ??
    (osmAddr?.housenumber ? upperClean(osmAddr.housenumber, 30) : null) ??
    validSpatialZone?.numero ??
    "S/N";
  const resolvedEntre1 = hint.entrecalle1 ?? validSpatialZone?.entrecalle1 ?? "";
  const resolvedEntre2 = hint.entrecalle2 ?? validSpatialZone?.entrecalle2 ?? "";

  // Layer 3 explicit hintText disambiguation takes precedence when citizen/caller names a colony
  if (hint.coloniaMatch) {
    const fuente: ColoniaFuente =
      hint.coloniaMatch.via === "CANONICAL_OVERRIDE" ? "CANONICAL_OVERRIDE" : "TRGM_FUZZY";
    return ensureSafeColonia({
      claveColonia: hint.coloniaMatch.claveColonia,
      colonia: hint.coloniaMatch.colonia,
      coloniaFuente: fuente,
      calle: resolvedCalle,
      numero: resolvedNumero,
      entrecalle1: resolvedEntre1,
      entrecalle2: resolvedEntre2,
    });
  }

  // Layer 2: Built-in spatial zones (`POSTGIS_POLYGON`)
  if (validSpatialZone) {
    const catalogEntry = index.byId(validSpatialZone.claveColonia);
    return ensureSafeColonia({
      claveColonia: validSpatialZone.claveColonia,
      colonia: catalogEntry?.colonia ?? validSpatialZone.colonia,
      coloniaFuente: "POSTGIS_POLYGON",
      calle: resolvedCalle,
      numero: resolvedNumero,
      entrecalle1: resolvedEntre1,
      entrecalle2: resolvedEntre2,
    });
  }

  // Layer 3: OSM reverse geocode candidates -> overrides / exact / trigram match
  if (osmAddr) {
    let best: { claveColonia: number; colonia: string; score: number; via: string } | null = null;
    for (const candidate of osmAddr.coloniaCandidates) {
      const m = index.match(candidate);
      if (m && (!best || m.score > best.score)) {
        best = m;
      }
    }
    if (best) {
      const fuente: ColoniaFuente =
        best.via === "CANONICAL_OVERRIDE"
          ? "CANONICAL_OVERRIDE"
          : best.via === "TRGM_FUZZY"
            ? "TRGM_FUZZY"
            : osmAddr.provider === "PHOTON"
              ? "PHOTON_GEOCACHE"
              : "NOMINATIM_GEOCACHE";
      return ensureSafeColonia({
        claveColonia: best.claveColonia,
        colonia: best.colonia,
        coloniaFuente: fuente,
        calle: resolvedCalle,
        numero: resolvedNumero,
        entrecalle1: resolvedEntre1,
        entrecalle2: resolvedEntre2,
      });
    }
  }

  // Fallback inside municipality when outside known spatial zones and no hint/OSM match
  return ensureSafeColonia({
    ...buildDemoFallbackPlace(false),
    calle: hint.calle ?? (osmAddr?.street ? upperClean(osmAddr.street, MAX_CALLE_LENGTH) : "AV. JUAREZ"),
    numero: hint.numero ?? (osmAddr?.housenumber ? upperClean(osmAddr.housenumber, 30) : "S/N"),
    entrecalle1: hint.entrecalle1 ?? "MANUEL DOBLADO",
    entrecalle2: hint.entrecalle2 ?? "CINCO DE MAYO",
  });
}

export interface PlaceResolution {
  place: ResolvedPlace;
  outsideMunicipality: boolean;
  coloniaScore: number;
  geocoder: "PHOTON" | "NOMINATIM" | "NONE";
}

export interface GeoResolverOptions {
  colonias: ColoniaIndex;
  geocoder?: ReverseGeocoder | null;
}

/**
 * Class-based wrapper over the 3-layer GeoResolver pipeline for dependency injection in `apps/api`.
 */
export class GeoResolver {
  private readonly colonias: ColoniaIndex;
  private readonly geocoder: ReverseGeocoder | null;

  constructor(opts: GeoResolverOptions) {
    this.colonias = opts.colonias;
    this.geocoder = opts.geocoder ?? null;
  }

  async resolve(lat: number, lng: number, hintText?: string): Promise<PlaceResolution> {
    const outsideMunicipality = !isInsideCelayaGeofence(lat, lng);
    if (outsideMunicipality) {
      return {
        place: this.fallbackPlace(true),
        outsideMunicipality: true,
        coloniaScore: 0,
        geocoder: "NONE",
      };
    }

    const addr = this.geocoder ? await this.geocoder.reverse(lat, lng).catch(() => null) : null;
    const hint = extractFromHintText(hintText, this.colonias);
    const spatial = matchSpatialZone(lat, lng);
    const validZone = spatial && this.colonias.byId(spatial.zone.claveColonia) ? spatial.zone : null;

    if (addr) {
      let best: { claveColonia: number; colonia: string; score: number; via: string } | null =
        hint.coloniaMatch;
      if (!best) {
        for (const candidate of addr.coloniaCandidates) {
          const m = this.colonias.match(candidate);
          if (m && (!best || m.score > best.score)) best = m;
        }
      }
      const fuente: ColoniaFuente = best
        ? best.via === "CANONICAL_OVERRIDE"
          ? "CANONICAL_OVERRIDE"
          : best.via === "TRGM_FUZZY"
            ? "TRGM_FUZZY"
            : addr.provider === "PHOTON"
              ? "PHOTON_GEOCACHE"
              : "NOMINATIM_GEOCACHE"
        : validZone
          ? "POSTGIS_POLYGON"
          : "DEMO_FALLBACK";

      const fallback = this.fallbackPlace(false);
      return {
        place: ensureSafeColonia({
          claveColonia: best?.claveColonia ?? validZone?.claveColonia ?? fallback.claveColonia,
          colonia: best?.colonia ?? validZone?.colonia ?? fallback.colonia,
          coloniaFuente: fuente,
          calle:
            hint.calle ??
            (upperClean(addr.street, MAX_CALLE_LENGTH) || validZone?.calle || "SIN NOMBRE DE CALLE"),
          numero:
            hint.numero ?? (upperClean(addr.housenumber, 30) || validZone?.numero || "S/N"),
          entrecalle1: hint.entrecalle1 ?? validZone?.entrecalle1 ?? "",
          entrecalle2: hint.entrecalle2 ?? validZone?.entrecalle2 ?? "",
        }),
        outsideMunicipality: false,
        coloniaScore: best?.score ?? (validZone ? 1 : 0),
        geocoder: addr.provider,
      };
    }

    const place = await resolvePlace({
      lat,
      lng,
      hintText,
      enableNetworkGeocode: false,
      geocoder: null,
    });
    return {
      place,
      outsideMunicipality: false,
      coloniaScore: place.coloniaFuente === "DEMO_FALLBACK" ? 0 : 1,
      geocoder: "NONE",
    };
  }

  fallbackPlace(outsideMunicipality: boolean): ResolvedPlace {
    return buildDemoFallbackPlace(outsideMunicipality);
  }
}
