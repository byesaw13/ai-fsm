# Phase 3 (customers, requests, estimates, jobs, texting, vault, scoreboard) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Claude the connector tools to run customers, requests, estimates, jobs, work orders and change orders, text customers behind approval, add vault photos and documents, and grade the week.

**Architecture:** Each tool is a `WriteToolModule` or read tool in `apps/web/lib/mcp/tools` that calls an existing `/api/v1` route through `callRoute`, the Phase 1 pattern. New routes only where none exists (job merge, upload link, scoreboard). Risky tools set `risk` and go through `approval_requests`. All new tools are `hiddenFrom: ["dovetails-os"]`; DovetailsOS stays at exactly 27.

**Tech Stack:** Next.js app router, TypeScript, zod, pg with RLS, vitest (unit `*.test.ts` / `*.unit.test.ts`; integration `vitest.integration.config.ts` with `TEST_DATABASE_URL` and `TEST_RUNTIME_DATABASE_URL`).

**Spec:** `docs/superpowers/specs/2026-12-08-mcp-full-access-design.md` (sections 1, 2 and Phases item 3).

## Global Constraints

- DovetailsOS tool list stays exactly the 27 in `tool-listing.unit.test.ts`.
- Risk classes: `customer_send` for anything that reaches a customer; `delete` for delete, archive and merge; `pricing` for prices. Everything else needs no approval.
- A write route a tool calls sets `app.client` (audit names the app) and runs reads in the account's RLS session (`queryForSession` / `withDbSession`); the integration suite runs as `ai_fsm_web`.
- Route strings in tool files are `"<METHOD> /api/v1/..."` and must exist (`registry.test.ts`).
- Tool counts in `registry.test.ts`, `tool-listing.unit.test.ts`, `server.unit.test.ts`, `oauth.integration.test.ts` and `docs/canonical/ARCHITECTURE.md` move together.
- Customer-facing words: Customer, Property, Estimate, Invoice (`screen-words.unit.test.ts`).
- Each PR: `pnpm -s lint`, typecheck, `pnpm test:unit`, MCP integration tests, knip; Codex review threads resolved before merge; deploy with `scripts/deploy.sh`.

## Review Focus

- A merge where the duplicate job has its own open invoice: two invoices then sit on the kept job; the merge must refuse unless at most one non-void invoice remains, naming the invoices.
- Merging a job into itself, or a duplicate belonging to a different customer: refuse with a plain message.
- An approved merge whose jobs changed after the request (a visit added): the revision check refuses at approval, like pricing.
- Archive of a job with a scheduled future visit: refuse and name the visit, so a booked customer is not silently dropped.
- `list_jobs` for a customer with 50+ jobs: paging works and archived (cancelled) jobs are excluded unless asked.

---

## PR order

| PR | Scope | Tools |
| --- | --- | --- |
| 3a | Job and property cleanup | `list_jobs`, `create_job`, `update_job`, `change_job_status`, `archive_job` (delete), `merge_jobs` (delete), `update_property`, `manage_property_contact`, `list_property_notes` |
| 3b | Requests and estimates | `list_booking_requests`, `get_booking_request`, `create_booking_request`, `update_booking_request`, `convert_booking_request`, `quick_book`, `get_estimate`, `update_estimate`, `change_estimate_status`, `record_customer_decision`, `send_estimate` (send), `create_job_from_estimate`, `set_estimate_travel`, `delete_estimate` (delete) |
| 3c | Work orders, change orders, job money | `list_work_orders`, `get_work_order`, `create_work_order`, `update_work_order`, `complete_work_order`, `split_work_order`, `delete_work_order` (delete), `set_work_order_task_outcome`, `list_change_orders`, `create_change_order`, `update_change_order`, `manage_job_materials`, `link_expenses_to_job`, `send_customer_report` (send), `delete_job` (delete), `delete_client` (delete), `search_everything` |
| 3d | Texting and marketing consent | `send_billing_text`, `reply_to_customer` (both send; push shows the full text; refused without `sms_consent` or after STOP); `marketing_consent` column, portal checkbox and YES reply, off by default |
| 3e | Vault and documents | `create_vault_item`, `get_vault_upload_link` (one-time, about 15 minutes, to `/api/v1/vault-items/[itemId]/media`), `attach_document` (client, job or property) |
| 3f | Scoreboard and weekly runs | `get_scoreboard`; Friday grade and CFO weekly skills in `dovetails-brains`, scheduled after Nick confirms their configs |

Each PR gets its own detailed task list in this file before it starts. 3a is below. 3b shipped as TASK-270 (`docs/backlog/TASK-270-requests-and-estimates-tools.md`); its scope list stands in for a task list. 3c shipped as TASK-271 (`docs/backlog/TASK-271-work-orders-and-job-money-tools.md`), whose scope list likewise stands in for a task list. Status: 3a and 3b live 2026-12-09; 3c in review.

---

## PR 3a: job and property cleanup

### Task 1: read and plain write job tools

**Files:**
- Create: `apps/web/lib/mcp/tools/list-jobs.ts`, `apps/web/lib/mcp/tools/write/create-job.ts`, `apps/web/lib/mcp/tools/write/update-job.ts`, `apps/web/lib/mcp/tools/write/change-job-status.ts`
- Modify: `apps/web/lib/mcp/tools/index.ts`, `apps/web/app/api/v1/jobs/route.ts` (GET in RLS session if not already; POST sets `app.client`), `apps/web/app/api/v1/jobs/[id]/route.ts` (PATCH sets `app.client`), `apps/web/app/api/v1/jobs/[id]/transition/route.ts` (sets `app.client`)
- Test: `apps/web/lib/mcp/tools/__tests__/job-tools.test.ts`, `apps/web/lib/mcp/__tests__/write-tools.integration.test.ts`

**Interfaces:**
- Produces: `list_jobs({ client_id?, property_id?, status?: JobStatus[], include_cancelled?: boolean, limit?: 1..200 = 50, offset?: number })` → `{ jobs: [{ id, title, status, client_id, client_name, property_id, address, created_at, visit_count, open_invoice }] }` via `GET /api/v1/jobs`.
- `create_job({ client_id, property_id?, title, description? })` → `{ job_id, title, status }` via `POST /api/v1/jobs`.
- `update_job({ job_id, title?, description?, property_id? })` → `{ job_id, changed: [{ field, from, to }] }` via `GET` then `PATCH /api/v1/jobs/:id`; only differing fields sent. `property_id` covers `link_property_to_job`.
- `change_job_status({ job_id, status: "scheduled" | "in_progress" | "completed" })` via `POST /api/v1/jobs/:id/transition`; returns the route's refusal verbatim on an illegal transition. `cancelled` is not offered here (that is `archive_job`).

- [ ] **Step 1:** Write failing unit tests: list_jobs query string (client_id, status joined, `include_cancelled` false adds `exclude_status=cancelled` or filters client-side, whichever the route supports); update_job sends only differing fields and reports from/to; change_job_status refuses `cancelled` at the schema.
- [ ] **Step 2:** Run `npx vitest run lib/mcp/tools/__tests__/job-tools.test.ts`; expect FAIL (modules missing).
- [ ] **Step 3:** Implement the four tools and register them.
- [ ] **Step 4:** Integration: create_job for a customer, update_job sets the property, list_jobs finds it, change_job_status to `scheduled`; each audited with `client = test-client`.
- [ ] **Step 5:** Run unit and integration; commit `feat(mcp): job read and write tools (TASK-269)`.

### Task 2: archive_job (risk delete)

**Files:**
- Create: `apps/web/lib/mcp/tools/write/archive-job.ts`
- Modify: `apps/web/lib/approvals/*` only if the executor needs a revision reader for jobs
- Test: unit + integration as above

**Interfaces:**
- `archive_job({ job_id, reason })`, `risk: "delete"`, `readRevision` = the job's `updated_at`. On approval: `POST /api/v1/jobs/:id/transition` to `cancelled` with the reason in `intake_notes` or a job note.
- Refuses before filing when the job has a visit scheduled in the future (names date and time) or a non-void invoice with payments.

- [ ] **Step 1:** Failing tests: files an approval with summary `Archive job: <title>` naming the customer; refused with a future visit; refused with a paid invoice; approved → status `cancelled`; job edited after request → "It changed since the request; ask again".
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run; expect PASS. Commit `feat(mcp): archive_job behind approval`.

### Task 3: merge_jobs (risk delete, new route)

**Files:**
- Create: `apps/web/app/api/v1/jobs/[id]/merge/route.ts`, `apps/web/lib/jobs/merge.ts`, `apps/web/lib/mcp/tools/write/merge-jobs.ts`
- Test: `apps/web/lib/jobs/__tests__/merge.integration.test.ts`, MCP unit + integration

**Interfaces:**
- `POST /api/v1/jobs/:keepId/merge` body `{ duplicate_ids: uuid[] (1..10) }`, owner/admin, one transaction, `app.client` set.
- `mergeJobs(client: PoolClient, accountId: string, keepId: string, duplicateIds: string[]): Promise<{ moved: Record<string, number> }>` moves `job_id` from each duplicate to the kept job in: `booking_requests`, `communications_log`, `estimates`, `expenses`, `invoices`, `job_material_lines`, `mileage_logs`, `payments`, `portal_job_updates`, `travel_calculation_snapshots`, `visit_candidates`, `visits`, `work_orders` (re-check this list against `information_schema` at build time and fail the unit test if a new `job_id` table appears), then sets each duplicate to `cancelled` with an audit row `action: "merge"` naming the kept job.
- Refuses (422): keep in duplicates; any job of a different customer; any already `cancelled`; more than one non-void invoice across all jobs after the move (names them).
- `merge_jobs({ keep_job_id, duplicate_job_ids })`, `risk: "delete"`, `readRevision` = max `updated_at` across all jobs, summary `Merge <n> jobs into <title>` with each duplicate title.

- [ ] **Step 1:** Failing integration test on `mergeJobs`: two Karen-style duplicates with a text, a visit and an expense each; after merge all rows point at the kept job, duplicates `cancelled`, counts returned; a schema test listing every `job_id` table equals the move list.
- [ ] **Step 2:** Failing refusal tests (self, other customer, two open invoices).
- [ ] **Step 3:** Implement `mergeJobs` and the route.
- [ ] **Step 4:** Tool unit + integration: files approval; approve by code moves the rows; stale revision refused.
- [ ] **Step 5:** Run all; commit `feat(jobs): merge duplicate jobs behind approval`.

### Task 4: property tools

**Files:**
- Create: `apps/web/lib/mcp/tools/write/update-property.ts`, `apps/web/lib/mcp/tools/write/manage-property-contact.ts`, `apps/web/lib/mcp/tools/list-property-notes.ts`
- Modify: `apps/web/app/api/v1/properties/[id]/route.ts`, `.../contacts/[contactId]/route.ts`, `.../notes/route.ts` (RLS reads, `app.client`)

**Interfaces:**
- `update_property({ property_id, name?, address?, city?, state?, zip?, notes? })` → from/to like `update_client`; nothing blanked.
- `manage_property_contact({ property_id, action: "add" | "update" | "remove", contact_id?, client_id?, external_name?, external_phone?, external_email?, role? })` via contacts POST / PATCH / DELETE; `remove` is plain (a contact link, not a record).
- `list_property_notes({ property_id, limit? })` via `GET .../notes`.

- [ ] **Step 1:** Failing unit tests for each (Karen: set city on 30 Kendall Pond; add seller as owner; list the pinned note).
- [ ] **Step 2–4:** Implement, integration test, run.
- [ ] **Step 5:** Bump tool counts (Claude 58 → 67, others 57 → 66, DOS 27), ARCHITECTURE.md, TASK-269 doc and work-items map; commit; PR; Codex threads; Nick merges; deploy.
