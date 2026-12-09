# TASK-268: A customer's texts go on their open job, and a resent text is logged once

Status:
In Progress

Epic:
EPIC-001 Operations & Mileage

Phase:
Phase 2 (ROADMAP) — Property-Centered Surfaces

Severity:
High. Karen Cronin has seven jobs for two pieces of work. Every text the AI labelled a new inquiry made a new draft job even while her job was open, and an unsure text made one too. On 2026-12-07 the moved Dovetails Phone app re-sent its backfill window under a new device id, so 22 texts and calls (5 customers) were logged a second time and filed under new jobs. Job titles picked up a town from her other customer's job ("Merrimac" for Kendall Pond, Derry).

Owner request (2026-12-09): stop duplicate jobs at the source; add a text to the customer's open job; store each text once; never guess an address.

Scope:
- `lib/phone-app/event-key.ts`: `parsePhoneEventId` reads `<prefix>:<device>:<kind>:<row>:<timeMs>`; `phoneEventTime` gives the message time.
- `logCommunication` returns null (already logged) when a phone text or call with the same prefix, kind, phone-side time and counterpart exists under another device id (`phoneEventLogged`). Covers texts in, texts out and calls.
- `POST /api/internal/sms`: a resent text is dropped before the AI call; inbound texts are logged at the time they were sent; a `new_inquiry` from a customer with an open job (draft, quoted, scheduled, in progress) is added to that job; a low-confidence text never creates a job (it goes on the open job, or stays on the customer record).
- SMS classifier: never moves an address, town or person from another job; a message continuing an open conversation is a follow-up.
- One-off data fix (owner runs it at deploy, after a backup): delete the 22 resent rows. The extra jobs are archived by the owner in the app (merge tools come in TASK-267 phase 3).

Out of scope:
- The phone app keeping its device id across reinstall (dovetails-phone).
- Splitting a genuinely new request off an open job (owner does it in the app).

Acceptance Criteria:
- A second text from a customer with an open job adds to that job; no new draft.
- The same text sent from a new install is logged once.
- Unit: `event-key.unit.test.ts`, `route-routing.unit.test.ts`. Integration: `communications-log.integration.test.ts`.

Deploy notes:
- No migration. After the deploy, with the owner's OK and a fresh `pg_dump`, remove the resent rows (keeps the first-logged row of each text or call; 22 rows on 2026-12-09):

```sql
BEGIN;
WITH p AS (
  SELECT id, account_id, logged_at,
         split_part(external_id, ':', 1) AS pre,
         split_part(external_id, ':', array_length(string_to_array(external_id, ':'), 1) - 2) AS kind,
         split_part(external_id, ':', array_length(string_to_array(external_id, ':'), 1)) AS ts,
         counterpart_address AS cp
    FROM communications_log
   WHERE external_id ~ '^phone-[a-z-]+:[^:]+:[a-z]+:[0-9]+:[0-9]+$'
), ranked AS (
  SELECT id, row_number() OVER (PARTITION BY account_id, pre, kind, ts, cp ORDER BY logged_at, id) AS n FROM p
)
DELETE FROM communications_log WHERE id IN (SELECT id FROM ranked WHERE n > 1);
-- expect DELETE 22 (or the current count); otherwise ROLLBACK
COMMIT;
```
- Then the owner archives the extra jobs (Karen: keep the Kendall Pond job with INV-0043; archive the four "Insulate exposed pipe(s)" drafts and "SMS Inquiry" once its texts are on the kept job).

Related:
TASK-249, TASK-250, TASK-267
