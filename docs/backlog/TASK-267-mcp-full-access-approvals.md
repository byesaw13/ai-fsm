# TASK-267: Full connector access, with owner approval for risky actions

Status:
In Progress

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
- Per-tool `clients` filter. New tools are hidden from the `dovetails-os` client, which keeps exactly its 27 tools.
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

Deploy notes:
- Order: build the new web and worker images first, then apply migrations 231-232, then swap the containers immediately (keep the window to seconds), at a quiet time.
- Why: 232 narrows `action_items_open_unique` with `action_type <> 'commitment'`. The old `ON CONFLICT ... WHERE resolved_at IS NULL AND source_capture_id IS NULL` in deposit-request.ts no longer infers that index, so estimate approvals (including customer portal approvals) fail until the new image is running. The new predicate works against both the old and new index.
- Checklist: 231 adds an RLS table and 232 adds a column, so run the `scripts/db-provision-runtime.sh` grants if production's runtime role needs them (a deploy-time step, as for 225 and 229).

Related:
TASK-261, TASK-265, TASK-266
