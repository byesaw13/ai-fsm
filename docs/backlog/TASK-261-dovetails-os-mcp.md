# TASK-261: DovetailsOS connection — MCP endpoint for reads, pricing, events and approved writes

Status:
Done (2026-11-29, PR #799, deployed) except the owner check: connect the Claude app and ChatGPT as custom connectors and confirm they list the tools.

Follow-ups: run `scripts/db-provision-runtime.sh` when TASK-146 (web as `ai_fsm_web`) happens, since prod web still uses the owner DB role. Stored text bodies are capped at 1000 characters. No create-customer tool yet.

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (scope-freeze exception, owner 2026-11-29) — DovetailsOS connection (ROADMAP)

Severity:
Medium. DovetailsOS (the decision brain) and the owner's Claude and ChatGPT
apps cannot read live Dovetails FSM data or change it through its own rules.
DovetailsOS works from a nightly copy, and its pricing code is a second copy.

Decision (owner, 2026-11-29, in session): DovetailsOS is the brain and the
place for decisions. ai-fsm is the record and the screens, and it is
permanent. Reached through the existing Cloudflare Tunnel, with OAuth sign-in
from day one. Design: `docs/specs/2026-11-29-connect-ai-fsm-design.md` in the
DovetailsOS repo.

Problem:
- No safe way for an outside system or AI app to read live records.
- A copy of the data and of the pricing code can drift from the real ones.
- Changes made from outside must go through ai-fsm's validation, pricing and
  audit log, and must never reach a customer.

Scope (steps, each a commit on `feat/dovetails-os-mcp`; runbook Track K):
1. Service-token auth. `resolveServiceSession` accepts
   `Authorization: Bearer $DOVETAILS_OS_SERVICE_TOKEN` (timing-safe; empty
   env var never matches) and acts as the owner from
   `DOVETAILS_MCP_USER_EMAIL`; role `tech` is rejected. `requireAuth` tries
   cookies first, then the token. `x-mcp-client` (`[a-z0-9-]{1,32}`) sets
   `session.client`, written to `audit_log.client`; `trace_id` stays a uuid.
2. `/api/mcp` (streamable HTTP) with the 8 read tools restored from
   `0e17058a^` (search clients, client summary, job summary, open estimates,
   unpaid invoices, invoice status, recent payments, daily operations log),
   each `readOnlyHint: true`. Exempt `/api/mcp`, `/.well-known/*` and
   `/api/oauth/*` from the cookie redirect; each handler authenticates.
3. OAuth 2.1 authorization code with PKCE (S256) and dynamic client
   registration for Claude and ChatGPT. Migration adds `mcp_oauth_clients`,
   `mcp_oauth_codes`, `mcp_oauth_tokens` (hashed tokens). Owner-only consent
   page; Settings, Connected apps revokes one app, and its tokens fail on the
   next call.
4. New read tools: property history, visits and walkthrough assessments
   (rooms, dimensions, notes, media references), service and materials price
   books, pricing settings, client communications, and job outcomes
   (`search_job_outcomes`: approved estimate vs tracked billable hours and
   materials expenses per job, filterable by keyword, job type, completion
   date).
5. `price_estimate` (ai-fsm's pricing engine, no write), `events_since`
   (cursor over `attention_events`, `workflow_events` and inbound
   `communications_log`), and write tools that call `/api/v1/*` handlers:
   create draft estimate, update estimate lines, owner adjustment (with
   reason), book visit (including `sales_walkthrough`), update pricing
   setting, update price-book item, add note. Each is
   `destructiveHint: true`.
6. Deploy and connect (owner gates): set the service token and owner email in
   garonhome's `.env`, deploy with `./scripts/deploy.sh feat/dovetails-os-mcp`,
   choose the tunnel hostname, then connect DovetailsOS and the Claude and
   ChatGPT apps.

Out of scope:
- Any tool that sends to a customer (text, email, estimate, portal link).
- Any SQL write to business tables from the endpoint.
- Moving ai-fsm's own AI decision features to DovetailsOS (a later phase).
- Push notifications to DovetailsOS (polling `events_since` is enough),
  employees or multiple users, a public DovetailsOS page.
- Removing DovetailsOS's mirror, sync and copied pricing: that is DovetailsOS
  repo work, after this endpoint is live.

Acceptance Criteria:
- [ ] A request with no token or a wrong token gets 401 with a
      `WWW-Authenticate` header; the service token and a valid OAuth token
      list the tools. A revoked OAuth client gets 401 on its next call.
- [ ] A `tech` user cannot authorize an OAuth client or act as the MCP owner.
- [ ] Reads are scoped by row-level security to the owner's account.
- [ ] Every write tool changes data only through its `/api/v1` route; its
      audit row has `client = <name>` and a uuid `trace_id`; a route error comes
      back as the tool error with zero rows changed.
- [ ] A test fails if any write tool's path matches
      `/send|sms|email|portal|outbox/`.
- [ ] `price_estimate` totals equal `computeEstimate` for the same spec;
      owner adjustments require a reason.
- [ ] `events_since` returns only events after the cursor.
- [ ] `pnpm gate` passes; migration is additive with a rollback block.
- [ ] Owner gates passed and the endpoint verified on garonhome: 401 without a
      token, tools listed with the service token, one connector app works and
      a write tool asks for confirmation.

Test Plan:
- Unit: `apps/web/lib/auth/__tests__/service-token.unit.test.ts`.
- Integration: `apps/web/lib/mcp/__tests__/mcp.integration.test.ts`,
  `oauth.integration.test.ts`, `write-tools.integration.test.ts`.
- Manual after deploy: the steps recorded in the runbook's Track K log.

Build:
Runbook Track K (K0 to K6). Owner gates: setting secrets in garonhome's
`.env`, deploying, and the tunnel hostname.
