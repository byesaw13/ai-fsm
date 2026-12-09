# TASK-269: Clean up duplicate jobs and fix properties from chat

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — Claude and DovetailsOS connection (TASK-267 phase 3a)

Severity:
Medium. Karen Cronin's work sits on several duplicate draft jobs (TASK-268). Archiving or merging them meant doing it by hand in the app, and the database refused to archive a draft at all; a draft could only be deleted, losing its texts' job link.

Owner request (2026-12-09): stop duplicates at the source (TASK-268) and give Claude tools to clean them up: list, update, merge and archive jobs, link a property, fix property details and contacts.

Scope:
- Read tools `list_jobs` (customer, property, status; archived left out unless asked; address, visits, next booked visit, texts, estimates, open invoice) and `list_property_notes`.
- Write tools `create_job`, `update_job` (title, description, property), `change_job_status` (draft through completed; draft restores an archived job), `update_property` (label, street, town, state, zip; nothing blanked), `manage_property_contact` (add, update, remove; finds the one contact with a role when no id is given). No approval.
- `archive_job` (risk delete): `POST /api/v1/jobs/[id]/archive` sets `cancelled`, refused with a booked visit or a paid invoice.
- `merge_jobs` (risk delete): `POST /api/v1/jobs/[keepId]/merge` moves everything on the duplicates to the kept job in one transaction (every `job_id` table, plus commitments, activity, document and asset links, vehicle activities and property issues; void invoices stay), then archives the duplicates. Refused across customers, for finished jobs, or when the jobs would end with two open final/standard invoices (refused before filing).
- Both risky routes honor `x-expected-revision`; `jobsRevision` covers each job's updated_at and status and its visit and non-void invoice counts.
- Migration 233: the database allows draft and quoted jobs to go to cancelled. The app's transition table is unchanged, so no new buttons appear.
- Job, job transition, property and property-contact routes set `app.client`.

Out of scope:
- Splitting one job into two; deleting jobs from chat (`delete_job`, phase 3c).

Acceptance Criteria:
- Claude can list Karen's jobs, merge the duplicates into the one with the estimate after one tap, and the texts, visits and receipts show on the kept job.
- A draft can be archived and restored.
- A merge across customers, of a finished job, or leaving two open invoices is refused with a plain reason.
- DovetailsOS still sees exactly 27 tools.

Tests:
- `lib/mcp/tools/__tests__/job-tools.test.ts` (unit).
- `lib/mcp/__tests__/write-tools.integration.test.ts` "job and property cleanup": schema check that every `job_id` table is moved; archive by code; booked-visit refusal; merge moves texts, visits, expenses and commitments; cross-customer and two-invoice refusals; stale revision refused at approval; property tools.
