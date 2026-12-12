import { logger } from "./logger.js";

/**
 * Place sync: map points for properties, addresses and business names for
 * truck stops (OpenStreetMap). The worker has no internet access, so it only
 * pokes the web tier, which does the lookups. Throttled to once a minute;
 * failures are logged, never thrown.
 */
const MIN_INTERVAL_MS = 60_000;
let lastRunAt = 0;

export function _resetPlaceSyncThrottle(): void {
  lastRunAt = 0;
}

export async function maybeRunPlaceSync(
  now: number = Date.now(),
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const key = process.env.LOCATION_INTERNAL_KEY;
  if (!key) return;
  if (lastRunAt && now - lastRunAt < MIN_INTERVAL_MS) return;
  lastRunAt = now;
  const base = (process.env.WEB_INTERNAL_URL ?? "http://web:3000").replace(/\/$/, "");
  try {
    const res = await fetchImpl(`${base}/api/internal/place-sync`, {
      method: "POST",
      headers: { "x-api-key": key },
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      logger.warn("place sync call failed", { status: res.status });
      return;
    }
    const body = (await res.json().catch(() => ({}))) as {
      results?: Array<{ properties?: { found?: number }; stops?: { looked_up?: number } }>;
    };
    const found = (body.results ?? []).reduce((n, r) => n + (r.properties?.found ?? 0), 0);
    const stops = (body.results ?? []).reduce((n, r) => n + (r.stops?.looked_up ?? 0), 0);
    if (found || stops) logger.info("place sync", { properties_found: found, stops_looked_up: stops });
  } catch (err) {
    logger.warn("place sync call failed", { error: (err as Error).message });
  }
}
