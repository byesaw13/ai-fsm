# Dovetails Phone: setup and switch-over (TASK-260)

Our own Android app on the business phone. It replaces the SMS Gateway app.
Code: [byesaw13/dovetails-phone](https://github.com/byesaw13/dovetails-phone).
Server: `apps/web/app/api/internal/phone/*`,
`apps/web/lib/db/phone.ts`, `apps/web/lib/phone-app/ingest.ts`, migration 223.

## What it does

| On the phone | Reaches the FSM as |
|---|---|
| A customer texts the business line | `/api/internal/sms`, the same AI sorting as before. The phone shows the FSM's summary with **Send suggested reply**. |
| You text a customer from the phone's Messages app | Logged on that customer's page as a text from you. |
| A picture text, group text or long text (MMS) | The same as a text: the words, with "[photo]" or "[Group text]" noted. Photos themselves are not uploaded yet. |
| A call with a customer's number (in or out, answered, missed, voicemail) | A timeline line on the customer page with the length of the call. |
| A missed call or voicemail from a customer | A push alert, and **Call back** in Needs Attention until you call or text them. |
| The FSM sends a text (on the way, reminder, quote, invoice, portal link) | Queued in `phone_outbox`, pulled by the phone within about 20 seconds, sent on the business SIM, and marked sent, delivered or failed. |
| Truck Bluetooth connect or disconnect | `vehicle_connect` or `vehicle_disconnect` on `POST /api/internal/phone/location` for the RAM or GMC radio. Bluetooth ACL on the phone. No Bluetooth scan. |
| GPS during the workday | `location_update` from the phone's GPS on the same route. A fix coarser than 50 meters is not sent. |

Not stored: calls and texts with numbers that are not customers (dropped on the
server), and any audio. Inbound texts from unknown numbers still go through the
AI "is this business?" check, as with the gateway; personal ones are skipped.

## Reliability rules

- Every call and text is read from Android's own logs from a checkpoint and
  written to a local queue before the checkpoint moves. Nothing is lost while
  the phone has no signal or the app was stopped; it uploads when it can.
- A text from the server is sent at most once per outbox id. If the app dies
  mid-send it reports "failed", never re-sends.
- A claimed text that is never reported is offered again after 5 minutes, and
  failed after 3 tries. A text not sent within 2 hours is failed, so a late
  "on the way" never goes out.
- The app runs as a foreground service, starts on boot, runs a pass when a
  text arrives, a call log changes or an alarm fires, and has a 15-minute
  WorkManager safety net. The worker's "Business phone is offline" alert
  works for the app the same way it did for the gateway.

## Install (owner, once)

1. **Server.** In `/opt/business/ai-fsm` env, set
   `PHONE_APP_KEY=$(openssl rand -hex 32)`. Leave `SMS_TRANSPORT=gateway` for
   now. Deploy (migration 223 runs).
2. **APK.** On the phone, open
   <https://github.com/byesaw13/dovetails-phone/releases/download/phone-1.2.0/dovetails-phone-1.2.0.apk>
   and allow "install unknown apps" for the browser. It is not on the Play
   Store: Google does not allow call log and SMS access for apps that are not
   the default dialer or texting app. Later versions replace that file at the
   same kind of address, `phone-<version>/dovetails-phone-<version>.apk`.
   If Android says the package conflicts, uninstall Dovetails Phone first.
   The copy on the phone today (1.0.0) was signed with a different key, so
   the first 1.2.0 install needs that uninstall. After that, the next signed
   build installs over it. Calls and texts already on the server stay. Enter
   the same server address and the same phone key. Do not generate a new key.
3. **Open Dovetails Phone.** Enter the FSM address (the HTTPS Cloudflare
   Tunnel hostname, the same one the installed web app uses) and the phone key.
   Pick the business SIM.
4. Tap **1. Allow texts, calls and notifications** and allow all. The first
   permission button also asks for nearby devices, which is how the truck radios
   are seen. Button label is still "Allow texts, calls and notifications".
5. Tap **2. Let it run in the background** and allow. Without this Android
   delays texts when the phone sleeps. On Samsung, also set Settings → Apps →
   Dovetails Phone → Battery → **Unrestricted**.
6. Tap **3. Save and connect**. The status shows a check-in time. The first
   pass uploads the last 7 days of customer calls and texts.
7. A further step asks for precise location while the app is open, then the
   system page for "Allow all the time". Without "Allow all the time", truck GPS
   stays off until the app is opened.

## Switch over

1. Call the business line from a customer's number (or add your second phone
   as a test customer). Miss it, then check the customer page and Needs
   Attention → Call back. Call back; Call back clears.
2. Set `SMS_TRANSPORT=phone_app` and restart the web container. Send an
   "On the way" from a visit; it should arrive within about 20 seconds and
   show delivered on the customer page.
3. In the SMS Gateway app, turn off its webhooks (or uninstall it), so a
   customer text is not handled twice. If both run for a while, the same text
   gets two different ids and may be logged twice.

**Roll back:** set `SMS_TRANSPORT=gateway`, restart web, and turn the gateway's
webhooks back on. Texts already queued in `phone_outbox` are not moved; they
expire after 2 hours.

## Location

After cutover the business phone app ([dovetails-phone](https://github.com/byesaw13/dovetails-phone) 1.2.0) is
the location source. Home Assistant Companion remains the rollback path.

The phone posts only these kinds, to `POST /api/internal/phone/location` (the
phone-app key, not `LOCATION_INTERNAL_KEY`):

- `vehicle_connect` and `vehicle_disconnect` for the two truck radios: RAM
  `00:22:A0:A6:49:0D`, GMC `30:C3:D9:19:1E:C3`. Bluetooth ACL on the phone. No
  Bluetooth scan.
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
Shadow is the overlap mode. Live means the nine automations below are off.

A `location_update` is not stored when there is no open mileage session: it
returns `{ ok: true, ignored: "no_active_workday" }`; shadow does not skip that
gate, and a truck connect still records.

Before `live`, `LOCATION_PERSON_MAP` must include
`"dovetails-phone": "<the same users.id already used for person.nick>"`. If
that key is missing, the drive still records and clock-in is skipped.

After cutover, turn these Home Assistant automations off. Do not delete them
from `automations.yaml`. Off is the rollback:

- `fsm_location_zone_transition`
- `fsm_location_activity_change`
- `fsm_vehicle_connect_ram`
- `fsm_vehicle_disconnect_ram`
- `fsm_vehicle_connect_gmc`
- `fsm_vehicle_disconnect_gmc`
- `fsm_location_drive_point`
- `fsm_location_geocode_update`
- `fsm_start_day_prompt_ram`

Leave `fsm_day_review_push_schedule` on. Leave house automations on.

**Location rollback:** set `PHONE_LOCATION=off`, recreate the web container,
turn those nine automations back on. Segments already written stay. The next
truck connect comes from Home Assistant again.

## Updates and signing

A reinstalled app asks the server for the device id it knew this phone by
(matched on the phone model) and reuses it, so its 7-day rescan does not log
calls and texts twice. This works when one phone of that model has checked in.

Android only installs an update signed with the same key. The CI debug APK is
signed with a throwaway key per runner, so an update from a different run needs
an uninstall first (the app's settings and checkpoints are lost; nothing on the
server is). For painless updates, make one release key and keep it safe:

```bash
keytool -genkeypair -v -keystore dovetails-phone.jks -alias dovetails-phone \
  -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 dovetails-phone.jks   # → secret DOVETAILS_PHONE_KEYSTORE_B64
```

The signing secrets live on `byesaw13/dovetails-phone`, not in this repo.
That repo's workflow builds the signed release APK. Bump `versionCode` in
`app/build.gradle.kts` there for every release.

## Known limits

- **Chat (RCS) messages are invisible to the app.** Android lets only the
  messaging app read them. On the business phone, turn chat features off in
  Messages → Settings → Chats, so every customer text arrives as SMS or MMS.
  If a contact's phone keeps trying chat, use Google's "deregister your
  number" page.

- In deep Doze (phone still, screen off, unplugged for a long time) Android
  limits background network. Texts from the server may wait up to about 10
  minutes then. Incoming texts and calls still wake the app at once.
- Dual-SIM: only the chosen SIM sends. Calls and texts on either SIM are read;
  only customers' numbers are kept.
- The phone key sits in the app's private storage. Anyone with the unlocked
  phone and the app can read it. Rotate `PHONE_APP_KEY` if the phone is lost.
