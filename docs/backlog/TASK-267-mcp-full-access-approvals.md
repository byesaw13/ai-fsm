# TASK-267: Full connector access, with owner approval for risky actions

Status:
In Progress (phase 1 live 2026-12-09, #811 and #812, main 39716039; phase 2 brains in progress)

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — Claude and DovetailsOS connection

Severity:
Medium. Claude can read the business but can do only a few writes, and the rule "no tool sends anything to a customer" blocks invoices, estimates and reports. Opening the connector without a second lock would let a prompt alone send to a customer, change prices or delete records.

Owner decision (2026-12-08): ai-fsm is the one system and Claude (chat and scheduled tasks) is the management layer. Every feature is reachable through the connector. Customer sends, pricing changes and deletes wait for the owner's approval of that exact request.

Design: `docs/superpowers/specs/2026-12-08-mcp-full-access-design.md`
Plan (Phase 0 + 1): `docs/superpowers/plans/2026-12-08-mcp-full-access-phase-1.md`

Scope (Phase 1):
- Approval requests: a risky tool (kind `customer_send`, `pricing` or `delete`) stores the tool, its exact input, the record's revision, the calling client and a plain summary. It does not run. It pushes a notification with Approve and Deny buttons and returns `awaiting_approval`.
- Requests expire 72 hours after creation. Approving after that runs nothing.
- Chat approval: the notification ends with a 6-digit code. `approve_request` takes the request id and the code. The code is stored only as a SHA-256 hash, works once and only for its own request. Five wrong codes lock the request (approve then only from the screen or the notification). `deny_request` needs no code. `get_approval_status` shows the outcome.
- Approvals screen in the app. The audit row records `decided_via`: `notification`, `screen` or `chat_code`.
- On approval the stored input runs through the tool's own `/api/v1` route, after a revision check. If the route refuses, the request is `failed`, the message is kept, and a follow-up push says so.
- Per-tool `hiddenFrom`. Every new tool has `hiddenFrom: ["dovetails-os"]`, so that client keeps exactly its 27 tools. The service token is always client `dovetails-os` (another `x-mcp-client` is a 401).
- Filing caps: at most 10 open (pending or locked, unexpired) requests per account and 20 filed per hour. A lockout (5 wrong codes) pushes "Approval locked" to the owners.
- `update_pricing_setting` and `update_price_book_item` move behind approval.
- New tools: invoices, payments and expenses; `create_commitment` and `list_commitments`; `notify_owner` opened to Claude.
- Docs: ROADMAP Phase 5, ARCHITECTURE MCP section, system map.

Out of scope:
- The later phases (customers through catalog and settings, scoreboard, brains repo, retiring DovetailsOS). Each is its own PR.
- Unattended risky actions. Scheduled runs can only file requests.

Acceptance Criteria:
- 1.1 A risky tool never calls its route directly. It files a request and pushes the notification.
- 1.2 Approving by notification, screen or code runs the stored input once. A second approval gets "already approved".
- 1.3 An expired, locked or changed-record request runs nothing and says why.
- 1.4 An action that cannot run (for example an invoice whose client has no email or phone) is never offered for approval.
- 1.5 The `dovetails-os` client still lists 27 tools.

Test Plan:
- Unit and integration tests per the plan: approve, decline, expired, locked, double approval, route refusal, client filter.

Pulled forward from phase 3 (owner, 2026-12-09): `create_client` (name, type homeowner or realtor, company, email, phone, extra phones kept in notes; returns the existing customer for the same phone or email) and `create_property` (address, the customer's role owner/realtor/property manager, optional outside owner; returns the existing property at the same address). Neither needs approval. With a property, `update_invoice` can mark an invoice realtor-sponsored. The clients, properties and property-contacts routes now record the calling app in the audit log, and `GET /api/v1/properties` runs in the account's RLS session. `update_client` (owner, 2026-12-09) changes an existing customer's name, type, company, email, phone or mailing address and appends to notes; only given fields change, nothing is blanked, travel and pricing terms are excluded (rule 7), no approval. `GET /api/v1/clients/[id]` now runs in the account's RLS session.

Deploy notes:
- Why the order matters: 232 narrows `action_items_open_unique` with `action_type <> 'commitment'`. The old `ON CONFLICT ... WHERE resolved_at IS NULL AND source_capture_id IS NULL` in deposit-request.ts no longer infers that index, so estimate approvals (including customer portal approvals) fail from the moment 232 is applied until the new web image is running. The new predicate works against both the old and new index. `scripts/deploy-garonhome.sh` applies migrations first, then runs `docker compose build web worker` (minutes on a cold cache), then `up -d web worker`; so pre-build to make that build a cache hit and keep the window to seconds.
- Procedure, at a quiet time, on garonhome:
  1. Put the deploy checkout at the merge commit (what the deploy script will reset to):
     `cd /opt/business/ai-fsm/repo && git fetch origin main && git checkout main && git reset --hard origin/main`
  2. Keep the rollback image (before building, since the build retags `latest`): `docker tag ai-fsm-web:latest ai-fsm-web:pre-task-267` (and `docker tag ai-fsm-worker:latest ai-fsm-worker:pre-task-267`). If the env file sets `APP_TAG`, use that tag in place of `latest` here and below. Take the usual `pg_dump` backup.
  3. Pre-build exactly as the script does (it exports the env file, then uses its compose file; the project name comes from the env file's `COMPOSE_PROJECT_NAME`, else the compose file's `name: ai-fsm`):
     `(set -a; . /opt/business/ai-fsm/env/.env; set +a; docker compose --env-file /opt/business/ai-fsm/env/.env -f /opt/business/ai-fsm/repo/infra/compose.garonhome.yml build web worker)`
  4. Deploy: `./scripts/deploy.sh` from the dev checkout (it SSHes to garonhome and runs `scripts/deploy-garonhome.sh` in `/opt/business/ai-fsm/repo`). It migrates 231-232, its build is a cache hit, and it swaps web and worker. If `main` moved between steps 1 and 4, the build is not a cache hit: stop and redo from step 1.
- If the build fails after the migrations ran, portal and estimate approvals fail until a fixed image is up. Rolling back to `ai-fsm-web:pre-task-267` does not cure that (the old image has the old `ON CONFLICT`); roll forward with a fixed image. Use the rollback image for other regressions: `docker tag ai-fsm-web:pre-task-267 ai-fsm-web:latest`, then `up -d web` with the same env file and compose file.
- Grants: production's web tier connects as `ai_fsm`, the owner role, so the `scripts/db-provision-runtime.sh` grants for 231 (RLS table) and 232 (column) are optional; they matter only for a tier running as `ai_fsm_web`.

Related:
TASK-261, TASK-265, TASK-266
