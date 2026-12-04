# TASK-265: draft_estimate MCP tool — one estimator, reached through the front desk

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — DovetailsOS connection

Severity:
Medium. There are two AI estimators: ai-fsm's (the AI draft in the estimate screen) and DovetailsOS's estimating brain. The owner compared them on 14 invoiced jobs (2026-12-04). ai-fsm's landed a median 32% from the invoiced total on the 11 smaller jobs; DovetailsOS's landed 84% off, high on 9 of 11. The owner chose to keep one estimator: ai-fsm's.

Problem:
- DovetailsOS and connector apps cannot reach ai-fsm's estimator; they can only price a spec they build themselves with `price_estimate`.

Scope:
- Read tool `draft_estimate({ description <= 5000, job_id? })`. It runs ai-fsm's estimator end to end and returns services (code, name, scope values, price, materials, typical hours), the total, confidence, notes, guardrails, estimated measurements and the shopping list. It saves nothing.
- The AI draft route's body moves to `lib/estimates/ai-draft-run.ts` (`runAiDraft`), so the route and the tool run the same code. The tool runs it in the read-only, RLS-scoped tool session.
- Fix: a service the price book marks `requires_materials = false` gets no materials. Materials are listed per category, so flooring removal, a fixture swap or a door slab used to pick up the category's whole list. On the 12 test jobs under $3k this moved the median miss from 37% to 24% of the invoiced total.

Out of scope:
- Pricing decisions for the owner: a small or hourly repair service (a 1-hour patch can only land on 9005 at $750 or 9099 at $395), and how a day of many small tasks is priced.
- DovetailsOS switching its chat estimates to this tool (DovetailsOS repo).

Acceptance Criteria:
- `draft_estimate` is listed as a read tool (`readOnlyHint`), and its prices come from the same code as `POST /api/v1/estimates/ai-draft`.
- An empty model answer is a plain tool error, not an internal one.
- A service with `requires_materials = false` carries no materials, in the tool and the estimate screen's AI draft alike.

Test Plan:
- `apps/web/lib/mcp/tools/__tests__/draft-estimate.test.ts` (unit, model stubbed), `registry.test.ts`, and `lib/mcp/__tests__/mcp.integration.test.ts` (restricted role, model stubbed).

Related:
TASK-261
