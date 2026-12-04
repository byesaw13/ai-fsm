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

Out of scope:
- Accuracy fixes to the estimator (wrong catalog picks on small repairs; multi-task days priced service by service). A follow-up task.
- DovetailsOS switching its chat estimates to this tool (DovetailsOS repo).

Acceptance Criteria:
- `draft_estimate` is listed as a read tool (`readOnlyHint`), and its prices come from the same code as `POST /api/v1/estimates/ai-draft`.
- An empty model answer is a plain tool error, not an internal one.

Test Plan:
- `apps/web/lib/mcp/tools/__tests__/draft-estimate.test.ts` (unit, model stubbed), `registry.test.ts`, and `lib/mcp/__tests__/mcp.integration.test.ts` (restricted role, model stubbed).

Related:
TASK-261
