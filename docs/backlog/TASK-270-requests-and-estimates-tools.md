# TASK-270: Requests and estimates from chat

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — Claude and DovetailsOS connection (TASK-267 phase 3b)

Severity:
Medium. Claude could draft and price estimates but not see requests for work, book a site visit, record the customer's answer, make the job from an approved estimate or send the estimate.

Scope:
- Read tools `list_booking_requests`, `get_booking_request`, `get_estimate`.
- Write tools, no approval: `create_booking_request` (log a lead; files the customer and a draft job, matching an existing customer by phone or email), `update_booking_request` (status, next step, closing reason, review notes), `convert_booking_request` (site visit on the request's job), `quick_book` (customer, property, job and visit in one step, assigned to the owner), `update_estimate` (notes, office notes, expiry, property, job; needs updated_at), `record_customer_decision` (approved or declined; option for multi-option), `change_estimate_status` (expired), `create_job_from_estimate` (or link to an existing job; idempotent), `set_estimate_travel` (include in labor, separate line, waive, custom).
- `send_estimate` (risk customer_send): the approval summary names the recipient and channel and the total. The revision is updated_at, recipient and total (`lib/estimates/send-revision.ts`); the `/send` route re-checks it under row locks and refuses with 409 before anything goes out. The first-send gate (hours and costs entered, cost floor) is checked before filing, so an estimate that would be refused is never put to the owner.
- `delete_estimate` (risk delete): the DELETE route honors `x-expected-revision` (`estimateRevision`: updated_at and status). Refused when an invoice from it has payments.
- Visits booked from chat by `convert_booking_request` and `quick_book` are held (`customer_notices_held`): no confirmation or reminder until the owner presses Confirm & notify customer, as with `book_visit`.
- Booking request, quick-book and estimate travel routes set `app.client`. Booking request reads and the travel GET now run inside a transaction so their RLS session holds (they returned nothing under the restricted role).
- `loadPricingSettings` checks `rows.length`, not `rowCount` (the read-only session has no rowCount, which made it try to insert).

Out of scope:
- Acknowledging a below-cost-floor price from chat: the owner confirms on the estimate page.
- Approving from the customer portal (unchanged).

Acceptance Criteria:
- Claude can log a phoned-in lead, book its site visit (held), and later record the customer's yes and make the job.
- An estimate is sent only after one tap, to the recipient shown in the tap; a contact change after the tap is refused with nothing sent.
- DovetailsOS still sees exactly 27 tools; Claude 81, other apps 80.

Tests:
- `lib/mcp/__tests__/write-tools.integration.test.ts` "requests and estimates (TASK-270)": request create/list/get/update/convert with a held visit; quick_book; estimate get/update and stale refusal; decision then job (idempotent); expiry; travel waive; send refused before filing when hours are missing, sent after code; recipient raced under lock refused, nothing sent; unreachable customer refused before filing; delete by code and stale delete refused.
- Registry, listing and OAuth count tests.
