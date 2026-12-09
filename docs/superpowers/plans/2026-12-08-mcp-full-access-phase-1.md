# MCP Full Access — Phase 0 + 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Risky connector actions (customer sends, pricing, deletes) wait for Nick's approval: a tap on a clear phone notification, the ai-fsm approvals screen, or a one-time code typed in chat. The connector also gains invoice, payment, expense and commitment tools, and `notify_owner` opens to Claude.

**Architecture:** A write tool may declare `risk`. The MCP server then stores an `approval_requests` row and pushes a notification with Approve/Deny buttons instead of running the tool. Approving (by push action, screen, or `approve_request` with the code) runs the stored input through the tool's own `/api/v1` route, after a revision check. All new tools are hidden from the `dovetails-os` client.

**Tech Stack:** Next.js app router, TypeScript, zod 3, raw SQL migrations with RLS, `@modelcontextprotocol/sdk`, Web Push (`public/sw.js`), vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-mcp-full-access-design.md` (rev 3, approved)

## Global Constraints

- Every write goes through an `/api/v1` route via `callRoute`/`callInternalApi`. No SQL writes on business tables from tool code.
- Risky kinds are exactly: `customer_send`, `pricing`, `delete`.
- Approval requests expire **72 hours** after creation.
- Chat code: **6 digits**, stored only as a SHA-256 hash, one use, valid only for its own request. **5 wrong codes** set status `locked` (approve only from the screen or the notification after that). Denying needs no code.
- Push title ≤ 80 chars, body ≤ 180 chars (`lib/push/payload.ts` clamps). The title starts with the action ("Approve? Send invoice INV-0042"). The body names who, what and amount, the asking app, and ends with `Code 123456`.
- `decided_via` values: `notification`, `screen`, `chat_code`.
- The `dovetails-os` client sees exactly today's 27 tools (19 read + 7 write + `notify_owner`).
- Every write tool: `destructiveHint: true`. Every read tool: `readOnlyHint: true`.
- `notify_owner` clients: `["dovetails-os", "claude"]`.
- Migrations are additive and reversible; next numbers are `231`, `232`.
- Repo rules: backlog task cites `ROADMAP.md` Phase 5; same change updates `docs/canonical/ARCHITECTURE.md` MCP section and `docs/working/system-map.md`.

## Review Focus

1. **Double approval** (Nick taps Approve on the notification while also typing the code in chat): exactly one execution. The second attempt gets "already approved".
2. **Expired login on notification tap:** if the Approve action's fetch returns 401, the service worker opens `/app/approvals/<id>` instead of failing silently.
3. **The route refuses during execution** (e.g. the invoice's client has no email): status `failed`, the route's message is stored, and a follow-up push says "Couldn't send invoice INV-0042: <message>".
4. **An action that can't run is never offered for approval:** `send_invoice` for an invoice whose client has no email or phone throws `ToolUserError` at request time, with no row and no push.
5. **Approving after expiry** returns "This request expired; ask again" and runs nothing.

---

### Task 0: Record the decisions (no code; done by the planning session in Notion)

- [ ] **Step 1:** In the Notion Decision Log (`collection://42da9e3f-3cdf-817c-9044-000bda26fb59`), fetch the schema, then add three rows dated 2026-12-08, owner-approved, citing the design doc path and the *Independent Architecture Reconciliation* page:
  - **O-1:** build on ai-fsm (amends 00A-01 / IR-06).
  - **O-2:** Claude (chat + scheduled tasks) is the management layer; DovetailsOS is retired after two weeks in parallel.
  - **O-5:** connector risky actions need server-side approval.
- [ ] **Step 2:** Tell Nick the three rows were added, with links. START HERE is not edited; that's his planning partner's job.

### Task 1: Docs and backlog

**Files:**
- Create: `docs/backlog/TASK-267-mcp-full-access-approvals.md` (cites ROADMAP Phase 5, links the spec and this plan)
- Modify: `docs/canonical/ROADMAP.md` Phase 5. Rename it to "Phase 5 — Claude and DovetailsOS connection". Replace the bullet "No tool sends anything to a customer." with: "Customer sends, pricing and deletes run only after the owner approves that exact request (TASK-267)." Add TASK-267 to the task list.
- Modify: `docs/canonical/ARCHITECTURE.md`. The status row reads "Live (Phase 5)" (fixes the stale "not deployed"). Add an **Approvals** paragraph after **Writes** describing the flow, the 72 h expiry, the code rules and `decided_via`.
- Modify: `docs/working/system-map.md` (add TASK-267 under the MCP / Phase 5 area)

- [ ] **Step 1:** Write the four doc changes.
- [ ] **Step 2:** `git commit -m "docs: TASK-267 approvals and full connector access"`

### Task 2: Tool module plumbing

**Files:**
- Modify: `apps/web/lib/mcp/tools/types.ts`, `apps/web/lib/mcp/internal-api.ts`, `apps/web/lib/mcp/tools/write/call-route.ts`, `apps/web/lib/mcp/server.ts`
- Test: `apps/web/lib/mcp/__tests__/tool-listing.unit.test.ts` (new)

**Interfaces (Produces):**
```ts
// types.ts
export type RiskKind = "customer_send" | "pricing" | "delete";
export interface ApprovalSummary {
  title: string;            // e.g. "Send invoice INV-0042"
  body: string;             // who/what/amount, no code (the code is appended by the approval lib)
  entity_type: string;      // "invoice" | "pricing_settings" | "price_book" | "payment" | "expense" | ...
  entity_id: string | null;
}
// added to ToolModule, WriteToolModule, PushToolModule:
hiddenFrom?: string[];      // client slugs that must not see the tool
// added to WriteToolModule:
risk?: RiskKind;
summarize?(ctx: Session, input: unknown): Promise<ApprovalSummary>;   // required when risk is set; may throw ToolUserError
readRevision?(ctx: Session, input: unknown): Promise<string | null>; // record's updated_at (ISO) or null if it has none
// internal-api.ts
export type InternalMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
callInternalApi(client, method, path, body, opts: { traceId: string; accountId: string; allowCustomerSend?: boolean })
// call-route.ts
callRoute(ctx, method, path, body?, opts?: { allowCustomerSend?: boolean })
// server.ts
export const DOS_CLIENT = "dovetails-os";
export function visibleTools(client: string | undefined): AnyToolModule[];
```

- [ ] **Step 1: Write the failing tests** in `tool-listing.unit.test.ts`:
  - `visibleTools("dovetails-os").map(t => t.name)` equals the current 27 names, in today's order (copy the literal list from `tools/index.ts` plus `notify_owner`).
  - `visibleTools("claude")` includes `notify_owner`, and every tool with `hiddenFrom` containing `"dovetails-os"`.
  - Every `kind: "write"` tool has `annotations.destructiveHint === true`, and every tool with `risk` has a `summarize` function.
  - `callInternalApi` rejects `/api/v1/invoices/x/send` without `allowCustomerSend` and passes the path check with it (mock `fetch` and `resolveServiceOwner`).
- [ ] **Step 2:** Run `pnpm --filter @ai-fsm/web vitest run lib/mcp/__tests__/tool-listing.unit.test.ts`. Expected: FAIL (`visibleTools` not exported).
- [ ] **Step 3:** Implement. `createMcpServer` uses `visibleTools(session.client)`, which replaces the push-only `clients` check: a push tool still needs its `clients` list, and any tool with `hiddenFrom` including the client is skipped. In `callInternalApi`, a `CUSTOMER_SEND_PATH` path is allowed only when `allowCustomerSend` is true.
- [ ] **Step 4:** Run the same command, then `pnpm --filter @ai-fsm/web test:unit`. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(mcp): per-tool hiddenFrom, risk fields, wider internal methods"`

### Task 3: Migration 231 — approval_requests

**Files:**
- Create: `db/migrations/231_approval_requests.sql` (follow `225_mcp_oauth.sql` for RLS: enable, force, account policy on `app.current_account_id`, grants to `ai_fsm_web`)

Columns: `id uuid pk default gen_random_uuid()`, `account_id uuid not null references accounts on delete cascade`, `tool_name text not null`, `input jsonb not null`, `risk text not null check (risk in ('customer_send','pricing','delete'))`, `summary_title text not null`, `summary_body text not null`, `entity_type text not null`, `entity_id uuid`, `revision text`, `requested_by_client text not null`, `requested_by_user uuid references users on delete set null`, `code_hash text not null`, `failed_code_attempts int not null default 0`, `status text not null default 'pending' check (status in ('pending','approved','denied','expired','failed','locked'))`, `decided_by uuid references users on delete set null`, `decided_via text check (decided_via in ('notification','screen','chat_code'))`, `result jsonb`, `error text`, `expires_at timestamptz not null default now() + interval '72 hours'`, `created_at timestamptz not null default now()`, `decided_at timestamptz`. Index `(account_id, status, created_at desc)`.

- [ ] **Step 1:** Write the migration.
- [ ] **Step 2:** Run `pnpm db:migrate` against the dev DB. Expected: applies cleanly, then run it again: no-op.
- [ ] **Step 3:** `git commit -m "feat(db): 231 approval_requests"`

### Task 4: Approval library

**Files:**
- Create: `apps/web/lib/approvals/codes.ts`, `apps/web/lib/approvals/requests.ts`, `apps/web/lib/approvals/execute.ts`
- Test: `apps/web/lib/approvals/__tests__/codes.unit.test.ts`, `apps/web/lib/approvals/__tests__/approvals.integration.test.ts`

**Interfaces (Produces):**
```ts
// codes.ts
export function newApprovalCode(): { code: string; hash: string };  // crypto.randomInt, zero-padded 6 digits; hash = sha256 hex
export function codeMatches(code: string, hash: string): boolean;  // timingSafeEqual on hashes
// requests.ts
export type DecidedVia = "notification" | "screen" | "chat_code";
export interface ApprovalRow { id: string; status: string; tool_name: string; summary_title: string; summary_body: string;
  risk: RiskKind; entity_type: string; entity_id: string | null; expires_at: string; created_at: string;
  requested_by_client: string; decided_via: string | null; error: string | null; result: unknown }
export async function createApprovalRequest(ctx: Session, tool: WriteToolModule, input: unknown):
  Promise<{ approval_id: string; status: "awaiting_approval"; summary: string; expires_at: string }>;
export async function listApprovals(session: AuthSession, status?: string): Promise<ApprovalRow[]>;
export async function getApproval(session: AuthSession, id: string): Promise<ApprovalRow>;
export async function denyApproval(session: AuthSession, id: string, via: DecidedVia): Promise<ApprovalRow>;
// execute.ts (imports DecidedVia from requests.ts)
export async function approveAndExecute(session: AuthSession, id: string, via: DecidedVia, code?: string): Promise<ApprovalRow>;
```
Behaviour:
- `createApprovalRequest` calls `tool.summarize` (whose `ToolUserError` propagates) and `tool.readRevision`, then inserts the row with an `appendAuditLog` entry `entity_type: 'approval_request'`. After commit it calls `sendPushToUsers` for owners with `{ title: "Approve? " + summary.title, body: summary.body + " · " + client + " · Code " + code, url: "/app/approvals/" + id, tag: "approval-" + id, approvalId: id }` (Task 5 adds `approvalId`).
- `approveAndExecute` runs `SELECT … FOR UPDATE` in one transaction, then checks in order:
  1. status `pending` (or `locked` when `via !== "chat_code"`), else ToolUserError `This request is already <status>`;
  2. `expires_at > now()`, else set `expired` and throw `This request expired; ask again`;
  3. for `chat_code`, `codeMatches`; on a miss, increment `failed_code_attempts`, set `locked` at 5, and throw `Wrong code` / `Too many wrong codes; approve it in Dovetails`;
  4. `readRevision` equals the stored revision, else set `failed` with error `It changed since the request; ask again`.

  It then sets `approved`, `decided_by`, `decided_via` and commits. After that it runs `tool.run` with a `Session` rebuilt from the row (`client = requested_by_client`, `accountId`, new `traceId`, `userId = session.userId`) and `allowCustomerSend` for `customer_send`, stores `result` (or `status failed` + `error` = the ToolUserError message), and pushes the outcome: `Done: <title>` or `Couldn't <title lowercase first letter>: <error>`.

- [ ] **Step 1: Write failing tests.**
  - `codes.unit.test.ts`: the code matches `/^\d{6}$/`; `codeMatches(code, hash)` is true and false for any other 6 digits; 1000 codes yield more than 990 distinct values.
  - `approvals.integration.test.ts`, using a fake risky tool whose `run` records calls:
    - `approve via screen runs the tool once`;
    - `approve twice → second throws "already approved", run called once`;
    - `chat_code wrong ×5 → locked; screen approve still works`;
    - `chat_code reused after approval → "already approved"`;
    - `code of request A on request B → Wrong code`;
    - `expired → "This request expired; ask again", run not called`;
    - `revision changed → status failed, run not called`;
    - `tool run throws ToolUserError("No email on file") → status failed, error stored`;
    - `summarize throws → no row inserted`;
    - `deny → status denied, run not called`.
- [ ] **Step 2:** Run `pnpm --filter @ai-fsm/web vitest run lib/approvals`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement the three files.
- [ ] **Step 4:** Run the same command, with `TEST_DATABASE_URL` and `TEST_RUNTIME_DATABASE_URL` set for the integration file. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(approvals): request, code, approve-and-execute library"`

### Task 5: Push with Approve/Deny actions

**Files:**
- Modify: `apps/web/lib/push/payload.ts` (`PushInput.approvalId?: string`; when set, `PushMessage.data.approvalId` is included and `actions: [{action:"approve",title:"Approve"},{action:"deny",title:"Deny"}]` is added)
- Modify: `apps/web/public/sw.js`. The `push` handler passes `actions`, and `data.approvalId` and `requireInteraction: true` when `approvalId` is set. `notificationclick` with `event.action` `approve`/`deny` and an `approvalId` does `fetch("/api/v1/approvals/"+id+"/"+action, {method:"POST", credentials:"same-origin", headers:{"content-type":"application/json"}, body:'{"via":"notification"}'})`. A non-2xx 401/403 opens `/app/approvals/<id>`. Any other error shows a notification with the route's message. A plain click keeps today's navigate behaviour.
- Test: `apps/web/lib/push/__tests__/payload.unit.test.ts` (extend)

- [ ] **Step 1:** Add tests: `buildPushPayload({title, approvalId:"a1"})` has `data.approvalId === "a1"` and two actions in order approve, deny; without `approvalId` it has no `actions` key.
- [ ] **Step 2:** Run `pnpm --filter @ai-fsm/web vitest run lib/push`. Expected: FAIL.
- [ ] **Step 3:** Implement `payload.ts` and `sw.js`.
- [ ] **Step 4:** Run the same command. Expected: PASS. Manual check is in Task 13.
- [ ] **Step 5:** `git commit -m "feat(push): approve/deny actions on approval notifications"`

### Task 6: Approval routes

**Files:**
- Create: `apps/web/app/api/v1/approvals/route.ts` (GET `?status=`), `apps/web/app/api/v1/approvals/[id]/route.ts` (GET), `apps/web/app/api/v1/approvals/[id]/approve/route.ts` (POST `{via, code?}`), `apps/web/app/api/v1/approvals/[id]/deny/route.ts` (POST `{via}`)
- Test: `apps/web/app/api/v1/approvals/__tests__/approvals-routes.integration.test.ts`

All use `withRole(["owner"])`. On **approve**: when `session.client` is set (a loopback MCP call), `via` must be `chat_code` and `code` is required. A cookie session may not use `chat_code`. These routes are the only callers of `approveAndExecute` and `denyApproval`.

- [ ] **Step 1:** Write failing tests:
  - `MCP loopback approve without code → 400`;
  - `cookie session approve via screen → 200 and status approved`;
  - `admin role → 403`;
  - `GET list returns pending newest first`.
- [ ] **Step 2:** Run `pnpm --filter @ai-fsm/web vitest run app/api/v1/approvals`. Expected: FAIL.
- [ ] **Step 3:** Implement the routes, with zod bodies `{ via: z.enum([...]), code: z.string().regex(/^\d{6}$/).optional() }`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(api): approvals routes"`

### Task 7: Risky tools in the MCP server, approval tools, pricing behind approval

**Files:**
- Modify: `apps/web/lib/mcp/server.ts`. For a write tool with `risk`, the handler returns `createApprovalRequest(session, tool, args)` instead of `tool.run`.
- Modify: `tools/write/update-pricing-setting.ts` and `tools/write/update-price-book-item.ts`. Set `risk: "pricing"`. `summarize` reads current values and lists changed fields as `labor billing $85.00/h → $95.00/h` (`money()` for cents fields, percent for pct fields). `readRevision` returns the settings row's or price-book row's `updated_at`.
- Create: `tools/write/approve-request.ts` (`approve_request {approval_id, code}`, POST `/api/v1/approvals/:id/approve` with `via: "chat_code"`), `tools/write/deny-request.ts` (`deny_request {approval_id}`), `tools/list-approval-requests.ts` (read, `status` filter default `pending`), `tools/get-approval-status.ts` (read). All `hiddenFrom: ["dovetails-os"]`.
- Modify: `tools/index.ts`
- Test: extend `apps/web/lib/mcp/__tests__/write-tools.integration.test.ts`

Descriptions:
- `approve_request`: "Approve a waiting request with the 6-digit code from the owner's phone notification. Only the owner has the code; never guess or reuse one."
- Risky tools' descriptions end with: "Needs the owner's approval: this files a request and pings the owner's phone; nothing happens until they approve. Before calling, tell the owner exactly who and what it affects."

- [ ] **Step 1:** Write failing tests:
  - `update_pricing_setting returns awaiting_approval and the setting is unchanged`;
  - `approve_request with the code applies it`, where the test reads the code by intercepting `sendPushToUsers`;
  - `approve_request with the wrong code → isError "Wrong code"`;
  - `dovetails-os listing has no approve_request`.
- [ ] **Step 2:** Run `pnpm --filter @ai-fsm/web vitest run lib/mcp/__tests__/write-tools.integration.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command, plus `tool-listing.unit.test.ts`. Expected: PASS. The DovetailsOS list is still 27 names.
- [ ] **Step 5:** `git commit -m "feat(mcp): risky tools file approval requests; approve/deny tools; pricing behind approval"`

### Task 8: Approvals screen

**Files:**
- Create: `apps/web/app/app/approvals/page.tsx` (pending list, then the last 20 decided) and `apps/web/app/app/approvals/[id]/page.tsx` (full summary, asking app, created and expires times, Approve and Deny buttons posting `via: "screen"`, result or error after deciding)
- Follow `docs/working/ux-implementation-direction.md` and the existing `app/app/action-queue` page for layout and components.
- Test: `apps/web/app/app/approvals/__tests__/approvals-page.unit.test.tsx` (renders title/body, hides buttons when not pending)

- [ ] **Step 1:** Write the failing render tests.
- [ ] **Step 2:** Run `pnpm --filter @ai-fsm/web vitest run app/app/approvals`. Expected: FAIL.
- [ ] **Step 3:** Implement both pages.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(ui): approvals screen"`

### Task 9: notify_owner for Claude

**Files:**
- Modify: `apps/web/lib/mcp/tools/write/notify-owner.ts`. `clients: ["dovetails-os", "claude"]`. `message_id` becomes optional, and a new optional `url` (must start with `/`, max 200) is added. The tap URL is `/os?m=<message_id>` when `message_id` is given, else `url`, else `/`. The 3-per-10-minutes and 24-per-day caps stay per account.
- Test: extend `apps/web/lib/mcp/__tests__/notify-owner.integration.test.ts`

- [ ] **Step 1:** Write failing tests: `claude client can notify (sent ≥ 0, audit row client = claude)`; `url not starting with / → invalid arguments`; `chatgpt client → not listed`.
- [ ] **Step 2:** Run `pnpm --filter @ai-fsm/web vitest run lib/mcp/__tests__/notify-owner.integration.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(mcp): notify_owner open to Claude"`

### Task 10: Commitments

**Files:**
- Create: `db/migrations/232_action_items_commitments.sql`. Widens the `action_items.entity_type` check to add `'client','property','visit','none'`, makes `entity_id` nullable, and adds `notes text`. The down section restores the old check, but only once there are no rows with the new values.
- Create: `apps/web/app/api/v1/action-items/route.ts` (POST `{title (1-200), due_at?, entity_type?, entity_id?, notes?}`). `action_type` is `'commitment'`, `entity_type` defaults to `'none'`, and the route writes an audit row.
- Create: `apps/web/lib/mcp/tools/write/create-commitment.ts` (`create_commitment`, calls the POST route) and `apps/web/lib/mcp/tools/list-commitments.ts` (read; `action_type = 'commitment'`; filters `open` (default true) and `due_before`; returns id, title, due_at, entity, notes, created_at, resolved_at). Both `hiddenFrom: ["dovetails-os"]`. `resolve_action_item` arrives in a later phase; until then Nick resolves commitments in the app.
- Test: `apps/web/app/api/v1/action-items/__tests__/create.integration.test.ts` and a case in `write-tools.integration.test.ts`

- [ ] **Step 1:** Write failing tests: `POST with only a title → 201, entity_type none`; `entity_type client without entity_id → 400`; `create_commitment then list_commitments shows it open`.
- [ ] **Step 2:** Run `pnpm --filter @ai-fsm/web vitest run app/api/v1/action-items lib/mcp/__tests__/write-tools.integration.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the migration, route and tools, then run `pnpm db:migrate`.
- [ ] **Step 4:** Run the same command. Expected: PASS. The existing `resolve` unit test still passes.
- [ ] **Step 5:** `git commit -m "feat: commitments on action_items, create/list tools"`

### Task 11: Invoice and payment tools

**Files:** one file per tool under `apps/web/lib/mcp/tools/write/` (writes) or `apps/web/lib/mcp/tools/` (reads). Each input shape mirrors the route's zod schema in its `route.ts`. Each returns a compact object: ids, number, status, totals via `money()`, `updated_at`. All `hiddenFrom: ["dovetails-os"]`.

| Tool | Route(s) | Risk |
|---|---|---|
| `list_invoices` (read: status, client_id, limit ≤ 100) | SQL like `list-unpaid-invoices.ts`, any status | — |
| `create_invoice` | POST `/api/v1/invoices` | — |
| `create_deposit_invoice` | POST `/api/v1/jobs/:id/deposit-invoice` | — |
| `create_progress_invoice` | POST `/api/v1/jobs/:id/progress-invoice` | — |
| `update_invoice` | PATCH `/api/v1/invoices/:id` | — |
| `manage_invoice_lines` (`action: add/update/remove`) | POST `…/line-items`, PATCH and DELETE `…/line-items/:lineItemId` | — |
| `add_labor_from_time` | POST `…/labor-from-time` | — |
| `add_materials_from_expenses` | POST `…/materials-from-expenses` | — |
| `link_expenses_to_invoice` | POST `…/link-expenses` | — |
| `set_invoice_labor_rate` | POST `…/labor-rate` | — |
| `change_invoice_status` | POST `…/transition` | — |
| `create_square_payment_link` | POST `…/square-link` | — |
| `record_payment` | POST `…/payments` | — |
| `send_invoice` | POST `…/send` | `customer_send` |
| `delete_invoice` | DELETE `/api/v1/invoices/:id` | `delete` |
| `delete_payment` | DELETE `/api/v1/payments/:id` | `delete` |

Risky summaries:
- `send_invoice`: title `Send invoice INV-0042`, body `To Sarah Lee (sarah@…) · $1,240.00`. Throw `ToolUserError("Sarah Lee has no email or phone on file")` when the client has neither.
- `delete_invoice`: title `Delete invoice INV-0042`, body `Sarah Lee · $1,240.00 · status sent · permanent`.
- `delete_payment`: title `Delete payment $300.00`, body `On INV-0042 · Sarah Lee · Zelle 2026-12-01 · permanent`.
- `readRevision` returns the invoice's `updated_at`, or the payment's `created_at` for `delete_payment`.

- [ ] **Step 1:** Write failing integration tests, wiring the real route handlers into the loopback stub as the file already does:
  - one happy path per non-risky tool;
  - `send_invoice → awaiting_approval, invoice still draft/sent unchanged, push body contains "To " and "$"`;
  - `approve via screen → route /send called once`;
  - `send_invoice for a client with no email or phone → isError, no approval row`;
  - `delete_invoice approved → invoice gone`;
  - `every tool's routes exist under app/api/v1`: walk each tool's `routes` and assert the route file exists.
- [ ] **Step 2:** Run `pnpm --filter @ai-fsm/web vitest run lib/mcp/__tests__/write-tools.integration.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the tools and register them in `tools/index.ts`.
- [ ] **Step 4:** Run the same command, plus the listing test. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(mcp): invoice and payment tools"`

### Task 12: Expense tools

Same pattern as Task 11.

| Tool | Route | Risk |
|---|---|---|
| `list_expenses` (read: since, job_id, category, limit) | GET `/api/v1/expenses` via loopback, or SQL | — |
| `get_expense` (read) | GET `/api/v1/expenses/:id` | — |
| `create_expense` | POST `/api/v1/expenses` | — |
| `update_expense` | PATCH `/api/v1/expenses/:id` | — |
| `set_expense_lines` | PUT `/api/v1/expenses/:id/line-items` | — |
| `delete_expense` | DELETE `/api/v1/expenses/:id` | `delete` |

The `delete_expense` summary is `Delete expense $84.12`, body `Home Depot · 2026-12-03 · Miller job · permanent`. Receipt upload and scan stay out.

- [ ] **Step 1:** Write failing tests: a happy path for each tool; `delete_expense → awaiting_approval, expense still there`.
- [ ] **Step 2:** Run the write-tools test. Expected: FAIL.
- [ ] **Step 3:** Implement and register the tools.
- [ ] **Step 4:** Run the same test, then `pnpm gate:fast`. Expected: PASS.
- [ ] **Step 5:** `git commit -m "feat(mcp): expense tools"`

### Task 13: Ship (owner gates)

- [ ] **Step 1:** Run `pnpm gate` (full). Expected: all green. Then open the PR with `/ship`, and resolve the Codex review threads (branch protection requires it).
- [ ] **Step 2 (owner gate):** Ask Nick to merge. Deploy follows `docs/DEPLOYMENT_RUNBOOK.md`: rollback image tag `ai-fsm-web:pre-task-267`, `pg_dump` backup, `./scripts/deploy.sh`, migrations 231 and 232 applied.
- [ ] **Step 3: Live checks with Nick.**
  - In claude.ai, refresh the connector and set the new reads to *Always allow* and writes to *Needs approval*.
  - Raise the minimum service fee by $1 → a request is filed → the push arrives with a clear title, body and code → Deny on the notification → status denied.
  - Repeat, then approve by typing the code in chat → applied (then set it back the same way).
  - Approve from the `/app/approvals` screen once.
  - `dovetails-os`: tool list unchanged (27).
- [ ] **Step 4:** Update the memory note and `docs/working/build-runbook.md` "Current state".
