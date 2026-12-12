# TASK-275: Texts and forms make requests, not jobs

Status:
In Progress

Epic:
EPIC-001 Operations & Mileage

Phase:
Phase 2 (ROADMAP) — Property-Centered Surfaces

Severity:
High. Owner (2026-12-11): "every text turns into a job it feels like and they need to be more scrutinized." Any text the SMS model called a `new_inquiry` (at high or medium confidence) made a draft job and, from an unknown number, a customer. Karen Cronin had six jobs for one pipe job; Holly had two; Kim Tufts had two "SMS Inquiry" jobs in one day. The website form, the portal and quick leads also made a draft job with every request. WORKFLOW.md already says a booking request is intake evidence, not a work object.

Owner decision (2026-12-11): option A. A text never makes a job; a confident new inquiry makes a request (lead) the owner looks over. The booking form follows the same rule.

Scope:
- `createIntakeRecords` (public form, portal, `POST /api/v1/booking-requests` incl. MCP `create_booking_request`, `POST /api/v1/intake`) stores the request and files the customer and property; `job_id` stays null.
- The job is made when the owner:
  - books the site visit (`POST /booking-requests/:id/convert`, MCP `convert_booking_request`): it makes the job first if there is none, and asks for a day (422) when neither the call nor the request has one;
  - presses Create Job (`/repair`): works without an address (no property) and uses the title the text was filed under;
  - approves an estimate made from the request: `createJobFromEstimate` links the request to the new job.
- `ensureBookingRequestJob` in `lib/intake/records.ts` is the one place that makes a request's job.
- `POST /api/internal/sms`:
  - `lib/sms/lead.ts` `fileSms` runs under a per-number advisory lock, so two texts at once cannot both make a customer or a request. It files the text on the customer's open job, else on their open request, else (only for a confident `new_inquiry`) makes a request with the text, the model's read and its fit in the description.
  - A low-confidence text makes nothing (bug fixed: a low-confidence `new_inquiry` used to make a job). From an unknown number it does not make a customer either; the text waits on the number, and the next text from it sees the earlier ones (`getNumberContext`).
  - The inbound row is claimed before any filing, then linked to client, job and request (`communications_log.booking_request_id`). A filing error still logs the text and flags it for review.
  - The response adds `request_id`.
- SMS classifier: `new_inquiry` must name specific work (a greeting, "is this Nick?" or a price question with no job is not one); new `fit` (accept / decline / unsure) and `fit_reason` from the work-we-take list; a missing business answer is low confidence; business name is Dovetails Home Services.

Out of scope:
- DovetailsOS's own job threads (being retired).
- Email: ai-fsm's Gmail sync logs email and never made jobs.
- Merging or archiving the existing duplicate jobs (owner, with `merge_jobs` / `archive_job`).

Acceptance Criteria:
- A text or form request makes no job.
- A confident new-work text from a customer with nothing open makes one request; a second text files on it.
- A low-confidence text makes no request and no job; from an unknown number, no customer.
- Booking the site visit, Create Job, or approving the request's estimate makes the job and links it to the request.

Tests:
- `lib/sms/__tests__/lead.unit.test.ts`, `lib/sms/__tests__/classify.unit.test.ts`, `app/api/internal/sms/__tests__/route-routing.unit.test.ts`.
- `app/api/v1/booking-requests/__tests__/booking-requests.unit.test.ts` (no job on create; repair without address; convert makes the job; convert without a day).
- `app/api/booking`, `app/api/v1/intake`, `lib/estimates/__tests__/approval-artifacts.unit.test.ts`, MCP `write-tools.integration.test.ts`.
