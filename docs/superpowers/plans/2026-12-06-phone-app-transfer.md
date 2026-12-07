# Dovetails Phone transfer

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The business phone sends customer texts, calls, truck Bluetooth, and GPS itself, and Home Assistant stops being the location bridge.

The phone client has since moved to [byesaw13/dovetails-phone](https://github.com/byesaw13/dovetails-phone). The server routes stayed in this repo. Paths below that say `apps/android` are the tree as it was when this plan was written.

**Architecture:** Texts and calls already have a path (`apps/android` → `/api/internal/phone/*`). Truck connect, truck disconnect, and coordinate fixes use that same phone key and the location ingest that Home Assistant uses today (`POST /api/internal/location`). The server, not the phone, decides whether a location post is ignored, stored for comparison, or applied to the one open segment. Home Assistant location automations stay in the YAML and are switched off only at cutover, so rollback is turning them back on.

**Tech Stack:** Kotlin on the existing app (`minSdk` 26, `targetSdk` 35), Next.js route handlers, the existing location reducer. No new database table. No activity-recognition library.

---

## What moves, and what stays

| Now | After | Why it gets better |
|---|---|---|
| SMS Gateway app + n8n webhook `sms-business` | Dovetails Phone outbox, already built | Direct on the business SIM. A queued text is pulled about every 20 seconds. Picture texts and texts typed in Messages are logged. Calls are logged. Production is still `SMS_TRANSPORT=gateway`. |
| HA Companion Bluetooth list for RAM `00:22:A0:A6:49:0D` and GMC `30:C3:D9:19:1E:C3` | `ACTION_ACL_CONNECTED` / `ACTION_ACL_DISCONNECTED` in the phone app | The radio connect is the event. Home Assistant only notices when its connected-device list changes. `vehicle_connect` already starts the day. `vehicle_disconnect` with a coordinate already opens the stop and the "You're on site" prompt. |
| HA Companion GPS, activity sensor, and street-address triggers | Coordinate fixes from the phone, posted as `location_update` | Home Assistant waits 90 seconds to call you stopped, sends a drive point once a minute only after it already believes you are in a vehicle, and splits stops when the street name flips (2 Ash vs 4 Ash). The server already decides the stop from coordinates and the property fence. |
| Nine Home Assistant automations listed under Cutover | Left in `automations.yaml`, turned off | Rollback is one switch. |

Stays in Home Assistant: lights, motion, the stove, the porch, the sign, WLED, and Ranay and Kaley on the household map. Docker, Watchtower, and the 10pm house summary go straight to ntfy in a separate change. This plan does not touch them. The 8pm day-review push already calls ai-fsm directly. Owner nudges already use web push.

Do not send `activity_change`, `zone_enter`, `zone_leave`, or a street address. `in_vehicle` while a stop is open is ignored on purpose (`apps/web/lib/location/segments.ts`, TASK-150: 4 Ash sat "in a vehicle" for an hour and opened a fake drive). Bluetooth is the leave signal. A `location_update` during an open drive is stored and does not move the segment. That is the current reducer. Do not change it in this plan.

Do not run Home Assistant and the phone into the reducer on the same day. There is one open segment per account. Two writers split stops.

## File map

- `apps/web/lib/location/phone-gate.ts` — reads `PHONE_LOCATION` (`off`, `shadow`, `live`). Pure.
- `apps/web/lib/location/ingest-event.ts` — the current body of `POST /api/internal/location`, plus a `recordOnly` exit after the raw insert.
- `apps/web/app/api/internal/location/route.ts` — auth with `LOCATION_INTERNAL_KEY`, then `ingestLocationEvent`. Behavior unchanged for Home Assistant.
- `apps/web/app/api/internal/phone/location/route.ts` — auth with `PHONE_APP_KEY`. Forces `device_id` to `dovetails-phone`. `off` writes nothing. `shadow` writes the raw row and skips the reducer. `live` runs the reducer.
- `apps/android/.../Logic.kt` — which Bluetooth MAC matters, and which GPS fix is worth sending. JVM-tested.
- `apps/android/.../BluetoothWatcher.kt` — ACL connect and disconnect for those two radios. Registered on the existing phone service.
- `apps/android/.../LocationService.kt` — separate foreground service, type `location`. Not started from boot unless background location is already granted.
- `apps/android/app/src/main/AndroidManifest.xml`, `MainActivity.kt`, `SyncEngine.kt`, `Store.kt` — permissions, the setup step, and the same offline queue texts already use.

## Transfer 0 — texts and calls (no new code)

Do this before any location work. The app is not useful as a location source until it is the phone you already trust.

- [ ] **Step 1: Confirm the server key and leave the gateway in place**

In `/opt/business/ai-fsm/env/.env`, `PHONE_APP_KEY` must be set and `SMS_TRANSPORT` must still be `gateway`. Deploy if migration 223 is not on production yet (`phone_outbox`, `phone_devices`). Do not change `SMS_TRANSPORT` in this step.

- [ ] **Step 2: Install one signed build**

`versionCode` is 2, `versionName` is `1.1.0`. Install the release APK signed with the keystore in the GitHub secret `DOVETAILS_PHONE_KEYSTORE_B64`. A debug APK from a different CI run is signed with a throwaway key and cannot be updated in place. On the Samsung: Settings → Apps → Dovetails Phone → Battery → Unrestricted.

- [ ] **Step 3: Pair and prove the read path**

In the app, enter `https://app.mydovetails.com` and the phone key, pick the business SIM, allow texts, calls, and notifications, allow background running, then Save and connect. From a number that is a customer, miss a call and send a text. The customer page shows the call and the text. Needs Attention shows Call back. Call back, and Call back clears.

- [ ] **Step 4: Flip outbound texts**

Set `SMS_TRANSPORT=phone_app` and recreate the web container. Send On the way from a visit. It is pulled within about 20 seconds and the customer page shows sent or delivered. In the SMS Gateway app, turn off the webhooks. Leaving both on logs the same text twice.

- [ ] **Step 5: Rollback, if this step fails**

Set `SMS_TRANSPORT=gateway`, recreate web, turn the gateway webhooks back on. Rows already in `phone_outbox` are not moved. They expire after 2 hours.

## Task 1: Phone location gate

**Files:**
- Create: `apps/web/lib/location/phone-gate.ts`
- Test: `apps/web/lib/location/__tests__/phone-gate.unit.test.ts`

The unset value is `off`, so deploying the route cannot write location before cutover.

- [ ] **Step 1: Write the failing test**

```typescript
import { describe, expect, it } from "vitest";
import { phoneLocationMode } from "../phone-gate";

describe("phoneLocationMode", () => {
  it("is off unless the env is shadow or live", () => {
    expect(phoneLocationMode(undefined)).toBe("off");
    expect(phoneLocationMode("")).toBe("off");
    expect(phoneLocationMode("nope")).toBe("off");
    expect(phoneLocationMode("shadow")).toBe("shadow");
    expect(phoneLocationMode("LIVE")).toBe("live");
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `pnpm exec vitest run apps/web/lib/location/__tests__/phone-gate.unit.test.ts`

Expected: FAIL, `phoneLocationMode` is not defined.

- [ ] **Step 3: Implement**

```typescript
export type PhoneLocationMode = "off" | "shadow" | "live";

export function phoneLocationMode(raw: string | undefined): PhoneLocationMode {
  const value = raw?.trim().toLowerCase();
  if (value === "shadow" || value === "live") return value;
  return "off";
}
```

- [ ] **Step 4: Run the test**

Run: `pnpm exec vitest run apps/web/lib/location/__tests__/phone-gate.unit.test.ts`

Expected: PASS.

## Task 2: Record-only exit on the existing ingest

**Files:**
- Create: `apps/web/lib/location/ingest-event.ts`
- Modify: `apps/web/app/api/internal/location/route.ts`
- Test: the existing location route tests must still pass. Add one test that `recordOnly` inserts and does not open a segment.

Move the body of `POST` into `ingestLocationEvent(body, opts)` without changing Home Assistant's behavior. `route.ts` keeps the `LOCATION_INTERNAL_KEY` check and then calls `ingestLocationEvent(body)`.

`opts.recordOnly` is set only by the phone route. After the existing duplicate check and the `INSERT INTO location_events`, and before vehicle resolution and the reducer:

```typescript
if (opts.recordOnly) {
  await client.query("COMMIT");
  return NextResponse.json({ ok: true, recorded: "shadow" });
}
```

`ingestLocationEvent` takes the fields the location schema already accepts, plus `recordOnly`. It does not read a client-supplied mode. The phone route adds `source: "phone"` and `mode` onto the JSON stored in `location_events.raw`. `external_id` for a shadow row is `shadow:` plus the phone's id, so a later live post of the same id is not treated as a duplicate.

A Home Assistant post never sets `recordOnly`. Its response stays `{ ok, current_segment_id, opened, closed, arrival_prompt? }`.

- [ ] **Step 1: Move the handler and add the branch.** Run the existing location unit tests.

Run: `pnpm exec vitest run apps/web/app/api/internal/location apps/web/lib/location`

Expected: PASS, including a new assertion that `recordOnly` returns `recorded: "shadow"` and does not call the reducer.

## Task 3: `POST /api/internal/phone/location`

**Files:**
- Create: `apps/web/app/api/internal/phone/location/route.ts`
- Test: `apps/web/app/api/internal/phone/__tests__/phone-location.unit.test.ts`

Accept one event, the same fields the location schema already allows, except the client does not choose the mode and does not send `person`:

```typescript
const bodySchema = z.object({
  id: z.string().min(1).max(200),
  kind: z.enum(["vehicle_connect", "vehicle_disconnect", "location_update"]),
  occurred_at: z.string().datetime({ offset: true }),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
  vehicle_bluetooth: z.string().max(120).nullish(),
}).superRefine((value, ctx) => {
  const isVehicle = value.kind === "vehicle_connect" || value.kind === "vehicle_disconnect";
  if (isVehicle && !value.vehicle_bluetooth) {
    ctx.addIssue({ code: "custom", message: "vehicle_bluetooth required", path: ["vehicle_bluetooth"] });
  }
  if (value.kind === "location_update" && (value.latitude == null || value.longitude == null)) {
    ctx.addIssue({ code: "custom", message: "coordinates required", path: ["latitude"] });
  }
});
```

Handler:

```typescript
export async function POST(req: NextRequest) {
  if (!phoneAppAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const read = await readJsonCapped(req, 16 * 1024);
  if (!read.ok && read.status === 413) {
    return NextResponse.json({ error: "Request too large" }, { status: 413 });
  }
  const parsed = bodySchema.safeParse(read.ok ? read.value : null);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed" }, { status: 400 });
  }
  const mode = phoneLocationMode(process.env.PHONE_LOCATION);
  if (mode === "off") {
    return NextResponse.json({ ok: true, recorded: "off" });
  }
  const event = parsed.data;
  return ingestLocationEvent(
    {
      kind: event.kind,
      occurred_at: event.occurred_at,
      latitude: event.latitude ?? null,
      longitude: event.longitude ?? null,
      vehicle_bluetooth: event.vehicle_bluetooth ?? null,
      device_id: "dovetails-phone",
      external_id: mode === "shadow" ? `shadow:${event.id}` : event.id,
    },
    { recordOnly: mode === "shadow", source: "phone", mode },
  );
}
```

`device_id: "dovetails-phone"` is how start-day finds the owner. `LOCATION_PERSON_MAP` must contain that key before live mode. Until it does, a live `vehicle_connect` still records the drive and skips clock-in. That skip already exists. Do not invent a second start-day path.

- [ ] **Step 1: Write the route test.** Wrong key is 401. `PHONE_LOCATION` unset returns `{ recorded: "off" }` and does not call `ingestLocationEvent`. `shadow` calls it with `recordOnly: true` and `external_id` `shadow:<id>`. `live` calls it with `recordOnly: false` and the phone's id. A `vehicle_connect` without `vehicle_bluetooth` is 400. A `location_update` without coordinates is 400.

- [ ] **Step 2: Run it, then implement, then run it again.**

Run: `pnpm exec vitest run apps/web/app/api/internal/phone/__tests__/phone-location.unit.test.ts`

## Task 4: Pure phone decisions

**Files:**
- Modify: `apps/android/app/src/main/java/services/dovetails/phone/Logic.kt`
- Test: `apps/android/app/src/test/java/services/dovetails/phone/LogicTest.kt`

The radios are the same two Home Assistant automations use.

```kotlin
val TRUCK_RADIOS = setOf("00:22:A0:A6:49:0D", "30:C3:D9:19:1E:C3")

fun vehicleEventKind(mac: String?, connected: Boolean): String? {
    val key = mac?.trim()?.uppercase() ?: return null
    if (key !in TRUCK_RADIOS) return null
    return if (connected) "vehicle_connect" else "vehicle_disconnect"
}

data class Fix(val lat: Double, val lng: Double, val timeMs: Long, val accuracyM: Float)

/** 40 m matches the server stop anchor. A coarse fix is dropped. */
fun shouldSendFix(previous: Fix?, next: Fix, movedMeters: Double): Boolean {
    if (next.accuracyM > 50f) return false
    if (previous == null) return true
    val elapsed = next.timeMs - previous.timeMs
    if (elapsed < 15_000L) return false
    if (movedMeters >= 40.0) return true
    return elapsed >= 60_000L && movedMeters >= 15.0
}
```

- [ ] **Step 1: Add tests.** A headphone MAC returns null. The RAM MAC returns `vehicle_connect` and `vehicle_disconnect`. Lowercase MAC still matches. Accuracy 80 m is not sent. The first accurate fix is sent. A fix 10 seconds later is not. A fix 20 seconds later and 40 m away is. A fix 60 seconds later and 15 m away is. A fix 60 seconds later and 5 m away is not.

- [ ] **Step 2: Run the JVM tests.**

Run: `cd apps/android && ./gradlew test`

Expected: PASS.

## Task 5: Queue and upload

**Files:**
- Modify: `apps/android/app/src/main/java/services/dovetails/phone/Store.kt` (reuse `addEvent` / `dueEvents`; kind `location`)
- Modify: `apps/android/app/src/main/java/services/dovetails/phone/SyncEngine.kt`

A Bluetooth edge or a fix is written to the local queue first, then the existing pass uploads it. The checkpoint moves only after the server answers 200. The server answers 200 for `off` and `shadow` too, so the queue drains during the week before cutover and does not dump a day of shadow events into the live reducer later. Each upload is one POST to `/api/internal/phone/location` with the stored JSON. `id` is `Logic.eventId(deviceId, kind, 0, timeMs)`.

`SyncEngine.run` gains a step `uploadBatch` for kind `location` and path `/api/internal/phone/location`, one event per request, same retry backoff as texts.

- [ ] **Step 1: Upload a queued connect and delete it when the server returns 200.** Leave it queued when the server returns 500. Cover this with a JVM test of the request JSON built by a pure function:

```kotlin
fun locationBody(id: String, kind: String, timeMs: Long, lat: Double?, lng: Double?, mac: String?): JSONObject =
    JSONObject()
        .put("id", id)
        .put("kind", kind)
        .put("occurred_at", Logic.iso(timeMs))
        .apply {
            if (lat != null && lng != null) {
                put("latitude", lat)
                put("longitude", lng)
            }
            if (mac != null) put("vehicle_bluetooth", mac)
        }
```

`vehicle_disconnect` always includes the last accurate fix when one exists. Without a fix, send the disconnect anyway. The reducer opens the stop on the next `location_update`.

## Task 6: Bluetooth on the phone service

**Files:**
- Create: `apps/android/app/src/main/java/services/dovetails/phone/BluetoothWatcher.kt`
- Modify: `AndroidManifest.xml`, `PhoneService.kt`

Permissions: `BLUETOOTH_CONNECT` (runtime, API 31+). No scan permission. The watcher registers `BluetoothDevice.ACTION_ACL_CONNECTED` and `ACTION_ACL_DISCONNECTED` on `PhoneService`. On each broadcast, `vehicleEventKind(device.address, connected)` either returns null or enqueues one location event with the last fix. Register and unregister with the service. This service stays `specialUse`. Do not add the location type to it. Android 14 throws if a location foreground service starts from the background without background location, and this service is what boot starts.

`MainActivity` asks for `BLUETOOTH_CONNECT` in the existing permission step.

- [ ] **Step 1: Build.** `cd apps/android && ./gradlew assembleDebug`

## Task 7: Location foreground service

**Files:**
- Create: `apps/android/app/src/main/java/services/dovetails/phone/LocationService.kt`
- Modify: `AndroidManifest.xml`, `MainActivity.kt`

Manifest on that service only:

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />

<service
    android:name=".LocationService"
    android:exported="false"
    android:foregroundServiceType="location" />
```

`startForeground` uses `ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION`. Request fine location while the activity is open. After it is granted, send the user to the system page for "Allow all the time". Android will not grant background location in the same dialog, and a `location` foreground service cannot be created from the background without it ([foreground service types](https://developer.android.com/about/versions/14/changes/fgs-types-required)).

Start `LocationService` from `MainActivity` after that grant. `PhoneService`'s existing alarm may start it later only when `ACCESS_BACKGROUND_LOCATION` is already granted. Otherwise the status line says "Location is off until you open the app."

The service requests updates from `LocationManager` (`GPS_PROVIDER` and `FUSED_PROVIDER` when present). No Play Services dependency. On each update, run `shouldSendFix`. Enqueue when it returns true. Minimum time 15 seconds, minimum distance 0. The pure function does the filtering, so the test does not need a device.

Bump `versionCode` to 3 and `versionName` to `1.2.0`.

- [ ] **Step 1: Build the debug APK and the unit tests.**

Run: `cd apps/android && ./gradlew test assembleDebug`

## Task 8: Shadow day, then morning cutover

Deploy Tasks 1–7 with `PHONE_LOCATION` unset. Install the 1.2.0 APK over the signed 1.1.0 build (same keystore). Grant location "Allow all the time" and Bluetooth while the app is on screen. Confirm a truck connect is queued and the server log shows `{ recorded: "off" }`.

- [ ] **Step 1: Shadow one workday.** Set `PHONE_LOCATION=shadow` and recreate web before leaving. Drive the RAM or the GMC. Home Assistant is still the live writer.

Compare after the day:

```sql
SELECT occurred_at, kind, latitude, longitude, external_id
FROM location_events
WHERE external_id LIKE 'shadow:%'
  AND occurred_at > now() - interval '1 day'
ORDER BY occurred_at;
```

Pass means: a `shadow:…vehicle_connect` exists within a few seconds of the Home Assistant `vehicle_connect` for that radio, a matching disconnect exists, and the shadow disconnect has coordinates. A miss means fix the phone before live mode. Do not flip live on a failed shadow day.

- [ ] **Step 2: Add the phone to the person map.** In the production env, `LOCATION_PERSON_MAP` gains `"dovetails-phone": "<owner users.id>"`. The value is the same user id the `person.nick` entry already uses.

- [ ] **Step 3: Cut over before the truck starts.** Set `PHONE_LOCATION=live` and recreate web. Then turn these automations off in Home Assistant. Do not delete them from `automations.yaml`.

- `fsm_location_zone_transition`
- `fsm_location_activity_change`
- `fsm_vehicle_connect_ram`
- `fsm_vehicle_disconnect_ram`
- `fsm_vehicle_connect_gmc`
- `fsm_vehicle_disconnect_gmc`
- `fsm_location_drive_point`
- `fsm_location_geocode_update`
- `fsm_start_day_prompt_ram`

Leave `fsm_day_review_push_schedule` on. Leave every house automation on.

- [ ] **Step 4: Prove one loop.** Connect the truck. The day starts (clock-in, mileage session when the last odometer is known). A drive segment opens. Disconnect in a driveway. A stop opens on that coordinate and the existing arrival push fires when a job matches. The Home Assistant companion notification for "Start your day?" does not also fire.

- [ ] **Step 5: Rollback.** Set `PHONE_LOCATION=off`, recreate web, turn the nine automations back on. Segments already written stay. The next truck connect comes from Home Assistant again.

## Task 9: Docs

**Files:**
- Modify: `docs/working/dovetails-phone-app.md`
- Modify: `docs/working/location-capture.md`

Replace the line that says the Companion app is the location source. State the phone posts `vehicle_connect`, `vehicle_disconnect`, and `location_update`, the mode env, and the nine automations that are off after cutover. Keep the SMS switch steps that are already in the phone doc.

## Out of scope

- House devices, ntfy, Docker health, the nightly house summary.
- `activity_change` from the phone. The reducer treats Bluetooth as ignition and ignores phone `in_vehicle` during a stop.
- A second segment pipeline, Play Services, and street geocoding on the phone.
- iPhone. iOS will not give this app the call log or SMS.
- RCS. Android only lets the messaging app read it. Chat features stay off on the business line.
- Deleting the Home Assistant automations. Off is the rollback.

## Self-review

- SMS transfer is Task 0 and does not depend on location.
- Bluetooth and GPS both end in the one reducer, and only in `live`.
- Shadow ids cannot block the live post of the same event.
- Start-day stays inside `vehicle_connect` (`shouldStartCompanyDayOnEvent`). The Home Assistant prompt automation turns off in the same step, so the phone does not get two "start your day" alerts.
- `location_update` during a drive stays a stored breadcrumb. This plan does not change that.
- The location service is not started from boot unless background location is granted, which is the Android 14 rule for a `location` foreground service.
