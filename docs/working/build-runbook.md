# Build runbook: hourly baseline, estimate fixes and estimating assistant

The execution checklist for the work decided on 2026-10-26. An AI agent
follows it without being told the next step, records progress in it, and hands
over through it. It does not grant any authority by itself: authority comes
only from the "Owner approvals" table.

## How to start (prompt for any AI)

> Read `docs/working/build-runbook.md` (on `main`; if it is not on `main` yet,
> read it from branch `spec/estimating-assistant-phase3`). Check "Owner
> approvals" to see what you are allowed to do. Follow "Operating rules"
> exactly. Resume from "Current state". Work until you reach an owner gate,
> a stop condition or the end of the list, then stop and report.

## Current state

Updated by the agent at the end of every step (in the step's PR, or a
docs-only commit when there is no PR).

```
Last step           : J3 TASK-258 Verified (#788, 70df1516, migration 222;
                      backup ai_fsm_20261125T041715Z.dump verified). Track J
                      done (J1–J3).
In-flight PR        : none
Next step           : owner answers below (Track I). The J2 follow-up
                      (owner alerts outside a transaction never queued) is
                      TASK-262.
Blocked on          : owner:
                      1. G4, I4 PR 2: merge the 3 duplicate customers in the
                         live account? Corrected 2026-11-25: the earlier "10
                         phone / 3 email" counted across accounts; the other
                         pairs match a record in the historical d0000000
                         account, which is never merged. Merge script
                         reviewed (moves the only linked rows: 1 property, 1
                         booking request; audits each removed record). On
                         "go": backup, run with COMMIT, re-check 0 pairs,
                         then PR 2 adds the unique index.
                      2. I5 PR 2: relayed by another session as the owner's
                         answer, to confirm here: every new job needs a
                         property; an estimate needs one before it is sent;
                         old jobs stay as they are.
                      3. I7 TASK-252: fold into TASK-242, or rule on each
                         derivePipelineStage case.
                      4. I8 PR 2: recommend dropping the packages/money +
                         packages/log fold. The worker image compiles both to
                         JS (services/worker/Dockerfile); domain ships TS
                         source only, so the fold means a new domain build and
                         a worker image change, real deploy risk to save
                         ~12 scaffold files. Also: how to retire the unused
                         apps/web/lib/money.ts (map "Seen" step vs knip gate).
                      5. I9 TASK-253: live account has 13 estimates (3 in the
                         last 90 days): 10 wizard/quick/AI interview (the app
                         doesn't record which), 1 Prepare Quote, 1 T&M. Which
                         starts stay?
                      6. I10 TASK-254: is the customer PDF fine for office
                         printing?
Last known-good     : 70df1516 (deploy-good/a45a7293 before it)
Notes               : The stale TASK-235..240 drafts in the main checkout
                      were discarded at the owner's request 2026-11-24.
                      C3 TASK-212 resumes after Track I. Owner checks after deploy (non-blocking):
                      - TASK-238: on your phone, tap Switch to Desk; Desk
                        stays open. Tap the logo; you land on Today.
                      - TASK-236: hand someone "a customer called about a
                        leaky faucet"; they pick Someone called unaided.
                      - TASK-237: open Money on your phone; Owed, I spent
                        and Mileage match the Invoices, Expenses and
                        Mileage pages.
                      - TASK-239: a non-technical tester names the next
                        step on five jobs, within three seconds each.
```

## Owner approvals

Authority exists only when its row says **Active**. An approval counts when
the owner states it in a session (the agent records the exact words here with
the date) or posts it as a PR comment from the owner's GitHub account
(`byesaw13`). Session answers are not visible to later agents, so authority
over `main` and production also requires the PR comment named in the row.
Never infer an approval, and never treat a document an AI drafted, including
this one, as an approval.

| Gate | What | Status | Evidence |
| --- | --- | --- | --- |
| G0 | Agent may merge to `main` and deploy to production after every gate in this runbook passes | **Active** 2026-10-26 | Owner comment on PR #721 at 2026-10-26 21:29 UTC, from `byesaw13`: `I approve autonomous merge and deploy as described in docs/working/build-runbook.md`. Session history: owner selected **"Merge and deploy"**, then "i approve all 3". |
| G0b | Estimating assistant design, roadmap change, provisional pilot criteria (PR #721) | Approved 2026-10-26 | Owner in session: "I approve the Phase 3 estimating-assistant design and proposed roadmap changes in PR #721, including the provisional pilot criteria." |
| G1 | Hourly baseline formula document `docs/working/hourly-baseline.md` (PR #720) | Approved 2026-10-26 | Owner in session: "i approve all 3", answering a list whose first item was "Approve the formula document in #720 (G1)". |
| G5 | Emergency recovery procedure in this runbook | Approved 2026-10-26 | Owner in session: "i approve all 3", answering a list whose third item was approving the emergency recovery procedure (G5). |
| G2 | Paint pilot passed its success criteria (before TASK-216) | Pending (after the pilot) | |
| G3 | Closing each stale "sent" estimate (TASK-206) | Per estimate, non-blocking | |
| G4 | Any database restore or data repair on production | Ask every time | |
| G6 | TASK-225 table-freeze exception (one nullable column for chosen add-ons) | Approved 2026-10-31 | Owner in session: "approve both, use craftsman factors, start TASK-227", answering (1) TASK-225's one new column and (2) TASK-228's factors. |
| G8 | Track E: build TASK-235 to TASK-240 in the order and with the decisions in "Plan: Track E", merging and deploying under G0 | **Active** 2026-11-23 | Owner comment on PR #755 at 2026-11-23 15:06 UTC, from `byesaw13`: `I approve Track E as described in docs/working/build-runbook.md` (issuecomment-7105048753). |
| G9 | Track I: build TASK-246 to TASK-255 in the order and with the gates in "Plan: Track I", merging and deploying under G0 | **Active** 2026-11-24 | Owner in session 2026-11-24 asked the agent to post the approval and merge: "comment I approve Track I as described in docs/working/build-runbook.md on #775, merge it". Posted from `byesaw13` at 2026-11-24 21:42 UTC (issuecomment-7145287174). |
| G10 | Track J: build TASK-256 to TASK-258 in the order in "Track J", TASK-256 first and ahead of the paused Track I steps, merging and deploying under G0 | **Active** 2026-11-25 | Owner in session ai-fsm-deploy-clean-e3: "approve it and do the email fix first". Posted from `byesaw13` on #783 at 2026-11-25 02:04 UTC (issuecomment-7150284802). |
| G7 | TASK-228 height factors: Craftsman ×1.23 (9–13 ft), ×1.46 (13–17 ft), ×1.69 (17–19 ft), ×1.92 (19–21 ft) | Approved 2026-10-31 | Same session answer as G6. |

**Without G0 active** the agent works in "PRs only" mode: it builds, tests and
opens PRs, gets them ready to merge, then stops and asks the owner to merge.
It never merges or deploys.

## Decisions register

Approved product decisions (do not change them):

| Decision | Source |
| --- | --- |
| Hourly baseline is a reference; it never changes the owner's price | TASK-188, owner 2026-10-26 |
| Cost floor uses high-end person-hours; selling warnings use the midpoint; warning threshold 10%, editable | TASK-188 |
| Send requires complete hours and confirmed direct costs; "incomplete" is a draft state | TASK-188 |
| Travel time billed at the labor rate counts as hours, once | `docs/working/hourly-baseline.md` |
| Materials and equipment have cost separate from price; markup visible; no automatic handling on marked-up lines | `docs/working/hourly-baseline.md` |
| Massachusetts adjustment documented only, not changed | `docs/working/hourly-baseline.md` |
| Estimating assistant design (D1 to D11, E1 to E10, correction passes) | `docs/working/estimating-assistant-phase3.md`, G0b |
| AI line suggestions never set a price: price book default, else price book minimum, else no price and "Price needed" | Owner in session 2026-10-26 (TASK-197) |
| Screens say Customer, Property, Estimate, Invoice; routes, tables and API names do not change | Owner 2026-11-22, `docs/canonical/DOMAIN_MODEL.md` (TASK-235) |
| Desk and Today both stay; a deliberate tap on either is never redirected | TASK-238 (TASK-143 keeps Desk) |
| Track E deletes no route; old links keep working | TASK-235 to TASK-237 |
| Estimate follow-up is 3-day only; the 7-day reminder row is removed | Owner 2026-11-25, in session ai-fsm-deploy-clean-e3 (TASK-256, migration 221) |
| Money lives at `/app/invoices` (summary cards, then the list); no new route | TASK-237, ROADMAP scope freeze |
| Per-day production rates convert to hours with an hours-per-day setting, default 8, editable in Settings and shown next to each conversion | Owner in session 2026-10-26 (TASK-193) |

Engineering proposals (the implementing agent may refine these; it states the
final choice and why in the PR; anything that changes what the owner sees or
pays becomes a product decision and needs the owner):

- AI call timeout 120 s with one retry (TASK-204).
- Streaming the materials generator response to fit the 100 s tunnel limit
  (TASK-205); a polled background job is an acceptable alternative.
- Advisory lock per variant for cache recomputation (TASK-210).
- File and function names and signatures in the plans.

## Status of each task

A task moves through four states, each recorded with a date and evidence:

- **Implemented:** PR open, CI (including integration tests) green on it.
- **Merged:** squash-merged to `main`.
- **Deployed:** on production (code PRs only; docs-only PRs show `n/a`).
- **Verified:** its post-deploy check passed on production.

The backlog task moves to `Done` only at **Verified** (docs-only tasks: at
Merged). Never record a state before it happens: a PR does not mark its own
task merged or deployed. The agent updates this table in the next PR or a
docs-only commit after the event. Planned tests are not passing tests.

| Step | Task | Implemented | Merged | Deployed | Verified |
| --- | --- | --- | --- | --- | --- |
| S0.1 | Runbook | 2026-10-26 (PR #721) | | n/a | n/a |
| S0.3 | Merge #720 | n/a | 2026-10-26 (owner, ddd2a31b) | 2026-10-26 | 2026-10-26 (health ok, /login 200) |
| S0.4 | Merge #721 | n/a | 2026-10-26 (owner, c0544597) | n/a | n/a |
| A1 | TASK-197 | 2026-10-26 (CI 40406723540, #722) | 2026-10-26 (#722, 1a8cc54c) | 2026-10-26 (~22:05 UTC) | 2026-10-26 (health ok, /login 200, 22:06 UTC) |
| A2 | TASK-196 | 2026-10-26 (CI 40413156570, 40413164445, #723) | 2026-10-26 (#723, e7b27ef9) | 2026-10-26 (~22:51 UTC) | 2026-10-26 (health ok, /login 200, 22:51 UTC) |
| B0 | TASK-189 | doc in #720 | 2026-10-26 (#720) | n/a | n/a |
| B1 | TASK-190 | 2026-10-26 (CI 40419939119, 40419947446, #724) | 2026-10-26 (#724, f4837336) | 2026-10-27 (~00:02 UTC) | 2026-10-27 (draft split, 00:04 UTC) |
| B2 | TASK-191 | 2026-10-27 (CI 40429996387, 40430001995, #726) | 2026-10-27 (#726, 20c7d5f8) | 2026-10-27 (~01:28 UTC) | 2026-10-27 (draft hours null, totals unchanged, 01:28 UTC) |
| B3 | TASK-192 | 2026-10-27 (CI 40437008165, 40437011775, #728) | 2026-10-27 (#728, 2842780e) | 2026-10-27 (~02:32 UTC) | 2026-10-27 (equipment cost apart, 02:33 UTC) |
| B4 | TASK-193 | PR 1 2026-10-31 (#743, CI green) | PR 1 2026-10-31 (#743, 8f158a7a) | PR 1 2026-10-31 (~19:13 UTC) | PR 1 2026-10-31 (health ok, /login 200, rates API 401 unauth); PR 2 2026-10-31 (#745, 6cbce4d3; deployed, verified) |
| B5 | TASK-194 | 2026-11-23 (#764, CI green) | 2026-11-23 (#764, d1fdba88) | 2026-11-23 (~23:25 UTC) | 2026-11-23 (health ok, /login 200, sent estimates unchanged, no snapshots on old quotes) |
| B6 | TASK-195 | 2026-11-24 (#766, CI green) | 2026-11-24 (#766, f151f04e) | 2026-11-24 (~00:34 UTC) | 2026-11-24 (health ok, /login 200, review 401 unauth, no stored reviews from page opens) |
| C1 | TASK-210 | 2026-11-24 (#768, CI green) | 2026-11-24 (#768, 2261c14a) | 2026-11-24 (~01:25 UTC, migration 214; backfill pl-2026-11-24-prod) | 2026-11-24 (health ok, ledger 1,314 summaries + 260 receipts, backfill re-run no-op) |
| C2 | TASK-211 | 2026-11-24 (#770, #771, CI green) | 2026-11-24 (#770 e83864f7, #771 0b58b702) | 2026-11-24 (~03:51 and ~04:40 UTC, migrations 215, 216) | 2026-11-24 (health ok, /login 200, reviews and revisions 401 unauth, counts unchanged) |
| C3 | TASK-212 | | | | |
| C4 | TASK-213 | | | | |
| C5 | TASK-214 | | | | |
| C6 | TASK-215 | | | | |
| C8 | TASK-216 | | | | |
| F1 | TASK-204 | | | | |
| F2 | TASK-203 | | | | |
| F3 | TASK-198 | | | | |
| F4 | TASK-202 | | | | |
| F5 | TASK-205 | | | | |
| F6 | TASK-206 | | | | |
| F7 | TASK-207 | | | | |
| F8 | TASK-199 | | | | |
| F9 | TASK-200 | | | | |
| F10 | TASK-201 | | | | |
| F11 | TASK-208 | | | | |
| D0 | Backlog TASK-224..228 | 2026-10-31 (#740, CI green) | 2026-10-31 (#740, 0e1b9921) | n/a | n/a |
| D1 | TASK-224 | 2026-10-31 (#740, CI green) | 2026-10-31 (#740, 0e1b9921) | 2026-10-31 (~16:05 UTC) | 2026-10-31 (health ok, /login 200, Dowd portal) |
| D2 | TASK-226 | 2026-10-31 (#740, CI green) | 2026-10-31 (#740, 0e1b9921) | 2026-10-31 (~16:05 UTC) | 2026-10-31 (health ok, /login 200, Dowd portal) |
| D3 | TASK-225 | 2026-10-31 (#741, CI green) | 2026-10-31 (#741, 047cfdb9) | 2026-10-31 (~16:42 UTC, mig 213) | 2026-10-31 (health ok, /login 200, column present) |
| D4 | TASK-227 | 2026-10-31 (#740, CI green) | 2026-10-31 (#740, 0e1b9921) | 2026-10-31 (~16:05 UTC) | 2026-10-31 (health ok, /login 200, Dowd portal) |
| E0 | Backlog TASK-235..240 + Track E | 2026-11-22 (#755, CI green) | 2026-11-23 (#755, 2fe389a4) | n/a | n/a |
| E1 | TASK-235 | 2026-11-23 (#756, CI green) | 2026-11-23 (#756, 8ba86816) | 2026-11-23 (~15:56 UTC) | 2026-11-23 (health ok, /login 200, staff pages 307 to /login, a live portal estimate link 200 shows Estimate/Customer and no Quote/Client) |
| E2 | TASK-238 | 2026-11-23 (#757, CI green incl. phone/logo e2e) | 2026-11-23 (#757, 4365bb3a) | 2026-11-23 (~16:39 UTC) | 2026-11-23 (health ok, /login 200, /app and /app/my-work 307 to /login signed out; bounce and logo behavior covered by the CI e2e) |
| E3 | TASK-236 | 2026-11-23 (#758, CI green incl. New-button e2e) | 2026-11-23 (#758, 310eced7) | 2026-11-23 (~17:20 UTC) | 2026-11-23 (health ok, /login 200, /app/jobs, /app/intake/new, /app/capture 307 to /login signed out; menu covered by CI e2e) |
| E4 | TASK-237 | 2026-11-23 (#759, CI green incl. menu e2e) | 2026-11-23 (#759, 9fcc6b20) | 2026-11-23 (~18:02 UTC) | 2026-11-23 (health ok, /login 200, hub pages 307 to /login signed out, no web errors; the Money page queries run read-only on production) |
| E5 | TASK-239 | 2026-11-23 (#760, #761, CI green incl. phone and sections e2e) | 2026-11-23 (#760 c2e76d6a, #761 7cb13859) | 2026-11-23 (~18:54, ~19:17 UTC) | 2026-11-23 (health ok, /login 200, job page 307 signed out, no web errors) |
| E6 | TASK-240 | 2026-11-23 (#762, CI green incl. progress-line e2e) | 2026-11-23 (#762, a4a6aaa4) | 2026-11-23 (~19:56 UTC) | 2026-11-23 (health ok, /login 200, customer page 307 signed out, no web errors; loader SQL run read-only on production) |
| I0 | Backlog TASK-246..255 + Track I | 2026-11-24 (#775, CI green) | 2026-11-24 (#775, 2b47f648) | n/a | n/a |
| I1 | TASK-246 | 2026-11-24 (#776, CI green) | 2026-11-24 (#776, c365fa9a) | 2026-11-24 (~22:24 UTC, migration 217) | 2026-11-24 (health ok, /login 200, DELETE 401 unauth, trigger on DELETE, paid totals unchanged) |
| I2 | TASK-247 | 2026-11-24 (#777, CI green) | 2026-11-24 (#777, dccaba55) | 2026-11-24 (~23:04 UTC, migration 218) | 2026-11-24 (health ok, /login 200, routes 401 unauth, indexes present, no web errors) |
| I3 | TASK-251 | 2026-11-24 (#778, CI green) | 2026-11-24 (#778, 75767d59) | 2026-11-24 (~23:25 UTC, migration 219) | 2026-11-24 (health ok, /login 200, paid lock holds, no web errors) |
| I4 | TASK-249 | PR 1 2026-11-24 (#779, CI green) | PR 1 2026-11-25 (#779, e9b89372) | PR 1 2026-11-25 (~00:03 UTC, no migration) | PR 1 2026-11-25 (health ok, /login 200, client routes 401 unauth, no web errors); PR 2 waits for owner (G4) |
| I5 | TASK-250 | PR 1 2026-11-25 (#780, CI green) | PR 1 2026-11-25 (#780, 92f72791) | PR 1 2026-11-25 (~00:42 UTC, no migration) | PR 1 2026-11-25 (health ok, /login 200, job routes 401 unauth, no web errors); PR 2 waits for owner |
| I6 | TASK-248 | | | | |
| I7 | TASK-252 | blocked: owner decision (see Current state) | | | |
| I8 | TASK-255 | PR 1 2026-11-25 (#781, CI green) | PR 1 2026-11-25 (#781, b29d288d) | PR 1 2026-11-25 (~01:21 UTC, migration 220) | PR 1 2026-11-25 (health ok, /login 200, duplicate index gone, no web errors); PR 2 owner decision |
| I9 | TASK-253 | | | | |
| I10 | TASK-254 | | | | |
| J0 | Backlog TASK-256..258 | 2026-11-25 (#783, CI green) | 2026-11-25 (#783, 7439c962) | n/a | n/a |
| J1 | TASK-256 | 2026-11-25 (#785, CI green) | 2026-11-25 (#785, 757c2e03) | 2026-11-25 (~03:18 UTC, migration 221; by session e3) | 2026-11-25 (health ok, /login 200, internal email route 401 unauth, one automation per type, owner check email sent) |
| J2 | TASK-257 | 2026-11-25 (#787, CI green) | 2026-11-25 (#787, a45a7293) | 2026-11-25 (~03:50 UTC, no migration) | 2026-11-25 (health ok, /login 200, Square link 401 unauth, live portal invoice 200) |
| J3 | TASK-258 | 2026-11-25 (#788, CI green) | 2026-11-25 (#788, 70df1516) | 2026-11-25 (~04:25 UTC, migration 222) | 2026-11-25 (health ok, /login 200, removed pages 404, scan row gone, no web errors) |
| K0 | Backlog TASK-261 and Track K | 2026-11-29 (#799) | 2026-11-29 (#799) | n/a | n/a |
| K1 | TASK-261 (service token) | 2026-11-29 (#799) | 2026-11-29 (#799, 61e0dde5) | 2026-11-29 (deployed with K6) | 2026-11-29 (live with K6) |
| K2 | TASK-261 (`/api/mcp` reads) | 2026-11-29 (#799) | 2026-11-29 (#799, 61e0dde5) | 2026-11-29 (deployed with K6) | 2026-11-29 (live with K6) |
| K3 | TASK-261 (OAuth) | 2026-11-29 (#799) | 2026-11-29 (#799, 61e0dde5) | 2026-11-29 (deployed with K6) | 2026-11-29 (live with K6) |
| K4 | TASK-261 (new read tools) | 2026-11-29 (#799) | 2026-11-29 (#799, 61e0dde5) | 2026-11-29 (deployed with K6) | 2026-11-29 (live with K6) |
| K5 | TASK-261 (pricing, events, writes) | 2026-11-29 (#799) | 2026-11-29 (#799, 61e0dde5) | 2026-11-29 (deployed with K6) | 2026-11-29 (live with K6) |
| K6 | TASK-261 (deploy and connect) | 2026-11-29 (#799) | 2026-11-29 (#799, 61e0dde5) | 2026-11-29 (./scripts/deploy.sh) | 2026-11-29 (/api/mcp returns 401 unauthenticated; owner still to connect Claude and ChatGPT apps) |
| D5 | TASK-228 | 2026-10-31 (#741, CI green) | 2026-10-31 (#741, 047cfdb9) | 2026-10-31 (~16:42 UTC) | 2026-10-31 (health ok, /login 200) |

## Operating rules

### Before touching anything (every session)

1. **Do not disturb other work.** Run `git status` in the main checkout and
   `git worktree list`. If the main checkout has uncommitted changes or is on
   another branch, leave it alone: it may belong to the owner or another
   agent.
2. **Work in an isolated worktree:** `git worktree add ../worktrees/task-NNN
   -b task/NNN-short-name origin/main` (or the existing task branch). Never
   switch branches in a checkout you did not create.
3. **Check for another active agent:** an open PR for the same task, a branch
   pushed in the last hour, or a recent "Current state" update by another
   agent. If one is active, pick a different eligible task or stop.
4. **Processes:** only stop processes you started. Before any check, look for
   a local dev server (`ps -u nick -o pid,user,lstart,cmd | grep "next dev"`).
   If one is running and you did not start it, do not stop it: wait, or skip
   heavy checks and rely on CI. Never use `pkill -f` (it can match the
   root-owned production `next-server`). Check `free -m` before running tests.

### One task, one loop

For each eligible task in list order (a task whose dependencies are not
**Verified** is skipped; take the next eligible one):

1. **Already started?** Check this file, `gh pr list --state all --search
   "TASK-NNN"`, and `git log --oneline origin/main | grep TASK-NNN`. If a PR
   or branch exists, continue it in a worktree; never start over or
   force-push over it.
2. **Read** the backlog task in `docs/backlog/`, its plan section, the design
   it cites, and the code it changes. If the plan and the code disagree,
   follow the design, note the difference in the PR, and stop if a product
   decision is needed.
3. **Test first:** write the failing tests from the plan, see them fail,
   implement, see them pass.
4. **Local checks (memory-safe):** `pnpm lint`, `pnpm typecheck`,
   `pnpm test:unit`. Run `pnpm test:integration` locally only if a test
   database is available. Do **not** run `pnpm build` or `pnpm gate` locally
   (earlyoom kills it on garonhome and has dropped production before); CI runs
   the build. State in the PR exactly which checks ran locally.
5. **Required database tests:** every task with a migration, a data script,
   or code that writes estimates, prices, imports or expenses must have
   integration tests (`*.integration.test.ts`) that run in CI's `test` job
   against Postgres. The task cannot merge unless that job ran them and they
   passed; a skipped or missing integration test is a failure, not a pass.
6. **Database change checklist** (in the PR body, for every migration or
   data script):
   - Compatibility: the previous `main` application code works against the
     migrated schema. Prove it: run the previous release's integration tests
     against the new schema in CI or a scratch database, or show the change
     is additive only (new nullable columns or tables, no renames, drops,
     type changes or new NOT NULL without default), and list any query the
     old code runs that the change affects.
   - Reversal: the exact reversal SQL, tested on a scratch copy.
   - Data scripts (backfills, imports): a dry run first that prints what it
     would change; every row it writes is tagged with a run id; the PR
     includes the exact SQL that removes that run's rows. An application
     revert does not undo data, so this cleanup is part of the rollback.
7. **Docs in the same PR:** set the backlog task to `In progress`; update
   "Current state"; record **Implemented** only once CI is green. Delete code
   the task replaces (knip). UI changes follow
   `docs/working/ux-implementation-direction.md`; if a job step's behavior
   changes, update its bubble text in `apps/web/app/app/map/map-data.ts`.
8. **PR:** title `<summary> (TASK-NNN)`; body: changes, tests (with CI
   results, not plans), local checks, database checklist, rollback. Attribution
   reflects who actually did the work: an agent uses its own attribution
   convention (a Claude agent uses the lines its environment provides); never
   add attribution for a contributor who did not take part.
9. **Get ready to merge:** wait for `lint`, `typecheck`, `build`, `test`
   (unit and integration) and `e2e-smoke`. Read every comment from the Codex
   review bot (`chatgpt-codex-connector`); fix legitimate ones, reply to the
   rest, then resolve each thread (GraphQL `resolveReviewThread`). Ready means
   `gh pr view N --json mergeStateStatus` is `CLEAN` or `UNSTABLE`
   (`claude-review` is not required).
10. **Merge:** only with G0 Active: `gh pr merge N --squash --delete-branch`.
    Without G0: stop and ask the owner to merge.
11. **Deploy and verify:** only with G0 Active, for code PRs (see "Deploy").
12. **Record** the new states in "Status of each task" and a line in "Log"
    (next PR or docs-only commit). Remove the worktree when the task is
    Verified. Next task.

### Deploy (requires G0 Active)

1. Record the currently deployed commit as last known-good:
   `git -C /opt/business/ai-fsm/repo rev-parse HEAD`, and push it as branch
   `deploy-good/<sha>` if it is not already on origin.
2. If the change has a migration or data script: run
   `bash scripts/backup-garonhome.sh`, then verify the dump it reports
   (`ai_fsm_<timestamp>.dump` under `/opt/business/ai-fsm/backups`) is non-empty
   and readable: `pg_restore --list <file> | head` succeeds. No verified
   backup, no deploy.
3. Deploy: `bash scripts/deploy-garonhome.sh`. Run nothing heavy meanwhile.
4. Verify: `curl -sf https://app.mydovetails.com/api/health` returns
   `"status":"ok"`; `curl -sI https://app.mydovetails.com/login` returns 200
   and no redirect to `0.0.0.0:3000`; the task's post-deploy check passes.
5. Data scripts run only after step 4 passes, dry run first, then for real,
   then their own check.
6. If verification fails: follow "Emergency recovery".

### Emergency recovery (requires G5 Approved; until then: stop and report)

When production fails verification after a deploy this runbook performed:

1. Redeploy the last known-good commit with the existing script option:
   `DEPLOY_BRANCH=deploy-good/<sha> bash scripts/deploy-garonhome.sh`, then
   repeat the verification. This does not go through CI, which is why it is
   limited to a commit that was already verified on production.
2. If a migration ran: the previous code must work on the new schema (the PR's
   compatibility check). If it does not, stop: reversing a migration or
   restoring a backup is owner gate G4.
3. If a data script ran: do not run its cleanup SQL during the incident
   without the owner (G4).
4. Report immediately: what failed, what was redeployed, current health, and
   the open questions, in "Current state" and as a comment on the task's PR.
   Then open a normal revert PR for `main` through the usual gates, so `main`
   matches production again.
5. Escalate and stop if the redeploy also fails verification.

The agent never improvises other recovery steps during an outage.

### Stop conditions

Stop, write the question in "Current state" and report when:

- the next step is an owner gate that is not approved;
- the same gate or test fails three times after fixes;
- a step needs a product decision the decisions register, design, backlog
  task or plan does not make;
- production verification fails (after emergency recovery, if G5 allows it);
- a credential is needed (for example the `CLAUDE_CODE_OAUTH_TOKEN`).

While one task is blocked, continue with other eligible tasks that do not
depend on it. Stop entirely only when nothing is eligible.

### Project rules that always apply

`CLAUDE.md` non-negotiables; `docs/working/execution-doctrine.md`; migration
numbers are the next free number at implementation time (the plans name
expected numbers only; `scripts/check-migration-prefixes.mjs` rejects
duplicates); new account tables need RLS so `scripts/check-rls-coverage.mjs`
passes; redirects use `appUrl()`; AI calls follow TASK-204's rules once it has
landed.

## Task order

Stage 0, then Track A, then Track B, then Track C; fill-in tasks run whenever
their dependencies are Verified and the current track is blocked.

### Stage 0: approvals and merges

- **S0.1** Runbook written (done; revised after review).
- **S0.2** Owner gates: G1 (formula document) is required for anything below.
  G0 and G5 decide whether the agent merges and deploys or only opens PRs.
- **S0.3** Merge PR #720 (docs only, no deploy). Requires G1, and G0 or the
  owner merging.
- **S0.4** Retarget PR #721 to `main` if GitHub did not (`gh pr edit 721
  --base main`), update it with `main`, merge it (no deploy).

### Track A: high-severity fixes (plan: "Plan: Track A")

- **A1** TASK-197 AI line suggestions never set their own price.
- **A2** TASK-196 Convert copies only the right lines, and lines add up.

### Track B: hourly baseline (plan: "Plan: Track B")

- **B0** TASK-189 formula document: Merged with S0.3 once G1 is approved.
- **B1** TASK-190 Materials cost field and cost split.
- **B2** TASK-191 Person-hours on every estimate (needs B1).
- **B3** TASK-192 Equipment line type (needs B1).
- **B4** TASK-193 Production rates with calibration (needs B2).
- **B5** TASK-194 Baseline panel, send rules, freeze at send (needs B1 to B3).
- **B6** TASK-195 Review rewrite (needs B5).

### Track C: estimating assistant (plan: `docs/superpowers/plans/2026-10-26-estimating-assistant-phase3.md`)

- **C1** TASK-210 Price observation ledger (plan Task 1; needs B1). Backfill
  runs on production only after the deploy is Verified (dry run first, tagged
  run id).
- **C2** TASK-211 Duplicate-safe purchase imports (plan Task 2; needs C1).
- **C3** TASK-212 Package sizes (plan Task 3; needs C1).
- **C4** TASK-213 Price confidence (plan Task 4; needs C1, B5).
- **C5** TASK-214 Paint pilot (plan Task 5; needs C3, C4).
- **C6** TASK-215 Estimated vs actual hours (plan Task 6; needs B2).
- **C7** Tell the owner the pilot is ready: import the 24-month Pro Xtra
  export in "Price history only" mode and use the pilot on at least 5 varied
  real jobs. Not blocking.
- **C8** Owner gate G2, then TASK-216 (plan it first from `pilot_actions`
  data, as a new plan file).

### Fill-in tasks (plan: "Plan: fill-in tasks")

F1 TASK-204, F2 TASK-203, F3 TASK-198, F4 TASK-202, F5 TASK-205 (needs C1),
F6 TASK-206, F7 TASK-207, F8 TASK-199 (needs B4), F9 TASK-200, F10 TASK-201,
F11 TASK-208 (needs B5).

### Track D: customer quote and letterhead (owner 2026-10-31; plan: "Plan: Track D")

Requested by the owner in session 2026-10-31 while finishing the Angela
Dowd quote (EST-2026-0026): "fix the backlogs and then build it correctly
leaving breadcrumbs along the way ... so that I can have another ai finish
it if needed." Track D runs ahead of the remaining B, C and F steps.

- **D0** Backlog and roadmap entries for TASK-224 to TASK-228 (docs only).
- **D1** TASK-224 Customer quote: labor as an amount, priced options block,
  owner edits options.
- **D2** TASK-226 New letterhead (code), then the settings change (logo
  upload, clear the address) after Verified.
- **D3** TASK-225 Customer ticks add-ons when approving (needs D1; column
  approved, G6).
- **D4** TASK-227 Pool paint across rooms that share a color.
- **D5** TASK-228 Tall-wall height factors (factors approved, G7).

### Track E: simpler screens for a non-technical user (plan: "Plan: Track E")

Proposed 2026-11-22 after the simplicity audit (UX direction section 31). The
owner asked for these to be built together with little interruption. Track E
starts only when G8 is Active, then runs ahead of the remaining B, C and F
steps. Steps run one at a time in this order, because E1 to E4 all edit the
menu, the shortcut lists and their tests:

- **E0** Backlog TASK-235 to TASK-240 and this track (docs only).
- **E1** TASK-235 One word for each thing (two PRs).
- **E2** TASK-238 Today and Desk never bounce you away (needs E1).
- **E3** TASK-236 One New button (needs E1).
- **E4** TASK-237 Shorter menu, Money on one page (needs E1, E3).
- **E5** TASK-239 Job page leads with one next step (needs E1; two PRs).
- **E6** TASK-240 Progress line (needs E5).

### Track I: one writer per record (plan: "Plan: Track I")

Proposed 2026-11-24 after a whole-repo audit for duplicate code paths; the
owner agreed with every finding in session ("im on board with all of it").
Money paths first. Track I starts only when G9 is Active, then runs ahead of
the remaining B, C and F steps. One step at a time, in this order:

- **I0** Backlog TASK-246 to TASK-255 and this track (docs only).
- **I1** TASK-246 Payment delete through the trigger (migration).
- **I2** TASK-247 One invoice writer (needs I1).
- **I3** TASK-251 Invoice lock rules in one place (migration; needs I2).
- **I4** TASK-249 No duplicate customers (owner gate before the index).
- **I5** TASK-250 One job writer, always with a property (needs I4).
- **I6** TASK-248 One estimate save payload (needs TASK-223 PR 2 merged; skip
  and come back if it is not).
- **I7** TASK-252 The job page works out where a job stands once.
- **I8** TASK-255 Shared helper cleanup.
- **I9** TASK-253 Estimate starts (owner gate after the usage table).
- **I10** TASK-254 Print shows the PDF (owner gate first).

### Track K: DovetailsOS connection (Phase 5, TASK-261)

Owner direction 2026-11-29: ai-fsm is the record and screens, DovetailsOS the
decision brain. Plan: `docs/plans/2026-11-29-connect-ai-fsm-plan.md` in the
dovetails-os repo; Track K is its ai-fsm tasks 2 to 6 and 9. Work on branch
`feat/dovetails-os-mcp`; one PR. Runs beside the other tracks (docs and an
additive endpoint). One step at a time:

- **K0** Docs: role, Phase 5, TASK-261, map, this track (docs only).
- **K1** Service-token auth (`lib/auth/service-token.ts`, `requireAuth`).
- **K2** `/api/mcp` with the 8 restored read tools (needs K1).
- **K3** OAuth for Claude and ChatGPT connectors (migration; needs K2).
- **K4** New read tools: property history, visits, price books, pricing
  settings, communications (needs K2).
- **K5** `price_estimate`, `events_since`, and the write tools through
  `/api/v1` (needs K2; open the PR, run `/review`).
- **K6** Deploy and connect. Owner gates: setting
  `DOVETAILS_OS_SERVICE_TOKEN` and `DOVETAILS_MCP_USER_EMAIL` in garonhome's
  `.env`, deploying, and the tunnel hostname. Record the steps here.

Status 2026-11-29: K0 to K6 done (PR #799, squash 61e0dde5, deployed with
`./scripts/deploy.sh`). Live at `https://app.mydovetails.com/api/mcp`.
garonhome's `.env` has `DOVETAILS_OS_SERVICE_TOKEN`,
`DOVETAILS_MCP_USER_EMAIL` and `MCP_PUBLIC_BASE_URL`
(`https://app.mydovetails.com`); migrations 224 to 226 applied. DovetailsOS
is connected (feed poller live). Health check: an unauthenticated POST to
`/api/mcp` returns 401. Rotate the token with `openssl rand -hex 32`, set it
in both `.env` files, redeploy, rebuild DovetailsOS web.
Not run: `scripts/db-provision-runtime.sh`, because production web still
connects as the owner DB role. Run it when TASK-146 (switch web to
`ai_fsm_web`) happens.
Owner checks left: connect the Claude app and ChatGPT (custom connector, URL
above, sign in as owner, approve; revoke under Settings, Connected apps).
For ChatGPT on the web, add a custom MCP server at that URL with OAuth and
dynamic client registration, then sign in to Dovetails as the owner and approve
the consent page. In Codex, use `codex mcp add ai-fsm --url
https://app.mydovetails.com/api/mcp` (skip if already listed), then
`codex mcp login ai-fsm` and approve the same owner consent page. Check
`codex mcp list` for a logged-in connection. These connections use separate
OAuth clients; connecting one does not sign in the other.
Known follow-ups: stored text bodies are capped at 1000 characters; no
create-customer tool.

Rules for every step: no tool writes SQL to business tables, no tool sends
anything to a customer, write tools are `destructiveHint: true` and record
`audit_log.client` (`trace_id` stays a uuid).

Rollback note: before rolling ai-fsm back below 61e0dde5 (TASK-261, migration
226), open each visit DovetailsOS or a connector app booked that is still held
(`SELECT id FROM visits WHERE customer_notices_held`) and confirm or cancel it.
Older code does not read the hold, so its worker would send those customers
the booking confirmation and reminder unchecked.

Review fixes (branch `fix/dovetails-os-review`): the service token is no longer
an `/api/v1` login (write tools use a per-process loopback secret); internal
tool failures carry `code: "INTERNAL"`; the bulk visits route holds MCP
bookings; price-book edits are owner-only; migration 227 indexes the
`events_since` feeds. Deploy order: this ai-fsm change first, then DovetailsOS
v1 (which also works against the older endpoint).

### Track J: second audit fixes (G10)

Owner decisions 2026-11-25 (second audit): automated email has never been
delivered because the worker cannot reach smtp.gmail.com; one deposit model;
three features with no data removed. Track J runs ahead of the paused Track I
steps. One step at a time:

- **J0** Backlog TASK-256 to TASK-258 (#783, docs only).
- **J1** TASK-256 Automated emails send (migration; cleanup before the first
  send). Built and deployed by session ai-fsm-deploy-clean-e3; this session
  records its states.
- **J2** TASK-257 One way to take a deposit (needs J1).
- **J3** TASK-258 Remove three unused features (needs J2).

 (deferred until Good/Better/Best is used) and
the Phase 4 items in `docs/canonical/ROADMAP.md`.

---

## Plan: Track A

### A1 · TASK-197 · AI suggestions never set a price

Product decision (owner, 2026-10-26): the AI never sets a price.

- Files: `apps/web/lib/estimates/item-suggester.ts` (the mapping that sets
  `unit_price_cents`); test `apps/web/lib/estimates/__tests__/item-suggester.unit.test.ts`.
- Produce `priceForSuggestion(pb: { default_price_cents: number | null; price_min_cents: number | null }): { cents: number | null; source: "default" | "minimum" | "none" }`.
  The model's price is not read. Remove `unit_price_cents` from the
  suggestion tool schema so the model is not asked for one.
- A suggestion with `source: "none"` is added with no price and shows "Price
  needed"; it counts as a missing cost in the send checklist once TASK-194
  exists.
- Tests: default 25000 → 25000 `default`; no default, min 10000 → 10000
  `minimum`; neither → null `none`; a model response containing a price is
  ignored.
- Post-deploy check: health only.

### A2 · TASK-196 · Convert integrity

- Files: `apps/web/app/api/v1/estimates/[id]/convert/route.ts`; create
  `apps/web/lib/estimates/approved-lines.ts`; tests
  `apps/web/lib/estimates/__tests__/approved-lines.unit.test.ts` and
  `apps/web/app/api/v1/estimates/[id]/convert/__tests__/convert.integration.test.ts`.
- Produce `approvedLines(lines, selectedOptionId: string | null)` (lines with
  no option plus the selected option's lines) and `invoiceLinesFor(estimate,
  lines)` that folds hidden lines into one visible "Included work" line, adds
  a "Risk adjustment" line for `risk_adjustment_cents > 0` and a travel line
  for a `travel_surcharge_cents` with no `travel_snapshot_id`.
- Convert refuses a multi-option estimate with no `selected_option_id` (422,
  "Choose the customer's option first").
- Tests (integration): invoice line sum equals invoice subtotal for hidden
  lines, risk adjustment, manual travel, and multi-option with Better chosen.
- Post-deploy check: health only (no production test conversions).

---

## Plan: Track B

Spec: `docs/backlog/TASK-188-hourly-baseline-every-estimate.md` and
`docs/working/hourly-baseline.md` (formula, examples A to G). Pure baseline
logic in `packages/domain/src/hourly-baseline.ts`.

### B1 · TASK-190 · Materials cost field and cost split

- Migration: `estimate_line_items.unit_cost_cents integer CHECK (unit_cost_cents >= 0)`
  (null = not entered). Additive.
- Create `apps/web/lib/estimates/cost-split.ts`:
  `splitInternalCosts(lines: { line_item_type: string; quantity: number; unit_price_cents: number; unit_cost_cents: number | null; hours_high?: number | null }[], rates: { billingCents: number; costCents: number }): { laborCostCents: number; materialCostCents: number; marginPct: number }`;
  `materialMarkupPct(line): number | null`.
- `apps/web/lib/estimates/create-estimate.ts` (itemized branch) uses it; no
  handling in margin; handling-fee, adjustment and travel lines are neither
  labor nor material cost. Price defaults to cost on new materials/equipment
  lines; marked-up lines show "marked up N%" and get no automatic handling.
- Tests: Fixture A lines → `materialCostCents` 145000, `laborCostCents`
  551250 (integration through create); cost 20000 / price 24000 → 20.
- Post-deploy check: create a draft with one labor and one materials line;
  internal costs shown split; delete the draft.

### B2 · TASK-191 · Person-hours on every estimate

- Migration: the TASK-188 data model columns (line `hours_low`, `hours_high`,
  `hours_source` incl. `travel_calc`, `production_rate_snapshot`; estimate
  `labor_hours_low/high/source`, `handling_in_baseline`,
  `other_direct_cost_cents`, `direct_costs_confirmed_at`, `cost_floor_ack_at/by`,
  `baseline_snapshot`, `review_result`, `review_for_updated_at`;
  `business_pricing_settings.baseline_warning_pct` and `hours_per_day`
  (default 8); calibration columns on `production_rates` and
  `production_rate_modifiers`). Additive.
- Carry hours through create, PATCH, `repository.ts`, Apply to quote, Prepare
  Quote, the edit form, the quick wizard, Fix now, the T&M briefing
  (`labor_hours_min/max`, source `ai_allowance`), the AI draft (price-book
  hours, source `price_book`) and the travel-time line (snapshot minutes / 60,
  source `travel_calc`).
- Tests: the 11 creation-path coverage tests from TASK-188
  (`apps/web/lib/estimates/__tests__/creation-paths.integration.test.ts`);
  blank hours persist as null; flat quote saves 20 to 30 h; Fixture A Apply
  stores 87.75 to 132.25 h; T&M 6 to 8 h → `ai_allowance`, edited → `owner`.
- Post-deploy check: an existing draft shows hours "missing" and the same
  totals.

### B3 · TASK-192 · Equipment line type

- Migration: line type CHECK on `estimate_line_items` and `invoice_line_items`
  gains `equipment`. Compatibility: the old code never writes `equipment`;
  list every reader of `line_item_type` and show none breaks on an unknown
  value, or ship the readers first. Reversal converts equipment rows to
  `materials`, then restores the CHECK (data change: tagged and listed).
- Tests: $120 equipment line leaves handling unchanged; convert yields an
  equipment invoice line; migration applies and reverses on a copy.

### B4 · TASK-193 · Production rates with calibration

- Settings page (owner/admin) for `production_rates` and
  `production_rate_modifiers` with `calibrated` and `calibrated_at`, and the
  hours-per-day setting (default 8, shown next to every per-day conversion).
- `productionRateHours(quantity: number, rate: { base_rate: number; rate_unit: string; calibrated: boolean }, modifiers: { modifier_pct: number; calibrated: boolean }[], hoursPerDay: number): { hours: number; calibrated: boolean }`
  in `packages/domain/src/production-rates.ts`.
- Square-foot calculator saves rate id, value, unit, hours-per-day,
  modifiers and calibration on the line; uncalibrated → AI hours stay the
  default, labeled "AI estimate"; exception: rate 5012 walls keeps driving
  wall hours, labeled "production rate (uncalibrated)".
- Tests: tech gets 403; uncalibrated → AI default; calibrated → source
  `production_rate`; 400 sq ft/day at 8 h = 50 sq ft/h; changing hours-per-day
  changes new conversions only.

### B5 · TASK-194 · Baseline panel, send rules, freeze

- `computeHourlyBaseline(input: BaselineInput): BaselineResult` in
  `packages/domain/src/hourly-baseline.ts`, exactly the formula document:
  - `BaselineInput = { lines: { type: "labor" | "materials" | "equipment" | "handling_fee" | "adjustment"; isTravelTime: boolean; hoursLow: number | null; hoursHigh: number | null; costCents: number | null; priceCents: number }[]; estimateHours: { low: number; high: number } | null; travelSurchargeCents: number; sellRateCents: number; costFloorCents: number; handlingPct: number; handlingOn: boolean; otherDirectCents: number | null; otherDirectConfirmed: boolean; quotedCents: number; warningPct: number }`
  - `BaselineResult = { complete: boolean; missing: { kind: "hours" | "cost" | "other_direct"; lineIndex?: number }[]; hours: { low: number; mid: number; high: number } | null; baseline: { low: number; mid: number; high: number } | null; gapCents: number | null; gapPct: number | null; effectiveRateCents: number | null; warning: "none" | "below" | "strong"; belowCostFloor: boolean | null }`
- Unit tests: examples A to G to the cent (A: 890875 / 1080000 / 1269125, gap
  +2125, +0.20%, effective 7086; B: -19625, -1.78%; C: -42500, -17.53%, 5533;
  D: -72500, -29.90%, 4533; E: incomplete, no totals; F: 74500 / 83000 /
  91500, effective 7600; G: 116500 / 133500 / 150500, +4000, +3.00%, 7679).
- Send route: 422 with the missing list while incomplete; acknowledgment
  required when `belowCostFloor` and complete (stores `cost_floor_ack_at/by`);
  writes `baseline_snapshot` in the draft-to-sent transaction; option quotes
  skip the new rules and show "Baseline not available for option quotes yet".
- Panel (owner/admin), "Before you can send" checklist, other direct costs
  with "confirmed (including $0)", handling switch, Settings warning %. Any
  edit clears confirmation and acknowledgment.
- Integration tests: TASK-188 acceptance criteria (send 422s, warning levels,
  threshold 15%, acknowledgment, freeze after a rate change, existing drafts
  get the checklist, option quotes unsupported, tech cannot see the panel).
- Post-deploy check: an existing sent estimate shows "Hours not recorded" and
  the same totals.

### B6 · TASK-195 · Review rewrite

- `apps/web/app/api/v1/estimates/[id]/review/route.ts` and
  `apps/web/lib/estimates/review.ts`: input = `BaselineResult`, all lines
  (type, hours, source), billing method, prepared-scope gaps, settings rates;
  remove the $/sq ft rules and the hard-coded $85; validate output with Zod;
  treat `max_tokens` as an error; store `review_result` with
  `review_for_updated_at`. Keep the current model ID.
- `EstimateReviewPanel.tsx`: `autoLoad` default false; stored result shown
  while current.
- Tests: opening an estimate makes no AI call (mock asserts zero calls);
  stored result reused; the prompt for Fixture A carries Pantry, Kitchen,
  Hall and Foyer as missing materials.

---

## Plan: fill-in tasks

Each follows its backlog task's scope and acceptance criteria. Items marked
"proposal" are engineering proposals (see the decisions register).

- **F1 TASK-204:** shared helper `apps/web/lib/ai/claude-call.ts` with Zod
  validation, `max_tokens` treated as an error, and usage logging (feature,
  model, tokens, duration); timeout 120 s and one retry (proposal). Move the
  nine call sites onto it one at a time. Owner/admin on ai-draft, ai-scope,
  ai-materials, ai-tm-briefing and review. Key guard on the interview. Keep
  each feature's model ID.
- **F2 TASK-203:** portal approve/decline use the same helper as the email
  path for audit log, workflow event, attention event and booking-request
  advance; non-`sent` → 409 with current status; repeated approve → 200, no
  side effects.
- **F3 TASK-198:** store the owner's deposit rule as entered; recompute
  `deposit_cents` from the rule on every change.
- **F4 TASK-202:** fixed price with no eligible groups → one "Work as
  described" labor line; T&M profit-card sell price = sum of quote lines.
- **F5 TASK-205:** stream the generator response or run it as a polled job
  (proposal) so no request waits over 100 s; assessment hand-off lines carry
  `line_item_type: "materials"` and cost.
- **F6 TASK-206:** travel route 409 for non-draft; PATCH keeps the stored tax
  rate when none is sent; list the stale sent estimates in the PR for the
  owner (G3); close none.
- **F7 TASK-207:** audit row on password change with actor and target, no
  secrets.
- **F8 TASK-199:** server builds painting lines from account rules; typed
  materials/handling lines.
- **F9 TASK-200:** create and edit store the highest option total with a
  matching subtotal including travel and risk; option lines keep type,
  visibility and price-book id.
- **F10 TASK-201:** `computeAndPersist` runs on the create transaction's
  client; failure fails the create; total includes travel and risk; tax
  recomputed; pricing review re-run.
- **F11 TASK-208:** reuse `computeHourlyBaseline` for change orders; plan the
  file list from the change-order code once B5 is Verified.

## Plan: Track D

Breadcrumbs for whoever continues. Each step lists the files, the tests and
the production follow-up. Record progress in "Current state" and "Log".

### D1 · TASK-224 · Customer quote shows labor as an amount and options that stand out

- Domain: `packages/domain/src/prepared-scope.ts` — `PreparedAlternative`
  gains `price_cents: number | null` (schema `.nullable().optional()`, so old
  scopes parse).
- Notes and lines: `apps/web/lib/estimates/prepare-quote.ts`.
  - `preparedScopeToLineItems`: the T&M description becomes
    `${label} — labor`.
  - `buildProposalNotes`: no Options section when alternatives exist, and no
    allowances sentence in fixed mode.
  - `applyScopeEdits`: merge alternatives. Keep stored ids, take
    label/price/note from incoming, add new ones with server ids `a<n>`, and
    drop removed ones.
- Customer views:
  - Portal: `app/portal/estimates/[token]/page.tsx` loads
    `prepared_scope->'alternatives'`. `EstimatePortalClient.tsx` hides Qty and
    Unit for labor rows and renders the add-ons block.
  - PDF: `lib/pdf/load.ts` passes the alternatives. `lib/pdf/document-pdf.ts`
    leaves the Qty and Unit cells blank for labor and draws the add-ons box
    after the totals.
  - Print page: `app/app/estimates/[id]/print/page.tsx`, same as the portal.
- Owner UI: `app/app/estimates/[id]/sections/PreparedScopePanel.tsx`, the
  Options list becomes editable (label, price, note, add, remove).
- Production follow-up after Verified: Dowd EST-2026-0026 has prices in its
  option labels ("(add $750)", "(add $1,050)"). Move them to `price_cents`,
  strip them from the labels, and rebuild the notes with `buildProposalNotes`.
  Dry run first, total stays 875000. The script pattern used on 2026-10-31
  (pg Pool to the postgres container IP, a transaction, an `updated_at`
  check) is described in the owner's agent memory; `option-stairs.ts` was its
  last use.

### D2 · TASK-226 · New letterhead

- `apps/web/lib/company/branding.ts`: `logoIsWordmark`, read from the PNG
  IHDR (width ≥ 2.5 × height).
- `apps/web/lib/pdf/document-pdf.ts`: the wordmark branch (bigger logo, no
  name text).
- Invoice print page: `app/app/invoices/[id]/print/page.tsx`. The estimate
  print page gets the same header.
- Logo source: `~/mydovetails-site` `origin/master`,
  `public/brand/png/dovetails-horizontal-color-1200.png`.
- Production follow-up after Verified (owner-approved 2026-10-31):
  - Address: DONE 2026-10-31 (removed before deploy; see Log).
  - Upload the logo. Use the Settings → Company logo upload, or
    `docker cp` it into `/app/uploads/account/aaaaaaaa-0000-0000-0000-000000000001/`
    and set `settings.logo_filename`. First check the uploads dir is a
    mounted volume.
  - Set `settings.company_address` to empty.
  - Check by eye one invoice PDF.

### D3 to D5

See the task files. Owner questions answered 2026-10-31 (G6, G7). Order the
owner chose: D4 next, then D3 and D5.

## Plan: Track E

Breadcrumbs for whoever continues. The task files hold scope and acceptance
criteria; this section holds the rest.

All steps:

- UI only: no migration and no data script, so no backup step at deploy.
- Before editing a screen, read its section in
  `docs/working/ux-implementation-direction.md` plus sections 22, 23, 25 and 31.
- Labels come from `UI.*` in `apps/web/lib/vocabulary.ts` once E1 PR 1 has merged.
- E2E tests added here also run at a phone viewport.
- Delete what the step replaces in the same PR (knip fails CI on unused files).
  Do not delete a page route.
- Post-deploy check for every step: health ok, `/login` 200, and each changed
  staff page (`/app/...`) returns 307 to `/login` when signed out. Customer
  pages are public: for each changed portal, `estimate/respond` or print page,
  open one real token link from production data and check it returns 200 and
  shows the new words.
- The checks with a non-technical person (each task's "Owner check after
  deploy") are for the owner. When a step is Verified, list its check in
  "Current state" Notes and continue; they do not block the next step.
- Copy and layout choices inside a task's scope (status sentences, allow-list
  entries, which panel goes in which section) are engineering choices: make
  them and list them in the PR under "Choices made". Anything else follows the
  usual stop conditions.

Per step:

- **E1 · TASK-235.** Start with `apps/web/lib/vocabulary.ts` and its test, then
  `components/AppShell.tsx`, `lib/navigation/hubs.ts`,
  `lib/navigation/quick-actions.ts`, `components/CommandPalette.tsx`. Then
  sweep screen text and label props, e.g.
  `rg -n '>[^<{]*\b(Client|People|Person|House|Quote|Bill)s?\b' apps/web/app apps/web/components`.
  PR 1: staff screens plus the scan test (`app/app`, `components`). PR 2: the
  portal, `estimate/respond`, print pages, `lib/pdf`, email and SMS templates,
  with the scan widened to them. E2E smoke specs that look for old labels
  change in the same PR.
- **E2 · TASK-238.** `components/WorkspaceAutoRoute.tsx` and the post-login
  destination helper. Tell login and logo entries apart from menu taps; pick a
  mechanism and say why in the PR.
- **E3 · TASK-236.** `lib/navigation/quick-actions.ts` exports one primary list
  and one "More" list; `FloatingActionButton.tsx`, the Desk tiles
  (`app/app/OwnerDashboard.tsx` / `DashboardWidgets.tsx`) and the Today strip
  render them. "Someone called" opens the intake flow (`app/app/intake/new`).
- **E4 · TASK-237.** `buildHubSections` and the More sheet in `AppShell.tsx`;
  hub chips in `hubs.ts`; the Money summary on `app/app/invoices/page.tsx`
  (open invoices total, this month's expenses, this month's miles). Test that
  every old destination is reachable within two taps.
- **E5 · TASK-239.** `app/app/jobs/[id]/page.tsx` and `ProjectWhatNext.tsx`.
  PR 1: a pure function `jobNextStep(job) → { sentence, action }` with a unit
  test for every job state, rendered as the top block. PR 2: move panels into
  Work / Money / History and remove the ones they replace; the PR lists every
  action that existed before and where it lives now.
- **E6 · TASK-240.** A pure step-derivation function with unit tests and one
  small component, in the job header from E5 and on `app/app/clients/[id]`.

## Plan: Track I

Breadcrumbs for whoever continues. The task files hold scope and acceptance
criteria; this section holds the rest.

All steps:

- The rule for every step: one function owns the write, every caller uses it,
  and the copies are deleted in the same PR. Behavior the owner sees does not
  change unless the task says so.
- Steps with a migration (I1, I3, I4 index, I8 index drop) take a verified
  backup before deploy, the same as C2.
- Any query that finds bad rows (duplicate invoices in I2, duplicate customers
  in I4, jobs without a property in I5) goes in the PR as a read-only result.
  Fixing those rows is a data repair: G4, ask every time. It does not block the
  code change.
- Post-deploy check for every step: health ok, `/login` 200, changed staff
  routes 307 to `/login` signed out, plus the step's own check below.

Per step:

- **I1 · TASK-246.** New migration redefining `sync_invoice_on_payment` from
  192 with `TG_OP = 'DELETE'` handling (`OLD.invoice_id`, `RETURN OLD`) and the
  route's zero-payments rule; trigger `AFTER INSERT OR DELETE OR UPDATE OF
  status, amount_cents`. Then strip the recalculation from
  `app/api/v1/payments/[id]/route.ts`. Check: one production invoice with
  payments shows the same paid total after deploy.
- **I2 · TASK-247.** Start from the convert route (it has the fullest
  insert), extract `lib/invoices/create-invoice.ts`, then move callers one at
  a time: convert, `final-invoice.ts`, `approve.ts`, deposit route, progress
  route, manual route. Integration test for convert-after-manual first (it
  fails today).
- **I3 · TASK-251.** Diff the function bodies in 112 → 194 to name each
  exception; the new migration must be behavior-identical to 194.
- **I4 · TASK-249.** PR 1: lookup in client create and quick-book, plus the
  duplicate query. Stop and ask the owner to resolve duplicates (G4). PR 2:
  normalized column + unique partial index.
- **I5 · TASK-250.** Extract from `lib/intake/records.ts` (it already handles
  property). SMS with no known property creates a request.
- **I6 · TASK-248.** Write the round-trip unit test first against the edit
  form's current body; it should fail on TASK-232 and TASK-233 cases.
- **I7 · TASK-252.** Pin current output with a table test over every state in
  the TASK-239/240 tests before changing anything. If TASK-242 (job page tabs)
  is in flight, rebase on it.
- **I8 · TASK-255.** Formatters and shims first (no risk), then the package
  fold (update `pnpm-workspace`, tsconfig paths, the worker and
  `email-templates` imports), then the index drop, then the my-day move.
- **I9 · TASK-253.** The usage query needs a way to tell starts apart; if
  estimates do not record it, say so in the PR and ask the owner instead.
- **I10 · TASK-254.** Ask first; do nothing until the owner says the PDF is
  fine for office printing.

## Log

- 2026-11-25 · J3 · Verified · health ok, /login 200, /app/reports/close, /intake/<token> and /api/intake/<token> 404, property_issue_scan row gone, no web errors. The worker logs "sms gateway health check failed" at start: the worker is on the internal network (same isolation as TASK-256); it sends no SMS today, not caused by J3. TASK-258 Done; Track J done
- 2026-11-25 · J3 · Deployed · 70df1516 · ~04:25 UTC, migration 222; backup ai_fsm_20261125T041715Z.dump verified; known-good deploy-good/a45a7293
- 2026-11-25 · J3 · Merged · #788 · squash 70df1516; no Codex findings
- 2026-11-25 · J3 · In progress · TASK-258: property issues (routes, panels, visit/portal/property sections, condition seeding, worker scan + migration 222 deleting its automation row), the monthly close (page, period-closes route, close permissions; the month CSV export stays, now linked from Reports), and intake invite links (page, routes, send button, email template) removed. Tables stay. Prod read-only: all four tables empty
- 2026-11-25 · J2 · Verified · health ok, /login 200, POST square-link 401 unauth, a live customer invoice link 200. The check opened one real invoice link, which recorded one customer view on it (03:50 UTC). It also showed an older bug: owner alerts raised outside a transaction (lib/attention/emit.ts SAVEPOINT) are never queued; reported to the owner, needs a backlog task. TASK-257 Done
- 2026-11-25 · J2 · Deployed · a45a7293 · ~03:50 UTC, no migration; known-good deploy-good/757c2e03
- 2026-11-25 · J2 · Merged · #787 · squash a45a7293; no Codex findings
- 2026-11-25 · J2 · In progress · TASK-257: the invoice-level deposit option is removed from the invoice page, print, PDF, portal page, portal pay route, Square link route and invoice PATCH; InvoiceDepositForm.tsx and requestedDepositCents deleted; one percentOfCents helper for the estimate deposit and the job deposit gate. Prod read-only: all 61 invoices have deposit_type none, so no amount changes
- 2026-11-25 · J1 · Verified · by session ai-fsm-deploy-clean-e3: health ok, /login 200, POST /api/internal/email 401 unauth, automations_one_per_type present, no duplicate types; owner check email (deploy-check-task-256) sent 03:18:40 on attempt 1, the first automated email ever delivered. The 92 old failed queue rows stay `failed` (dispatch only takes pending rows, so none is resent). TASK-256 Done
- 2026-11-25 · J1 · Deployed · 757c2e03 · ~03:18 UTC by session e3, migration 221 (drops membership_renewal_nudge and the 7-day estimate_followup row; unique index automations_one_per_type); backup ai_fsm_20261125T031017Z.dump verified; known-good deploy-good/b29d288d; web and worker recreated. Audit correction: the two estimate_followup rows were a designed 3-day + 7-day pair (098), not a duplicate; they shared one idempotency key, so the 7-day reminder never sent
- 2026-11-25 · J1 · Merged · #785 · squash 757c2e03 by session e3; Codex P2s fixed before merge (bounded SMTP timeouts so a slow send is not retried as a second email; the test parks and restores other pending rows)
- 2026-11-25 · Track J · G10 Active · owner approved Track J in session ai-fsm-deploy-clean-e3 (#783 issuecomment-7150284802); J1 TASK-256 runs first, built and deployed by that session; this session holds deploys until it reports J1 Verified
- 2026-11-25 · Track I · Paused for owner · I4 PR 2, I5 PR 2, I7, I8 PR 2, I9, I10 each need an owner answer (Current state). Correction: duplicate customers are 3 in the live account, not 10 + 3 (the first count crossed accounts)
- 2026-11-25 · I8 · PR 1 Verified · health ok, /login 200, idx_clients_account_id gone, 113 customers, no web errors. Codex P1 (list an unused file on the map before removing it) → lib/money.ts kept
- 2026-11-25 · I8 · PR 1 Deployed · b29d288d · ~01:21 UTC, migration 220; backup ai_fsm_20261125T011418Z.dump verified; known-good deploy-good/92f72791
- 2026-11-25 · I8 · In progress · TASK-255 PR 1: 15 hand-written money formatters → formatCents / formatCentsShort (adds thousands commas and -$ for negatives, like the rest of the app); estimates/[id]/format.ts formatDollars, the pricing.ts re-export and the formatCentsToDollars alias removed; lib/money.ts kept (nothing imports it but its own test; removal needs the map "Seen" step, which conflicts with the knip unused-file gate, so it waits for the owner); migration 220 drops idx_clients_account_id (same as idx_clients_account). Kept: company-story's "$12" style; toE164 (rejects non-US numbers the card formatter can't print)
- 2026-11-25 · I7 · Blocked · TASK-252: a 96-case grid shows derivePipelineStage disagrees with the progress line and is itself wrong in common cases; owner decision recorded in Current state. Skipped to I8
- 2026-11-25 · I5 · PR 1 Verified · health ok, /login 200, job routes 401 unauth, 71 jobs, no web errors; Codex P1 (Job and Invoice bubble text) fixed before merge
- 2026-11-25 · I5 · In progress · TASK-250 PR 1: lib/jobs/create-job.ts used by all seven job inserts (estimate→job, day review, intake ×2, jobs POST, quick-book, SMS); one INSERT fills the customer's only property when none is given. Prod read-only: 27 of 71 jobs have no property (5 customers with one property, 22 with none; 1 from SMS). Strict requirement held for the owner
- 2026-11-25 · I4 · PR 1 Verified · health ok, /login 200, client routes 401 unauth, 113 customers, no web errors. PR 2 waits for G4
- 2026-11-25 · I4 · PR 1 Deployed · e9b89372 · ~00:03 UTC, no migration; known-good deploy-good/75767d59
- 2026-11-25 · I4 · PR 1 Merged · #779 · squash e9b89372; Codex P1 (import name fallback could merge two Square customers) and P2 (last-10-digit match crossed country codes) fixed before merge
- 2026-11-24 · I4 · In progress · TASK-249 PR 1: lib/clients/match.ts findClientByContact (email any case, phone last 10 digits) used by client create (returns the existing customer, 200 matched), intake and the CSV import (which compared the raw name to the stored normalized name, the likely cause of the 07-01/07-06 doubles). Quick-book takes only a name, so it is out of scope. Prod read-only: 10 phone pairs, 3 email pairs
- 2026-11-24 · I3 · Verified · health ok, /login 200, invoice_document_columns() live, paid edit refused (rolled back), 61 invoices, no web errors. TASK-251 Done
- 2026-11-24 · I3 · Deployed · 75767d59 · ~23:25 UTC, migration 219; backup ai_fsm_20261124T231951Z.dump verified; known-good deploy-good/dccaba55
- 2026-11-24 · I3 · Merged · #778 · squash 75767d59; no Codex findings
- 2026-11-24 · I3 · In progress · TASK-251: migration 219 rebuilds enforce_invoice_immutability around invoice_document_columns() + invoice_changed(); found balance_cents (generated, NULL in BEFORE triggers) made the 146 document-link and 157 view branches dead, so paid invoices could never be relinked; new lock test pins every branch
- 2026-11-24 · I2 · Verified · health ok, /login 200, invoice/convert/deposit routes 401 unauth, idx_invoices_one_final_per_job / _deposit_per_estimate / _final_per_estimate (void excluded) present, 61 invoices, no web errors. TASK-247 Done
- 2026-11-24 · I2 · Deployed · dccaba55 · ~23:04 UTC, migration 218; backup ai_fsm_20261124T225712Z.dump verified; known-good deploy-good/c365fa9a
- 2026-11-24 · I2 · Merged · #777 · squash dccaba55; Codex P1 fixed before merge (Convert and deposit route stop when a concurrent request invoiced first)
- 2026-11-24 · I2 · In progress · TASK-247: lib/invoices/create-invoice.ts (findOpenInvoice, createInvoice) used by all six invoice writers; migration 218 unique indexes (one open final/standard per job, one open final and one open deposit per estimate, void ignored); manual invoice on a job that has one → 409 INVOICE_EXISTS. Prod read-only: no existing duplicates
- 2026-11-24 · I1 · Verified · health ok, /login 200, payment DELETE 401 unauth, trg_payment_sync_invoice fires on DELETE, 0 of 53 invoices with payments drift. TASK-246 Done
- 2026-11-24 · I1 · Deployed · c365fa9a · ~22:24 UTC, migration 217; backup ai_fsm_20261124T221733Z.dump verified; known-good deploy-good/0b58b702. Also shipped #774 (TASK-241), which another session merged at 21:58 and had not deployed. The deploy script recreated postgres-1 (image refresh); data intact
- 2026-11-24 · I1 · Merged · #776 · squash c365fa9a; no Codex findings. Found while building: deleting the last payment on a partial invoice 500'd (partial → sent rejected)
- 2026-11-24 · C1 · Verified · health ok, no web errors; backfill re-run inserts 0 / changes 0; no variant counts more purchases than its real active rows
- 2026-11-24 · C1 · Backfill · run pl-2026-11-24-prod applied after dry run (1,314 summaries, 260 receipts; averages for ~1,095 Pro Xtra-only items now blank until the C7 re-import); cleanup: DELETE FROM price_observations WHERE note = 'backfill:pl-2026-11-24-prod' + restore from price-cache-before-pl-2026-11-24-prod.json
- 2026-11-24 · C2 · PR 1 · #770 merged (e83864f7), deployed with migration 215 after backup ai_fsm_20261124T034408Z.dump; Codex P1 (overlapping imports) and two P2s fixed before merge; verified
- 2026-11-24 · C2 · PR 2 · #771 merged (0b58b702), deployed with migration 216 after backup ai_fsm_20261124T043423Z.dump; Codex P2s (stale editor after restore, restore reconciled against old total) fixed before merge; verified. TASK-211 Done
- 2026-11-24 · C1 · Deployed · 2261c14a · ~01:25 UTC, migration 214; backup ai_fsm_20261124T011958Z.dump verified; known-good deploy-good/f151f04e
- 2026-11-24 · C1 · Merged · #768 · squash 2261c14a; three Codex findings fixed before merge (CSV keys carry the date, empty evidence clears the cache, store-suffixed variants reused)
- 2026-11-24 · C1 · In progress · TASK-210: price_observations ledger (migration 214), variants per store family + SKU, every catalog writer through the ledger, backfill script (dry run on a prod copy: 1,314 summaries, 260/275 receipt lines matched)
- 2026-11-24 · B6 · Verified · health ok, /login 200, review 401 unauth, no web errors, 0 stored reviews (page open runs none); Track B complete
- 2026-11-24 · B6 · Deployed · f151f04e · ~00:34 UTC, no migration; known-good deploy-good/d1fdba88
- 2026-11-24 · B6 · Merged · #766 · squash f151f04e; Codex findings fixed before merge (panel follows in-page edits; option quotes reviewed by their own lines)
- 2026-11-23 · B6 · In progress · TASK-195: review input = baseline + lines + prepared gaps + Settings rates; button-only, stored in review_result; Zod-validated; cut-off/refusal are errors; model unchanged
- 2026-11-23 · B5 · Verified · health ok, /login 200, send 401 unauth, no web errors, 17 old sent estimates without snapshot (Hours not recorded), totals unchanged
- 2026-11-23 · B5 · Deployed · d1fdba88 · ~23:25 UTC, no migration; known-good deploy-good/a4a6aaa4
- 2026-11-23 · B5 · Merged · #764 · squash d1fdba88; Codex findings fixed before merge (painting Materials/handling rows typed; panel saves carry the quote version); e2e locators scoped to #main-content
- 2026-11-23 · B5 · In progress · TASK-194: computeHourlyBaseline (examples A–G), send rules (422 missing, cost-floor acknowledgment, frozen snapshot), panel, checklist, warning % in Settings
- 2026-11-23 · Track E · Done · E1–E6 (TASK-235..240) merged, deployed and verified; owner checks listed in Current state
- 2026-11-23 · E6 · Verified · health ok, /login 200, no web errors; known-good deploy-good/7cb13859 before it
- 2026-11-23 · E6 · Deployed · a4a6aaa4 · ~19:56 UTC, no migration
- 2026-11-23 · E6 · Merged · #762 · squash a4a6aaa4; Codex finding (draft invoice marked Working done) fixed before merge
- 2026-11-23 · E6 · In progress · TASK-240: progress line on the job page (both layouts) and the customer page (top open job)
- 2026-11-23 · E5 · Verified · PR 2 health ok, /login 200, no web errors; known-good deploy-good/c2e76d6a before it
- 2026-11-23 · E5 PR 2 · Deployed · 7cb13859 · ~19:17 UTC, no migration
- 2026-11-23 · E5 PR 2 · Merged · #761 · squash 7cb13859
- 2026-11-23 · E5 · In progress · TASK-239 PR 2: computer layout groups panels into Work / Money / History (closed; Work open for techs); links into a section open it
- 2026-11-23 · E5 PR 1 · Verified · health ok, /login 200, no web errors; known-good deploy-good/9fcc6b20 before it
- 2026-11-23 · E5 PR 1 · Deployed · c2e76d6a · ~18:54 UTC, no migration
- 2026-11-23 · E5 PR 1 · Merged · #760 · squash c2e76d6a; Codex finding (close-out actions unreachable on phones) fixed before merge
- 2026-11-23 · E5 · In progress · TASK-239 PR 1: the next-step block leads both layouts (it was missing on phones); other primaries become secondary
- 2026-11-23 · E4 · Verified · health ok, /login 200, Money queries run read-only on production; known-good deploy-good/310eced7 before it
- 2026-11-23 · E4 · Deployed · 9fcc6b20 · ~18:02 UTC, no migration
- 2026-11-23 · E4 · Merged · #759 · squash 9fcc6b20
- 2026-11-23 · E4 · In progress · TASK-237: sidebar is home, Jobs, Customers, Money, More; Money page leads with owed / spent / mileage
- 2026-11-23 · E3 · Verified · health ok, /login 200; known-good deploy-good/4365bb3a before it
- 2026-11-23 · E3 · Deployed · 310eced7 · ~17:20 UTC, no migration
- 2026-11-23 · E3 · Merged · #758 · squash 310eced7; Codex finding (+ button covered More on phones) fixed before merge
- 2026-11-23 · E3 · In progress · TASK-236: one New button (phone + and sidebar), three choices plus More; Today strip uses the same list; quick-lead pop-up and FAB lists removed
- 2026-11-23 · E2 · Verified · health ok, /login 200; known-good deploy-good/8ba86816 before it
- 2026-11-23 · E2 · Deployed · 4365bb3a · ~16:39 UTC, no migration
- 2026-11-23 · E2 · Merged · #757 · squash 4365bb3a; Codex finding (logo on a query-only change) fixed before merge
- 2026-11-23 · E2 · In progress · TASK-238: steer only on app open or logo; owner switch links; phone e2e added to the CI smoke
- 2026-11-23 · E1 · Verified · health ok, /login 200, live portal estimate shows Estimate/Customer; known-good deploy-good/18460468 before it
- 2026-11-23 · E1 · Deployed · 8ba86816 · ~15:56 UTC, no migration so no backup
- 2026-11-23 · E1 · Merged · #756 · squash 8ba86816; customer-facing part folded in (9 strings)
- 2026-11-23 · E1 · In progress · #756 · staff screens, API messages, menu, map, portal, print, PDF and SMS say Customer, Property, Estimate, Invoice; scan test added
- 2026-11-23 · E0 · Merged · #755 · squash 2fe389a4; G8 Active (owner comment on #755)

- 2026-10-31 · B4 PR 1 · Verified · 8f158a7a deployed ~19:13 UTC, no migration; health ok, /login HTTP/2 200; known-good deploy-good/8f158a7a. Codex review fixed before merge: rates panel refetch loop on load error; saved hours-per-day now updates the card
- 2026-10-31 · B4 PR 1 · Merged · #743 · squash 8f158a7a
- 2026-10-31 · B4 · In progress · PR 1 of 2 (TASK-193): Settings card for rates/modifiers with calibration, hours-per-day setting, Prepare Quote pace uses it. Local: lint, typecheck, unit (web 2341, domain 548), knip
- 2026-10-31 · B4 · In progress · PR 2 of 2 (TASK-193): paintingRateHours (walls 5012 always, trim 5003 when calibrated, ceilings default pace), snapshot saved on the labor line, preview shows the hours basis. Rule 3 parity-adapter retirement logged as TASK-229. Local: lint, typecheck, unit (web 2344, domain 558)
- 2026-10-31 · B4 · Done · PR 2 #745 merged 6cbce4d3 after Codex fixes (snapshot survived engine rewrite; recalc when rates load), deployed, verified. TASK-193 archived.
- 2026-10-31 · owner request · TASK-230 · Dowd quote 30% deposit ($2,625) and estimate-terms Deposits paragraph changed on prod; code: Prepare Quote defaults to the standard deposit, customer views say "Deposit to book (30%)".
- 2026-11-01 · owner request · TASK-230 · Done · #746 merged f4b5adb2 (Codex: Quote bubble text updated), deployed, verified on the Dowd portal. Archived.
- 2026-10-31 · D3/D5 · Verified · 047cfdb9 deployed ~16:42 UTC after backup ai_fsm_20261031T163602Z.dump (1399 TOC); migration 213 applied; health ok, /login HTTP/2 200; estimates.approved_add_ons present; Dowd quote unchanged (875000, add-ons shown). Known-good deploy-good/047cfdb9
- 2026-10-31 · D3/D5 · Merged · #741 · squash 047cfdb9. Codex review: add-ons missing from the job-completion bill and the work order, and untaxed on the portal/deposit; fixed in 6a544247 (shared totalWithAddOns, addOnLines in final-invoice.ts, addOnWorkLines in work-order seeding)
- 2026-10-31 · D2 · Data · logo: logo-dovetails-horizontal-2026.png (site repo dovetails-horizontal-color-1200.png) copied into /app/uploads/account/aaaaaaaa…0001/ and settings.logo_filename set (was logo-e680679f.png, file kept; reversal: set logo_filename back)
- 2026-10-31 · D1 · Data · Dowd EST-2026-0026: option prices moved from labels to price_cents (a1 75000, a2 105000), labels cleaned, foyer line says "(see Optional add-ons)", notes rebuilt with buildProposalNotes (no allowances sentence, no options list). Dry run first; total stayed 875000
- 2026-10-31 · D1/D2/D4 · Verified · 0e1b9921 deployed ~16:05 UTC (no migration, no backup needed); health ok, /login HTTP/2 200; Dowd portal shows the add-ons box with prices
- 2026-10-31 · D0/D1/D2/D4 · Merged · #740 · squash 0e1b9921 (Codex threads resolved by the agent after the owner allowed gh api graphql). Deploy pending
- 2026-10-31 · D1 · Codex review on #740: option ids reused after delete (Revise counted, now max suffix, shared lastAlternativeNumber) and PDF add-ons box overflowing one page (now continues per page); fixed in 3f041ae1, replies posted
- 2026-10-31 · D5 · In progress · local branch task/228-height-factors · Craftsman height factors replace the vaulted_ceilings pace modifier in Prepare Quote; note on each wall task. Local: lint, typecheck, unit (domain 542, web 2328), knip
- 2026-10-31 · D3 · In progress · local branch task/225-add-on-approval · migration 213 approved_add_ons (applied + reversed on the dev DB in a rolled-back transaction), portal checkboxes with running total, deposit on base + add-ons, final bill add-on lines, staff card. Local: lint, typecheck, web unit 2328, knip, migration prefixes; integration test add-on-choice.integration.test.ts for CI
- 2026-10-31 · D0–D4 · PR #740 opened (one PR for the four stacked commits)
- 2026-10-31 · D4 · In progress · local branch task/227-pool-paint · owner toggle pool_paint; pooledPaint in domain (pails, gallons, quarts under 1 gal; shares by need); buy list "Paint (bought together)". Local: lint, typecheck, unit (domain 539, web 2320) green, knip no failures
- 2026-10-31 · G6/G7 · Approved in session: "approve both, use craftsman factors, start TASK-227"
- 2026-10-31 · D2 · Data · prod account aaaaaaaa…0001 settings.company_address removed (was "85R Rockingham Rd Derry, NH 03038"; reversal: UPDATE accounts SET settings = settings || '{"company_address":"85R Rockingham Rd Derry, NH 03038"}' WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001'). Owner asked for it in session. Logo upload waits for D2's deploy (old code would print the name twice)
- 2026-10-31 · D2 · In progress · local branch task/226-letterhead · wordmark detection from PNG IHDR, PDF + shared Letterhead on invoice and quote print pages. Local: lint, typecheck, web unit 2316 green, knip no failures; sample PDF checked by eye
- 2026-10-31 · D1 · In progress · local branch task/224-customer-quote-options · labor amount only on portal/PDF/print, add-ons block, option editor, notes without options/allowances on fixed. Local: lint, typecheck, unit (web 2307, domain 532) green, knip no failures; integration test added (prepared-scope-apply), not run locally (no test server)
- 2026-10-31 · D0 · In progress · backlog TASK-224..228, ROADMAP Phase 3 slice, map rows, Track D plan

One line per state change: date, step, state, PR, evidence.

- 2026-10-27 · B3 · Verified · health ok and /login HTTP/2 200 at 02:32 UTC; materials cost 10000 with a $120 equipment line typed equipment; probe f75410c8 deleted; known-good deploy-good/2842780e
- 2026-10-27 · B3 · Deployed · 2842780e · web recreated and healthy ~02:32 UTC. Migration 210 applied after backup ai_fsm_20261027T022524Z.dump. Worker image left as it was.
- 2026-10-27 · B3 · Merged · #728 · squash 2842780e at 02:25 UTC
- 2026-10-27 · B3 · Implemented · #728 · CI runs 40437008165 and 40437011775 green (lint, typecheck, build, test, e2e-smoke) on 3ec687c3. equipment-line integration test passed.
- 2026-10-27 · B3 · In progress · #728 · equipment is its own line; handling and the materials total leave it out
- 2026-10-27 · B2 · Verified · health ok and /login HTTP/2 200 at 01:28 UTC; draft 237ba3cd total stayed 1082125 and its 8 labor lines have null hours; known-good deploy-good/20c7d5f8
- 2026-10-27 · B2 · Deployed · 20c7d5f8 · web recreated and healthy ~01:28 UTC. Migration 209 applied after backup ai_fsm_20261027T012137Z.dump. Worker image left as it was.
- 2026-10-27 · B2 · Merged · #726 · squash 20c7d5f8 at 01:21 UTC
- 2026-10-27 · B2 · Implemented · #726 · CI runs 40429996387 and 40430001995 green (lint, typecheck, build, test, e2e-smoke) on b4e3ddea
- 2026-10-27 · B2 · In progress · #726 · person-hours on labor lines and on a flat quote; blank stays null
- 2026-10-27 · B1 · Verified · health ok and /login HTTP/2 200 at 00:04 UTC; draft labor 10000 materials 20000 then deleted; known-good deploy-good/f4837336
- 2026-10-27 · B1 · Deployed · f4837336 · web recreated and healthy ~00:02 UTC. Migration 208 applied after backup ai_fsm_20261026T235404Z.dump. Worker image left as it was.
- 2026-10-26 · B1 · Merged · #724 · squash f4837336 at 23:53 UTC
- 2026-10-26 · B1 · Implemented · #724 · CI runs 40419939119 and 40419947446 green (lint, typecheck, build, test, e2e-smoke) on c9a4e416
- 2026-10-26 · B1 · In progress · #724 · materials cost separate from the customer price
- 2026-10-26 · A2 · Verified · health ok and /login HTTP/2 200 at 22:51 UTC; known-good deploy-good/e7b27ef9
- 2026-10-26 · A2 · Deployed · e7b27ef9 · web recreated and healthy ~22:51 UTC. No migration, so no backup. Worker image left as it was.
- 2026-10-26 · A2 · Merged · #723 · squash e7b27ef9 at 22:44 UTC
- 2026-10-26 · A2 · Implemented · #723 · CI runs 40413156570 and 40413164445 green (lint, typecheck, build, test, e2e-smoke) on 18270eb2
- 2026-10-26 · S0.4 · Merged by owner (#721, c0544597). G0 active: owner comment on #721 at 21:29 UTC.
- 2026-10-26 · A2 · In progress · #723 · chosen option plus shared lines; hidden lines fold; lines sum to the invoice subtotal
- 2026-10-26 · A1 · Verified · health ok and /login HTTP/2 200 at 22:06 UTC; known-good deploy-good/1a8cc54c
- 2026-10-26 · A1 · Deployed · 1a8cc54c · web recreated and healthy ~22:05 UTC. No migration, so no backup. Worker image left as it was (web-only change).
- 2026-10-26 · A1 · Merged · #722 · squash 1a8cc54c at 21:57 UTC
- 2026-10-26 · A1 · Implemented · #722 · CI run 40406723540 green (lint, typecheck, build, test, e2e-smoke) on 09ad83dd
- 2026-10-26 · A1 · In progress · #722 · price book price only; model price ignored
- 2026-10-26 · S0.3 · Merged by owner (#720, ddd2a31b); deployed 19:39 UTC; verified /api/health ok, /login 200, /app/map 307 to relative /login; last known-good branches deploy-good/7a68ace6 and deploy-good/ddd2a31b
- 2026-10-26 · S0.2 · G1 and G5 approved in session; G0 approved in session, awaiting PR comment to activate
- 2026-10-26 · S0.1 · Implemented · PR #721 · runbook written, then revised after an independent review (authority gated on PR comment, recovery gated on G5, database checklist, worktree isolation, four-state status, attribution by actual contributor)
