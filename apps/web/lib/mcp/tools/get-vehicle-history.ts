import { z } from "zod";
import { haversineMeters, isPrivateLocation, type HomeFence } from "@ai-fsm/domain";
import { ToolUserError, type Executor, type Session, type ToolModule } from "./types";
import { READ_ONLY } from "./shared";
import { BUSINESS_TIMEZONE } from "../../time/business-tz";
import { geofenceMeters } from "../../field/stop-proximity";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const inputShape = {
  date: z.string().regex(DAY).optional().describe("Day (YYYY-MM-DD, Eastern). Default: the visit's day when visit_id is given"),
  visit_id: z.string().uuid().optional().describe("Look up the actual arrival and departure for this visit"),
  to_date: z.string().regex(DAY).optional().describe("Last day of a range starting at date (at most 14 days)"),
  include_drives: z.boolean().default(true),
  include_noise: z.boolean().default(false).describe("Include stops the tracker marked as likely noise (very short or GPS drift)"),
};
const schema = z.object(inputShape);

/** How far from a property a stop may be and still be named as "near" it (beyond the geofence). */
const NEAR_METERS = 400;

type Segment = {
  id: string;
  kind: "stop" | "drive";
  started_at: Date | string;
  ended_at: Date | string | null;
  place_label: string | null;
  zone: string | null;
  latitude: number | null;
  longitude: number | null;
  distance_meters: number | null;
  is_likely_noise: boolean;
  vehicle: string | null;
  stop_reason: string | null;
};
type Property = {
  id: string;
  address: string;
  client_name: string | null;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_feet: number | null;
};

const DIRECTIONS = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west"]);
const SUFFIXES = new Set([
  "st", "street", "rd", "road", "ave", "av", "avenue", "dr", "drive", "ln", "lane", "ct", "court", "cir", "circle",
  "blvd", "boulevard", "way", "pl", "place", "ter", "terrace", "tpke", "turnpike", "hwy", "highway", "pkwy", "parkway",
  "trl", "trail", "sq", "square", "apt", "unit", "ste", "suite",
]);

/**
 * "49 irving" from "49 Irving St, Derry, NH" or "49-51 Irving"; null without a
 * house number. Most properties have no coordinates, but stop labels are
 * geocoded street addresses, so house number and street name still match them.
 */
export function addressKey(address: string | null | undefined): string | null {
  // Stop labels can lead with a business name ("Home Depot, 1000 S Willow St,
  // Manchester"), so use the first comma part that starts with a house number.
  let m: RegExpExecArray | null = null;
  for (const part of (address ?? "").split(",")) {
    m = /^\s*(\d+[a-z]?)(?:\s*-\s*\d+[a-z]?)?\s+(.*)$/.exec(part.toLowerCase().replace(/[.#]/g, " "));
    if (m) break;
  }
  if (!m) return null;
  // The whole street name, without direction, suffix or unit words, so
  // "12 Old Coach Rd" and "12 Old Derry Rd" stay apart.
  const words = m[2].split(/\s+/).filter((w) => w && !DIRECTIONS.has(w) && !SUFFIXES.has(w) && !/^\d+[a-z]?$/.test(w));
  return words.length ? `${m[1]} ${words.join(" ")}` : null;
}
type Visit = {
  id: string;
  status: string;
  visit_type: string | null;
  scheduled_start: Date | string | null;
  scheduled_end: Date | string | null;
  arrived_at: Date | string | null;
  completed_at: Date | string | null;
  job_id: string;
  job_title: string;
  client_name: string | null;
  property_id: string | null;
  address: string | null;
};

const iso = (t: Date | string | null) => (t == null ? null : new Date(t).toISOString());
const minutes = (a: Date | string, b: Date | string | null) =>
  b == null ? null : Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000);

export async function run(exec: Executor, ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input ?? {});
  let visit: Visit | undefined;
  if (a.visit_id) {
    visit = (await exec.query<Visit>(
      `SELECT v.id, v.status, v.visit_type, v.scheduled_start, v.scheduled_end, v.arrived_at, v.completed_at,
              v.job_id, j.title AS job_title, c.name AS client_name, j.property_id, p.address
         FROM visits v
         JOIN jobs j ON j.id = v.job_id AND j.account_id = v.account_id
         LEFT JOIN clients c ON c.id = j.client_id AND c.account_id = j.account_id
         LEFT JOIN properties p ON p.id = j.property_id AND p.account_id = j.account_id
        WHERE v.id = $1 AND v.account_id = $2`,
      [a.visit_id, ctx.accountId],
    )).rows[0];
    if (!visit) throw new ToolUserError("Visit not found");
  }
  const visitDay = visit
    ? new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIMEZONE }).format(
        new Date(visit.arrived_at ?? visit.scheduled_start ?? visit.completed_at ?? Date.now()),
      )
    : undefined;
  const from = a.date ?? visitDay;
  if (!from) throw new ToolUserError("Give a date or a visit_id");
  const to = a.to_date ?? from;
  const span = (Date.parse(to) - Date.parse(from)) / 86400000;
  if (span < 0) throw new ToolUserError("to_date is before date");
  if (span > 13) throw new ToolUserError("At most 14 days at a time");

  const [home, segments, properties, sessions, visits] = await Promise.all([
    exec.query<{ home_latitude: number | null; home_longitude: number | null; home_radius_meters: number | null }>(
      `SELECT home_latitude, home_longitude, home_radius_meters FROM accounts WHERE id = $1`,
      [ctx.accountId],
    ),
    exec.query<Segment>(
      `SELECT s.id, s.kind, s.started_at, s.ended_at, s.place_label, s.zone, s.latitude, s.longitude,
              s.distance_meters, s.is_likely_noise, s.stop_reason, vh.nickname AS vehicle
         FROM location_segments s
         LEFT JOIN vehicles vh ON vh.id = s.vehicle_id AND vh.account_id = s.account_id
        WHERE s.account_id = $1 AND s.segment_date BETWEEN $2::date AND $3::date
          AND s.status <> 'dismissed'
        ORDER BY s.started_at`,
      [ctx.accountId, from, to],
    ),
    exec.query<Property>(
      `SELECT p.id, p.address, c.name AS client_name, p.latitude, p.longitude, p.geofence_radius_feet
         FROM properties p LEFT JOIN clients c ON c.id = p.client_id AND c.account_id = p.account_id
        WHERE p.account_id = $1`,
      [ctx.accountId],
    ),
    exec.query<{ started_at: Date | string | null; ended_at: Date | string | null; miles: string | null; status: string; vehicle: string | null }>(
      `SELECT vs.started_at, vs.ended_at, vs.miles, vs.status, vh.nickname AS vehicle
         FROM vehicle_sessions vs LEFT JOIN vehicles vh ON vh.id = vs.vehicle_id AND vh.account_id = vs.account_id
        WHERE vs.account_id = $1 AND vs.session_date BETWEEN $2::date AND $3::date
        ORDER BY vs.started_at NULLS LAST`,
      [ctx.accountId, from, to],
    ),
    exec.query<Visit>(
      `SELECT v.id, v.status, v.visit_type, v.scheduled_start, v.scheduled_end, v.arrived_at, v.completed_at,
              v.job_id, j.title AS job_title, c.name AS client_name, j.property_id, p.address
         FROM visits v
         JOIN jobs j ON j.id = v.job_id AND j.account_id = v.account_id
         LEFT JOIN clients c ON c.id = j.client_id AND c.account_id = j.account_id
         LEFT JOIN properties p ON p.id = j.property_id AND p.account_id = j.account_id
        WHERE v.account_id = $1
          AND timezone($4, COALESCE(v.arrived_at, v.scheduled_start, v.completed_at))::date BETWEEN $2::date AND $3::date
        ORDER BY COALESCE(v.arrived_at, v.scheduled_start)`,
      [ctx.accountId, from, to, BUSINESS_TIMEZONE],
    ),
  ]);

  const h = home.rows[0];
  const fence: HomeFence | null =
    h?.home_latitude != null && h?.home_longitude != null
      ? { latitude: h.home_latitude, longitude: h.home_longitude, radiusMeters: h.home_radius_meters ?? undefined }
      : null;

  const byAddress = new Map<string, Property[]>();
  for (const p of properties.rows) {
    const k = addressKey(p.address);
    if (k) byAddress.set(k, [...(byAddress.get(k) ?? []), p]);
  }

  // The property a stop was at: the nearest geocoded one within NEAR_METERS,
  // else the one whose house number and street match the stop's address.
  const nearest = (lat: number | null, lng: number | null, label: string | null) => {
    let best: { p: Property; d: number } | null = null;
    if (lat != null && lng != null) {
      for (const p of properties.rows) {
        if (p.latitude == null || p.longitude == null) continue;
        const d = haversineMeters({ latitude: lat, longitude: lng }, { latitude: p.latitude, longitude: p.longitude });
        if (!best || d < best.d) best = { p, d };
      }
    }
    if (best && best.d <= NEAR_METERS) {
      return {
        property_id: best.p.id,
        address: best.p.address,
        client_name: best.p.client_name,
        matched_by: "location" as const,
        distance_meters: Math.round(best.d),
        inside_geofence: best.d <= geofenceMeters(best.p.geofence_radius_feet),
      };
    }
    const k = addressKey(label);
    const same = k ? byAddress.get(k) : undefined;
    if (same?.length === 1) {
      return { property_id: same[0].id, address: same[0].address, client_name: same[0].client_name, matched_by: "address" as const };
    }
    return null;
  };

  let hidden = 0;
  const timeline = [];
  for (const s of segments.rows) {
    if (isPrivateLocation(s.zone, s.place_label, { latitude: s.latitude, longitude: s.longitude, home: fence })) {
      hidden++;
      continue;
    }
    if (s.kind === "drive" && !a.include_drives) continue;
    if (s.kind === "stop" && s.is_likely_noise && !a.include_noise) continue;
    timeline.push({
      kind: s.kind,
      started_at: iso(s.started_at),
      ended_at: iso(s.ended_at),
      minutes: minutes(s.started_at, s.ended_at),
      ...(s.kind === "drive"
        ? { miles: s.distance_meters == null ? null : Math.round((s.distance_meters / 1609.344) * 10) / 10 }
        : { place: s.place_label, near: nearest(s.latitude, s.longitude, s.place_label), ...(s.stop_reason ? { stop_reason: s.stop_reason } : {}) }),
      vehicle: s.vehicle,
      ...(s.is_likely_noise ? { likely_noise: true } : {}),
    });
  }

  const out: Record<string, unknown> = {
    from,
    to,
    timezone: BUSINESS_TIMEZONE,
    timeline,
    ...(hidden ? { hidden_private_segments: hidden } : {}),
    vehicle_sessions: sessions.rows.map((r) => ({ ...r, started_at: iso(r.started_at), ended_at: iso(r.ended_at), miles: r.miles == null ? null : Number(r.miles) })),
    visits: visits.rows.map((v) => ({
      visit_id: v.id, status: v.status, visit_type: v.visit_type, job_id: v.job_id, job_title: v.job_title,
      client_name: v.client_name, property_id: v.property_id, address: v.address,
      scheduled_start: iso(v.scheduled_start), scheduled_end: iso(v.scheduled_end),
      arrived_at: iso(v.arrived_at), departed_at: iso(v.completed_at),
    })),
  };

  if (visit) {
    // Only the visit's own business day, even when a wider range was asked for.
    const dayOf = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIMEZONE }).format(new Date(iso));
    const atProperty = visit.property_id
      ? timeline.filter(
          (t) =>
            t.kind === "stop" &&
            dayOf((t as { started_at: string }).started_at) === visitDay &&
            (t as { near?: { property_id: string } | null }).near?.property_id === visit!.property_id,
        )
      : [];
    out.visit = {
      visit_id: visit.id, status: visit.status, job_title: visit.job_title, client_name: visit.client_name, address: visit.address,
      recorded_arrived_at: iso(visit.arrived_at), recorded_departed_at: iso(visit.completed_at),
    };
    out.suggestion = !visit.property_id
      ? { found: false, why: "The visit's job has no property, so no stop can be matched to it" }
      : atProperty.length === 0
        ? { found: false, why: "No vehicle stop matched this property that day (by location or street address); check the timeline, or the van wasn't tracked" }
        : {
            found: true,
            arrived_at: atProperty[0].started_at,
            departed_at: atProperty[atProperty.length - 1].ended_at,
            stops: atProperty.length,
            note:
              (atProperty.length > 1 ? "Several stops at this property: arrival is the first, departure the last. " : "") +
              "Vehicle times: when the van stopped and left, not when work started. Use reassign_visit to record them.",
          };
  }
  return out;
}

const tool: ToolModule = {
  name: "get_vehicle_history",
  title: "Vehicle history",
  description:
    "The van's tracked stops and drives for a day (or up to 14 days): when it stopped and left, for how long, miles driven, and the customer property each stop was at (the nearest mapped property within 400 m, else the one with the same house number and street). Also the day's van sessions and visits with their recorded arrival and departure. Given a visit_id, suggests the actual arrival and departure from the stops at that visit's property. Home and private places are left out.",
  inputShape,
  annotations: READ_ONLY,
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
