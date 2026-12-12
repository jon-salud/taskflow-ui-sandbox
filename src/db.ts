import {
  calcSessionClearRows,
  reserveRows,
  ROW_COST,
  type BudgetConfig,
  type SessionRowCounts,
} from "./budget";

export const MAX_TASKS_PER_SESSION = 50;
export const MAX_COMMENTS_PER_TASK = 25;

export type TaskStatus = "todo" | "in_progress" | "review" | "done";
export type TaskPriority = "low" | "medium" | "high" | "urgent";

export interface AttachmentMeta {
  name: string;
  size: number;
  mimeType: string;
  preview: string;
}

export interface TaskRecord {
  id: string;
  tenantId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: string;
  tags: string[];
  dueDate: string | null;
  attachment: AttachmentMeta | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskCommentRecord {
  id: string;
  taskId: string;
  tenantId: string;
  authorEmail: string;
  body: string;
  createdAt: string;
}

interface TaskRow {
  id: string;
  session_id: string;
  tenant_id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: string;
  tags_json: string;
  due_date: string | null;
  attachment_json: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface CommentRow {
  id: string;
  session_id: string;
  task_id: string;
  tenant_id: string;
  author_email: string;
  body: string;
  created_at: string;
}

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToTask(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    assignee: row.assignee,
    tags: parseJsonSafe<string[]>(row.tags_json, []),
    dueDate: row.due_date,
    attachment: parseJsonSafe<AttachmentMeta | null>(row.attachment_json, null),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToComment(row: CommentRow): TaskCommentRecord {
  return {
    id: row.id,
    taskId: row.task_id,
    tenantId: row.tenant_id,
    authorEmail: row.author_email,
    body: row.body,
    createdAt: row.created_at,
  };
}

export async function getSessionRowCounts(
  db: D1Database,
  sessionId: string,
): Promise<SessionRowCounts> {
  const [sessRow, tasksRow, commentsRow] = await Promise.all([
    db
      .prepare("SELECT expires_at FROM sessions WHERE session_id = ?")
      .bind(sessionId)
      .first<{ expires_at: number }>(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM tasks WHERE session_id = ?")
      .bind(sessionId)
      .first<{ cnt: number }>(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM task_comments WHERE session_id = ?")
      .bind(sessionId)
      .first<{ cnt: number }>(),
  ]);

  const exists = Boolean(sessRow);
  const expired = Boolean(sessRow && sessRow.expires_at <= Date.now());
  return {
    exists,
    expired,
    sessions: exists ? 1 : 0,
    tasks: tasksRow?.cnt ?? 0,
    comments: commentsRow?.cnt ?? 0,
  };
}

export async function countCommentsForTasks(
  db: D1Database,
  sessionId: string,
  taskIds: string[],
): Promise<number> {
  const uniqueIds = [...new Set(taskIds.filter(Boolean))];
  if (uniqueIds.length === 0) return 0;

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM task_comments WHERE session_id = ? AND task_id IN (${placeholders})`,
    )
    .bind(sessionId, ...uniqueIds)
    .first<{ cnt: number }>();

  return row?.cnt ?? 0;
}

export async function sessionExists(db: D1Database, sessionId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT expires_at FROM sessions WHERE session_id = ?")
    .bind(sessionId)
    .first<{ expires_at: number }>();
  return Boolean(row && row.expires_at > Date.now());
}

async function clearSessionData(db: D1Database, sessionId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM task_comments WHERE session_id = ?").bind(sessionId),
    db.prepare("DELETE FROM tasks WHERE session_id = ?").bind(sessionId),
    db.prepare("DELETE FROM sessions WHERE session_id = ?").bind(sessionId),
  ]);
}

async function seedSessionData(
  db: D1Database,
  sessionId: string,
  ttlHours: number,
): Promise<void> {
  const nowMs = Date.now();
  const expiresAt = nowMs + ttlHours * 3600 * 1000;
  const iso = (offsetMinutes: number) => new Date(nowMs - offsetMinutes * 60_000).toISOString();

  const insertTaskSql = `INSERT OR IGNORE INTO tasks (
    id, session_id, tenant_id, title, description, status, priority, assignee,
    tags_json, due_date, attachment_json, created_by, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

  const insertCommentSql = `INSERT OR IGNORE INTO task_comments (
    id, session_id, task_id, tenant_id, author_email, body, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?)`;

  const defaultAttachment: AttachmentMeta = {
    name: "auth-flow-spec.txt",
    size: 148,
    mimeType: "text/plain",
    preview: "Verify unauthenticated /admin returns 403 and storageState cookies remain gitignored.",
  };

  await db.batch([
    db
      .prepare("INSERT OR REPLACE INTO sessions (session_id, created_at, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, nowMs, expiresAt),
    db
      .prepare(insertTaskSql)
      .bind(
        "tsk_acme_1",
        sessionId,
        "acme",
        "Harden login storageState isolation",
        "Verify per-role storageState reuse avoids shared-worker token collisions and never commits cookies.",
        "todo",
        "urgent",
        "alice@acme.test",
        JSON.stringify(["auth", "security"]),
        "2026-12-20",
        JSON.stringify(defaultAttachment),
        "usr_admin",
        iso(240),
        iso(240),
      ),
    db
      .prepare(insertTaskSql)
      .bind(
        "tsk_acme_2",
        sessionId,
        "acme",
        "Payment webhook retry banner",
        "Ensure optimistic board updates roll back cleanly and alert users when /api/tasks returns 500.",
        "in_progress",
        "high",
        "alice@acme.test",
        JSON.stringify(["payments", "resilience"]),
        "2026-12-22",
        null,
        "usr_alice",
        iso(180),
        iso(90),
      ),
    db
      .prepare(insertTaskSql)
      .bind(
        "tsk_acme_3",
        sessionId,
        "acme",
        "Mask live clock in release card",
        "Configure component-scoped visual snapshots with masked timestamps and disabled CSS shimmer.",
        "review",
        "medium",
        "admin@acme.test",
        JSON.stringify(["visual", "ux"]),
        "2026-12-24",
        null,
        "usr_admin",
        iso(120),
        iso(45),
      ),
    db
      .prepare(insertTaskSql)
      .bind(
        "tsk_acme_4",
        sessionId,
        "acme",
        "Seed test data via APIRequestContext",
        "Replace slow UI wizard setup steps with POST /api/tasks before navigating to /board.",
        "done",
        "low",
        "viewer@acme.test",
        JSON.stringify(["api", "seeding"]),
        "2026-12-18",
        null,
        "usr_alice",
        iso(300),
        iso(30),
      ),
    db
      .prepare(insertTaskSql)
      .bind(
        "tsk_globex_1",
        sessionId,
        "globex",
        "Confidential Globex Q4 payroll export",
        "Cross-tenant fixture for testing strict tenant isolation vs X-Bug-Mode: cross-tenant-ui.",
        "todo",
        "urgent",
        "bob@globex.test",
        JSON.stringify(["payroll", "confidential"]),
        "2026-12-19",
        null,
        "usr_bob",
        iso(200),
        iso(200),
      ),
    db
      .prepare(insertTaskSql)
      .bind(
        "tsk_globex_2",
        sessionId,
        "globex",
        "Globex SSO certificate rotation",
        "Verify acme users never view or mutate globex tenant tasks in board or table views.",
        "in_progress",
        "high",
        "bob@globex.test",
        JSON.stringify(["sso", "security"]),
        "2026-12-28",
        null,
        "usr_bob",
        iso(150),
        iso(60),
      ),
    db
      .prepare(insertCommentSql)
      .bind(
        "cmt_1",
        sessionId,
        "tsk_acme_1",
        "acme",
        "admin@acme.test",
        "Checked in local twin: trace.zip must strip Authorization headers before CI upload.",
        iso(100),
      ),
    db
      .prepare(insertCommentSql)
      .bind(
        "cmt_2",
        sessionId,
        "tsk_acme_2",
        "acme",
        "alice@acme.test",
        "Reproduced rollback alert using ?bug=network-500 on board status transition.",
        iso(50),
      ),
  ]);
}

export async function ensureSession(
  db: D1Database,
  sessionId: string,
  ttlHours: number,
): Promise<boolean> {
  const existing = await db
    .prepare("SELECT expires_at FROM sessions WHERE session_id = ?")
    .bind(sessionId)
    .first<{ expires_at: number }>();

  const nowMs = Date.now();
  if (existing && existing.expires_at > nowMs) {
    return false;
  }

  if (existing) {
    await clearSessionData(db, sessionId);
  }
  await seedSessionData(db, sessionId, ttlHours);
  return true;
}

export async function resetSession(
  db: D1Database,
  sessionId: string,
  ttlHours: number,
): Promise<void> {
  await clearSessionData(db, sessionId);
  await seedSessionData(db, sessionId, ttlHours);
}

export async function listTasks(
  db: D1Database,
  sessionId: string,
  tenantId: string,
  opts: {
    crossTenantBug?: boolean;
    search?: string;
    status?: string;
    priority?: string;
    tag?: string;
    sort?: string;
    order?: string;
    page?: number;
    pageSize?: number;
  },
): Promise<{ items: TaskRecord[]; total: number; page: number; pageSize: number }> {
  const whereClauses = ["session_id = ?"];
  const params: Array<string | number> = [sessionId];

  if (!opts.crossTenantBug) {
    whereClauses.push("tenant_id = ?");
    params.push(tenantId);
  }

  if (opts.status && opts.status !== "all") {
    whereClauses.push("status = ?");
    params.push(opts.status);
  }

  if (opts.priority && opts.priority !== "all") {
    whereClauses.push("priority = ?");
    params.push(opts.priority);
  }

  const rowsRes = await db
    .prepare(`SELECT * FROM tasks WHERE ${whereClauses.join(" AND ")}`)
    .bind(...params)
    .all<TaskRow>();

  let items = (rowsRes.results ?? []).map(rowToTask);

  if (opts.search && opts.search.trim()) {
    const q = opts.search.trim().slice(0, 100).toLowerCase();
    items = items.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.assignee.toLowerCase().includes(q) ||
        t.tags.some((tag) => tag.toLowerCase().includes(q)),
    );
  }

  if (opts.tag && opts.tag.trim()) {
    const tagQ = opts.tag.trim().toLowerCase();
    items = items.filter((t) => t.tags.some((tag) => tag.toLowerCase() === tagQ));
  }

  const priorityRank: Record<TaskPriority, number> = {
    urgent: 4,
    high: 3,
    medium: 2,
    low: 1,
  };
  const sortField = opts.sort || "updatedAt";
  const dir = opts.order === "asc" ? 1 : -1;

  items.sort((a, b) => {
    if (sortField === "title") return a.title.localeCompare(b.title) * dir;
    if (sortField === "status") return a.status.localeCompare(b.status) * dir;
    if (sortField === "priority") return (priorityRank[a.priority] - priorityRank[b.priority]) * dir;
    if (sortField === "dueDate") {
      return (a.dueDate || "9999-12-31").localeCompare(b.dueDate || "9999-12-31") * dir;
    }
    return a.updatedAt.localeCompare(b.updatedAt) * dir;
  });

  const total = items.length;
  const pageSize = Math.min(Math.max(opts.pageSize ?? 25, 1), 100);
  const page = Math.max(opts.page ?? 1, 1);
  const start = (page - 1) * pageSize;

  return {
    items: items.slice(start, start + pageSize),
    total,
    page,
    pageSize,
  };
}

export async function getTaskById(
  db: D1Database,
  sessionId: string,
  taskId: string,
  tenantId: string,
  crossTenantBug = false,
): Promise<{ task: TaskRecord; comments: TaskCommentRecord[] } | null> {
  const row = crossTenantBug
    ? await db
        .prepare("SELECT * FROM tasks WHERE session_id = ? AND id = ?")
        .bind(sessionId, taskId)
        .first<TaskRow>()
    : await db
        .prepare("SELECT * FROM tasks WHERE session_id = ? AND id = ? AND tenant_id = ?")
        .bind(sessionId, taskId, tenantId)
        .first<TaskRow>();

  if (!row) return null;

  const commentsRes = await db
    .prepare("SELECT * FROM task_comments WHERE session_id = ? AND task_id = ? ORDER BY created_at ASC")
    .bind(sessionId, taskId)
    .all<CommentRow>();

  return {
    task: rowToTask(row),
    comments: (commentsRes.results ?? []).map(rowToComment),
  };
}

export async function createTask(
  db: D1Database,
  sessionId: string,
  input: {
    tenantId: string;
    title: string;
    description: string;
    status: TaskStatus;
    priority: TaskPriority;
    assignee: string;
    tags: string[];
    dueDate: string | null;
    attachment: AttachmentMeta | null;
    createdBy: string;
  },
): Promise<TaskRecord> {
  const nowIso = new Date().toISOString();
  const id = `tsk_${crypto.randomUUID().slice(0, 8)}`;

  await db
    .prepare(
      `INSERT INTO tasks (
        id, session_id, tenant_id, title, description, status, priority, assignee,
        tags_json, due_date, attachment_json, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      sessionId,
      input.tenantId,
      input.title,
      input.description,
      input.status,
      input.priority,
      input.assignee,
      JSON.stringify(input.tags),
      input.dueDate,
      input.attachment ? JSON.stringify(input.attachment) : null,
      input.createdBy,
      nowIso,
      nowIso,
    )
    .run();

  return {
    id,
    tenantId: input.tenantId,
    title: input.title,
    description: input.description,
    status: input.status,
    priority: input.priority,
    assignee: input.assignee,
    tags: input.tags,
    dueDate: input.dueDate,
    attachment: input.attachment,
    createdBy: input.createdBy,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function updateTask(
  db: D1Database,
  sessionId: string,
  taskId: string,
  tenantId: string,
  patch: Partial<{
    title: string;
    description: string;
    status: TaskStatus;
    priority: TaskPriority;
    assignee: string;
    tags: string[];
    dueDate: string | null;
    attachment: AttachmentMeta | null;
  }>,
  crossTenantBug = false,
): Promise<TaskRecord | null> {
  const found = await getTaskById(db, sessionId, taskId, tenantId, crossTenantBug);
  if (!found) return null;
  const current = found.task;
  const updatedAt = new Date().toISOString();

  const next: TaskRecord = {
    ...current,
    title: patch.title ?? current.title,
    description: patch.description ?? current.description,
    status: patch.status ?? current.status,
    priority: patch.priority ?? current.priority,
    assignee: patch.assignee ?? current.assignee,
    tags: patch.tags ?? current.tags,
    dueDate: patch.dueDate !== undefined ? patch.dueDate : current.dueDate,
    attachment: patch.attachment !== undefined ? patch.attachment : current.attachment,
    updatedAt,
  };

  await db
    .prepare(
      `UPDATE tasks SET
        title = ?, description = ?, status = ?, priority = ?, assignee = ?,
        tags_json = ?, due_date = ?, attachment_json = ?, updated_at = ?
       WHERE session_id = ? AND id = ? AND tenant_id = ?`,
    )
    .bind(
      next.title,
      next.description,
      next.status,
      next.priority,
      next.assignee,
      JSON.stringify(next.tags),
      next.dueDate,
      next.attachment ? JSON.stringify(next.attachment) : null,
      next.updatedAt,
      sessionId,
      taskId,
      current.tenantId,
    )
    .run();

  return next;
}

export async function deleteTask(
  db: D1Database,
  sessionId: string,
  taskId: string,
  tenantId: string,
  crossTenantBug = false,
): Promise<boolean> {
  const found = await getTaskById(db, sessionId, taskId, tenantId, crossTenantBug);
  if (!found) return false;

  await db.batch([
    db.prepare("DELETE FROM task_comments WHERE session_id = ? AND task_id = ?").bind(sessionId, taskId),
    db
      .prepare("DELETE FROM tasks WHERE session_id = ? AND id = ? AND tenant_id = ?")
      .bind(sessionId, taskId, found.task.tenantId),
  ]);
  return true;
}

export async function addComment(
  db: D1Database,
  sessionId: string,
  taskId: string,
  tenantId: string,
  authorEmail: string,
  body: string,
): Promise<TaskCommentRecord | null> {
  const found = await getTaskById(db, sessionId, taskId, tenantId, false);
  if (!found) return null;

  const id = `cmt_${crypto.randomUUID().slice(0, 8)}`;
  const createdAt = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO task_comments (id, session_id, task_id, tenant_id, author_email, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, sessionId, taskId, tenantId, authorEmail, body, createdAt)
    .run();

  return {
    id,
    taskId,
    tenantId,
    authorEmail,
    body,
    createdAt,
  };
}

export interface PurgeResult {
  purgedSessions: number;
  reservedRows: number;
  stoppedOnBudget: boolean;
}

export async function purgeExpiredSessions(
  db: D1Database,
  cfg: BudgetConfig,
  maxRunRows = 5000,
): Promise<PurgeResult> {
  const nowMs = Date.now();
  const expired = await db
    .prepare("SELECT session_id FROM sessions WHERE expires_at <= ? ORDER BY expires_at ASC LIMIT 100")
    .bind(nowMs)
    .all<{ session_id: string }>();

  const ids = (expired.results ?? []).map((r) => r.session_id);
  let purgedSessions = 0;
  let reservedRows = 0;
  let stoppedOnBudget = false;

  for (const sid of ids) {
    const counts = await getSessionRowCounts(db, sid);
    const neededRows = ROW_COST.budgetUpdate + calcSessionClearRows(counts);
    if (neededRows > maxRunRows || reservedRows + neededRows > maxRunRows) {
      stoppedOnBudget = true;
      break;
    }

    const reservation = await reserveRows(db, cfg, neededRows);
    if (!reservation.allowed) {
      stoppedOnBudget = true;
      break;
    }

    await clearSessionData(db, sid);
    purgedSessions += 1;
    reservedRows += neededRows;
  }

  return { purgedSessions, reservedRows, stoppedOnBudget };
}
