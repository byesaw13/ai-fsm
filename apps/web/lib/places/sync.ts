/**
 * Place sync: fills in map points for customer properties and street address +
 * business names for truck stops, a few at a time. Runs from
 * POST /api/internal/place-sync, which the worker calls once a minute (the
 * worker has no internet access).
 *
 * - Properties: a property with no point (or whose address changed since its
 *   map lookup) is looked up. A point learned from a confirmed visit or set by
 *   hand is never replaced by a map lookup. A miss is retried after 30 days or
 *   when the address changes.
 * - Stops: each stop of 3+ minutes in the last 30 days is looked up once.
 *   Home and private places are never sent to the map service.
 */
import type { PoolClient } from "pg";
import { isPrivateLocation, type HomeFence } from "@ai-fsm/domain";
import { getPool } from "@/lib/db";
import { logger } from "@/lib/logger";
import { geocodeProperty, reverseLookup, stopPlaceLabel, type OsmDeps } from "./osm";

const FULL_ADDRESS = `concat_ws(', ', nullif(trim(p.address), ''), nullif(trim(p.city), ''),
                                 nullif(trim(p.state), ''), nullif(trim(p.zip), ''))`;

export type PlaceSyncResult = {
  properties: { looked_up: number; found: number };
  stops: { looked_up: number; named: number; skipped_private: number };
  stopped_early: boolean;
};

export type PlaceSyncOpts = {
  maxProperties?: number;
  maxStops?: number;
  /** Stop starting new lookups after this long (Nominatim allows 1 request a second). */
  budgetMs?: number;
  deps?: OsmDeps;
};

async function inAccount<T>(accountId: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `SELECT set_config('app.current_account_id', $1, true), set_config('app.current_role', 'owner', true)`,
      [accountId],
    );
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

type PropertyRow = {
  id: string;
  address: string;
  city: string | null;
  state: string | null;
  zip: string | null;
  full_address: string;
};

type StopRow = {
  id: string;
  latitude: number;
  longitude: number;
  zone: string | null;
  place_label: string | null;
};

export async function runPlaceSync(accountId: string, opts: PlaceSyncOpts = {}): Promise<PlaceSyncResult> {
  const deadline = Date.now() + (opts.budgetMs ?? 45_000);
  const result: PlaceSyncResult = {
    properties: { looked_up: 0, found: 0 },
    stops: { looked_up: 0, named: 0, skipped_private: 0 },
    stopped_early: false,
  };

  const properties = await inAccount(accountId, async (c) =>
    (
      await c.query<PropertyRow>(
        `SELECT p.id, p.address, p.city, p.state, p.zip, ${FULL_ADDRESS} AS full_address
           FROM properties p
          WHERE p.account_id = $1 AND nullif(trim(p.address), '') IS NOT NULL
            AND (
              (p.latitude IS NULL
                AND (p.geocode_attempted_at IS NULL
                     OR p.geocoded_from IS DISTINCT FROM ${FULL_ADDRESS}
                     OR p.geocode_attempted_at < now() - interval '30 days'))
              OR (p.coordinate_source = 'geocoded' AND p.geocoded_from IS DISTINCT FROM ${FULL_ADDRESS})
            )
          ORDER BY p.geocode_attempted_at NULLS FIRST, p.created_at DESC
          LIMIT $2`,
        [accountId, opts.maxProperties ?? 20],
      )
    ).rows,
  );

  for (const p of properties) {
    if (Date.now() > deadline) {
      result.stopped_early = true;
      break;
    }
    let point;
    try {
      point = await geocodeProperty(p, opts.deps);
    } catch (err) {
      // Down or rate-limited: leave the rest for the next run, mark nothing.
      logger.warn("place sync: property lookup failed", { error: (err as Error).message });
      result.stopped_early = true;
      return result;
    }
    result.properties.looked_up++;
    if (point) result.properties.found++;
    await inAccount(accountId, (c) =>
      point
        ? c.query(
            `UPDATE properties
                SET latitude = $3, longitude = $4, coordinate_source = 'geocoded',
                    coordinate_confidence = 'geocoded', coordinate_updated_at = now(),
                    geocoded_from = $5, geocode_attempted_at = now()
              WHERE id = $1 AND account_id = $2
                AND (latitude IS NULL OR coordinate_source = 'geocoded')`,
            [p.id, accountId, point.latitude, point.longitude, p.full_address],
          )
        : // No house-level answer. An old map point for a since-edited address
          // is wrong now, so drop it; learned or hand-set points stay.
          c.query(
            `UPDATE properties
                SET geocoded_from = $3, geocode_attempted_at = now(),
                    latitude  = CASE WHEN coordinate_source = 'geocoded' THEN NULL ELSE latitude END,
                    longitude = CASE WHEN coordinate_source = 'geocoded' THEN NULL ELSE longitude END,
                    coordinate_source = CASE WHEN coordinate_source = 'geocoded' THEN NULL ELSE coordinate_source END
              WHERE id = $1 AND account_id = $2`,
            [p.id, accountId, p.full_address],
          ),
    );
  }

  const { fence, stops } = await inAccount(accountId, async (c) => {
    const home = (
      await c.query<{ home_latitude: number | null; home_longitude: number | null; home_radius_meters: number | null }>(
        `SELECT home_latitude, home_longitude, home_radius_meters FROM accounts WHERE id = $1`,
        [accountId],
      )
    ).rows[0];
    const fence: HomeFence | null =
      home?.home_latitude != null && home?.home_longitude != null
        ? { latitude: home.home_latitude, longitude: home.home_longitude, radiusMeters: home.home_radius_meters ?? undefined }
        : null;
    const stops = (
      await c.query<StopRow>(
        `SELECT id, latitude, longitude, zone, place_label
           FROM location_segments
          WHERE account_id = $1 AND kind = 'stop' AND place_lookup_at IS NULL
            AND latitude IS NOT NULL AND longitude IS NOT NULL
            AND status <> 'dismissed' AND NOT COALESCE(is_likely_noise, false)
            AND started_at > now() - interval '30 days'
            AND COALESCE(ended_at, now()) - started_at >= interval '3 minutes'
          ORDER BY started_at DESC
          LIMIT $2`,
        [accountId, opts.maxStops ?? 20],
      )
    ).rows;
    return { fence, stops };
  });

  for (const s of stops) {
    if (Date.now() > deadline) {
      result.stopped_early = true;
      break;
    }
    const isPrivate =
      s.zone != null ||
      isPrivateLocation(s.zone, s.place_label, { latitude: s.latitude, longitude: s.longitude, home: fence });
    if (isPrivate) {
      result.stops.skipped_private++;
      await inAccount(accountId, (c) =>
        c.query(`UPDATE location_segments SET place_lookup_at = now() WHERE id = $1 AND account_id = $2`, [s.id, accountId]),
      );
      continue;
    }
    let place;
    try {
      place = await reverseLookup({ latitude: s.latitude, longitude: s.longitude }, opts.deps);
    } catch (err) {
      logger.warn("place sync: stop lookup failed", { error: (err as Error).message });
      result.stopped_early = true;
      return result;
    }
    result.stops.looked_up++;
    if (place.businessName) result.stops.named++;
    const label = stopPlaceLabel(place);
    await inAccount(accountId, (c) =>
      c.query(
        `UPDATE location_segments
            SET place_lookup_at = now(), place_name = $3,
                place_label = CASE WHEN zone IS NULL THEN COALESCE($4, place_label) ELSE place_label END
          WHERE id = $1 AND account_id = $2`,
        [s.id, accountId, place.businessName, label],
      ),
    );
  }
  return result;
}
