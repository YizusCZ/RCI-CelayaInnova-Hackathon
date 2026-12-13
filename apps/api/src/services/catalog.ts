import type { SiacServicio } from "@celaya/contracts";
import { ROUTING_ENTRIES, type RoutingCatalog } from "@celaya/ai";
import type { MunicipalGateway } from "@celaya/siac-gateway";

/**
 * 24 h cache of `catalogoServiciosxArea` for the areas used by the routing map (H9: SOAP latency
 * 0.4–1.9 s stays out of the capture critical path). Implements the RoutingCatalog port.
 */
export class CatalogService implements RoutingCatalog {
  private readonly gateway: MunicipalGateway;
  private readonly ttlMs: number;
  private servicios = new Map<number, SiacServicio[]>();
  private loadedAt = 0;
  private loading: Promise<void> | null = null;
  lastError: string | null = null;

  constructor(gateway: MunicipalGateway, ttlMs = 24 * 3600_000) {
    this.gateway = gateway;
    this.ttlMs = ttlMs;
  }

  serviciosPorArea(claveArea: number): readonly SiacServicio[] | undefined {
    return this.loadedAt ? this.servicios.get(claveArea) : undefined;
  }

  get loaded(): boolean {
    return this.loadedAt > 0;
  }

  /** Loads/refreshes the catalog; keeps the previous copy on failure (stale-while-error). */
  async refresh(force = false): Promise<void> {
    if (!force && this.loadedAt && Date.now() - this.loadedAt < this.ttlMs) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const areas = [...new Set(ROUTING_ENTRIES.map((r) => r.claveArea))];
        const next = new Map<number, SiacServicio[]>();
        for (const area of areas) next.set(area, await this.gateway.getServiciosPorArea(area));
        this.servicios = next;
        this.loadedAt = Date.now();
        this.lastError = null;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }
}
