# Roadmap

## North Star

Reduce product identity drift and strengthen the core residential handyman operating workflow:

```text
Client → Property → Estimate → Project → Work Order → Visit → Invoice → History
```

Backend `jobs` present as **Project** in UI. See `docs/canonical/DOMAIN_MODEL.md` and `docs/canonical/WORKFLOW.md`.

## Execution Principles

These govern *how* work is done. They do not define product scope — phases below do.

| Principle | Rule |
|-----------|------|
| Works before clean | Ship fixes before structural refactors |
| Scope freeze | No new EPICs, tables, or routes until Phase 0 and Phase 1 are boringly reliable |
| Clean on contact | Pay debt only in files already being edited for a feature or fix |
| No rebuild | This repo is the only product; migration squash and greenfield cutover are deferred |
| References over ownership | One source of truth per fact; aggregates hold references, not copies |

Full engineering doctrine: `docs/working/execution-doctrine.md`.

## Phases

| Phase | Name | Status | Scope |
|-------|------|--------|-------|
| **0** | Field Ops Reliability | **Complete** | Technician day flow: start day → clock → work orders → day close (#463, #461, TASK-058/059) |
| **1** | Operations Engine Completion | **Active** | Business Day, activity, vehicle, day close, current ops state per `docs/canonical/OPERATIONS.md`. Location capture, day map, and hybrid tracking are Phase 1 **infrastructure**. |
| **2** | Property-Centered Surfaces | Next | Property history findable from every workflow page; visit evidence promoted to permanent record |
| **3** | Estimate & Billing Closure | Planned | Assessment summary complete; estimate→job handoff explicit; invoice/payment connected to completed work |
| **5** | DovetailsOS connection | **Active** | Dovetails FSM becomes the record and screens for DovetailsOS: an authenticated MCP endpoint (`/api/mcp`) for reads, pricing, an events feed, and approved writes through `/api/v1`. TASK-261. Runs in parallel with Phases 1 to 3. |
| **4** | Production Intelligence | Deferred | Only after Phases 0–3 stable. See `docs/canonical/PRODUCTION_INTELLIGENCE.md` |

### Phase 0 — Field Ops Reliability (complete)

Shipped on main (2026-08):

- Dashboard single-screen merge + burnt-orange rebrand — `/app` Overview now combines the field workday (Start Day, vehicle, mileage) with business widgets on one screen; app rebranded from Forest & Cedar green to burnt-orange to match the marketing site; Archivo web font (#561)

Shipped on main (2026-07):

- My Work field tools — `FieldRightNowCard`, odometer checkpoints, decluttered layout (#463)
- Day close checklist on day review (#461)
- PWA app layer — manifest, icons, service worker (TASK-020); production install requires HTTPS origin (`docs/working/pwa-https-deployment.md`)
- Workspace auto-route by device + Settings override (TASK-058)
- My Day start-surface consolidation — no odometer-unlocks-day framing (TASK-059)

**Validation:** Run one full field day on device; file any blocker as P0 before Phase 1 expansion.

### Phase 1 — Operations Engine Completion (active)

See kickoff plan: `docs/superpowers/plans/2026-07-06-phase-1-operations-kickoff.md`.

Canonical architecture: `docs/canonical/OPERATIONS.md`.

**Priority order:**

1. TASK-056 — Current Operations State: valid transitions + tests; wire into field surfaces
2. TASK-053 — Activity + Assignment model: finish migration 129 consumers
3. TASK-054 — Day Close checklist + Reopen (verify against #461; close gaps)
4. TASK-046 — Location privacy controls (retention pruning, home/private filtering)
5. TASK-050 — Mileage ↔ travel-time link (migration 130)

Location capture, visit candidates, day map, hybrid tracking are **shipped infrastructure** — maintain only, no scope expansion.

**Done when:** Payroll, activity, vehicle, and location concerns are independently lifecyclable; day close does not overload unrelated concerns.

**Phase 1 exception — TASK-115 Promise Capture Pilot.** Authorized 2026-09-01. Adds a capture-evidence table and an additive `action_items.source_capture_id` change so an owner promise recorded on Tuesday still exists on an FSM object on Thursday. This is an explicit exception to the table freeze. It does not open Owner OS, coaching, a second inbox, or a new priority scorer. See `docs/superpowers/specs/2026-09-01-promise-capture-pilot-design.md`.

**Phase 1 follow-on — TASK-140–142 mileage claim vs GPS + tags.** Authorized 2026-09-12. Mileage month headline is odometer/manual claim miles; GPS hops are nested corroboration (hide voided and &lt;1 mi). Complete tags the day’s claim session when it is the only job, or overlapping hops when two jobs share a day. Needs Attention lists untagged claim days. Job reports ignore GPS estimate miles. No new tables.

**Phase 1 exception — TASK-116 Field-ops Web Push.** Authorized 2026-09-05. No new table. Wires start-day and home-arrival day-review onto the TASK-118 send helper, stamps arrival `live_prompted_at`, adds a one-time My Work subscribe prompt, and drops the remaining Companion `notify.mobile_app` actions for those events. Does not reopen Owner OS or replace Companion GPS/Bluetooth.

**Phase 1 exception — TASK-260 Dovetails Phone.** Authorized 2026-11-27 by the owner in session ("I'm looking to build something of its own that can converse with the AI FSM platform [...] I don't need to record phone calls"). Replaces the third-party SMS Gateway app with our own sideloaded Android app on the business SIM: it sends the FSM's service texts from a server outbox, uploads customer texts, and uploads call records (number, direction, answered/missed, duration; no audio). Two tables (`phone_outbox`, `phone_devices`), one column and two outcomes on `communications_log`, and `/api/internal/phone/*` routes, as an explicit exception to the table freeze. Calls and the owner's own texts are kept only for numbers that match a customer. A missed customer call raises an attention item and a "Call back" bucket in Needs Attention until we call or text back. Does not add call recording, a conversation inbox, an iPhone app, or a second copy of the web app.

**Phase 1 exception — TASK-276 Truck tracker places and start-day push.** Authorized 2026-12-12 by the owner in session ("the tracker also needs to somehow use coordinates from the maps to locate a customer [...] being able to also find things like a store name"; "let's try OpenStreetMap"). Restores the start-day push lost when the phone app replaced the Home Assistant truck automations, and adds map lookups: customer addresses → points, and stops → street address plus business name (OpenStreetMap, no key). Five additive columns (migration 235), no new table. Does not add the plain-words day confirmation; that is planned separately.

### Phase 2 — Property-Centered Surfaces

- Property timeline reachable from client, job, visit, estimate, invoice surfaces
- Visit evidence (photos, notes, completion) promoted to permanent property record
- Property opportunities and health records (TASK-011–013) only after Phase 0–1 stable
- **Narrow sponsored-work exception — TASK-158.** A property may have an optional
  primary service contact plus non-owning contacts such as a realtor. The bill-to
  client remains the payer. A sponsoring realtor sees only invoices billed to
  them and the minimum property identity needed to recognize that work; the
  relationship alone never exposes the property's vault or other customer data.
- **Phase 2 exception — Customer Home Record (TASK-161–166).** Authorized 2026-09-24.
  Adds one table (`portal_job_updates`) so a finished job becomes an owner-published,
  no-login Job Report, and the portal leads with what we did / what's in your home /
  what's next. Portal self-service (request service, edit contact info, lifetime spend,
  multi-invoice print) and the one-page Home Record report use existing tables; the realtor "bill me" request adds one boolean to `booking_requests`. Does not reopen memberships. Design: `docs/designs/customer-home-record-job-reports.md`.
- **Amendment 2026-10-06 — Customer Home Vault (TASK-168, TASK-175).** Owner decision:
  the vault the marketing site shows is what the customer gets. The portal property
  page shows the six vault categories with their recorded fields, and Job Report
  "keep for your records" lines can be saved into the house's vault at publish.
  Uses the existing `property_vault_items` table; no new schema.

### Phase 3 — Estimate & Billing Closure

- **Phase 3 wedge — TASK-133 Job closeout on Complete (proposed 2026-09-12).** Field Complete asks done vs coming back. Done completes the project and drafts the invoice (work named, materials rolled up, dumping separate). Coming back requires today’s notes, next visit, and first-up for the covering tech. Night is leftovers only. Spec: `docs/superpowers/specs/2026-09-12-job-closeout-on-complete-design.md`. Does not add a chatbot, briefing table, or GPS-creates-project. Owner approval required before build.
- Assessment summary engine complete (TASK-018)
- Estimate guardrails visible; approved estimate → project readiness explicit
- Invoice discounts, payment provider model, Square card payments (TASK-060, TASK-068, TASK-069)
- Referral ROI reporting (TASK-017)
- **Narrow production takeoff foundation (authorized 2026-08-10 CEO+eng review):** price_book code **1007** door-hardware deterministic material takeoff into `shopping_list_json` → job buy-list seed. See **TASK-103**. This is **not** full Production Intelligence (no Work Item Library platform, no licensed Craftsman import activation, no estimate-price engine flip).
- **Gate:** Phase 1 ops remains active in parallel. Owner may proceed with TASK-103 as Phase 3 estimate/materials work; broader PI (TASK-047/048, multi-family catalog, calc snapshots) stays Phase 4 until this slice proves out.
- **Phase 3 slice — estimating assistant (approved 2026-10-26).** Price observation ledger with source, date, supplier/location and evidence-based confidence; duplicate-safe receipt and Pro Xtra imports (price-history and book modes, persistent review records); package sizes; estimated vs actual hours within matching categories. Quantity formulas start with an interior paint and primer pilot (TASK-214); drywall patching, caulk, trim/baseboard and paint supplies (TASK-216) follow only after the pilot success criteria are met. Depends on the hourly baseline (TASK-188 to TASK-195). Design: `docs/working/estimating-assistant-phase3.md`; parent TASK-209. No paid feeds, no automated market recommendations, no win/loss learning. The assistant assists; the owner approves every price.
- **Phase 3 slice — TASK-218 Craftsman reference hours (approved 2026-10-27).** One `price_book.reference_hours` column holds owner-reviewed, cited Craftsman lines (book, edition, line, hours per unit, remove hours, minimum, what's included) for existing price book codes. Shown on the price book page as reference only. It never feeds price, line hours, the hourly baseline, confidence or AI. Loaded by an owner-run script from a CSV kept outside git. This is not the Phase 4 licensed volume import: no catalog copy, and no Craftsman line without a Dovetails code. Table-freeze exception approved by the owner.
- **Phase 3 slice — TASK-219 production rate review (approved 2026-10-27).** The owner reviews the 21 seeded `production_rates` against Craftsman and decides keep, adopt or new value for each. Changes ship as one guarded data migration with the source in each row's notes. No schema change. `calibrated` stays false until our own actuals confirm a rate. No new rate rows and no automatic use of Craftsman numbers.
- **Phase 3 slice — TASK-220 price book refresh (proposed 2026-10-29).** The owner reviews the price book against job history and the Craftsman reference (`docs/working/price-book-refresh-review.md`): prices from hours × rate with a stated minimum rule, per-unit pricing for measurable work, new codes for the work actually sold, hidden codes for work never sold. Estimate lines created from the price book record their code. Guarded data migrations only; no new tables or routes. Codes are written by us; Craftsman stays reference only and is not imported. Owner decides each item before build.
- **Phase 3 slice — TASK-221 materials checklists (proposed 2026-10-29).** Per-code questions (which type, which kind, which accessories) whose answers select parts for the job buy list, so a missed or wrong part doesn't cause a second store trip. AI pre-fills only stated answers and drafts checklists for rare codes from the owner's own catalog, receipts and notes; drafts are used only after owner approval. The TASK-218 Craftsman reference stays out of AI: the owner reads it while writing checklists. Design: `docs/designs/job-materials-checklists.md`. Needs three tables and one column, so it requires an owner-approved table-freeze exception before build. Not the Phase 4 Material Assemblies platform: no catalog-wide assemblies and no pricing from checklists.
- **Phase 3 slice — customer quote presentation and letterhead (owner 2026-10-31).** Customer quote views show labor as one amount per area with no hours or hourly rate, and priced options in a distinct "Optional add-ons" block that the owner edits on the prepared scope (TASK-224); the customer can tick add-ons when approving (TASK-225, needs a migration decision); invoices and PDFs use the new house-and-dove letterhead without the owner's home address (TASK-226); itemized paint pools rooms that share a color into real containers (TASK-227); wall-paint hours scale with wall height once the owner approves the factors (TASK-228). No new tables except TASK-225's one column, which needs the owner's table-freeze decision.

### Phase 5 — Claude and DovetailsOS connection (active)

Owner direction 2026-11-29. DovetailsOS is the decision brain; Dovetails FSM is the record and the screens and stays permanent (`docs/canonical/PRODUCT_VISION.md`). Phase 5 builds the one safe front desk between them. Design: `docs/specs/2026-11-29-connect-ai-fsm-design.md` in the DovetailsOS repo. Tasks: TASK-261, TASK-263 (owner nudges), TASK-264 (Gmail sync and email in the events feed), TASK-265 (`draft_estimate`: one estimator, owner decision 2026-12-04), TASK-267 (full connector access with owner approval for risky actions, owner decision 2026-12-08).

- **Scope-freeze exception (owner 2026-11-29, approved with the design and plan).** Phase 5 adds routes (`/api/mcp`, `/.well-known/*`, `/api/oauth/*`, a consent page, Settings, Connected apps) and three tables (`mcp_oauth_clients`, `mcp_oauth_codes`, `mcp_oauth_tokens`) while Phases 1 to 3 are active.
- `/api/mcp` (streamable HTTP) through the existing Cloudflare Tunnel, signed in by OAuth (Claude and ChatGPT connectors) or a service token (DovetailsOS), always acting as the owner. See `docs/canonical/ARCHITECTURE.md`.
- Read tools on live data, a `price_estimate` tool backed by the pricing engine, and an `events_since` feed.
- Write tools (draft estimate, estimate lines, owner adjustment with reason, book a visit, pricing setting, price-book item, note) that call `/api/v1` handlers, so the audit log applies. DovetailsOS calls them only for actions the owner approved.
- Customer sends, pricing and deletes run only after the owner approves that exact request (TASK-267). No tool writes SQL to business tables.
- Not in Phase 5: moving Dovetails FSM's own AI decision features to DovetailsOS (a later phase), push notifications to DovetailsOS, employees or multiple users, public DovetailsOS page.

### Phase 4 — Production Intelligence (deferred)

- Work Item Library (TASK-047) and Confidence Engine (TASK-048) remain proposed
- Catalog-wide Production Profiles, Material Assemblies platform, calibration publish, licensed source catalog volume import
- No broader PI expansion until Phases 0–3 are boring **and** TASK-103 pilot evidence exists
- Estimating assistant, later: supplier feeds, local market evidence (`market` observations with source, date, geography, confidence), price recommendations with explanation, win/loss and actual-hours learning (PI-007), travel and material-run attribution to jobs

## Phase → Epic Mapping

Backlog tasks must cite a phase. EPICs organize tasks; phases set priority.

```text
Phase 0 → EPIC-006 (role workspaces), TASK-059, day-close field work
Phase 1 → EPIC-001 (operations engine), EPIC-007 (field execution infrastructure)
Phase 1 exception → TASK-115 (promise capture; EPIC-005 delivery surface)
Phase 1 exception → TASK-260 (Dovetails Phone; EPIC-005 delivery surface)
Phase 5 → TASK-261, TASK-263, TASK-264, TASK-265, TASK-266, TASK-267 (Claude and DovetailsOS connection; EPIC-005 delivery surface)
Phase 2 → EPIC-003 (property intelligence)
Phase 3 → EPIC-002 (estimating), EPIC-004 (billing)
Phase 4 → EPIC-008 (production intelligence stub)
EPIC-005 (platform/delivery) → cross-cutting; every task still cites a phase
```

## Out of Scope (until Phase 3 stable)

- Multi-company SaaS scaling
- Subscription/membership **expansion** (maintain existing; do not grow subsystem)
- Concierge/realtor routing layers beyond TASK-158's narrow payer record
- New dashboard families
- AI-first product repositioning (AI assists estimates; does not define product). Phase 5 makes DovetailsOS the decision brain and this product its record; it does not make this product AI-first.
- Greenfield rebuild / migration squash
- PR Gatekeeper MCP (TASK-036) until merged and proven in daily use

## Shipped and Canonical (not out of scope)

These are part of the product today:

- Operations Engine (`docs/canonical/OPERATIONS.md`)
- Location capture, day map, visit candidates (Phase 1 infrastructure)
- Work Order model (`docs/canonical/DOMAIN_MODEL.md`)
- Role-based workspaces / My Work field home (EPIC-006)

## Documentation Hierarchy

```text
Layer 1 — Identity:     PRODUCT_VISION, DOMAIN_MODEL
Layer 2 — Architecture: OPERATIONS, WORKFLOW, ARCHITECTURE, PRODUCTION_INTELLIGENCE
Layer 3 — Phasing:      ROADMAP (this file)
Layer 4 — Tasks:        docs/backlog/
Layer 5 — Doctrine:     docs/working/execution-doctrine.md
```

Layer 3 wins over Layer 4 on scope disputes. See `CLAUDE.md` for agent rules.
