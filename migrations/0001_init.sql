-- TaskFlow Web UI + API Hybrid Sandbox schema (partitioned by X-Session-Id)
-- D1 Free meters every row written including PK autoindexes and secondary indexes.

CREATE TABLE IF NOT EXISTS daily_budget (
  day TEXT PRIMARY KEY,
  api_requests INTEGER NOT NULL DEFAULT 0,
  d1_rows INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  assignee TEXT NOT NULL DEFAULT 'alice@acme.test',
  tags_json TEXT NOT NULL DEFAULT '[]',
  due_date TEXT,
  attachment_json TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (session_id, id)
);

CREATE TABLE IF NOT EXISTS task_comments (
  id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  author_email TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires
  ON sessions (expires_at);

CREATE INDEX IF NOT EXISTS idx_tasks_session_tenant
  ON tasks (session_id, tenant_id);

CREATE INDEX IF NOT EXISTS idx_comments_session_task
  ON task_comments (session_id, task_id);
