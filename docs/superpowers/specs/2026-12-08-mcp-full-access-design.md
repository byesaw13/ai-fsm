# Run Dovetails from Claude — full MCP access and AI management

Date: 2026-12-08 (rev 3) · Owner: Nick · Status: approved by owner 2026-12-08

## Intent

Nick wants to **run the business from Claude chat** and get the **AI
management team** from the Notion "Dovetails — Business Architecture" plan
(CEO, CFO, COO, Chief of Staff and other brains that plan, keep him
accountable, grade and coach him). That plan was never built: 125 planning
revisions, 231 draft requirements, no implementation authorized. DovetailsOS
was built beside it and ended up copying ai-fsm screens instead of being
the brains.

The new direction:

- **ai-fsm is the one system.** It holds every business record, and every
  feature is reachable through its MCP connector.
- **Claude is the brains.** Nick talks to Claude in chat, and the routine
  management jobs run as Claude scheduled tasks. Both use the same brain
  instructions, which are taken from the Notion brain specs.
- **DovetailsOS is retired** once the Claude setup covers what Nick uses it
  for.

This follows the 2026-12-07 independent review's recommendation, "selective
reconstruction around ai-fsm" (Notion page *Independent Architecture
Reconciliation*, O-1 and O-2), but with Claude, not a separate service, as
the management layer.

## Verified 2026-12-08

- Claude cloud scheduled tasks can attach the user's claude.ai connectors,
  including **Dovetails-FSM**, Gmail, Calendar, Notion and Drive.
- Their schedule is a cron in local time (`CRON_TZ=America/New_York`) with a
  minimum interval of 1 hour. Each run is a fresh cloud session that starts with
  no memory, can clone a git repository, and has **no person present to
  approve a tool call**.

## Goals

1. Every business feature in the app can be done through the connector.
2. Each write is its own clearly named tool, so an approval prompt reads like
   the action ("Send invoice INV-0042 to Sarah Lee, $1,240").
3. Reads and writes are separate tools. In claude.ai settings, reads are set
   to *Always allow* and writes to *Needs approval*.
4. **Risky actions need Nick's tap in ai-fsm, whoever asks:** customer sends,
   pricing and price-book changes, and deletes. A chat prompt alone is not
   enough for these. This meets the Notion rule TA-02 ("no prompt-only
   security") for the actions that can do real harm.
5. The Notion brains run on Claude: a CEO daily rhythm (6 AM plan, 6 PM
   report-in, Friday grade), a CFO weekly review and a Chief of Staff monthly
   audit, delivered to Nick's phone.
6. Commitments and the score live in ai-fsm. Grades are **computed by code from
   ai-fsm numbers**, never by a model. Claude explains and coaches.
7. Every write goes through the existing `/api/v1` routes: same validation,
   same audit log, with `client` = the calling app.

## Non-goals

- No new standalone management app or brain runtime. Claude is the runtime.
- No new business features beyond what the brains need: the approval
  requests, commitments create/list, and the scoreboard.
- No unattended risky actions. Scheduled runs read, prepare drafts, record
  commitments and notify. Anything risky they want done becomes an approval
  request.

## Anti-goals (a failure even if it works)

- Tools so vague or numerous that Claude picks the wrong one, or approval
  prompts Nick can't read at a glance.
- A customer send, pricing change or delete that happens without Nick
  approving that exact action in ai-fsm.
- A grade that is a model's opinion rather than a computed number.
- A second copy of business records outside ai-fsm (the DovetailsOS problem
  again).

## Approaches considered

**Tool shape**

| | Approach | Trade-off |
|---|---|---|
| A | One tool per route (~200) | Complete, but Claude picks among near-duplicates badly. |
| **B** | **Task-shaped tools (~80 new), each calling existing routes** | **Readable approvals, clean read/write split. Chosen by Nick 2026-12-08.** |
| C | One generic "call any route" tool | Fast, but approvals show raw JSON, and reads can't be allowed while writes are gated. |

**Approval**

| | Approach | Trade-off |
|---|---|---|
| 1 | Chat prompt only | Simplest. Breaks TA-02, and scheduled runs would have no gate at all. |
| **2** | **Chat prompt for normal writes. Server-side approval in ai-fsm for customer sends, pricing and deletes** | **A second lock where harm is possible. Everyday edits stay quick. Recommended; Nick to confirm.** |
| 3 | Server-side approval for every write | Safest. Every small edit waits for a tap, and it's the most to build. |

**Management layer**

| | Approach | Trade-off |
|---|---|---|
| **i** | **Claude chat project + skills + cloud scheduled tasks** | **No app to run. Same brain instructions in chat and on schedule. Depends on Claude's scheduling. Chosen 2026-12-08.** |
| ii | Keep DovetailsOS as a stateless brain runtime | Own clock and control, but a second app to maintain, and it already drifted into duplicate screens. |
| iii | Build the Notion greenfield system | Matches the plan on paper. Hasn't started after 125 revisions, and has no migration plan. |

## Design

### 1. Connector tools (~80 new)

The inventory is unchanged from rev 1 and grouped by area. Existing tools
stay as they are. "(send)" marks customer-send tools, "(risky)" marks tools
that go through server-side approval.

**Customers and properties:** `search_everything`, `create_client`,
`update_client`, `delete_client` (risky), `text_client` (send),
`create_property`, `update_property`, `manage_property_contact`,
`list_property_notes`.

**Requests:** `list_booking_requests`, `get_booking_request`,
`create_booking_request`, `update_booking_request`,
`convert_booking_request`, `quick_book`.

**Estimates:** `get_estimate`, `update_estimate`, `change_estimate_status`,
`record_customer_decision`, `send_estimate` (send),
`create_job_from_estimate`, `set_estimate_travel`, `delete_estimate`
(risky).

**Jobs, work orders, change orders:** `list_jobs`, `create_job`,
`update_job`, `change_job_status`, `delete_job` (risky),
`manage_job_materials`, `link_expenses_to_job`, `send_customer_report`
(send), `list_work_orders`, `get_work_order`, `create_work_order`,
`update_work_order`, `complete_work_order`, `split_work_order`,
`delete_work_order` (risky), `set_work_order_task_outcome`,
`list_change_orders`, `create_change_order`, `update_change_order`.

**Visits:** `update_visit`, `change_visit_status`,
`confirm_visit_and_notify` (send), `send_on_my_way` (send),
`book_visits_bulk`, `save_visit_assessment`, `update_visit_tasks`,
`manage_visit_parts`, `close_out_visit`, `delete_visit` (risky).

**Invoices and payments:** `list_invoices`, `create_invoice`,
`create_deposit_invoice`, `create_progress_invoice`, `update_invoice`,
`manage_invoice_lines`, `add_labor_from_time`,
`add_materials_from_expenses`, `link_expenses_to_invoice`,
`set_invoice_labor_rate`, `change_invoice_status`, `send_invoice` (send),
`create_square_payment_link`, `delete_invoice` (risky), `record_payment`,
`delete_payment` (risky).

**Expenses:** `list_expenses`, `get_expense`, `create_expense`,
`update_expense`, `set_expense_lines`, `delete_expense` (risky).

**Time and the day:** `get_clock_status`, `clock_in`, `clock_out`,
`correct_time_entry`, `void_time_entry`, `list_work_sessions`,
`start_work_session`, `switch_work_session`, `stop_work_session`,
`log_activity`, `update_activity`, `delete_activity`, `get_day_review`,
`close_day`, `get_current_operations`.

**Vehicles and travel:** `list_vehicles`, `get_vehicle`, `add_vehicle`,
`update_vehicle`, `log_fuel`, `log_vehicle_service`, `calculate_travel`,
`get_travel_settings`, `update_travel_settings`, `update_travel_rates`.

**Catalog and pricing:** `create_material`, `update_material`,
`delete_material` (risky), `list_production_rates`,
`update_production_rate` (risky), `list_scope_templates`. The existing
`update_pricing_setting` and `update_price_book_item` **become risky**.

**Office:** `get_attention_summary`, `list_attention_events`,
`mark_attention_read`, `resolve_action_item`, `list_automations`,
`create_automation`, `update_automation`, `run_automation`,
`get_mileage_report`, `get_month_end_report`, `list_assets`,
`create_asset`, `update_asset`, `delete_asset` (risky),
`manage_vault_item`, `manage_map_note`.

**Settings:** `get_account_settings`, `update_account_settings`,
`update_location_settings`, `test_square_connection`, `list_users`,
`add_user`, `update_user`, `remove_user` (risky).

**For the brains (new):** `create_commitment`, `list_commitments` (both on
ai-fsm `action_items`; a create route is new), `get_scoreboard`, and
`notify_owner` opened to chat and scheduled Claude clients.

**Left out on purpose:** login, session and portal auth, user passwords,
connected-apps revoke, Square credentials, push subscribe, admin portal
preview, binary uploads and downloads (photos, receipts, audio, logo,
documents), CSV imports, and the `/estimates/ai-*` assist routes. Claude
does that thinking itself, and `draft_estimate` covers estimating.

### 2. Server-side approval for risky actions

- A risky tool doesn't act. It stores an **approval request** in ai-fsm:
  the tool, its exact input, the record's current `updated_at` or revision,
  the calling client, and a plain-language summary ("Send invoice INV-0042
  to Sarah Lee, sarah@…, $1,240.00"). Then it pushes that summary to
  Nick's phone and returns `{status: "awaiting_approval", approval_id}`.
- **The notification must be clear on its own.** Its title names the action
  ("Send invoice?", "Change labor rate?", "Delete visit?"). Its body says
  who, what and how much, in plain words (recipient name and address or
  phone, record number, amount, old → new value for pricing), and which app
  asked. It has **Approve** and **Deny** buttons right on it. Tapping the body
  opens the full request in ai-fsm with the same two buttons.
- **Approve in chat with a confirmation code.** The notification also shows
  a 6-digit code. Nick can approve from Claude chat by typing it. Claude
  calls `approve_request(approval_id, code)` or `deny_request(approval_id)`.
  The code reaches Nick only through the phone notification, so Claude can't
  approve on its own and a scheduled run can't approve at all. Each code
  works once, only for its own request, and dies when the request expires.
  Five wrong codes lock the request until Nick approves it in ai-fsm. Denying
  needs no code.
- However it's approved, ai-fsm runs the stored call through the same
  `/api/v1` route, as long as the record hasn't changed since; otherwise
  it refuses and says why. Requests expire after 72 hours. The audit log
  records who approved and how (notification, ai-fsm screen, or chat code).
- A read tool `get_approval_status` lets chat or a later run see the outcome.
- This replaces the blanket `CUSTOMER_SEND_PATH` ban. A send, sms or email
  path is callable only by the approval executor, never by a tool directly.
- In chat, Claude still asks first (the claude.ai prompt). The ai-fsm tap is
  the second lock. Scheduled runs can only file requests.

### 3. Brains on Claude

- **Brain instructions in one place:** a new private repo,
  `dovetails-brains`. It holds the charter, one instruction file per brain
  (CEO, CFO, COO, Chief of Staff; Estimating already lives in ai-fsm), and
  a skill per routine (morning plan, evening report-in, Friday grade,
  weekly cash review, monthly audit). Content is taken from the Notion brain
  specs, and only owner-approved policy is used.
- **Chat:** a claude.ai project "Dovetails HQ" with those instructions and
  skills, plus the Dovetails-FSM, Gmail, Calendar and Notion connectors.
  Nick works here all day.
- **Scheduled runs:** Claude cloud scheduled tasks that clone
  `dovetails-brains`, attach Dovetails-FSM (plus Gmail/Calendar where
  needed), run one skill, and deliver through `notify_owner`. Full write-ups
  go to an ai-fsm note or a Notion page.

| Run | When (America/New_York) | Does |
|---|---|---|
| CEO morning plan | 6:00 daily | Reads the day's visits, waiting customers, open commitments, cash due. Pushes the plan. |
| CEO report-in | 18:00 daily | Compares the day against the plan, records new commitments, pushes the misses. |
| CEO Friday grade | Fri 17:00 | Reads `get_scoreboard`, pushes the grade and one lesson. |
| CFO weekly | Mon 7:00 | Unpaid invoices, payments, expenses, pipeline against target. |
| Chief of Staff monthly | 1st, 8:00 | Stale estimates, unkept commitments, drift between policy and practice. |

- **Scheduled-run permissions:** reads, `create_commitment`,
  `notify_owner`, draft-only writes (`create_draft_estimate`), and risky
  tools (which only file approval requests; scheduled runs never get the
  code, so they cannot approve). No other writes are listed in
  their prompts. The connector doesn't yet tell a scheduled run apart from
  chat, so this is enforced by the prompt for now, and by ai-fsm for every
  risky action.
- **Scoreboard:** `get_scoreboard(period)` computes the measures in code from
  ai-fsm data: callback rate (Notion approved target 90%), booked workload in
  weeks (approved 4-week minimum, 6-week target), revenue against target,
  estimates sent and won, unpaid balance, commitments kept. A measure whose
  target isn't approved yet (e.g. the CFO weekly revenue target) shows its
  number with no target. It is never guessed.

### 4. Retiring DovetailsOS

Run the Claude brains alongside DovetailsOS for two weeks. When Nick confirms
he no longer opens it: take a final `pg_dump`, stop its containers, remove
its tunnel route, and archive the repo. Until then DovetailsOS keeps exactly
its current 27 tools. New tools are listed only to non-DovetailsOS clients
through a `clients` filter that applies to every tool kind. The planned
DovetailsOS chat-invoice work is dropped.

## Phases (each its own PR and deploy)

0. **Decide and record (no code).** Nick approves this doc. The decisions
   go into the Notion Decision Log: O-1 build on ai-fsm, O-2 DovetailsOS
   retired with Claude as the management layer, O-5 risky connector writes
   need server-side approval.
1. **Safety plumbing and money.** Approval requests and the approvals screen,
   per-tool `clients`, wider `InternalMethod`. Existing pricing tools move
   behind approval. Invoices, payments and expenses tools. `notify_owner`,
   `create_commitment` and `list_commitments` opened to Claude.
2. **Brains v1.** `dovetails-brains` repo, the Dovetails HQ project, the CEO
   morning plan and report-in as scheduled tasks. DovetailsOS keeps running in
   parallel.
3. **Customers, requests, estimates, jobs, work orders, change orders.**
   Then `get_scoreboard`, the Friday grade and the CFO weekly run. Added
   2026-12-09 (owner):
   - **Texting customers.** `send_billing_text` and `reply_to_customer`, risk
     `customer_send`; the push shows the full message text; refused without
     `sms_consent` (and after STOP).
   - **Marketing consent.** A separate `marketing_consent` that starts off for
     everyone and only the customer turns on (portal checkbox or a YES reply).
     Marketing tools refuse without it; marketing email carries an unsubscribe.
   - **Vault photos and documents.** `create_vault_item` (Claude reads a label
     photo and fills brand, model, serial, install date) and
     `get_vault_upload_link`: a one-time link of about 15 minutes to the existing
     `/api/v1/vault-items/[itemId]/media` upload; also `attach_document` to a
     client, job or property. Chat clients cannot hand an image to a tool, so
     Nick taps the link to upload. Check ChatGPT tool file inputs before
     relying on them.
   - **Job and property cleanup.** `list_jobs(client_id)`, `update_job`
     (status, title, property), `merge_jobs(keep, duplicates)` moving texts,
     receipts, visits, expenses and invoices onto the kept job, `archive_job`,
     `create_property`, `link_property_to_job`. `merge_jobs` and `archive_job`
     are risk `delete`.
4. **Field:** visits, time, sessions, vehicles, travel. Then the Chief of
   Staff monthly run. Added 2026-12-09 (owner):
   - Vehicle stops become `on_site` time entries (arrival, departure) matched
     to a property or job address; travel and material-run entries get the job
     of the next stop.
   - `get_job_time(job_id, date)`: on-site, travel and material-run minutes.
   - `complete_job(job_id, date)` for "done at Kendall Pond": marks the job
     completed, creates or updates the draft invoice (labor from on-site time,
     materials from linked receipts, handling fee), returns the margin at the
     labor cost rate against the margin floor, and lists likely duplicate jobs.
     Sending stays behind approval.
   - Owner decision needed before this phase: travel and material-run time
     billed as labor, or counted only as cost.
5. **Catalog, office, settings.** Retire DovetailsOS.

After each connector deploy, Nick refreshes the connector in claude.ai and
sets the new tools' permissions.

## Testing

- Each write tool calls only its declared routes, and each route exists under
  `app/api/v1`.
- Risky tools never call their route directly. Each one creates an approval
  request, and executing it is tested for approve, decline, expired and
  stale-revision cases, through each of the three ways to approve. Chat-code
  tests cover a wrong code, a reused code, another request's code, the lockout
  after five wrong codes, and an expired code. A send, sms or email path is reachable only from the
  approval executor.
- The `dovetails-os` client sees exactly today's 27 tools.
- Writes carry `destructiveHint: true`, reads `readOnlyHint: true`.
- `get_scoreboard` gets fixture tests with known numbers.
- Live checks after each deploy: from chat, one read, one normal write, one
  risky write that waits for a tap. From a scheduled task run on demand: the
  morning plan arrives on the phone.

## Repo rules this touches

- This is a scope change (customer sends via connector, approvals, brains),
  so phase 1 updates `docs/canonical/ARCHITECTURE.md`. That also fixes its
  stale "MCP in progress" text (review F-09).
- Each phase's backlog task cites a `ROADMAP.md` phase and updates
  `docs/working/system-map.md`.

## Left to the builder

Exact input schemas (mirror each route's zod body), compact return shapes
(IDs, `updated_at`, `money()`), file layout under `tools/`, SQL versus GET
route for reads, the approvals screen layout (follow
`docs/working/ux-implementation-direction.md`), and how a scheduled run's
client name appears (record it in the audit log).

## Owner decisions (2026-12-08)

1. **Approval option 2 approved.** A tap is required for customer sends,
   pricing and deletes, provided the notification is clear and offers
   Approve or Deny. Nick also wants to approve in chat with a confirmation,
   which is designed as the one-time code above.
2. **Agreed:** which draft Notion brain rules count for v1 (e.g. callback 90%,
   workload 4–6 weeks) is confirmed with Nick when the `dovetails-brains`
   content is written in phase 2.

3. **CEO brain v1 rules (2026-12-09).** Confirmed as written: (1) customers
   first; (2) return calls within one business day, 90% target, listed but not
   scored until the measure is defined; (3) every miss gets a reason and a fix,
   including Nick's, coached directly without insults or busywork; (4) one plan
   and one close a day; (5) no empty days; (6) escalate by risk, critical issues
   push at once; (7) brains never decide pricing, discounts or below-minimum
   work. Left out of v1: weekly score and weights (proposed only), workload
   weeks (Phase 3 with `get_scoreboard`), mid-day checkpoints, Curri, other
   brains.
4. **Duplicate jobs from texts (2026-12-09).** Fixed at the source in TASK-268
   before Phase 2, so the morning plan reads clean jobs.

## Risks

- **Tool count (~110).** If Claude's tool choice degrades, merge actions under
  `action` enums. Check after phase 1.
- **Scheduled runs depend on Claude's cloud scheduling and its plan limits.**
  If a run doesn't fire, the morning push doesn't come. The report-in checks
  that the morning plan ran.
- **UI-shaped routes** may expect browser fields or multipart bodies. The
  builder adapts or skips them and notes it in the PR.
