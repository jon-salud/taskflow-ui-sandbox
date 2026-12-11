/**
 * Daily soft caps metered in D1 *rows written* (not just requests).
 *
 * D1 Free allows 100,000 rows written per UTC day and counts every index
 * entry it touches as an extra row. Each request reserves its estimated worst-case
 * row cost on a single `WITHOUT ROWID` `daily_budget` row atomically *before*
 * writing anything else, so the polite 429 always fires before D1's hard stop.
 */

export interface BudgetConfig {
  requestLimit: number;
  rowLimit: number;
}

export interface BudgetEnv {
  DAILY_REQUEST_LIMIT?: string;
  DAILY_D1_WRITE_LIMIT?: string;
}

export type BudgetResult = { allowed: true } | { allowed: false; reason: "requests" | "rows" };

/**
 * Worst-case D1 rows written per operation (table row + PK autoindex + secondary indexes).
 * Keep synced with migrations/0001_init.sql.
 */
export const ROW_COST = {
  /** UPDATE/INSERT of daily_budget (WITHOUT ROWID). */
  budgetUpdate: 1,
  /** Read-only API request (only daily_budget update). */
  readOnly: 1,
  /** First-time session seed: sessions(3) + 6 tasks(3 each = 18) + 2 comments(3 each = 6). */
  sessionSeed: 27,
  /** INSERT into tasks (row + PK autoindex + idx_tasks_session_tenant) + budget. */
  taskInsert: 4,
  /** UPDATE tasks (row + idx) + budget. */
  taskUpdate: 3,
  /** DELETE task + comments cleanup + budget. */
  taskDelete: 8,
  /** Bulk update/delete worst case across up to 10 tasks + budget. */
  taskBulk: 35,
  /** INSERT into task_comments (row + PK autoindex + idx_comments_session_task) + budget. */
  commentInsert: 4,
  /** DELETE existing session rows + re-seed worst case + budget. */
  sessionReset: 60,
} as const;

export function todayUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function secondsUntilUtcMidnight(now = new Date()): number {
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
  );
  return Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));
}

function parseLimit(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function getBudgetConfig(env: BudgetEnv): BudgetConfig {
  return {
    requestLimit: parseLimit(env.DAILY_REQUEST_LIMIT, 85000),
    rowLimit: parseLimit(env.DAILY_D1_WRITE_LIMIT, 80000),
  };
}

export async function chargeRequest(
  db: D1Database,
  cfg: BudgetConfig,
  rows: number,
): Promise<BudgetResult> {
  if (cfg.requestLimit <= 0) return { allowed: false, reason: "requests" };
  if (rows > cfg.rowLimit) return { allowed: false, reason: "rows" };

  const day = todayUtc();
  const row = await db
    .prepare(
      `INSERT INTO daily_budget (day, api_requests, d1_rows) VALUES (?1, 1, ?2)
       ON CONFLICT(day) DO UPDATE SET
         api_requests = daily_budget.api_requests + 1,
         d1_rows = daily_budget.d1_rows + ?2
       WHERE daily_budget.api_requests < ?3 AND daily_budget.d1_rows + ?2 <= ?4
       RETURNING api_requests`,
    )
    .bind(day, rows, cfg.requestLimit, cfg.rowLimit)
    .first<{ api_requests: number }>();

  if (row) return { allowed: true };

  const existing = await db
    .prepare(`SELECT api_requests FROM daily_budget WHERE day = ?1`)
    .bind(day)
    .first<{ api_requests: number }>();

  if (existing && existing.api_requests >= cfg.requestLimit) {
    return { allowed: false, reason: "requests" };
  }
  return { allowed: false, reason: "rows" };
}

export async function recordRowsWritten(db: D1Database, rows: number): Promise<void> {
  const total = Math.max(0, Math.ceil(rows)) + ROW_COST.budgetUpdate;
  await db
    .prepare(
      `INSERT INTO daily_budget (day, d1_rows) VALUES (?1, ?2)
       ON CONFLICT(day) DO UPDATE SET d1_rows = daily_budget.d1_rows + ?2`,
    )
    .bind(todayUtc(), total)
    .run();
}
