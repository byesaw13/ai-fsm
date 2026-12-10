# TASK-272: Vehicle history and past-visit corrections from chat

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — Claude and DovetailsOS connection (TASK-267 follow-on)

Severity:
Medium. Past visits carry the times someone tapped (or none), and some sit on the wrong job, often a duplicate. The van's tracked stops hold the real arrival and departure, but Claude could not read them or fix the visit.

Scope:
- Read tool `get_vehicle_history`:
  - Covers a day, or up to 14 days.
  - Returns the van's stops and drives with times, minutes and miles, plus the day's van sessions and visits with their recorded arrival and departure.
  - Each stop is matched to a customer property: first the nearest mapped property within 400 m (and whether it is inside the geofence), else by house number and street, because most properties have no coordinates yet.
  - Given a `visit_id`, it suggests the visit's actual arrival (first stop at its property that day) and departure (last stop).
  - Home and private places are left out, using the same rule as the day review. Likely-noise stops are left out unless asked for.
- Write tool `reassign_visit`, through the new owner/admin route `POST /api/v1/visits/:id/reassign`:
  - Moves a past visit to the job it belonged to; its customer and property follow the job.
  - Fixes its work order, and/or sets its actual arrival and departure (`completed_at`).
  - A reason is required and goes in the audit row with old and new values.
  - Only the visit row changes. Invoices made from it (`source_visit_id`), payments, time entries, mileage logs and messages are left as they are. The answer counts what still points at the visit and notes invoices on another job.
  - The status is unchanged, so no transition fires and nothing is sent.
  - Standard and punch-list visits must sit on a work order of their job (`visits_work_order_type_check`). On a move, the new job's only open work order is used; with several, the caller names one.
- Refusals:
  - cancelled visits;
  - times on a visit that was never on site;
  - departure on a visit that isn't completed;
  - arrival after departure;
  - future times;
  - a work order from another job.

Out of scope:
- Changing time entries or invoice lines to match. The day review owns time entries.
- Geocoding properties from stop coordinates (a follow-up would raise the location-match rate: 9 of 52 properties have coordinates).

Acceptance Criteria:
- Claude can say when the van actually arrived at and left a visit's property, and record it on the visit.
- A visit filed on the wrong job can be moved without changing any invoice, payment or time entry.
- Claude lists 100 tools; other apps 99; DovetailsOS 27.

Tests:
- `lib/mcp/__tests__/write-tools.integration.test.ts` "vehicle history and visit corrections (TASK-272)":
  - The visit suggestion comes from the stop at its property. Home is hidden, noise is excluded unless asked for, and an address-only match works.
  - A reassign with times and a job move picks the new job's work order. The invoice and time entry are unchanged, the audit row carries the reason, and a repeat changes nothing.
  - Eight refusals, each leaving the visit unchanged.
- `lib/mcp/tools/__tests__/vehicle-history.test.ts`: address keys.
- Registry, listing and OAuth count tests.
