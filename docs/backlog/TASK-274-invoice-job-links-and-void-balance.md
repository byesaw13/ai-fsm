# TASK-274: Link sent or paid invoices to their job from chat; void invoices never count as owed

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — Claude and DovetailsOS connection (TASK-267 follow-on)

Severity:
Medium. Found from Dovetails HQ on 2026-12-09:
- Norman Boyd's paid INV-0021 had no job, and his job J-2026-0041 carried only the void INV-0024.
- `get_job_summary` showed $190.37 owed because it added void invoices into the balance.
- `update_invoice` refused to fix the link because every non-draft change was blocked, even though the app's document-links route (migration 146) allows it.

Scope:
- `update_invoice` on a sent, partial, overdue or paid invoice now:
  - accepts `job_id` and `property_id`, sending them through `PATCH /api/v1/invoices/:id/document-links`, which changes only those links (audit logged) and never money;
  - still refuses everything else, naming the blocked fields;
  - keeps `deposit_paid_at` for open invoices only;
  - refuses void invoices.
- The document-links route answers a second live final invoice on a job with a 409 and a reason instead of a 500.
- `get_job_summary`:
  - Void invoices are listed but never counted.
  - `total_invoiced` covers sent and paid invoices.
  - `balance` is what sent, partial and overdue invoices still owe after deposit credit and payments, the same rule as the unpaid list.
  - Drafts show as `not_yet_sent`.
- `get_client_summary`: the unpaid balance subtracts deposit credit.

Acceptance Criteria:
- Claude can link INV-0021 to J-2026-0041 from chat, and that job then shows $0 owed.
- A job's balance never includes a void invoice.

Tests:
- `lib/mcp/tools/__tests__/get-job-summary.test.ts`: void not counted, deposit credit, drafts.
- `lib/mcp/tools/__tests__/get-client-summary.test.ts`.
- `lib/mcp/__tests__/write-tools.integration.test.ts` "update_invoice links a paid invoice to its job": money untouched, audit, job owes $0, other fields refused, a second final invoice refused with a reason.
