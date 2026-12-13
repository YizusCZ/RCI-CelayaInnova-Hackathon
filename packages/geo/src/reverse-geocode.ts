import { encodeGeohash } from "./geohash.ts";

/** Normalized address returned by the $0 OSM geocoders (Photon / Nominatim). */
export interface OsmAddress {
  street: string | null;
  housenumber: string | null;
  /** Neighbourhood-level names ordered from most to least specific. */
  coloniaCandidates: string[];
  city: string | null;
  postcode: string | null;
  provider: "PHOTON" | "NOMINATIM";
}

export interface GeoCache {
  get(key: string): OsmAddress | undefined | Promise<OsmAddress | undefined>;
  set(key: string, value: OsmAddress): void | Promise<void>;
}

export class MemoryGeoCache implements GeoCache {
  private readonly map = new Map<string, OsmAddress>();
  get(key: string): OsmAddress | undefined {
    return this.map.get(key);
  }
  set(key: string, value: OsmAddress): void {
    if (this.map.size > 5000) this.map.clear();
    this.map.set(key, value);
  }
}

export interface ReverseGeocoderOptions {
  photonBaseUrl?: string;
  nominatimBaseUrl?: string;
  /** Required by the Nominatim usage policy: identify the application. */
  userAgent?: string;
  fetchImpl?: typeof fetch;
  cache?: GeoCache;
  timeoutMs?: number;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * $0 reverse geocoder: geohash-7 cache → Photon (Komoot) → Nominatim (≤ 1 req/s, identified UA).
 * Returns null when every provider fails (callers fall back gracefully).
 */
export class ReverseGeocoder {
  private readonly opts: Required<Omit<ReverseGeocoderOptions, "cache">> & { cache: GeoCache };
  private lastNominatimAt = 0;

  constructor(opts: ReverseGeocoderOptions = {}) {
    this.opts = {
      photonBaseUrl: opts.photonBaseUrl ?? "https://photon.komoot.io",
      nominatimBaseUrl: opts.nominatimBaseUrl ?? "https://nominatim.openstreetmap.org",
      userAgent: opts.userAgent ?? "CelayaReporta/1.0 (hackathon Celaya Innova)",
      fetchImpl: opts.fetchImpl ?? fetch,
      cache: opts.cache ?? new MemoryGeoCache(),
      timeoutMs: opts.timeoutMs ?? 2500,
    };
  }

  async reverse(lat: number, lng: number): Promise<OsmAddress | null> {
    const key = encodeGeohash(lat, lng, 7);
    const cached = await this.opts.cache.get(key);
    if (cached) return cached;
    const result = (await this.photon(lat, lng).catch(() => null)) ?? (await this.nominatim(lat, lng).catch(() => null));
    if (result) await this.opts.cache.set(key, result);
    return result;
  }

  private async getJson(url: string): Promise<unknown> {
    const res = await this.opts.fetchImpl(url, {
      headers: { "user-agent": this.opts.userAgent, accept: "application/json", "accept-language": "es" },
      signal: AbortSignal.timeout(this.opts.timeoutMs),
    });
    if (!res.ok) throw new Error(`geocoder HTTP ${res.status}`);
    return res.json();
  }

  private async photon(lat: number, lng: number): Promise<OsmAddress | null> {
    const url = `${this.opts.photonBaseUrl}/reverse?lat=${lat}&lon=${lng}&limit=1`;
    const json = (await this.getJson(url)) as { features?: { properties?: Record<string, unknown> }[] };
    const p = json.features?.[0]?.properties;
    if (!p) return null;
    const candidates = [p.district, p.locality, p.suburb, p.neighbourhood]
      .map(str)
      .filter((v): v is string => v !== null);
    if (str(p.type) !== "street" && str(p.name) && !candidates.includes(String(p.name))) {
      candidates.push(String(p.name));
    }
    return {
      street: str(p.street) ?? (str(p.type) === "street" ? str(p.name) : null),
      housenumber: str(p.housenumber),
      coloniaCandidates: candidates,
      city: str(p.city),
      postcode: str(p.postcode),
      provider: "PHOTON",
    };
  }

  private async nominatim(lat: number, lng: number): Promise<OsmAddress | null> {
    const wait = 1100 - (Date.now() - this.lastNominatimAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastNominatimAt = Date.now();
    const url = `${this.opts.nominatimBaseUrl}/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;
    const json = (await this.getJson(url)) as { address?: Record<string, unknown> };
    const a = json.address;
    if (!a) return null;
    const candidates = [a.neighbourhood, a.suburb, a.quarter, a.residential, a.city_district, a.hamlet, a.village]
      .map(str)
      .filter((v): v is string => v !== null);
    return {
      street: str(a.road) ?? str(a.pedestrian),
      housenumber: str(a.house_number),
      coloniaCandidates: candidates,
      city: str(a.city) ?? str(a.town),
      postcode: str(a.postcode),
      provider: "NOMINATIM",
    };
  }
}
