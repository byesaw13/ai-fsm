# TASK-266: General repair — hourly (1018) for small jobs

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — DovetailsOS connection

Severity:
Medium. The catalog had no small or hourly repair service, so the AI estimator put small odd jobs on project minimums: a one-hour gazebo roof patch (invoiced $150) drafted as 9005 Exterior structural repairs at $750, and a day of small punch-list tasks summed to about $1,900 (invoiced $927).

Owner decision (2026-12-04): add an hourly repair service billed at the hourly rate × hours, one-hour minimum. A cap on many-task days (sum of flat prices vs catalog hours × rate) was also chosen, then dropped: on the 14 compared jobs it changed nothing, because the services driving those misses (9000-series minimums, 9010/9013 flooring) carry no catalog hours.

Scope:
- Migration 230: price book 1018 "General repair — hourly" (general_repairs, core, `unit_type = 'per_hour'`, `pricing_method = 'hourly'`, no materials) and an "Hours on site" field (`hours`) on the general-repairs scope template.
- `billableHours(values)` in `@ai-fsm/domain`: scope value `hours` rounded up to the quarter hour, one hour minimum.
- AI draft (`runAiDraft`): a `per_hour` service is priced at the account's `labor_billing_cents_per_hour` × billable hours (× scope modifier); its base price becomes that rate, so the estimate screen lands on the same price.
- ScopeBuilder: `per_hour` scales the base price by billable hours.
- Estimator rules: use 1018 for a small job (about 3 hours or less) when no specific service fits or the only fit is a project-sized minimum; small flooring patches (under about 50 sqft) may use it.

Out of scope:
- The hourly rate itself (Pricing settings, owner).

Acceptance Criteria:
- 1.1 hours on 1018 drafts as 1.25 hours at the account's billing rate, in the tool and on the estimate screen.

Measured (14 invoiced jobs, 12 under $3k, two runs, identical): median miss 27%, 6 of 12 within 25% (materials fix alone: 24%, 7 of 12). The punch list moves from $1,929 to about $1,050 (invoiced $927). Three jobs come in low at the $85 account rate; the gazebo still drafts as 9005.

Test Plan:
- `packages/domain/src/__tests__/billable-hours.unit.test.ts`, `apps/web/lib/mcp/tools/__tests__/draft-estimate.test.ts`, `lib/mcp/__tests__/mcp.integration.test.ts` (migration applied, account rate).
- Test gap: ScopeBuilder has no render tests in this repo; its one-line `per_hour` branch calls the tested `billableHours`.

Related:
TASK-265
