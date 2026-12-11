# Operator runbook

Short, task-focused steps for the checks an operator runs on this repo. Every
command runs from the repo root and uses pnpm only.

## 1. One gate command

```bash
pnpm gate
```

It runs ESLint, TypeScript, unit tests, API parity, the production build and
the Playwright suite, in that order. It stops at the first failure and writes a
report to `docs/gates/<date>-<commit>.md`. The report names the commit, the
branch, each step's exit code and time, and the tail of any failing output.
Link that file from the board instead of copying numbers into it.

Useful variants:

```bash
pnpm gate --steps=lint,typecheck   # fast pre-commit check
pnpm gate --skip=e2e               # everything but the browser suite
pnpm gate --keep-going             # run every step, report all failures
```

The gate does not hide a failure: a red step makes the command exit 1.

## 2. Unit tests only

```bash
pnpm test                          # every vitest file
pnpm exec vitest run src/lib/__tests__/attempt-cost.test.ts
```

## 3. End-to-end suite

```bash
pnpm test:e2e                      # starts the local harness on port 3005
```

The harness is `scripts/e2e-openclaw/start-e2e-server.mjs`. It:

1. Builds a private fixture root under `.tmp/e2e-openclaw/<mode>`.
2. Rebuilds the app when the artifact cannot be proven current.
3. Serves `.next/standalone` with a copy of `.next/static` and `public/`.

### Why the harness rebuilds

The harness never serves the source. A stale `.next/standalone` is how a spec
ends up testing old behavior — for example a login page that no longer
hydrates. It rebuilds when any of these is true:

- `.next/BUILD_ID` is missing.
- A source file under `src/` or `public/` is newer than `BUILD_ID`.
- `package.json`, `pnpm-lock.yaml`, `next.config.js`, `tsconfig.json`,
  `postcss.config.mjs` or the Node version changed since the last build
  (recorded in `.next/e2e-build-inputs`).

Two switches exist for special cases:

| Variable | Effect |
| --- | --- |
| `MC_E2E_REBUILD=1` | Always build before serving. |
| `MC_E2E_SKIP_BUILD=1` | Trust the existing artifact. Use only when you just built it. |

### Environment the harness sets

- `MISSION_CONTROL_TEST_MODE=1` and `MC_DISABLE_RATE_LIMIT=1` (the Playwright
  configs set both as well).
- `AUTH_USER=admin`, `AUTH_PASS=admin` unless your shell sets them.
- `PORT=3005`, `HOSTNAME=127.0.0.1`.
- A private `HOME`, data directory and CLI shims, so your own state is never
  touched.

### Common failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| Spec fails on `/login?` with an empty query | A click ran before the page hydrated, or the artifact is stale | Confirm you are on the current commit, then rerun with `MC_E2E_REBUILD=1` |
| `EADDRINUSE` on 3005 | An older harness is still running | Stop it, or wait; Playwright reuses a running server |
| `pnpm: command not found` from the harness | `spawn` needs a shell for the Windows `.cmd` shim | The harness already passes `shell: true` on Windows; check `process.platform` |
| Build warnings about `Failed to copy traced files` | This repo's standalone trace path | Harmless; the harness copies `static` and `public` itself |
| Suite passes alone but fails in a batch | Login rate limiter pressure | The test-mode knob covers no-client-IP traffic; do not pin a real `x-real-ip` in a new spec |

## 4. API contract checks

```bash
pnpm api:parity       # every route operation is documented in openapi.json
pnpm check:ledger     # run-ledger shapes an operator read model cannot show
```

`check:ledger` is read-only. It reports a live attempt under an ended task, a
failed ledger row under a live task, two live attempts for one task, and
delegations or reviews with no task. It exits 1 when it finds something.

## 5. Database

The database lives at `<MISSION_CONTROL_DATA_DIR>/mission-control.db`
(`.data/` by default). Point `MISSION_CONTROL_DATA_DIR` somewhere else to run
against a copy. Never run the ledger check against production and then hand
edit rows: record the finding first, then decide the repair.

## 6. Board

`docs/MISSION-CONTROL-TASKS.md` is the running record. When a card moves, add
the card name, the date, the commit and the gate report path. Keep measured
numbers with the command that produced them.
