/**
 * OpenStreetMap lookups for the truck tracker (no API key):
 *  - geocodeProperty: a customer's address → a map point (Nominatim search)
 *  - reverseLookup:   a stop's coordinates → street address + business name
 *                     (Nominatim reverse, then Overpass for a named shop nearby)
 *
 * Nominatim's usage policy: at most one request a second, an identifying
 * User-Agent, and cache results. Callers run from the once-a-minute place sync,
 * which stores every answer, so the same address or stop is never asked twice.
 * If OSM turns out too patchy, this file is the only one to swap for Google.
 */
import { haversineMeters } from "@ai-fsm/domain";

const NOMINATIM_BASE = "https://nominatim.openstreetmap.org";
const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const USER_AGENT = "DovetailsFSM/1.0 (+https://mydovetails.com)";
const NOMINATIM_GAP_MS = 1100;
/** How far from the stop a named business may be (big-box parking lots are wide). */
export const BUSINESS_RADIUS_METERS = 120;

type FetchImpl = typeof fetch;

let lastNominatimAt = 0;
export function _resetNominatimThrottle(): void {
  lastNominatimAt = 0;
}

async function nominatim(path: string, fetchImpl: FetchImpl, sleep: (ms: number) => Promise<void>): Promise<unknown> {
  const wait = lastNominatimAt + NOMINATIM_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastNominatimAt = Date.now();
  const res = await fetchImpl(`${NOMINATIM_BASE}${path}`, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT, "Accept-Language": "en" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`nominatim ${res.status}`);
  return res.json();
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type OsmDeps = { fetchImpl?: FetchImpl; sleep?: (ms: number) => Promise<void> };

type NominatimAddress = {
  house_number?: string;
  road?: string;
  city?: string;
  town?: string;
  village?: string;
  hamlet?: string;
  suburb?: string;
  state?: string;
};

type NominatimResult = {
  lat?: string;
  lon?: string;
  name?: string;
  category?: string;
  type?: string;
  address?: NominatimAddress;
};

export type GeoPoint = { latitude: number; longitude: number };

/**
 * Accept a search hit only when it is a house-level answer (has a house
 * number). A street- or town-level answer can be miles off, and a wrong point
 * would make the tracker "find" the customer at the wrong stop.
 */
export function parseGeocodeHit(data: unknown): GeoPoint | null {
  const hit = Array.isArray(data) ? (data[0] as NominatimResult | undefined) : undefined;
  if (!hit?.lat || !hit.lon || !hit.address?.house_number) return null;
  const latitude = Number(hit.lat);
  const longitude = Number(hit.lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
}

export async function geocodeProperty(
  parts: { address: string; city?: string | null; state?: string | null; zip?: string | null },
  deps: OsmDeps = {},
): Promise<GeoPoint | null> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  const street = parts.address.trim();
  if (!street) return null;
  const structured = new URLSearchParams({
    format: "jsonv2",
    addressdetails: "1",
    limit: "1",
    countrycodes: "us",
    street,
  });
  if (parts.city?.trim()) structured.set("city", parts.city.trim());
  if (parts.state?.trim()) structured.set("state", parts.state.trim());
  if (parts.zip?.trim()) structured.set("postalcode", parts.zip.trim());
  const first = parseGeocodeHit(await nominatim(`/search?${structured}`, fetchImpl, sleep));
  if (first) return first;
  // A wrong ZIP or town spelling sinks a structured search; one free-text try.
  const q = [street, parts.city, parts.state].map((s) => s?.trim()).filter(Boolean).join(", ");
  const free = new URLSearchParams({ format: "jsonv2", addressdetails: "1", limit: "1", countrycodes: "us", q });
  return parseGeocodeHit(await nominatim(`/search?${free}`, fetchImpl, sleep));
}

const BUSINESS_CATEGORIES = new Set(["shop", "amenity", "craft", "office", "tourism", "leisure"]);
const NOT_A_BUSINESS_TYPES = new Set(["parking", "parking_space", "parking_entrance", "bench", "waste_basket"]);

/** "42 Maple Street, Manchester" — street first so house-number matching still works. */
export function formatStreetAddress(a: NominatimAddress | undefined): string | null {
  if (!a) return null;
  const street = [a.house_number, a.road].filter(Boolean).join(" ");
  const town = a.city ?? a.town ?? a.village ?? a.hamlet ?? a.suburb ?? null;
  const parts = [street || null, town].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

export type OverpassElement = {
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
};

/** Nearest named shop/amenity within the radius; shops beat other amenities at equal distance. */
export function pickNearestBusiness(
  stop: GeoPoint,
  elements: OverpassElement[],
  radiusMeters = BUSINESS_RADIUS_METERS,
): string | null {
  let best: { name: string; d: number } | null = null;
  for (const el of elements) {
    const name = el.tags?.name?.trim();
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (!name || lat == null || lon == null) continue;
    if (el.tags?.amenity && NOT_A_BUSINESS_TYPES.has(el.tags.amenity)) continue;
    const d = haversineMeters(stop, { latitude: lat, longitude: lon }) - (el.tags?.shop ? 10 : 0);
    if (d > radiusMeters) continue;
    if (!best || d < best.d) best = { name, d };
  }
  return best?.name ?? null;
}

export type StopPlace = { address: string | null; businessName: string | null };

export async function reverseLookup(stop: GeoPoint, deps: OsmDeps = {}): Promise<StopPlace> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  const params = new URLSearchParams({
    format: "jsonv2",
    addressdetails: "1",
    zoom: "18",
    lat: String(stop.latitude),
    lon: String(stop.longitude),
  });
  const hit = (await nominatim(`/reverse?${params}`, fetchImpl, sleep)) as NominatimResult | null;
  const address = formatStreetAddress(hit?.address);
  let businessName =
    hit?.name && hit.category && BUSINESS_CATEGORIES.has(hit.category) && !NOT_A_BUSINESS_TYPES.has(hit.type ?? "")
      ? hit.name.trim()
      : null;

  if (!businessName) {
    // The pin is usually in the parking lot, not inside the store's outline.
    const r = BUSINESS_RADIUS_METERS;
    const at = `${stop.latitude},${stop.longitude}`;
    const ql =
      `[out:json][timeout:10];(` +
      `nwr(around:${r},${at})[shop][name];` +
      `nwr(around:${r},${at})[craft][name];` +
      `nwr(around:${r},${at})[amenity~"^(fuel|restaurant|fast_food|cafe|bank|pharmacy|post_office|marketplace)$"][name];` +
      `);out center tags 30;`;
    try {
      const res = await fetchImpl(OVERPASS_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
        body: new URLSearchParams({ data: ql }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) {
        const body = (await res.json()) as { elements?: OverpassElement[] };
        businessName = pickNearestBusiness(stop, body.elements ?? []);
      }
    } catch {
      // Overpass is best-effort; the street address alone is still useful.
    }
  }
  return { address, businessName };
}

/** What the day timeline shows: "Home Depot, 1000 S Willow St, Manchester". */
export function stopPlaceLabel(place: StopPlace): string | null {
  if (place.businessName && place.address) return `${place.businessName}, ${place.address}`;
  return place.businessName ?? place.address;
}
