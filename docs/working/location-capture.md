# Location Capture — ingest contract (TASK-024)

Passive, location-based activity capture. The installed PWA cannot do background
geolocation. After cutover, the business phone app
([dovetails-phone](https://github.com/byesaw13/dovetails-phone) 1.2.0) is the
location source. Home Assistant Companion remains the rollback
path. Events are reduced into **stop / drive segments** that the owner labels
into the activity ledger later. Segments are provisional and never touch
`activity_entries` / profitability until labelled.

This document is the **ingest contract**. The HA-side automation and the
label-it timeline UI are tracked as later slices of TASK-024.

## Pipeline

```
Dovetails Phone (byesaw13/dovetails-phone 1.2.0)
  → POST /api/internal/phone/location  (phone-app key, not LOCATION_INTERNAL_KEY)
    → location_events (raw, append-only)
    → reducer → location_segments (stop/drive, provisional)
      → [later] owner labels a segment → activity_entries row

Previous path, used again only if location is rolled back:
Home Assistant Companion
  → HA automation
    → POST /api/internal/location  (x-api-key: $LOCATION_INTERNAL_KEY)
      → same location_events and reducer
```

## Phone source (after cutover)

The phone posts only these kinds, to `POST /api/internal/phone/location` (the
phone-app key, not `LOCATION_INTERNAL_KEY`):

- `vehicle_connect` and `vehicle_disconnect` for the two truck radios: RAM
  `00:22:A0:A6:49:0D`, GMC `30:C3:D9:19:1E:C3`. Bluetooth ACL on the phone. No
  Bluetooth scan. Connect opens a drive. A disconnect opens the parked stop only
  when that event includes coordinates. Without coordinates, the stop waits for
  a later `location_update`.
- `location_update` from the phone's GPS. A fix coarser than 50 meters is not
  sent. The first accurate fix is sent. After that: at least 15 seconds, then
  either 40 meters moved, or 60 seconds and 15 meters.

The phone does not send `activity_change`, `zone_enter`, `zone_leave`, or a
street address.

The server forces `device_id` to `dovetails-phone`. The client cannot set
person, device_id, or external_id.

Mode env `PHONE_LOCATION` on the web process:

- Unset, empty, or anything other than the two modes below: `off`. The route
  returns `{ ok: true, recorded: "off" }` and writes nothing.
- `shadow`: inserts `location_events` with `external_id` `shadow:<phone event
  id>`, skips the reducer, returns `{ ok: true, recorded: "shadow" }`.
- `live`: the same reducer as Home Assistant, using the phone event id (no
  `shadow:` prefix) and `device_id` `dovetails-phone`.

The `shadow:` prefix matters: a later live post of the same phone id is not
treated as a duplicate.

Do not run Home Assistant and the phone into the reducer on the same day.
Shadow is the overlap mode. Live means the nine automations under **HA-side
setup** are off.

A `location_update` is not stored when there is no open mileage session: it
returns `{ ok: true, ignored: "no_active_workday" }`; shadow does not skip that
gate, and a truck connect still records.

Before `live`, `LOCATION_PERSON_MAP` must include
`"dovetails-phone": "<the same users.id already used for person.nick>"`. If
that key is missing, the drive still records and clock-in is skipped.

`POST /api/internal/location` is the previous path. It is used again only if
location is rolled back.

## Endpoint

`POST /api/internal/location`

- Auth: header `x-api-key: <LOCATION_INTERNAL_KEY>` (set in the FSM env; see
  `infra/garonhome.env.example`). 401 on mismatch.
- Body (JSON):

  | field | type | notes |
  | --- | --- | --- |
  | `kind` | enum | `zone_enter` \| `zone_leave` \| `location_update` \| `activity_change` |
  | `occurred_at` | ISO-8601 | optional; defaults to server now |
  | `zone` | string | HA zone name for `zone_*` events (e.g. `home`, `Ferguson`) |
  | `latitude` / `longitude` | number | optional |
  | `geocoded_address` | string | optional; reverse-geocoded address of a stop |
  | `detected_activity` | enum | `still` \| `walking` \| `running` \| `in_vehicle` \| `cycling` \| `unknown` |
  | `external_id` | string | optional idempotency key (HA retries are de-duped) |
  | `person` | string | optional HA person entity (e.g. `person.nick`) for multi-tech stamp |
  | `device_id` | string | optional device label; same map as `person` |

- Response: `{ ok, current_segment_id, opened, closed, arrival_prompt? }` (or `{ duplicate: true }`).

### Multi-tech person map (thin)

Env `LOCATION_PERSON_MAP` = JSON object mapping lowercase person/device keys to
`users.id` UUIDs, e.g. `{"person.nick":"<uuid>","nick":"<uuid>"}`.

Used only to choose **who** auto-stamps visit presence. Does **not** re-partition
segments per user (that is a later platform change).

Resolution order for auto stamp user: mapped person/device → visit
`assigned_user_id` → **skip stamp** (no first-owner fallback).

### Auto presence stamp (E4)

When a stop creates a candidate linked to a same-day scheduled visit, ingest may
walk the visit to arrived/in_progress and stamp `arrived_at` **only if**
`shouldAutoStampPresence` passes (workday open, confidence ≥ 70, distance
proven, scheduled today, resolved userId). **Never** auto-completes the visit
and **never** writes billable activity — human confirm owns labor.

### arrival_prompt (optional)

When a closed stop creates a **live-eligible** pending `visit_candidate`, the
response may include:

```json
{
  "arrival_prompt": {
    "candidate_id": "uuid",
    "property_label": "68 Claremont",
    "wo_title": "Kitchen refresh",
    "wo_resolution": "clear",
    "deep_link": "/app/my-work?proposal=uuid",
    "confidence": 92
  }
}
```

**HA Companion checklist (field day):**

1. Automation triggers on successful FSM location POST when body has `arrival_prompt`.
2. Notification title/body use `property_label` / `wo_title`.
3. Action opens `deep_link` (My Work with `?proposal=`).
4. After notify, call `POST /api/internal/arrival-prompt` with
   `{ "candidate_id", "action": "prompted" }` so `live_prompted_at` is set once.
5. Optionally send `person` (or `device_id`) on every location event so multi-tech
   stamp identity works with `LOCATION_PERSON_MAP`.

HA automation: if `arrival_prompt` is present, send a Companion notification
with that deep link, then ack:

`POST /api/internal/arrival-prompt`  
Header: `x-api-key: $LOCATION_INTERNAL_KEY`  
Body: `{ "candidate_id": "uuid", "action": "prompted" }`

This stamps `visit_candidates.live_prompted_at` so the tech is only interrupted once.

### Example payloads

```jsonc
// Left home → start of a drive
{ "kind": "zone_leave", "zone": "home", "occurred_at": "2026-06-19T08:00:00Z", "external_id": "ha-1029" }

// Arrived at the supply house → a stop (auto-suggests material_run)
{ "kind": "zone_enter", "zone": "Ferguson", "occurred_at": "2026-06-19T08:20:00Z", "external_id": "ha-1030" }

// Stopped moving at a customer with no zone → a stop (owner labels it)
{ "kind": "activity_change", "detected_activity": "still",
  "geocoded_address": "14 Oak St", "latitude": 42.1, "longitude": -71.2,
  "occurred_at": "2026-06-19T09:05:00Z", "external_id": "ha-1041" }
```

## Reading segments

`GET /api/v1/activities/segments[?date=YYYY-MM-DD]` (authenticated owner session)
→ that day's stop/drive segments oldest-first plus the open one (defaults to
today). Dismissed segments hidden.

## Labelling segments → the ledger (slice 2)

`PATCH /api/v1/activities/segments/{id}`:

- `{ "action": "confirm", "activity_type": "material_run", "entity_type"?, "entity_id"?, "note"? }`
  → inserts an `activity_entries` row (`source = 'backfill'`) spanning the
  segment's start/end, links it back (`status = 'confirmed'`,
  `activity_entry_id`). Idempotent; rejects a still-open segment with 409 so it
  never collides with the live "one active entry" invariant.
- `{ "action": "dismiss" }` → hides the segment; nothing reaches the ledger.

UI: the **Captured locations** panel on `/app/timeline` (and its day picker)
lists provisional segments with a one-tap activity assignment + Confirm/Dismiss,
and shows confirmed ones as logged. Provisional segments never affect
profitability until confirmed.

## Drive → mileage (TASK-025 slice 1)

A **drive** segment can be logged as a mileage session instead of an activity:

`PATCH /api/v1/activities/segments/{id}` with
`{ "action": "log_trip", "vehicle_id": "...", "miles": 12.4, "note"? }` →
inserts a `vehicle_sessions` row (miles-only; no odometer needed), links it back
(`vehicle_session_id`, `status = 'confirmed'`), and attributes the drive to that
vehicle. Idempotent; rejects non-drive / still-open segments.

Distance is estimated from GPS: when a drive closes, the ingest stores a
straight-line `distance_meters` (great-circle from the drive's start point to
where it ended), surfaced as `estimated_miles`. It's an **estimate the owner
confirms/edits** before it writes. In the panel, drive rows show a **vehicle
picker** (defaults to the vehicle flagged `is_default`) + the **editable miles**
(pre-filled from the estimate) + **Log trip**.

Migration 115 adds `location_segments.{distance_meters, vehicle_id,
vehicle_session_id}` and `vehicles.{bluetooth_id, is_default}`. Geo helpers:
`packages/domain/src/geo.ts`.

## Bluetooth-triggered, vehicle-aware capture (TASK-025 slice 2)

The business phone produces `vehicle_connect` / `vehicle_disconnect` (Bluetooth
ACL on the phone; no Bluetooth scan). Those events carry `vehicle_bluetooth`
(the car-stereo MAC); the ingest resolves it against `vehicles.bluetooth_id`
and **opens a vehicle-tagged drive** on connect, and on disconnect closes that
drive. The parked stop opens only when that disconnect includes coordinates.
Without coordinates, the stop waits for a later `location_update`. So a logged
trip auto-attributes to the right truck — the timeline pre-selects it. Home
Assistant posts the same kinds only if location is rolled back.

- Map each vehicle's Bluetooth + default in **Vehicles** (`/app/mileage/vehicles`):
  RAM `00:22:A0:A6:49:0D`, GMC Acadia `30:C3:D9:19:1E:C3`; mark the RAM default.
  Match is tolerant of a stored `"MAC (Name)"` string. The Pathfinder has no BT —
  its drives fall back to the default vehicle, owner-reassignable.
- Distance now **accumulates** great-circle legs over the GPS points captured
  during the drive (phone `location_update` posts after cutover; the Home
  Assistant drive-point automation is the previous path), instead of a single
  straight line. Still owner-confirmed.
- HA: `rest_command` gains `vehicle_bluetooth`; four automations
  (RAM/GMC × connect/disconnect) watch `connected_paired_devices`, plus a
  drive-GPS-point automation. See `ha-location-capture.yaml`. After cutover
  those automations are off. They are part of the nine named under **HA-side
  setup**. Do not delete them from `automations.yaml`.

## Segmentation rules (reducer)

Pure, unit-tested in `apps/web/lib/location/segments.test.ts`. At most one open
segment at a time:

- `zone_enter` → close any open, open a **stop** (label = zone). Same-zone re-entry is a no-op.
- `zone_leave` → close the open stop, open a **drive**. No-op if already driving.
- `activity_change`:
  - `in_vehicle` → ensure a **drive** is open.
  - `still` → close an open drive, open a **stop** here (address fills in via `location_update`).
  - other → no transition.
- `vehicle_disconnect` → close the open drive and, when the event includes
  coordinates, open the parked stop immediately. Without coordinates, the stop
  waits for a later `location_update`.
- `location_update` → enrich an open stop that is missing its address/coords.
  If no segment is open because a drive just closed, open a stop from the
  location update.

Activity suggestion: drives → `travel`; stops at a recognized supply-house zone →
`material_run`; everything else → none (the owner assigns it, e.g. `job_work` at
a customer address). Zone→activity rules live in `packages/domain/src/location.ts`.
The reducer also normalizes common address/zone text into readable labels such
as Home Depot, Ferguson, Transfer station, Hardware store, Gas stop, and Home.

## HA-side setup (slice 3)

This is the previous path. After cutover the phone is the location source
(`PHONE_LOCATION=live`) and these nine automations are off. Do not delete them
from `automations.yaml`. Off is the rollback. Leave `fsm_day_review_push_schedule`
on. Leave house automations on.

- `fsm_location_zone_transition`
- `fsm_location_activity_change`
- `fsm_vehicle_connect_ram`
- `fsm_vehicle_disconnect_ram`
- `fsm_vehicle_connect_gmc`
- `fsm_vehicle_disconnect_gmc`
- `fsm_location_drive_point`
- `fsm_location_geocode_update`
- `fsm_start_day_prompt_ram`

Location rollback: set `PHONE_LOCATION=off`, recreate the web container, turn
those nine automations back on. Segments already written stay. The next truck
connect comes from Home Assistant again. The Companion app setup later in this
section is that rollback path.

The HA wiring is a direct `rest_command` → FSM ingest (no n8n hop needed; the
endpoint is idempotent). Canonical config: **`ha-location-capture.yaml`** in this
folder. On the garonhome box it is installed across the HA include files
(`rest_commands.yaml`, `automations.yaml`) + `secrets.yaml`, and routes over the
LAN via NPM (`http://fsm.garonhome.local`).

Entities used (Nick's Samsung S25 Ultra):
- `device_tracker.nick_s_s25` — zone presence (zone enter/leave).
- `sensor.nick_s_s25_ultra_detected_activity` — `in_vehicle` / `still` transitions.
- `sensor.nick_s_s25_ultra_geocoded_location` — reverse-geocoded stop address.
- `sensor.nick_s_s25_ultra_bluetooth_connection` — vehicle connect/disconnect.

Installed automations (off after cutover; on again only for location rollback)
cover **zone transition** (enter/leave), **detected
activity change** (filtered to `in_vehicle`/`still`), vehicle Bluetooth
connect/disconnect, drive GPS points, and still-only geocode enrichment. Vehicle
disconnect posts the current address and then sends a delayed `location_update`
45 seconds later so the stop label can settle after parking.

One-time phone setup for the rollback path (Android Companion app): enable the
**Background location**, **Detected activity**, and **Geocoded location** sensors
and grant "Always" location permission. Add an HA **zone** for each regular supply house (Home
already exists). Zones are optional — the activity-change feed captures arbitrary
customer stops too; zones just make recurring places self-label.

After editing the HA YAML, reload via Developer Tools → YAML → "REST Commands"
and "Automations" (no full restart needed).

> **Live requirement:** the `/api/internal/location` route ships in the FSM app
> build, so the app must be deployed from `main` (slices 1–2) for the endpoint to
> exist. The shared secret is `LOCATION_INTERNAL_KEY` in the FSM env, mirrored as
> `fsm_location_internal_key` in HA `secrets.yaml`.

## Place lookups and the start-day push (TASK-276, 2026-12)

The Dovetails Phone app now sends truck connects and GPS. The Home Assistant truck automations (RAM/GMC connect, GPS points, geocode, start-day prompt) are switched off. Two of their jobs now run in the app:

- **Start-day push.** Location ingest claims one push per business day on the first `vehicle_connect` of a known vehicle (`business_days.start_prompted_at`) and sends it after commit. `/api/internal/start-day-prompt` is kept for Home Assistant but is no longer called.
- **Addresses and business names.** The worker calls `POST /api/internal/place-sync` once a minute. It:
  - looks up a map point for properties with no point (Nominatim, house-level only, `coordinate_source = 'geocoded'`);
  - looks up the street address and nearby business for each stop of 3+ minutes (Nominatim reverse, then Overpass within 120 m).

  Results are stored, so nothing is asked twice. Home, zone and private stops are never sent out. A confirmed visit always replaces a map point. To switch to Google, replace `apps/web/lib/places/osm.ts`.
