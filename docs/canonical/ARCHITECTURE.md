# Architecture

## System Shape

Dovetails FSM is a pnpm monorepo with a Next.js web app, shared domain package, PostgreSQL database, PostgreSQL-backed worker queues, SQL migrations, and Docker Compose deployment profiles.

## Runtime Components

| Component | Path | Purpose |
|---|---|---|
| Web app | `apps/web` | Owner/admin/tech UI and API routes. |
| Worker | `services/worker` | Background notification, queue, and automation processing. |
| Phone app | [byesaw13/dovetails-phone](https://github.com/byesaw13/dovetails-phone) | Sideloaded Kotlin app on the business Android phone. Its own repo. Sends queued service texts, uploads customer texts and call records, and posts truck location to `/api/internal/phone/*`. |
| DovetailsOS endpoint | `apps/web/app/api/mcp`, `apps/web/lib/mcp` | Live (Phase 5, TASK-261): MCP (streamable HTTP) front desk for DovetailsOS and the owner's Claude and ChatGPT apps. Read tools on live data, a pricing tool backed by the pricing engine, an events feed, and write tools that call `/api/v1/*`. |
| Domain package | `packages/domain` | Shared schemas, constants, status labels, and Dovetails-specific domain helpers. |
| Database migrations | `db/migrations` | SQL schema, policies, and additive migrations. |
| Infrastructure | `infra` | Local, production, and garonhome Docker Compose profiles. |

## Data Model

PostgreSQL is the source of persistence. The application uses raw SQL and row-level security rather than an ORM. Tables are account-scoped for tenant isolation even though the current Dovetails deployment is single-business.

The canonical product model is defined in `docs/canonical/DOMAIN_MODEL.md`. Technical status contracts may live in working documentation, but product direction comes from canonical docs.

## DovetailsOS Endpoint

Live (TASK-261). `/api/mcp` is a route inside the web app (streamable HTTP, stateless), reached through the existing Cloudflare Tunnel. Built: service-token sign-in, OAuth 2.1 sign-in for connector apps, 19 read tools (including `price_estimate`, `events_since`, `search_job_outcomes` and `draft_estimate`) and 7 write tools in `apps/web/lib/mcp/tools`. It is the only way DovetailsOS and AI apps touch Dovetails FSM data, and no outside system will read or write its database directly. Until cutover DovetailsOS still reads a nightly copy; that mirror is retired after cutover.

- **Sign-in:** no unauthenticated tool. The endpoint accepts only an OAuth access token issued by Dovetails FSM (for Claude and ChatGPT connectors; the owner can revoke each connected app) or `Authorization: Bearer $DOVETAILS_OS_SERVICE_TOKEN` (DovetailsOS). The service token is a login only at `/api/mcp` (`lib/mcp/auth.ts`): `/api/v1/*` routes (`requireAuth`) refuse it, so a leaked token reaches only the MCP tool list, never the send, SMS, invoice, portal or settings routes. Every service-token session names a client (`x-mcp-client`, default `dovetails-os`). The cookie-login redirect does not apply to `/api/mcp`, `/.well-known/*`, or `/api/oauth/*`; each handler authenticates itself.
- **OAuth (connector apps):** `apps/web/lib/mcp/oauth`, migration 225. Authorization code + PKCE S256 only, dynamic client registration (RFC 7591), metadata at `/.well-known/oauth-protected-resource` (RFC 9728) and `/.well-known/oauth-authorization-server` (RFC 8414), endpoints under `/api/oauth/{register,authorize,token,revoke}`. Issuer and resource URLs come from `MCP_PUBLIC_BASE_URL`; unset in production means OAuth is off. Only the owner can approve or revoke apps: consent needs the owner's cookie session (CSRF-checked form). Codes last 5 minutes and are single-use; access tokens 1 hour; refresh tokens 30 days and rotate, and reuse of a used code or rotated refresh token revokes that chain. Only SHA-256 hashes are stored. The open endpoints use SECURITY DEFINER functions so the restricted `ai_fsm_web` role keeps RLS. The owner disconnects an app in Settings → Connected apps; its tokens fail on the next request.
- **Identity:** every caller acts as an owner/admin. Service-token callers act as the user named by `DOVETAILS_MCP_USER_EMAIL`; OAuth tokens act as the approving owner, re-checked on every request (a token stops working if its approver is no longer the owner). A `tech` role is rejected.
- **Reads** run inside a read-only database session for that user, so row-level security applies. `price_estimate` runs `computeEstimate` with the account's pricing settings and saves nothing. `draft_estimate` (TASK-265) runs the same AI estimator as the estimate screen's AI draft (`runAiDraft` in `lib/estimates/ai-draft-run.ts`): the model picks price-book services and fills their scope, and code prices them; it saves nothing. `events_since` merges `attention_events`, `workflow_events` and `communications_log` (inbound, plus outbound texts and calls a person sent, and emails Nick sent from Gmail) oldest first by `(occurred_at, id)` behind an opaque cursor, where `occurred_at` is the write time (`created_at` for attention and workflow rows, `logged_at` for communications, whose `created_at` is back-dated for phone-log calls and texts and Gmail mail); each event also reports `at`, when it really happened; rows show after a 10-second settle lag so a late-committing write is not skipped. With no cursor it returns an empty page and a cursor at now (minus the lag); `from_start: true` replays all retained events (on an empty feed it returns a start-of-time cursor, never an empty one). Migration 227 indexes the three feeds by `(account_id, created_at, id)`. A workflow row that an attention row already records (same type and entity) is left out. `notify_owner` (TASK-263) sends a short push to users with role `owner` only, for the DovetailsOS service client only, and writes an `owner_push` audit row; it never reaches a customer. Input is `{ title, body, message_id }` (no free url); the push opens `/os?m=<uuid>`, a route behind the normal cookie login (owner only, others 403) that checks the id is a uuid and redirects to `${DOVETAILS_OS_PUBLIC_URL}/?m=<uuid>` (env var, http(s) origin; unset = 503). Server caps: 3 per 10 minutes and 24 per day per account (counted from `owner_push` audit rows). Outbound rows (`text_out`, `call_out`, `email_out`) are included only when `initiated_by` is set and the outcome is not failed; automated sends are excluded, and outbound email counts only when it came from the Gmail sync (`thread_ref` set), so estimate, invoice and other templated sends never read as Nick answering. `comm.byPerson` is true only for outbound rows a person initiated that are not `is_automated` (templated estimate, invoice, report and on-my-way texts set it). Inbound rows are `text_in`, `call_in`, `email_in`. Every communication event carries `comm` (`channel`, `direction`, `outcome`, `byPerson`, `counterpart`, `threadRef`, `recipient`, `clientId`). Migration 228 adds `counterpart_address`, `thread_ref`, `recipient_address`, `logged_at` and `is_automated` to `communications_log`. Gmail (TASK-264): the owner connects the business mailbox with the read-only `gmail.readonly` scope; the OAuth token is stored encrypted in `integration_settings` (provider `gmail`, migration 229) and never leaves the server. The worker calls the internal route `POST /api/internal/gmail-sync` every 60 seconds, which writes customer email into `communications_log` (channel `email`). Nothing is sent or changed in the mailbox. Env: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`. `search_job_outcomes` reports each job's latest approved estimate (hours and materials, option lines left out) against tracked billable job time (the invoice tracked-labor rule) and materials expenses; it computes no variance.
- **Writes** go through `/api/v1/*` handlers, never SQL on business tables, so validation, pricing, and `appendAuditLog` apply. Write tools (`lib/mcp/tools/write`) call the routes over loopback (`lib/mcp/internal-api.ts`, `INTERNAL_API_BASE`, default `http://127.0.0.1:$PORT`) with a per-process loopback secret (`internalApiSecret()` in `lib/auth/service-token.ts`: 32 random bytes made at process start and kept on `globalThis`, never configured or sent off the host) in `x-ai-fsm-internal`, plus the caller's `x-mcp-client`. `requireAuth` accepts that secret only on a request that looks loopback-origin (no `cf-connecting-ip`; `x-forwarded-for`, which Next fills from the socket address, absent or loopback only) and that names a client; the session is the service owner with the caller's client. A route's 4xx message comes back as the tool error; any other failure is an `isError` result whose JSON body has `code: "INTERNAL"` (and the trace id), so a program caller can retry instead of treating it as an answer (`TOOL_ERROR` and `INVALID_ARGUMENTS` are answers). Routes: `POST /api/v1/estimates` (draft only), `PATCH /api/v1/estimates/[id]` (lines; owner adjustment with `adjustment_reason`, kept in the audit row), `POST /api/v1/jobs/[id]/visits`, `PATCH /api/v1/pricing/settings`, `PATCH /api/v1/price-book/[id]`, `POST /api/v1/properties/[id]/notes`. Each audit row carries `client = <name>` (`dovetails-os` or the OAuth client's name); `trace_id` stays a plain uuid. Write tools need `DOVETAILS_MCP_USER_EMAIL` even when callers use OAuth: the routes act as that service owner, and each write first checks that owner is in the caller's account (fails closed). Estimate edits need the `updated_at` the caller read (a newer edit returns the route's stale-edit error) and the tax rate when the estimate is taxed. Prices on lines a caller sends are accepted as given: every write needs the owner's approval first (a DovetailsOS approved action, or the connector app's confirmation prompt) and the route recomputes totals, margin and guardrails. `price_book` is global (no account), so `PATCH /api/v1/price-book/[id]` is owner-only and an edit applies everywhere (TASK-146 tracks scoping it).
- **Approvals** (TASK-267): a write tool may declare a risk kind: `customer_send`, `pricing` or `delete`. Such a tool does not run. It stores an `approval_requests` row (tool, exact input, the record's revision, calling client, a plain summary) and pushes a notification with Approve and Deny buttons, then returns `awaiting_approval`. The owner approves in one of three ways, recorded as `decided_via`: `notification` (the push button), `screen` (the approvals screen in the app) or `chat_code` (`approve_request` with the 6-digit code from the push). The code is stored only as a SHA-256 hash, works once, and only for its own request. Five wrong codes set the request to `locked`; after that it can be approved only from the screen or the notification. Denying needs no code. A request expires 72 hours after creation, and approving after that runs nothing. On approval the stored input runs through the tool's own `/api/v1` route, only if the record has not changed since; a refusal sets status `failed`, keeps the route's message and sends a follow-up push. Two approvals of one request run it once. An action that cannot run (for example an invoice whose client has no email or phone) is refused at request time and never offered. Scheduled Claude runs can file requests but never see the code. New tools are hidden from the `dovetails-os` client by a per-tool `clients` filter.
- **Until TASK-267 ships, no tool sends to a customer**; after it, a send runs only through an approved request (see Approvals). (text, email, estimate, or portal link). A visit booked by a service or MCP caller (any session with a client, on the single and the bulk visits route) is held (`visits.customer_notices_held`, migration 226): the worker's booking confirmation and visit reminder skip it until the owner presses **Confirm & notify customer** on the visit page (`POST /api/v1/visits/[id]/release-notices`, app sign-in only: any session with a client is refused), which sets `notices_confirmed_at`; the confirmation's 48-hour window counts from then.
- **Marking:** write tools carry `destructiveHint: true` so connector apps ask before calling; read tools carry `readOnlyHint: true`.
- **Money** comes only from the pricing engine. Owner adjustments carry a reason and the owner as source.

## Deployment

The active production target is garonhome.local using `infra/compose.garonhome.yml` and a deploy root under `/opt/business/ai-fsm`.

Development uses local Compose service for PostgreSQL.

## Quality Gates

The primary validation command is:

```bash
pnpm gate
```

For faster static/unit feedback:

```bash
pnpm gate:fast
```

## Architectural Guardrails

- Keep product vocabulary aligned with canonical docs.
- Prefer derived views over new stored workflow objects.
- Keep migrations additive unless a deliberate migration plan exists.
- Keep pricing and workflow rules centralized in shared domain or focused server helpers.
- Do not let deployment, agent, or historical phase documents define product scope.
