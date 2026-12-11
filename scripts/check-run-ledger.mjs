#!/usr/bin/env node
/**
 * Read-only health check for the AgentOS run ledger.
 *
 * Phase 1 found a failed delegation row sitting under a task that was still
 * in flight, and a retry that could have started a duplicate attempt. Those are
 * data-shape problems, not code paths, so a code review cannot find the next
 * one. This script reads the database and reports the shapes that break the
 * operator read model. It never writes: a repair needs a decision, not a
 * guess.
 *
 * Usage:
 *   pnpm check:ledger           # human report, exit 1 when a finding exists
 *   pnpm check:ledger --json    # machine report for a cron job or CI
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import Database from 'better-sqlite3'

const dataDir = process.env.MISSION_CONTROL_DATA_DIR || path.join(process.cwd(), '.data')
const dbPath = process.env.MISSION_CONTROL_DB_PATH || path.join(dataDir, 'mission-control.db')

if (!fs.existsSync(dbPath)) {
  process.stderr.write(`[ledger] no database at ${dbPath}\n`)
  process.exit(2)
}

const db = new Database(dbPath, { readonly: true, fileMustExist: true })

const LIVE = `('claimed', 'accepted', 'pending', 'retrying')`
const IN_FLIGHT_TASKS = `('inbox', 'assigned', 'in_progress', 'review', 'quality_review', 'awaiting_owner')`

const checks = [
  {
    id: 'live-attempt-on-terminal-task',
    meaning: 'A delegation still claims to be live under a task that already ended.',
    sql: `SELECT d.id AS delegation, d.task_id AS task, d.status AS delegation_status, t.status AS task_status
          FROM agentos_delegations d
          JOIN tasks t ON t.id = d.task_id AND t.workspace_id = d.workspace_id
          WHERE d.status IN ${LIVE} AND t.status NOT IN ${IN_FLIGHT_TASKS}`,
  },
  {
    id: 'failed-row-under-live-task',
    meaning: 'The newest delegation failed, but the task is still in flight — a retry must not start another attempt.',
    sql: `SELECT t.id AS task, t.status AS task_status, d.id AS delegation, d.status AS delegation_status
          FROM tasks t
          JOIN agentos_delegations d
            ON d.id = (SELECT id FROM agentos_delegations
                       WHERE task_id = t.id AND workspace_id = t.workspace_id
                       ORDER BY attempt DESC, created_at DESC, rowid DESC LIMIT 1)
          WHERE t.status IN ${IN_FLIGHT_TASKS} AND d.status = 'failed'`,
  },
  {
    id: 'duplicate-live-attempts',
    meaning: 'Two delegations are live for one task at the same time.',
    sql: `SELECT task_id AS task, COUNT(*) AS live_attempts, GROUP_CONCAT(id) AS delegations
          FROM agentos_delegations
          WHERE status IN ${LIVE}
          GROUP BY task_id, workspace_id
          HAVING COUNT(*) > 1`,
  },
  {
    id: 'orphan-delegation',
    meaning: 'A delegation points at a task that does not exist in its workspace.',
    sql: `SELECT d.id AS delegation, d.task_id AS task, d.workspace_id AS workspace
          FROM agentos_delegations d
          LEFT JOIN tasks t ON t.id = d.task_id AND t.workspace_id = d.workspace_id
          WHERE t.id IS NULL`,
  },
  {
    id: 'orphan-review',
    meaning: 'A quality review points at a task that does not exist in its workspace.',
    sql: `SELECT r.id AS review, r.task_id AS task, r.workspace_id AS workspace
          FROM quality_reviews r
          LEFT JOIN tasks t ON t.id = r.task_id AND t.workspace_id = r.workspace_id
          WHERE t.id IS NULL`,
  },
]

const report = []
let total = 0
for (const check of checks) {
  let rows = []
  try {
    rows = db.prepare(check.sql).all()
  } catch (err) {
    report.push({ id: check.id, meaning: check.meaning, error: err instanceof Error ? err.message : String(err), rows: [] })
    continue
  }
  total += rows.length
  report.push({ id: check.id, meaning: check.meaning, rows })
}
db.close()

if (process.argv.includes('--json')) {
  process.stdout.write(`${JSON.stringify({ dbPath, findings: total, checks: report }, null, 2)}\n`)
  process.exit(total > 0 ? 1 : 0)
}

process.stdout.write(`[ledger] ${dbPath}\n`)
for (const check of report) {
  const status = check.error ? 'error' : check.rows.length ? `${check.rows.length} finding(s)` : 'clean'
  process.stdout.write(`\n${check.id}: ${status}\n  ${check.meaning}\n`)
  if (check.error) process.stdout.write(`  could not run: ${check.error}\n`)
  for (const row of check.rows.slice(0, 20)) {
    process.stdout.write(`  ${JSON.stringify(row)}\n`)
  }
  if (check.rows.length > 20) process.stdout.write(`  ... ${check.rows.length - 20} more\n`)
}
process.stdout.write(`\n[ledger] ${total === 0 ? 'clean' : `${total} finding(s)`}\n`)
process.exit(total > 0 ? 1 : 0)
