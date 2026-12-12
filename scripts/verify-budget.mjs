import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const sandboxRoot = join(__dirname, "..");

// Bundle src/db.ts (which re-exports/uses src/budget.ts) in memory for direct SQLite testing.
const bundled = buildSync({
  stdin: {
    contents: `
      export * from "./src/budget.ts";
      export * from "./src/db.ts";
    `,
    resolveDir: sandboxRoot,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});

const modUrl = `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`;
const {
  ROW_COST,
  calcDeleteTasksRows,
  calcSessionClearRows,
  calcSessionResetRows,
  chargeRequest,
  countCommentsForTasks,
  getSessionRowCounts,
  purgeExpiredSessions,
  reserveRows,
  todayUtc,
} = await import(modUrl);

function createD1Adapter(sqlite) {
  const wrapStmt = (sql, params = []) => ({
    bind(...args) {
      return wrapStmt(sql, args);
    },
    async first() {
      const stmt = sqlite.prepare(sql);
      const row = stmt.get(...params);
      return row ?? null;
    },
    async all() {
      const stmt = sqlite.prepare(sql);
      return { results: stmt.all(...params) };
    },
    async run() {
      const stmt = sqlite.prepare(sql);
      const info = stmt.run(...params);
      return { meta: { changes: info.changes } };
    },
    _exec() {
      const stmt = sqlite.prepare(sql);
      const info = stmt.run(...params);
      return { meta: { changes: info.changes } };
    },
  });

  return {
    prepare(sql) {
      return wrapStmt(sql);
    },
    async batch(stmts) {
      sqlite.exec("BEGIN");
      try {
        const res = stmts.map((s) => s._exec());
        sqlite.exec("COMMIT");
        return res;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

async function main() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(join(sandboxRoot, "migrations", "0001_init.sql"), "utf8"));
  const db = createD1Adapter(sqlite);
  const day = todayUtc();

  // 1. Verify dynamic delete & reset formulas with accumulated tasks & comments
  const sid = "sess_accum";
  const now = Date.now();
  sqlite
    .prepare("INSERT INTO sessions (session_id, created_at, expires_at) VALUES (?, ?, ?)")
    .run(sid, now, now + 3600_000);
  for (let i = 1; i <= 3; i++) {
    sqlite
      .prepare(
        `INSERT INTO tasks (id, session_id, tenant_id, title, description, status, priority, assignee, tags_json, due_date, attachment_json, created_by, created_at, updated_at)
         VALUES (?, ?, 'acme', ?, '', 'todo', 'medium', 'alice@acme.test', '[]', NULL, NULL, 'usr_alice', '2026-12-11T00:00:00Z', '2026-12-11T00:00:00Z')`,
      )
      .run(`t_${i}`, sid, `Task ${i}`);
  }
  for (let c = 1; c <= 12; c++) {
    sqlite
      .prepare(
        `INSERT INTO task_comments (id, session_id, task_id, tenant_id, author_email, body, created_at)
         VALUES (?, ?, 't_1', 'acme', 'alice@acme.test', 'note', '2026-12-11T00:00:00Z')`,
      )
      .run(`c_${c}`, sid);
  }

  const counts = await getSessionRowCounts(db, sid);
  assert.deepEqual(counts, { exists: true, expired: false, sessions: 1, tasks: 3, comments: 12 });

  const t1Comments = await countCommentsForTasks(db, sid, ["t_1"]);
  assert.equal(t1Comments, 12);

  // Deleting t_1 (12 comments + 1 task + budgetUpdate) must reserve 1 + 3 + 36 = 40 rows
  assert.equal(calcDeleteTasksRows(1, t1Comments), 1 + 3 + 12 * 3);
  // Resetting this session (1*3 + 3*3 + 12*3 + 27 seed + 1 budget) must reserve 76 rows
  assert.equal(calcSessionResetRows(counts), 1 + 3 + 9 + 36 + ROW_COST.sessionSeed);

  // 2. Verify chargeRequest blocks when remaining row budget is less than dynamic reset cost
  const tightCfg = { requestLimit: 100, rowLimit: 70 };
  const blockedReset = await chargeRequest(db, tightCfg, calcSessionResetRows(counts));
  assert.deepEqual(blockedReset, { allowed: false, reason: "rows" });

  // 3. Verify cron cleanup pre-reserves BEFORE purging and stops before exceeding rowLimit
  const exp1 = "sess_exp_1";
  const exp2 = "sess_exp_2";
  for (const [id, expOffset, commentCount] of [
    [exp1, -2000, 10], // 1(budget) + 3(sess) + 3(task) + 30(comments) = 37 rows
    [exp2, -1000, 10], // 37 rows
  ]) {
    sqlite
      .prepare("INSERT INTO sessions (session_id, created_at, expires_at) VALUES (?, ?, ?)")
      .run(id, now - 10_000, now + expOffset);
    sqlite
      .prepare(
        `INSERT INTO tasks (id, session_id, tenant_id, title, description, status, priority, assignee, tags_json, due_date, attachment_json, created_by, created_at, updated_at)
         VALUES ('t_exp', ?, 'acme', 'Expired', '', 'todo', 'low', 'alice@acme.test', '[]', NULL, NULL, 'usr_alice', '2026-12-11T00:00:00Z', '2026-12-11T00:00:00Z')`,
      )
      .run(id);
    for (let k = 1; k <= commentCount; k++) {
      sqlite
        .prepare(
          `INSERT INTO task_comments (id, session_id, task_id, tenant_id, author_email, body, created_at)
           VALUES (?, ?, 't_exp', 'acme', 'alice@acme.test', 'old', '2026-12-11T00:00:00Z')`,
        )
        .run(`ce_${id}_${k}`, id);
    }
  }

  // Row limit 50 allows exp1 (37 rows) and stops BEFORE deleting exp2 (would reach 74 > 50)
  const purgeRes = await purgeExpiredSessions(db, { requestLimit: 100, rowLimit: 50 });
  assert.deepEqual(purgeRes, { purgedSessions: 1, reservedRows: 37, stoppedOnBudget: true });

  // exp1 was purged, exp2 was left intact because reservation failed BEFORE delete
  assert.equal((await getSessionRowCounts(db, exp1)).exists, false);
  assert.equal((await getSessionRowCounts(db, exp2)).exists, true);

  // Confirm daily_budget recorded exactly 37 rows and 0 api_requests for the cron
  const budgetRow = sqlite.prepare("SELECT api_requests, d1_rows FROM daily_budget WHERE day = ?").get(day);
  assert.equal(budgetRow.api_requests, 0);
  assert.equal(budgetRow.d1_rows, 37);

  // Also verify reserveRows blocks directly when full
  const over = await reserveRows(db, { requestLimit: 100, rowLimit: 50 }, 20);
  assert.deepEqual(over, { allowed: false, reason: "rows" });

  // Verify clear calculation helper matches
  assert.equal(calcSessionClearRows({ sessions: 1, tasks: 2, comments: 4 }), 3 + 6 + 12);

  // 4. Verify maxRunRows stops cron before deleting a session that exceeds the run cap
  const exp3 = "sess_exp_3";
  sqlite
    .prepare("INSERT INTO sessions (session_id, created_at, expires_at) VALUES (?, ?, ?)")
    .run(exp3, now - 10_000, now - 500);
  sqlite
    .prepare(
      `INSERT INTO tasks (id, session_id, tenant_id, title, description, status, priority, assignee, tags_json, due_date, attachment_json, created_by, created_at, updated_at)
       VALUES ('t_exp3', ?, 'acme', 'Expired 3', '', 'todo', 'low', 'alice@acme.test', '[]', NULL, NULL, 'usr_alice', '2026-12-11T00:00:00Z', '2026-12-11T00:00:00Z')`,
    )
    .run(exp3);
  for (let k = 1; k <= 10; k++) {
    sqlite
      .prepare(
        `INSERT INTO task_comments (id, session_id, task_id, tenant_id, author_email, body, created_at)
         VALUES (?, ?, 't_exp3', 'acme', 'alice@acme.test', 'old', '2026-12-11T00:00:00Z')`,
      )
      .run(`ce_${exp3}_${k}`, exp3);
  }
  const runCapRes = await purgeExpiredSessions(db, { requestLimit: 100, rowLimit: 200 }, 20);
  assert.deepEqual(runCapRes, { purgedSessions: 0, reservedRows: 0, stoppedOnBudget: true });
  assert.equal((await getSessionRowCounts(db, exp2)).exists, true);
  assert.equal((await getSessionRowCounts(db, exp3)).exists, true);

  console.log("ALL BUDGET & CRON PRE-CHARGE CHECKS PASSED.");
}

main().catch((err) => {
  console.error("BUDGET VERIFICATION FAILED:", err);
  process.exit(1);
});
