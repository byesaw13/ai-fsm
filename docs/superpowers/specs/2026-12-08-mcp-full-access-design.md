# MCP full access — design

Date: 2026-12-08 · Owner: Nick · Status: draft for owner approval

## Intent

Nick wants to **run the business from chat**. Claude (via the claude.ai
"Dovetails FSM" connector) should be able to do anything the ai-fsm app can do:
read, create, change, send, and adjust settings. Each write still waits for
Nick's OK.

Approval lives **in Claude**, not in ai-fsm. Claude asks before running a
write tool, and Nick sets each tool to *Always allow* or *Needs approval* in
the connector's settings on claude.ai. ai-fsm does not build an approval queue.

## Today

- `apps/web/lib/mcp/tools/index.ts` exposes 26 tools: 19 read (SQL in a
  read-only, row-level-security-scoped session), 7 write (loopback calls to
  `/api/v1` routes through `internal-api.ts` / `call-route.ts`, so each write
  gets the route's validation, pricing and audit log), and 1 push tool
  (`notify_owner`, DovetailsOS only).
- `/api/v1` has 212 route files. Most business features have no tool yet:
  invoices, payments, expenses, jobs, work orders, change orders, booking
  requests, client and property edits, visit lifecycle, time clock and work
  sessions, vehicles, travel, materials catalog, automations, attention items,
  reports, and account settings.
- `internal-api.ts` blocks every path matching `CUSTOMER_SEND_PATH`
  (`/send|sms|email|portal|outbox/i`) and only allows GET/POST/PATCH.
- Every write is annotated `DESTRUCTIVE` (`destructiveHint: true`).

## Goals

1. Every business feature in the app can be done through the connector.
2. Each write is its own clearly named tool, so the approval prompt reads like
   the action ("Send invoice INV-0042 to Sarah Lee, $1,240").
3. Reads and writes are separate tools, so Nick can set every read to *Always
   allow* and every write to *Needs approval*.
4. Every write still goes through the existing `/api/v1` route: no new SQL
   write paths, same validation, same audit log (with `client` = the calling
   app).

## Non-goals

- No approval queue, pending-request store, or push-to-approve in ai-fsm.
- No new business features. Tools wrap what the routes already do.
- No change to DovetailsOS behaviour (see Constraints).

## Anti-goals (a failure even if it works)

- Tools so vague or numerous that Claude picks the wrong one, or approval
  prompts Nick can't read at a glance.
- Any customer-facing send that can happen without a visible, specific approval
  prompt.
- A tool that reaches past the route layer into the database for a write.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| A | One tool per route (~200) | Complete and mechanical, but Claude picks among near-duplicates badly and the settings page becomes 200 switches. |
| **B** | **Tools shaped around tasks (~70–90), each calling existing routes** | **More design work per tool, but approval prompts read like the action, and reads and writes split cleanly. Chosen by Nick 2026-12-08.** |
| C | One generic "call any route" tool | Fastest, but approvals show raw paths and JSON, there's no way to allow reads while gating writes, and Claude has to guess request shapes. |

## Decisions

**Owner-decided**
- Approach B.
- Approval happens in Claude (chat prompt or per-tool connector setting).
- Run the business from chat. This includes **sending to customers**, behind
  approval, which reverses today's "connector never contacts customers" rule.

**Builder's calls (marked for Nick to check)**
- **Customer-send tools are a distinct kind.** A write-tool flag
  `sendsToCustomer: true` replaces the blanket `CUSTOMER_SEND_PATH` ban. A
  tool may call a send/sms/email path only if it carries the flag *and* that
  path is in its `routes` list. Each such tool's description starts with
  "SENDS TO THE CUSTOMER:", and its annotations add `openWorldHint: true`.
- **DovetailsOS keeps exactly its current tools.** It runs on its own clock
  with no chat approval, so the new write tools and every customer-send tool
  are listed only to chat connector clients (`client !== "dovetails-os"`).
  The existing `clients` filter used by push tools becomes an optional field on
  every tool kind.
- **All writes keep `destructiveHint: true`**, including harmless ones, so
  claude.ai's default for each is "ask". Nick can loosen individual tools in
  settings.
- **New reads may call GET routes over loopback** instead of new SQL, where a
  route already returns what's needed. `InternalMethod` grows to
  GET/POST/PUT/PATCH/DELETE.
- **Left out on purpose** (security plumbing or binary, not business
  features): login, logout and sessions auth; portal auth; user passwords;
  connected-apps revoke; Square credential PUT (the Square *test* and
  payment-link actions are in); push subscribe; admin portal preview;
  photo, receipt, audio, logo and document **uploads and downloads**;
  CSV import of clients and expenses. The `/estimates/ai-*` assist routes are
  also left out because Claude does that work itself and `draft_estimate`
  already covers estimating.
- **Deletes are included**, each as its own tool whose description says the
  delete is permanent.

## Tool inventory (target)

Existing tools stay as they are. Groupings use an `action` enum only where the
actions are the same kind of small edit (e.g. invoice lines). "(send)" marks
customer-send tools.

**Customers and properties:** `search_everything` (GET /search),
`create_client`, `update_client`, `delete_client`, `text_client` (send),
`create_property`, `update_property`, `manage_property_contact`
(add/update/remove), `list_property_notes`.

**Requests and booking:** `list_booking_requests`, `get_booking_request`,
`create_booking_request`, `update_booking_request`,
`convert_booking_request`, `quick_book`.

**Estimates:** `get_estimate`, `update_estimate` (notes, scope, terms),
`change_estimate_status` (transition), `record_customer_decision` (respond),
`send_estimate` (send), `create_job_from_estimate`, `set_estimate_travel`,
`delete_estimate`.

**Jobs, work orders and change orders:** `list_jobs`, `create_job`, `update_job`,
`change_job_status` (transition and sub-status), `delete_job`,
`manage_job_materials` (add/update/remove/build), `link_expenses_to_job`,
`send_customer_report` (send), `list_work_orders`, `get_work_order`,
`create_work_order`, `update_work_order`, `complete_work_order`,
`split_work_order`, `delete_work_order`, `set_work_order_task_outcome`,
`list_change_orders`, `create_change_order`, `update_change_order`.

**Visits:** `update_visit` (reschedule, assign, notes), `change_visit_status`
(transition and sub-status), `confirm_visit_and_notify` (send),
`send_on_my_way` (send), `book_visits_bulk`, `save_visit_assessment`,
`update_visit_tasks`, `manage_visit_parts`, `close_out_visit`,
`delete_visit`.

**Invoices and payments:** `list_invoices` (all statuses), `create_invoice`,
`create_deposit_invoice`, `create_progress_invoice`, `update_invoice`,
`manage_invoice_lines` (add/update/remove), `add_labor_from_time`,
`add_materials_from_expenses`, `link_expenses_to_invoice`,
`set_invoice_labor_rate`, `change_invoice_status` (transition, incl. void),
`send_invoice` (send), `create_square_payment_link`, `delete_invoice`,
`record_payment`, `delete_payment`.

**Expenses:** `list_expenses`, `get_expense`, `create_expense`,
`update_expense`, `set_expense_lines`, `delete_expense`.

**Time and the day:** `get_clock_status`, `clock_in`, `clock_out`,
`correct_time_entry`, `void_time_entry`, `list_work_sessions`,
`start_work_session`, `switch_work_session`, `stop_work_session`,
`log_activity`, `update_activity`, `delete_activity`, `get_day_review`,
`close_day`, `get_current_operations`.

**Vehicles and travel:** `list_vehicles`, `get_vehicle`, `add_vehicle`,
`update_vehicle`, `log_fuel`, `log_vehicle_service`, `calculate_travel`,
`get_travel_settings`, `update_travel_settings`, `update_travel_rates`.

**Catalog and pricing:** `create_material`, `update_material`,
`delete_material`, `list_production_rates`, `update_production_rate`,
`list_scope_templates` (existing price-book and pricing tools stay).

**Office:** `get_attention_summary`, `list_attention_events`,
`mark_attention_read`, `resolve_action_item`, `list_automations`,
`create_automation`, `update_automation`, `run_automation`,
`get_mileage_report`, `get_month_end_report`, `list_assets`,
`create_asset`, `update_asset`, `delete_asset`, `manage_vault_item`,
`manage_map_note`.

**Settings:** `get_account_settings`, `update_account_settings`,
`update_location_settings`, `test_square_connection`, `list_users`,
`add_user`, `update_user`, `remove_user`.

The builder may merge, split or rename tools when wrapping a route shows a
better fit, while keeping goals 2 and 3.

## Phases (each its own PR and deploy)

1. **Money, plus the plumbing.** Invoices, payments, expenses. The
   `sendsToCustomer` mechanism, per-tool `clients`, the wider
   `InternalMethod`. This unblocks chat invoicing (the open DovetailsOS TODO
   needs a draft-invoice write).
2. **Customers, requests, estimates, jobs, work orders, change orders.**
3. **Field:** visits, time clock, work sessions, activities, day review,
   vehicles, travel.
4. **Catalog, office and settings.**

After each deploy, Nick refreshes the connector in claude.ai and sets the new
tools' permissions (reads *Always allow*, writes *Needs approval*).

## Testing

- Extend `write-tools.integration.test.ts`: each new write tool calls only its
  declared routes, and the route really exists under `app/api/v1`.
- Replace the "no write tool reaches a customer" test with: a send, sms or
  email path is reachable **only** from tools flagged `sendsToCustomer`, and
  those tools are never listed to `dovetails-os`.
- A listing test: the `dovetails-os` client sees exactly today's 27 tools.
- Every write tool's annotations include `destructiveHint: true`. Reads keep
  `readOnlyHint: true`.
- After each deploy, a live check from claude.ai: one read, one approved write,
  one refused or declined write.

## Repo rules this touches

- Reversing "the connector never contacts customers" is a scope change, so the
  first PR updates `docs/canonical/ARCHITECTURE.md` (MCP section) to match.
- Each phase's backlog task cites a `ROADMAP.md` phase, and the same change
  updates `docs/working/system-map.md`.

## Left to the builder

Exact input schemas (mirror each route's zod body), return shapes (compact,
with IDs and `updated_at` where later writes need them, and money via
`money()`), file layout under `tools/` (one file per tool, grouped in
folders by area), and whether a given read uses SQL or a GET route.

## Risks

- **Tool count.** About 100 tools in one connector. If claude.ai's tool
  choice or listing degrades, merge more actions under `action` enums. Check
  after phase 1.
- **Routes built for the UI** may expect browser-only fields or multipart
  bodies. The builder skips or adapts those and notes it in the PR.
- **Customer sends from chat are real.** Approval prompts must show who and
  what before sending. The tool descriptions ask Claude to state the recipient
  and amount when it asks.
