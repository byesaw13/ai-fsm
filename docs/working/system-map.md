# System map

The owner map at `/app/map` is the picture of the product. It is how a change is requested, and how a later change stays visible.

The job path is eight bubbles: Request, Customer, Property, Estimate, Job, Visit, Invoice, Property history. Today, Desk, and the customer page are ways of looking at those bubbles. Platform work sits under the floor, not on the path.

## What a change must update

The same change that adds, moves, finishes, or drops a backlog task updates `apps/web/app/app/map/work-items.json`.

- One open task, one bubble. The unit test fails if an open task in `docs/backlog/README.md` is missing, duplicated, or marked with the wrong status.
- `Proposed` and `Ready` are backlog. `In progress` is in the works. `Deferred` stays deferred. `Done` and `Cancelled` come off the map.
- The `fit` sentence says why that task sits on that bubble, in the owner's words.
- A new idea that has no task yet is an `asked` or `idea` row on the bubble it belongs to. It is not a second backlog. Promote it to a task in `docs/backlog/` before building it.

The same change that changes what a step does updates that bubble's "there" text in `apps/web/app/app/map/map-data.ts`. Leave the other bubbles alone.

A sentence the owner saves on a bubble is a row in `map_notes`. Read the notes on a bubble before changing that step. The note is a request. It is not a task until it is promoted.

## Owner map for Phase 5

TASK-261 (DovetailsOS connection) sits under the floor on the platform row. It adds `/api/mcp` and `lib/mcp`, and no step on the job path changes what it does. The decision brain is DovetailsOS, outside this repo; this map shows the record. TASK-261 is Done in the backlog index and off the work list (Done comes off the map); the owner's app-connection check is the only open item and lives in the task file and the build runbook. When a Track K step finishes, update the task's status in the backlog index and, while it is still open, its row in `work-items.json` in the same change. Do not mark a `/api/mcp` file unused: the route is reached by external clients, not by imports.

TASK-263 (owner nudges) also sits under the floor on the platform row. It adds the `notify_owner` MCP tool (`lib/mcp/tools/write/notify-owner.ts`) and outbound texts and calls as `text_out` in `events_since`. No step on the job path changes. It is In Progress in the backlog index and has a `work-items.json` row until it is Done.

TASK-264 (Gmail sync) also sits under the floor on the platform row. It adds the read-only Gmail connection (`lib/gmail`, `app/api/gmail`), the worker job `services/worker/src/gmail-sync.ts` calling `POST /api/internal/gmail-sync`, and email and calls as `email_in`, `email_out`, `call_in`, `call_out` with a `comm` block in `events_since`. No step on the job path changes. It is In Progress in the backlog index and has a `work-items.json` row until it is Done.

TASK-265 (one estimator) also sits under the floor on the platform row. It adds the read tool `draft_estimate` (`lib/mcp/tools/draft-estimate.ts`) and moves the AI draft route's body to `lib/estimates/ai-draft-run.ts`, which both call. No step on the job path changes. It is In Progress in the backlog index and has a `work-items.json` row until it is Done.

TASK-266 (hourly repair) also sits under the floor on the platform row. Migration 230 adds price-book service 1018 (`per_hour`) and an `hours` field on the general-repairs template; `billableHours` in `@ai-fsm/domain` is shared by the AI draft (`lib/estimates/ai-draft-run.ts`) and `components/ScopeBuilder.tsx`. No step on the job path changes. It is In Progress in the backlog index and has a `work-items.json` row until it is Done.

TASK-267 (full connector access and approvals) also sits under the floor on the platform row. It adds approval requests for risky MCP tools (`customer_send`, `pricing`, `delete`), an approvals screen, per-tool client filtering in `lib/mcp`, and invoice, payment, expense and commitment tools. No step on the job path changes, except that a risky tool no longer calls its route directly: the approval executor does, after the owner approves. Phase 1 is live (2026-12-09). The brains (phase 2 on) live outside this repo, in `dovetails-brains` and Claude scheduled tasks, and reach ai-fsm only through `/api/mcp`. It is In Progress in the backlog index and has a `work-items.json` row until it is Done.

## Owner map for TASK-276

TASK-276 (truck tracker places and start-day push) sits on the Visit bubble: it changes how a stop becomes a visit. The visit step still works the same way, so its "there" text is unchanged. It adds `lib/places` (OpenStreetMap lookups and the place sync), `POST /api/internal/place-sync` called by the worker job `services/worker/src/place-sync.ts`, and `lib/my-day/start-day-prompt.ts` called from location ingest.

## Unused code

Do not delete a source file because it looks unused.

1. Run `node scripts/map-unlinked.mjs` when the change is about removing files.
2. The file has to appear on the map, under Seen, not removed.
3. Remove it only in a later change, after the owner asks.

Pages, API routes, layouts, and the worker entry are not unused just because nothing imports them.

## What the page shows

The canvas keeps the eight bubbles readable. Things you asked for, ideas, and work in progress are drawn on the step. The backlog and deferred work are toggles. The drawer of a bubble always lists every item on that bubble, whatever the toggles say. Four satellites show on the canvas. The rest are "more on this step" and are still in the drawer.

Requests save for the owner only, after migration `203_map_notes.sql`. Until that migration is applied, the picture still renders and the save button stays off.
