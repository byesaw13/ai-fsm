# Domain Model

## Canonical Objects

The primary domain model is:

```text
Client
  -> primary service relationship -> Property
      -> Estimate
      -> Job
          -> Work Order
              -> Visit
          -> Invoice
      -> History
```

These objects form the core product vocabulary. New documentation and product work should explain behavior in terms of these objects before introducing supporting concepts.

### UI labels vs backend terms

Owner decision 2026-11-22: staff and customer screens use **Customer, Property, Estimate, Invoice**. This replaces Person, House, Quote, Bill (September 2026). Those words reached the menu but only about 70 screen labels, against about 620 for these. These also match the database, the API and Square. Until TASK-235 ships, the menu still shows the September words.

| Backend | UI label (owner/staff and customer) |
|---|---|
| `clients` | **Customer** / Customers |
| `properties` | **Property** / Properties |
| `jobs` | **Job** |
| `work_orders` | (internal — not a nav noun) |
| `visits` | **Visit** / Day |
| `estimates` | **Estimate** |
| `invoices` | **Invoice** |

Backend tables, routes, and status enums keep their stable names (`job`, `jobs`, `/app/jobs`). Presentation maps `job` → **Job** everywhere in primary navigation and owner-facing copy. The field home is **Today** (`/app/my-work`). The office home is **Desk** (`/app`).

**Invoice generation and payment status stay Job-level only. Work Order state is never driven by billing.**

## Client

A client is a person or household relationship Dovetails serves or bills.

Owns:

- Name and contact details.
- Communication preferences, and two separate consents: service texts
  (`sms_consent`, needed for any text, cleared by STOP) and marketing
  (`marketing_consent`: offers and seasonal reminders, off until the customer
  turns it on in the portal or replies YES to our question; STOP clears it).
  Staff and Claude can never turn marketing on.
- Portal/contact access where implemented.
- An optional main property and an optional primary service relationship to
  one or more properties.

Does not own:

- Service history. That belongs to the property and related work records.
- Scheduling truth. That belongs to visits.
- Payment state. That belongs to invoices.

## Property

A property is the physical home or service location. This is the durable center
of the product. It may have a primary service contact, may be temporarily
unassigned, and may reference non-owning contacts such as a realtor or property
manager. These relationships do not grant portal access by themselves.

Owns:

- Address and location details.
- Jobs, visits, quotes, bills, notes, media, and durable service history linked to the home.
- The property timeline/read model.

Does not own:

- Client contact identity.
- Legal ownership; the primary service contact is an operational relationship,
  not a title record.
- Invoice payment state.
- Work order lead assignment (use work orders).

## Estimate

An estimate is a priced proposal for work.

Owns:

- Scope and line items.
- Pricing review and guardrail state.
- Estimate status: draft, sent, approved, declined, expired.
- Change-order or revision context where implemented.

Does not own:

- Field execution.
- Payment collection.

On acceptance, an estimate creates or links a **project** (`jobs`) and promotes a default **work order** under that project.

## Job (UI: Project)

A job is the long-lived customer commitment — the business work thread that ties scope, property, work orders, visits, estimates, and invoices together.

Owns:

- Work title and scope at the project level.
- Internal lifecycle state (`draft → quoted → scheduled → in_progress → completed → invoiced → cancelled`).
- Budget and profitability rollup.
- Relationship to estimates, work orders, visits, invoices, and expenses.
- **Invoice links and payment status** (sole billing anchor).

Does not own:

- Scheduling truth. Use visits for scheduled time.
- Dispatch, travel, GPS, or labor time. Use visits.
- Per-packet completion checklists. Use work orders.
- Durable property facts. Those belong in property history.

## Work Order

A work order is an executable packet of work under a project — operational planning for a specific scope slice.

Owns:

- Scope, rooms, tasks, and materials plan.
- **Lead technician assignment** (`assigned_user_id` — single lead responsible for scope, closeout, and field comms).
- Completion criteria (objective checklist for done).
- Work order status (planning lifecycle: draft, ready, scheduled, dispatched, waiting, completed, cancelled).
- Traceability to source assessment or estimate.

Does not own:

- Per-visit crew/helpers (visits; deferred).
- Dispatch, travel, arrival, or active field work (visits).
- GPS, photos, notes, signatures (visits).
- Labor time entries (visits).
- Invoice or payment state (projects).
- Activity ledger events (visits).

A project may have one work order (typical handyman job) or many (multi-phase remodel). Each work order may have one or more standard visits.

### Draft work orders (pre-acceptance)

Assessment may seed a **draft** work order for scope planning only. Draft work orders:

- May contain scope, materials, notes, and completion criteria.
- Must not be schedulable, have visits, be completed, or be billed.
- Become operational when the estimate is accepted and the work order is attached to a project.

Assessment must not create orphan **operational** work orders. See `docs/superpowers/specs/2026-07-01-job-work-order-visit-model-design.md`.

## Visit

A visit is a scheduled or actual field execution event.

**Standard** and **punch_list** visits belong to exactly one work order (and therefore one project). Operational visit types (`site_visit`, `membership_health_check`, `realtor_baseline`, `sales_walkthrough`) do not use work orders.

Owns:

- Scheduled start/end and **visit execution assignment** (`assigned_user_id`; defaults to work order lead for that day's log).
- Visit execution status (scheduled, dispatched, traveling, arrived, in_progress, waiting, completed, cancelled).
- Field time markers, GPS, photos, notes, customer signature.
- Materials actually used.
- Labor entries (started, stopped, breaks, travel, productive time).
- Activity ledger events (immutable operational history; future Business Ledger binds here).

Does not own:

- Pricing truth.
- Invoice/payment state.
- Project-level profitability rollup.

## Invoice

An invoice is the collection record for completed or billable work at the **project** level.

Owns:

- Invoice line items and totals.
- Invoice status: draft, sent, partial, paid, overdue, void.
- Payment records.
- The bill-to client/payer and, when applicable, sponsored-work bookkeeping
  context such as beneficiary, property, and business purpose.

Does not own:

- Estimate pricing logic.
- Work order or visit execution state.

## Supporting Concepts

Supporting concepts may exist, but they are not primary product identity:

- Booking request: intake evidence before work is accepted.
- Property history: derived service record for a property.
- Price book: pricing support for estimates.
- Payment: invoice collection detail.
- Automation rule: notification or follow-up support.
- Membership: recurring maintenance support only; not the product center.
- Milestone: future layer between project and work order for large remodels (intentionally omitted from v1).

## Naming Rule

Do not introduce new durable nouns unless they clarify one of the canonical objects above or are explicitly documented as supporting concepts. A visit is never called a work order in UI copy.

## Architecture reference

Full four-layer execution model: `docs/superpowers/specs/2026-07-01-job-work-order-visit-model-design.md`
