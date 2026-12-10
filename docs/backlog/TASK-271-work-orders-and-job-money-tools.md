# TASK-271: Work orders, change orders and job money from chat

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — Claude and DovetailsOS connection (TASK-267 phase 3c)

Severity:
Medium. Claude could run estimates, invoices and visits but not the field plan (work orders), changes to approved work, a job's buy list or receipts, the finished-job report, or clean up empty jobs and customers. It also had no way to find a record by text beyond customer search.

Scope:
- Read tools `list_work_orders`, `get_work_order` (checklist tasks with ids, materials, field days), `list_change_orders` (by estimate, job or status, with lines), `search_everything` (customers by name, company, email or phone digits; properties; jobs; estimates and invoices by number; work orders; booking requests).
- Write tools, no approval: `create_work_order`, `update_work_order` (fields, status draft/ready/cancelled, add checklist items, replace materials), `complete_work_order` (refused while a visit is open; the route's completion gate names what is missing), `split_work_order`, `set_work_order_task_outcome`, `create_change_order`, `update_change_order` (edit a draft; record sent, approved or declined; marking sent sends nothing), `manage_job_materials` (the job buy list: list, add, update, remove, fill from the estimate), `link_expenses_to_job` (lists linkable receipts when no ids are given).
- `delete_work_order`, `delete_job`, `delete_client` (risk delete). Each is refused before filing when something still hangs off the record (field days; visits, estimates, invoices, work orders or expenses; jobs, estimates, invoices, properties, work orders or messages). The DELETE routes honor `x-expected-revision` (`workOrderRevision`, `jobsRevision`, `clientRevision`).
- `send_customer_report` (risk customer_send): publishes the finished job's report page if needed and sends its link by email or text to whoever pays the job's invoice. The approval names the recipient, channel, photo count and the summary. The revision (`lib/job-reports/revision.ts`) is the report's state and text plus the recipient's contact details; the customer-report route re-checks it under the job row lock. `customer-report` joins the paths a tool can call only after a customer_send approval.
- Change order routes now run inside the RLS session (they read through the bare pool before), and the estimate page's change order edit and actions call `PATCH /api/v1/change-orders/:id` (they posted to a path with no PATCH, so editing, sending and approving failed).
- Work order create, edit, split and delete write audit rows and set `app.client`. The customer delete route names work orders and messages as blockers (they failed with a database error).
- `callInternalApi` accepts a 204 reply.

Out of scope:
- Sending a change order to the customer (no customer-facing change order page yet).
- Completing a work order as the assigned lead from the field (`/complete` stays the field app's route).

Acceptance Criteria:
- Claude can plan a job's work order, add checklist items without undoing work marked done, record task outcomes and close it once its field days are done.
- A change order on an approved estimate can be drafted, adjusted and marked approved.
- A job report reaches the customer only after one tap, and only to the recipient shown; a contact change after the tap is refused with nothing sent.
- DovetailsOS still sees exactly 27 tools; Claude 98, other apps 97.

Tests:
- `lib/mcp/__tests__/write-tools.integration.test.ts` "work orders, change orders and job money (TASK-271)": work order create/list/get, checklist add keeps a done task, outcome, completion gate, split, audit; delete refused while in use, deleted by code, stale refused; change order create/list/edit/approve, refused on a draft estimate and once approved; buy list add/update/list/remove; expense list and link; job and customer deletes refused while in use, deleted by code, customer delete refused when a job appears after the tap; report refused before the invoice, by text without consent, sent by email after the code and published, raced recipient refused with nothing sent; search by phone digits and by title.
- Registry, listing and OAuth count tests.
