# Mission Control Completion/Hardening Board

Persistent board tracking remaining work and completed Operator UX features.

## Backlog

- MC-H04 AI Vault / Arsenal Missing-Dependency Resilience (P1)
- MC-H05 AgentOS Test Coverage Gap Audit (P1)
- MC-H06 SSE State-Convergence Verification (P1)
- MC-H07 Deployment Configuration Audit (P1)
- MC-H08 Operator Error/Empty-State Polish (P1)
  - Overview portion DONE (2026-11-03, HEAD 48c9f48): a failed companion queue read no longer renders as 0.
    - Per-read availability state in `AgentOSOverviewPanel`: failed `/api/agentos/runs` marks Active runs / Queued / Reviewing / Failed / Held-blocked "Unavailable"; failed `/api/agentos/approvals` marks "Approvals waiting" "Unavailable"; successful reads keep exact counts (0 stays 0). Panel Refresh after recovery replaces "Unavailable" with the real value.
    - Regression: `tests/agentos-overview-approval-fallback.spec.ts` (isolated local harness; 2 passed). Pre-fix run observed the falsifying counts: approvals card "0Approvals waiting" after mocked 500 with healthy 3/4 runs; runs card "0Active runs" after mocked 500 with truthful approvals 0.
    - Wider MC-H08 card stays open (remaining error/empty-state polish).
  - Runs panel polish DONE (2026-11-03, HEAD ea8a053): filtered-empty vs no-runs split in `AgentOSRunsPanel` — with state/project/ecosystem/agent filters active the empty state now says "No AgentOS runs match the current ... filters. Clear or widen ..."; with no filters it says "No AgentOS runs yet. Plan and execute an objective ...". A "Clear filters" control appears in the panel header whenever any filter is active.
  - Project Command polish DONE (2026-11-03, HEAD ea8a053): explicit no-projects empty block in `ProjectCommandPanel` — zero projects now renders "No projects yet. Create a project, then return here ..." instead of only the header plus the select's "No projects" option.
    - Verified via typecheck (exit 0) and eslint on both touched files (exit 0); panels normalized to HEAD blob LF endings so diffs are semantic-only (runs 13 ± / projects +5). Browser-regression coverage for these two empty states remains part of the wider open MC-H08 card.
    - Regression coverage DONE (2026-11-03): `tests/agentos-empty-states.spec.ts` (3 passed, isolated local harness) — (1) empty feed vs filtered-empty are distinct messages and Clear filters appears with filters active and disappears when cleared; (2) a non-matching agent search over a non-empty feed shows filtered-empty (never no-runs-yet) and Clear filters + Refresh restores the run; (3) zero projects on /command renders the explicit no-projects block.
    - Two production defects found/fixed by that regression (2026-11-03): (a) `loadContext(null)` in `ProjectCommandPanel` never cleared `loading`, leaving a zero-project workspace stuck on "Loading command picture…" forever — now clears it; (b) `AgentOSRunsPanel`'s Clear filters condition lost its parentheses, so `&&`-over-`||` precedence made the control render only when the agent query was the active filter — state/project/ecosystem filters alone would never show it — now parenthesized.
  - Full-suite gate note (2026-11-03, HEAD 0cff01e): Playwright suite 512 passed / 1 skipped / 6 failed before repair — no operator panel regressed (all panel-level specs green incl. Overview, Runs, Approvals, Reviews, Project Command, and the two new MC-H08 specs).
    - login-flow 3 failures: environmental test-pressure — the deliberately `critical: true` loginLimiter (5 logins/min/IP, not bypassable by `MC_DISABLE_RATE_LIMIT`) trips when the full suite concentrates login POSTs in one minute window; passes in isolation. Left as a documented flake source; no code change.
    - quality-review 3 failures: stale spec vs the stricter `recordQualityReview` contract (decisions persist only for tasks in `review`/`quality_review` state; otherwise 409 — the old inline route on the D: baseline had no gate). Repaired `tests/quality-review.spec.ts` to seed decision-path tasks directly in `review` status; spec now 6/6 in isolation.
  - Approvals + Review Queue polish DONE (2026-11-03, HEAD add1aaa): a failed first read no longer co-renders the "no work ..." claim alongside its role=alert in `AgentOSApprovalsPanel` and `AgentOSReviewsPanel` (`error ? null : <claim>`) - a failed read is never presented as a truthful zero. Genuine empties keep the no-work claim; healthy reads keep the item card plus live count badge.
    - Regression: `tests/agentos-approvals-reviews-empty-states.spec.ts` (4 passed, isolated local harness) - per panel: failed first read shows the failure alert and never the no-work claim, reload after recovery shows the truthful zero with no alert, a healthy single item renders card + badge, and a non-matching filter tab yields the distinct filtered-empty message (never no-work) with switching back restoring the card.
    - Notes: the e2e harness serves `.next/standalone`, so the spec run required an artifact rebuild after the panel fix; and approvals/reviews are non-essential panels, so new test users hit the essential-mode "Switch to Full" nudge, which the spec's openPanel now handles. Panel diffs kept semantic-only (HEAD CRLF endings preserved). Wider MC-H08 card stays open.
  - Full regression gate (lint / typecheck / unit / build) DONE (2026-11-03, HEAD a948b09): lint exit 0; typecheck exit 0; unit 217 files / 1979 tests all passing; production build exit 0 with standalone artifact prepared.
    - Unit gate exposed 3 deterministic failures committed red in the MC-H01 commit (48c9f48 / 4a291e2), none caused by the recent UI commits: (a) agentos-reviews.test.ts asserted a null review createdAt that the `quality_reviews.created_at INTEGER NOT NULL` schema can never produce - assertion corrected to the stored value (36/36); (b)+(c) objective-planner-ui.test.tsx drove API validation errors through submissions that the component's disabled-button client-side gating now blocks, leaving the mocked rejections unconsumed - tests rewritten to assert the actual gating (buttons disabled, no API call, 5/5). Positive-path API error display remains covered by the creation-fails test.
    - Playwright-specific gates (full suite, API parity) verified separately at 0cff01e / add1aaa; this run covered lint, typecheck, vitest, and the production build.
  - Full regression gate completed (2026-11-03, HEAD 11b28ca): api:parity exit 0 (300 route operations == 300 openapi operations, 0 ignored); full Playwright suite 518 passed / 1 skipped / 4 failed (2.3m, isolated harness). All four failures are the documented critical loginLimiter test pressure - login never succeeded and the specs stayed on /login (victims this run: agentos-empty-states x2, agentos-overview-approval-fallback x2; last run's victims were login-flow x3). Verified by isolation rerun: both spec files 5/5 pass (31.9s). No panel, harness, or production defect; the whole-suite one-shot green needed a harness env knob for the critical limiter, approved and shipped later this session (see Done: one-shot 522/1/0 at commit below).
- OpenClaw offline harness Claude capability assertion fixed (2026-11-03, HEAD b281f64): `/api/status?action=capabilities` derives `claudeHome` from `existsSync(<claudeHome>/projects)`, but the local harness only redirected `HOME` and its fixture seeding never created a `.claude` dir, so the assertion could not pass offline. `scripts/e2e-openclaw/start-e2e-server.mjs` now seeds `<runtimeRoot>/.claude/projects` and points `MC_CLAUDE_HOME` at it; `pnpm run test:e2e:openclaw:local` is 4/4 green on the served standalone build at this HEAD.
  - Also made `test:e2e:openclaw:local` Windows-runnable by dropping its redundant POSIX env prefix (`E2E_GATEWAY_EXPECTED=0` matched the spec's built-in default). The gateway-mode script keeps the expectation override and unchanged behavior.
- MC-H09 Documentation Cleanup (P2)
- MC-H10 Accessibility / UI Consistency Audit (P2)
- MC-H11 Claude Executor Validation (P2)

## Ready

(none)

## In Progress

(none)

## Review

(none)

## Done

- canonical AgentOS run/read model
- Approval Center
- approval fingerprint handling
- Runs/Activity
- retry
- cancellation
- structured hold reasons
- Review Queue
- Project Command
- AgentOS Overview
- execution planning
- execution authorization
- ObjectivePlanner null-safe rendering (projectId type fix)
- Project Command Panel full feature set
- All AgentOS API routes (status, runs, approvals, reviews, resources, project command, execution planning/approval, objectives, delegations, handoffs, force-plan readiness)
- All AgentOS supporting libraries (agentos-status, agentos-runs, agentos-approvals, agentos-reviews, execution-authorization, project-command, project-task-routing, execution-planning, execution-costs)
- 67 database migrations covering full schema evolution
- Comprehensive Zustand state management
- 200+ test files covering security, isolation, routing
- TypeScript type fixes
- SSE real-time event streaming
- Workspace isolation and multi-tenancy
- Cost tracking and token usage analytics
- Security scanning and audit trails
- Real-time polling and WebSocket support
- MC-H01 AgentOS Reviews Test Coverage (P0) DONE (2026-11-03, commit 48c9f48): closed the remaining review-test gaps (approve/reject, invalid/missing records, route contract behavior) in `src/lib/__tests__/agentos-reviews.test.ts`; 36/36 after the MC-H02 gate repaired its one schema-contradicted assertion.
- MC-H02 Full Regression Verification (P0) DONE (2026-11-03, HEAD 0088b10):
  - lint (pnpm lint) exit 0; typecheck (tsc --noEmit) exit 0; unit suite 217 files / 1979 tests green (after repairing three tests that were committed red in the MC-H01 commits - see MC-H08 gate note); production build exit 0 with standalone artifact prepared.
  - api:parity exit 0 (300 route operations == 300 openapi operations, 0 ignored); full Playwright suite 518 passed / 1 skipped / 4 failed, all four the documented critical loginLimiter test pressure with both failing files 5/5 green on isolation rerun - no panel, harness, or production defect.
  - Offline OpenClaw harness `pnpm run test:e2e:openclaw:local` 4/4 at HEAD 0088b10 (Claude capability assertion now satisfiable via seeded runtime .claude/projects).
  - Out of gate scope: the AgentOS live E2E harness (deterministic live executor path) is not part of the local gate per prior record. The one-shot-green full Playwright suite shipped after the login-limiter test-mode knob (below).
- MC-H03 Operator Panels End-to-End Contract Audit (P0) DONE (2026-11-03, audited at HEAD 74f2ae4): re-run of the full card on the current branch after the MC-H08 panel changes - all five panels behave truthfully against real API state and the card's three MC-H08 findings are closed on this branch.
  - Overview (`agentos-overview-panel.tsx`): navigation-only; honest per-read availability - failed `/api/agentos/runs` marks runs-dependent counters "Unavailable" and failed `/api/agentos/approvals` marks "Approvals waiting"; successful reads keep exact counts; Refresh replaces "Unavailable" with real values (verified by `tests/agentos-overview-approval-fallback.spec.ts`, 2/2).
  - Runs (`agentos-runs-panel.tsx`): distinct loading/true-empty/filtered-empty states with the Clear filters control; retry/cancel POST the authoritative `/api/agentos/runs` and structured refusals surface from `ApiError.payload`; state coverage from `tests/agentos-empty-states.spec.ts` (3/3).
  - Approvals (`agentos-approvals-panel.tsx`) and Reviews (`agentos-reviews-panel.tsx`): failed first reads never co-render the "no work ..." claim (`error ? null : claim`) - only the role=alert does; genuine empties keep the claim; healthy reads keep card + live badge; non-matching filter tabs show the distinct filtered-empty message; approve/deny POST the authoritative routes (`/api/projects/[id]/agentos-execution`, `/api/quality-review` with non-empty reject reason); coverage `tests/agentos-approvals-reviews-empty-states.spec.ts` (4/4) and the approve-path lifecycle `tests/quality-review.spec.ts` (6/6).
  - Project Command (`project-command-panel.tsx`): "Loading command picture..." clears on context load; explicit "No projects yet" block for zero projects; every mutation still posts its authoritative endpoint (code-verified); state coverage in `tests/agentos-empty-states.spec.ts` (3/3).
  - Counts reconcile (code-verified on this branch): `agentos-runs.ts` computes `summary.byState` over the full set before slicing (L445-449); approval `summary.total: items.length` (L224) and review counts derive from the full rows; the Overview queue strip's limited fetches still receive workspace-wide totals.
  - Evidence commands (all per-file, fresh harness + fresh login-limiter window): 15/15 panel-regression tests green across the four specs above; full Playwright suite recorded 518 passed / 1 skipped / 4 failed at this same code base (b281f64) with the four failures being the documented `critical` loginLimiter test pressure (isolation-green). Note: batching multiple panel specs in one invocation now also concentrates enough login POSTs to trip the critical limiter - closed systemically by the test-mode limiter knob (Done, below).
  - Checks: no production code changed by this audit; the tree's current standalone artifact serves HEAD (rebuilt at 0088b10 run).
### MC-H12 - Test-Mode Login-Limiter Knob (Done 2026-11-03)

- **Task ID:** MC-H12
- **Title:** Test-mode env knob for the critical login limiter (one-shot-green full Playwright suite)
- **Priority:** P0
- **Status:** DONE

- **Done record:** approved and implemented a critical-limiter carve-out: with `MC_DISABLE_RATE_LIMIT=1` + explicit `MISSION_CONTROL_TEST_MODE=1`, critical IP limiters (loginLimiter) bypass ONLY requests carrying no client-IP context (no `x-real-ip`, no trusted proxies - the shared "unknown" bucket all UI/API-fixture traffic falls into); requests presenting any explicit `x-real-ip` keep full enforcement, which is exactly the isolation `tests/rate-limiting.spec.ts` uses, so it still verifies real 429 behavior. Keyed critical limiters untouched (their pinned unit contract still holds); non-critical behavior unchanged. No Playwright config or harness changes needed (both env vars were already set by `playwright.config.ts`).
- **Evidence:** unit `src/lib/__tests__/rate-limit.test.ts` 12/12 (3 new carve-out tests, incl. dev-no-test-mode still enforced); focused pair with `security-scan-fix-route` 22/23 - same 12/12; typecheck exit 0; eslint on both touched files exit 0; `pnpm build` exit 0 (standalone artifact rebuilt to embed the change); full Playwright suite ONE-SHOT GREEN 522 passed / 1 skipped / 0 failed, exit 0 (`rate-limiting.spec.ts` green: "blocks login after 5 rapid failed attempts").

### MC-07 - Retry + Attempt History (Done 2026-12-10)

- **Status:** DONE
- **Grouped attempt history in the review queue item:** every card in `AgentOSReviewsPanel` renders `AttemptHistory` for its task. It reads `GET /api/agentos/runs?task_id=<id>` and lists the grouped attempts newest-first with status, a live marker for the newest active attempt, agent, start/end time, duration, error class and message, and result. The same read model feeds the Runs panel's expanded row, so the two surfaces cannot disagree.
- **In-flight retry guard:** `retryAgentOSRun` refuses a task that is still in flight (`inbox`, `assigned`, `in_progress`, `review`, `quality_review`, `awaiting_owner`) even when a failed delegation row is still the newest ledger entry. A second retry can no longer start a duplicate attempt, and the refusal names the in-flight state.
- **Tests:**
  - `src/lib/__tests__/agentos-retry-inflight.test.ts` (3): a retry that re-queues the task blocks the next retry; a live task with a stale failed delegation row is refused with "still in flight" and no routing call; a foreign workspace is refused.
  - `src/lib/__tests__/agentos-review-attempt-history-ui.test.tsx` (3): the review card loads the history from `?task_id=`, orders it newest-first with exactly one live marker, states "No attempt recorded" for a real empty, and shows a load failure instead of an empty history.
- **Checks:** eslint exit 0 on both test files; `vitest run` on both files 6/6. Full gate for the Phase 1 work: typecheck exit 0, `pnpm test` 226 files / 2041 tests, `pnpm api:parity` exit 0 (300 operations, 0 ignored).

### Phase 1 verification - recorded operator run (2026-12-10)

Verification reported by the operator at this branch state, recorded as given:

- `pnpm build`: exit 0.
- `pnpm test:e2e` with the untracked `tests/agentos-approvals-reviews-empty-states.spec.ts` excluded: **513 passed, 1 skipped, 0 failed**.
- With that spec collected it adds **4 failures**: its `login()` helper never leaves `/login?` after clicking Sign in, so none of the four Approvals / Review Queue assertions run.

Follow-up on the same branch (measured later, not part of the run above): after the login guard (Sign in stays disabled until the page is interactive) and the harness fix that rebuilds a standalone artifact older than the source, the same spec passes 4/4 and the full suite reports 523 passed / 1 skipped / 0 failed.

### Follow-up wave - operator UX hardening, items 2 to 12 (2026-12-11)

Commit `79e1397` was pushed first (Phase 1 work, 7 commits). This wave builds on
it.

- **2. Harness build authority** DONE (`e648b13`): the harness hashes
  `package.json`, `pnpm-lock.yaml`, `next.config.js`, `tsconfig.json`,
  `postcss.config.mjs` and the Node version into `.next/e2e-build-inputs`, and
  rebuilds when the hash differs from the recorded one. `MC_E2E_REBUILD=1`
  forces a build; `MC_E2E_SKIP_BUILD=1` trusts the artifact.
- **3. One gate command** DONE (`a39165f`): `pnpm gate` runs lint, typecheck,
  unit, parity, build and e2e, stops at the first failure, and writes
  `docs/gates/<date>-<commit>.md` with each step's exit code, time and the tail
  of a failure. Variants: `--steps=`, `--skip=`, `--keep-going`, `--out=`.
- **4. Route auth contract** DONE (`3ea5868`): `route-auth-contract.test.ts`
  walks every `src/app/api/**/route.ts` and requires `requireRole(` or
  `getUserFromRequest(`, unless the route is listed as public with a reason. It
  found `/api/schedule-parse` serving any caller; it now needs a viewer session.
- **5. Live run history** DONE (`3b291e5`): an expanded Runs row and an open
  Review Queue attempt history refresh on the shared `mc:run-events` pulse and
  on reconnect, so a retry appears without a manual toggle.
- **6. Phone and tablet width** DONE (`9ae106f`): `tests/panels-responsive.spec.ts`
  requires zero page-level horizontal overflow at 390x844 (login, Runs) and
  768x1024 (Project Command).
- **7. Accessibility of the new states** DONE (`3b291e5`): both history blocks
  are polite live regions, their load failures are `role="alert"`, and the
  history toggle reports `aria-expanded`.
- **8. Next action per hold code** DONE (`3b291e5`): every code carries a
  `nextStep` line, rendered in Runs, the Review Queue and Overview, including
  the seven codes with no panel navigation. A test requires a real sentence for
  every code.
- **9. Spend per attempt** DONE (`3b291e5`): `attempt-cost.ts` sums
  `agentos_execution_costs` rows bound to the delegation, and falls back to
  `token_usage` only under the session the delegation recorded. Mixed
  currencies are never added; a figure with a missing row is marked "partial";
  no recorded usage stays null, never a zero cost.
- **10. Auto-retry with backoff** DONE (`93b75cb`): `agentos-auto-retry.ts` owns
  the schedule (30 s, doubling, capped at 15 min) and the scheduler filters on
  it, so a down host cannot burn the five-attempt budget in one tick. A test runs
  the SQL and the code rule against the same clock.
- **11. Ledger invariant check** DONE (`a39165f`): `pnpm check:ledger` is
  read-only and reports a live attempt under an ended task, a failed row under a
  live task, two live attempts for one task, and delegations or reviews with no
  task. It exits 1 on a finding. Run against the local data directory: clean.
- **12. Operator runbook** DONE (`a39165f`): `docs/runbook.md` covers the gate,
  the E2E harness, its rebuild rules and two build switches, the parity and
  ledger checks, and the common failures.
- **Gate (2026-12-11)** PASSED 6/6: ESLint, TypeScript, unit 229 files / 2056
  tests, API parity, production build, E2E 526 passed / 1 skipped / 0 failed in
  3.4 min. Report: `docs/gates/2026-12-11-cd01e73-dirty-08-54-42.md`.
  - The first gate run failed one test only: the new responsive spec matched two
    headings named "Project Command". The selector is exact and the spec is 3/3.
  - The gate now records the build fingerprint after its build step, so the E2E
    harness that follows does not rebuild the same tree. That run took 3.4 min
    against 9.4 min before.
