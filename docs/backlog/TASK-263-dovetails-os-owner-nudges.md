# TASK-263: DovetailsOS owner nudges and outbound texts in the events feed

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — DovetailsOS connection

Severity:
Low. DovetailsOS cannot yet tell the owner that a commitment is due, and its feed cannot see texts the owner sent, so it cannot notice a promise made by text.

Problem:
- DovetailsOS has no way to push a short reminder to the owner's phone.
- `events_since` lists inbound texts and calls only.

Scope:
- MCP tool `notify_owner({ title <= 60, body <= 180, url })` returns `{ sent }`. It pushes to users with role `owner` only (not admins, techs or customers), calls the push sender directly (not a business-record write, so no `/api/v1` route), and writes an `audit_log` row (`entity_type 'owner_push'`, client set, title only). Refused unless the session client is `dovetails-os`, so connector apps cannot nudge.
- `events_since` adds kind `text_out` for outbound `communications_log` texts and calls, with the same cursor, account scope and settle lag.

Out of scope:
- Nudge timing rules (quiet hours, daily cap): DovetailsOS owns those.
- Any message to a customer.

Acceptance Criteria:
- `notify_owner` reaches owner users only, rejects a title over 60 characters, is refused for a `claude` client, and writes an audit row with `client = 'dovetails-os'`.
- `events_since` returns `text_out` for an outbound text after the cursor.

Test Plan:
- `apps/web/lib/mcp/__tests__/notify-owner.integration.test.ts` (push stubbed), `write-tools.integration.test.ts` (events), `tools/__tests__/events-since.test.ts`, `registry.test.ts`.

Related:
TASK-261
