# TASK-264: Gmail sync and email, calls and sender in the events feed

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — DovetailsOS connection

Severity:
Medium. Customer email lives only in the business mailbox, so DovetailsOS and the communications timeline cannot see a promise or a question that arrived or was sent by email, and its feed does not say who a call or message was with.

Problem:
- `communications_log` has no email rows and no stable way to tell who the other party was or which thread a message belongs to.
- `events_since` reports texts only, with no sender, channel detail or customer link.

Scope:
- Migration 228 adds `counterpart_address`, `thread_ref` and `recipient_address` to `communications_log` (additive, with an index on `(account_id, counterpart_address, created_at DESC)`). Phone calls, owner texts and inbound texts fill `counterpart_address` (digits only). Automated mail carries an `X-Dovetails-Automated` header so it is recognised later.
- The owner connects the business Gmail mailbox read-only (`gmail.readonly`) in Settings. The token is stored encrypted in `integration_settings`; migration 229 widens the provider check to allow `gmail`. Env: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`.
- Gmail sync: the worker calls `POST /api/internal/gmail-sync` every 60 seconds. Customer email is written to `communications_log` (channel `email`; inbound outcome `received`; the owner's sent mail is outbound `sent` with `initiated_by` set to the owner). Mail from unknown senders is kept with no client.
- `events_since` adds kinds `email_in`, `email_out`, `call_in`, `call_out` (`text_in` and `text_out` unchanged) and a `comm` block on communication events: `channel`, `direction`, `outcome`, `byPerson`, `counterpart`, `threadRef`, `recipient`, `clientId`. Outbound texts and calls are included only when a person initiated them and the outcome is not `failed`. Outbound email is included only when it came from the Gmail sync (`thread_ref` set) and a person initiated it; templated sends from the app (estimate, invoice, report, on-my-way) have no `thread_ref` and are left out. `byPerson` is true only for outbound rows with `initiated_by` set.

Out of scope:
- Sending email from Gmail, or any write to the mailbox.
- Attachments and full message bodies (only a preview is stored).
- DovetailsOS use of the new fields (its own plan).

Acceptance Criteria:
- An inbound email appears as `email_in` with `comm.counterpart`; an owner-sent email as `email_out` with `byPerson true`; an automated outbound email does not appear; a missed call appears as `call_in` with outcome `missed`.
- Existing `text_in` and `text_out` events are unchanged apart from `comm`.
- The Gmail connection requests read-only scope, and the token never appears in logs or responses.
- After the owner connects, Settings shows the mailbox and last sync time, and `communications_log` has email rows in both directions.

Test Plan:
- `lib/mcp/tools/__tests__/events-since.test.ts`, `lib/mcp/__tests__/mcp.integration.test.ts` (events_since), `lib/gmail/__tests__/*` (parse, token, oauth, sync integration), `app/api/gmail/__tests__/callback.integration.test.ts`, `communications-log.integration.test.ts`, `services/worker/src/gmail-sync.test.ts`.

Owner gate:
- Create the Google OAuth client (Workspace internal app, redirect `<MCP_PUBLIC_BASE_URL>/api/gmail/callback`), put the id and secret in the production `.env`, deploy, then press Connect in Settings.

Related:
TASK-261, TASK-263
