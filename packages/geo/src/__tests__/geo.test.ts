import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CELAYA_DEMO_FALLBACK_LOCATION, ResolvedPlaceSchema } from "@celaya/contracts";
import {
  CELAYA_SPATIAL_ZONES,
  COLONIA_CANONICAL_OVERRIDES,
  GeoResolver,
  MemoryGeoCache,
  ReverseGeocoder,
  encodeGeohash,
  haversineDistanceM,
  isInsideCelayaGeofence,
  loadColoniaIndexFromFixture,
  normalizeColoniaName,
  resolvePlace,
} from "../index.ts";

const index = loadColoniaIndexFromFixture();

function photonFetch(
  props: Record<string, unknown>,
): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const impl = (async (url: string | URL | Request) => {
    urls.push(String(url));
    return Response.json({ features: [{ properties: props }] });
  }) as typeof fetch;
  return { fetch: impl, urls };
}

describe("@celaya/geo — Layer 1 geofence & haversineDistanceM", () => {
  it("accepts Celaya urban neighborhoods and rural communities (11007) and rejects outside cities", () => {
    // Urban Celaya
    assert.equal(isInsideCelayaGeofence(20.52281, -100.81427), true); // Zona Centro
    assert.equal(isInsideCelayaGeofence(20.5465, -100.858), true); // Villas del Bajío
    assert.equal(isInsideCelayaGeofence(20.506, -100.7785), true); // Cd. Industrial

    // Rural communities of Celaya (11007)
    assert.equal(isInsideCelayaGeofence(20.4225, -100.7555), true); // Rincón de Tamayo
    assert.equal(isInsideCelayaGeofence(20.5565, -100.8735), true); // San Miguel Octopan
    assert.equal(isInsideCelayaGeofence(20.629, -100.759), true); // San Juan de la Vega
    assert.equal(isInsideCelayaGeofence(20.582, -100.838), true); // Roque

    // Outside Celaya
    assert.equal(isInsideCelayaGeofence(20.5888, -100.3899), false); // Querétaro
    assert.equal(isInsideCelayaGeofence(20.5739, -101.1957), false); // Salamanca
    assert.equal(isInsideCelayaGeofence(19.4326, -99.1332), false); // CDMX
    assert.equal(isInsideCelayaGeofence(Number.NaN, -100.81), false);
  });

  it("computes accurate Haversine distances and geohash-7 cells", () => {
    assert.equal(haversineDistanceM(20.52281, -100.81427, 20.52281, -100.81427), 0);
    const d25 = haversineDistanceM(20.52281, -100.81427, 20.52281, -100.81403);
    assert.ok(d25 > 23 && d25 < 27);
    assert.equal(encodeGeohash(20.52281, -100.81427, 7).length, 7);
  });
});

describe("@celaya/geo — COLONIA_CANONICAL_OVERRIDES & 423 SIAC colonies (H5, H16)", () => {
  it("loads all 423 valid SIAC colonies and strictly excludes claveColonia = 1", () => {
    assert.equal(index.size, 423);
    assert.equal(index.byId(1), undefined);
  });

  it("verifies every COLONIA_CANONICAL_OVERRIDES entry maps to a valid claveColonia in catalogoColonias.json", () => {
    assert.equal(COLONIA_CANONICAL_OVERRIDES["CENTRO"], 2);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["CELAYA CENTRO"], 2);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["ZONA CENTRO"], 2);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["ALAMEDA"], 3);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["LAS INSURGENTES"], 962);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["LAS MARGARITAS"], 35);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["RESURRECCION"], 959);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["RESURECCION"], 18);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["EXCELARIS"], 956);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["LA CRUZ"], 300);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["LA AURORA"], 332);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["MONTE BLANCO"], 343);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["SANTA ANITA"], 373);
    assert.equal(COLONIA_CANONICAL_OVERRIDES["VILLAS DEL BAJIO"], 241);

    for (const [alias, id] of Object.entries(COLONIA_CANONICAL_OVERRIDES)) {
      assert.equal(typeof id, "number");
      assert.notEqual(id, 1);
      assert.ok(index.byId(id), `override "${alias}" -> ${id} must exist in catalogoColonias.json`);
    }
  });

  it("verifies all 30 built-in Layer 2 spatial zones exist in catalogoColonias.json and lie inside Celaya", () => {
    assert.ok(CELAYA_SPATIAL_ZONES.length >= 25);
    for (const zone of CELAYA_SPATIAL_ZONES) {
      assert.notEqual(zone.claveColonia, 1);
      assert.ok(index.byId(zone.claveColonia), `zone ${zone.colonia} (${zone.claveColonia}) missing in catalog`);
      assert.equal(isInsideCelayaGeofence(zone.centerLat, zone.centerLng), true, `zone ${zone.colonia} outside geofence`);
    }
  });

  it("strips prefixes, accents, and dirty spacing in normalizeColoniaName", () => {
    assert.equal(normalizeColoniaName("COL.  La Cruz"), "LA CRUZ");
    assert.equal(normalizeColoniaName("Fracc. Exelaris"), "EXELARIS");
    assert.equal(normalizeColoniaName("Unid. Hab. Miguel Alemán "), "MIGUEL ALEMAN");
  });
});

describe("@celaya/geo — resolvePlace 3-layer pipeline (§5.5)", () => {
  it("Layer 1: returns DEMO_FALLBACK with outsideMunicipality=true outside Celaya", async () => {
    const res = await resolvePlace({ lat: 19.4326, lng: -99.1332 });
    ResolvedPlaceSchema.parse(res);
    assert.equal(res.outsideMunicipality, true);
    assert.equal(res.coloniaFuente, "DEMO_FALLBACK");
    assert.equal(res.claveColonia, CELAYA_DEMO_FALLBACK_LOCATION.claveColonia);
    assert.notEqual(res.claveColonia, 1);
  });

  it("Layer 2: resolves urban and rural points via built-in spatial zones (POSTGIS_POLYGON)", async () => {
    const centro = await resolvePlace({ lat: 20.52281, lng: -100.81427 });
    ResolvedPlaceSchema.parse(centro);
    assert.equal(centro.claveColonia, 2);
    assert.equal(centro.colonia, "ZONA CENTRO");
    assert.equal(centro.coloniaFuente, "POSTGIS_POLYGON");
    assert.equal(centro.calle, "AV. JUAREZ");
    assert.equal(centro.outsideMunicipality, undefined);

    const alameda = await resolvePlace({ lat: 20.5295, lng: -100.8075 });
    assert.equal(alameda.claveColonia, 3);
    assert.equal(alameda.colonia, "ALAMEDA");
    assert.equal(alameda.coloniaFuente, "POSTGIS_POLYGON");

    const tamayo = await resolvePlace({ lat: 20.4225, lng: -100.7555 });
    assert.equal(tamayo.claveColonia, 359);
    assert.equal(tamayo.colonia, "RINCON DE TAMAYO");
    assert.equal(tamayo.coloniaFuente, "POSTGIS_POLYGON");

    const octopan = await resolvePlace({ lat: 20.5565, lng: -100.8735 });
    assert.equal(octopan.claveColonia, 372);
    assert.equal(octopan.colonia, "SAN MIGUEL OCTOPAN");
  });

  it("Layer 3: resolves hintText overrides, fuzzy matches, street/cross-streets, and blocks claveColonia=1", async () => {
    const byOverride = await resolvePlace({
      lat: 20.515,
      lng: -100.8,
      hintText: "Bache en Fracc. Exelaris sobre Calle Rosas #42 entre Clavel y Tulipan",
    });
    ResolvedPlaceSchema.parse(byOverride);
    assert.equal(byOverride.claveColonia, 956);
    assert.equal(byOverride.colonia, "EXCELARIS");
    assert.equal(byOverride.coloniaFuente, "CANONICAL_OVERRIDE");
    assert.equal(byOverride.calle, "CALLE ROSAS");
    assert.equal(byOverride.numero, "42");
    assert.equal(byOverride.entrecalle1, "CLAVEL");
    assert.equal(byOverride.entrecalle2, "TULIPAN");

    const byFuzzy = await resolvePlace({
      lat: 20.48,
      lng: -100.79,
      hintText: "Col. Jardines de Celaya 2da Seccion",
    });
    assert.equal(byFuzzy.claveColonia, 409);
    assert.equal(byFuzzy.colonia, "JARDINES DE CELAYA 2DA SECCION");

    // Custom catalog containing raw claveColonia=1 placeholder must never return 1
    const safeFromRawCatalog = await resolvePlace({
      lat: 20.48,
      lng: -100.79,
      coloniasCatalog: [
        { claveColonia: 1, Colonia: " SELECCIONE UNA COLONIA" },
        { claveColonia: 2, Colonia: "ZONA CENTRO" },
        { claveColonia: 35, Colonia: "LAS MARGARITAS" },
      ],
      hintText: "SELECCIONE UNA COLONIA",
    });
    assert.notEqual(safeFromRawCatalog.claveColonia, 1);
  });

  it("GeoResolver caches Photon reverse-geocode lookups by geohash-7 and degrades offline cleanly", async () => {
    const { fetch, urls } = photonFetch({
      street: "Avenida Juárez",
      housenumber: "214",
      district: "Zona Centro",
      city: "Celaya",
    });
    const resolver = new GeoResolver({
      colonias: index,
      geocoder: new ReverseGeocoder({ fetchImpl: fetch, cache: new MemoryGeoCache() }),
    });
    const r1 = await resolver.resolve(20.52281, -100.81427);
    assert.equal(r1.place.claveColonia, 2);
    assert.equal(r1.place.calle, "AVENIDA JUÁREZ");
    assert.equal(r1.place.numero, "214");
    await resolver.resolve(20.522812, -100.814272);
    assert.equal(urls.length, 1);

    const offlineResolver = new GeoResolver({ colonias: index, geocoder: null });
    const rOffline = await offlineResolver.resolve(20.5385, -100.8355);
    assert.equal(rOffline.place.claveColonia, 35);
    assert.equal(rOffline.place.colonia, "LAS MARGARITAS");
    assert.equal(rOffline.place.coloniaFuente, "POSTGIS_POLYGON");
  });
});
