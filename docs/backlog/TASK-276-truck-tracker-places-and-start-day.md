# TASK-276: Truck tracker finds customers and stores, and says "start your day" again

Status:
In Progress

Epic:
EPIC-007 Location & Visit Detection

Phase:
Phase 1 (ROADMAP) — Operations Engine Completion (owner-authorized exception, 2026-12-12)

Severity:
High. Since the Dovetails Phone app took over truck Bluetooth and GPS (#809, early Dec 2026) the Home Assistant truck automations were switched off. Two things went with them:
- the "Start your day?" push on truck connect (the connect kept clocking in silently, and a day's mileage log could stay open with no miles);
- the street address on each stop.

Properties only got coordinates from a confirmed visit, so with no stop addresses nothing matched a customer: no arrival prompt, and no suggested visit times. On 2026-12-11 a customer visit recorded no time and was billed from the owner's own times.

Owner request (2026-12-12): "when I used to connect to my truck it would alert me to start the day and enter the mileage but now it doesn't. The tracker also needs to somehow use coordinates from the maps to locate a customer [...] being able to also find things like a store name". Map service: OpenStreetMap first; switch to Google Places if it proves too patchy.

Scope:
- Start-day push from the phone path:
  - On the first truck connect of the business day (a known vehicle, mapped person), send one push.
  - If the day's mileage log was opened from the last odometer: "Day started … mileage started at N (the last reading)." Otherwise: "Start your day? … Tap to enter the truck mileage." There is no screen to correct an open day's starting odometer yet, so the first message does not offer one (follow-up).
  - Claimed once a day with `business_days.start_prompted_at`. The weekend switch is respected. Sent after the ingest transaction commits.
- Customer map points (OpenStreetMap Nominatim):
  - Properties with no point are looked up from their address, as are map-looked-up properties whose address changed since.
  - Only house-level answers are kept (`coordinate_source = 'geocoded'`).
  - A point from a confirmed visit or set by hand is never replaced. A confirmed stop always replaces a map point.
  - A miss is retried after 30 days or when the address changes. A changed address that can't be found drops its old map point.
- Stop places:
  - Each stop of 3+ minutes in the last 30 days gets its street address (Nominatim reverse) and the named business at or near it (Nominatim, then Overpass within 120 m).
  - The label is stored as `place_label` "Business, street, town", and the business alone as `place_name`.
  - Home-fence, zone and private stops are never sent out.
  - `addressKey` now finds the street behind a business name, so house-number matching keeps working.
- Runs a few at a time, once a minute:
  - The worker calls `POST /api/internal/place-sync` (the worker has no internet access).
  - One request a second to Nominatim, one run at a time.
  - A failed lookup marks nothing, so the next run retries it.
- Migration 235 (additive): `properties.geocoded_from`, `properties.geocode_attempted_at`, `location_segments.place_name`, `location_segments.place_lookup_at`, `business_days.start_prompted_at`.

Not in scope (next, to be planned with the owner):
- confirming the day in plain words in the app and through the connector;
- a search box for any customer, job or place on each stop;
- a tool to record or fix a visit's actual time;
- the UTC `session_date` on visit start;
- a way to correct an open day's starting odometer (none exists; the wizard only starts sessions and the session PATCH only sets the end).

Tests:
- `lib/places/osm.test.ts` (house-level only, structured then free text, rate limit, business pick, Overpass fallback);
- `lib/my-day/start-day-prompt.test.ts` (once a day, weekend switch, message);
- `visit-matching.test.ts` (confirmed stop replaces map point);
- `vehicle-history.test.ts` (business-name labels);
- `services/worker/src/place-sync.test.ts`.

Checked by hand against a throwaway Postgres with all migrations and live against OpenStreetMap.
