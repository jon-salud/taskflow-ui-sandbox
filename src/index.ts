import { Hono, type Context } from "hono";
import {
  authenticateDemoUser,
  buildSessionCookie,
  DEMO_ACCOUNTS,
  extractSessionToken,
  SESSION_COOKIE_NAME,
  signToken,
  verifyToken,
  type AuthUser,
} from "./auth";
import {
  calcDeleteTasksRows,
  calcSessionClearRows,
  calcSessionResetRows,
  chargeRequest,
  getBudgetConfig,
  ROW_COST,
  secondsUntilUtcMidnight,
  type BudgetEnv,
  type SessionRowCounts,
} from "./budget";
import {
  addComment,
  countCommentsForTasks,
  createTask,
  deleteTask,
  ensureSession,
  getSessionRowCounts,
  getTaskById,
  listTasks,
  MAX_COMMENTS_PER_TASK,
  MAX_TASKS_PER_SESSION,
  purgeExpiredSessions,
  resetSession,
  updateTask,
  type AttachmentMeta,
  type TaskPriority,
  type TaskStatus,
} from "./db";

export interface Env extends BudgetEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  API_LIMITER?: RateLimit;
  HEAVY_LIMITER?: RateLimit;
  SANDBOX_SIGNING_SECRET: string;
  ENVIRONMENT?: string;
  SANDBOX_ENV?: string;
  SESSION_TTL_HOURS?: string;
  MAX_BODY_BYTES?: string;
  LOCAL_TWIN_REPO_URL?: string;
}

type AppVariables = {
  sessionId: string;
  bugModes: Set<string>;
  user: AuthUser;
  parsedBody?: Record<string, unknown>;
};

const VALID_STATUSES = new Set<TaskStatus>(["todo", "in_progress", "review", "done"]);
const VALID_PRIORITIES = new Set<TaskPriority>(["low", "medium", "high", "urgent"]);
const SAFE_ATT_EXTS = new Set(["txt", "json", "csv", "md", "log", "png", "jpg", "jpeg", "pdf"]);
const SAFE_ATT_MIMES = new Set([
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/json",
  "application/pdf",
  "image/png",
  "image/jpeg",
]);
const SUPPORTED_BUG_MODES = [
  "slow-hydration",
  "dom-reorder",
  "flaky-toast",
  "stale-dom",
  "network-500",
  "auth-expiry",
  "cross-tenant-ui",
  "visual-shift",
  "race-condition",
] as const;

const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

function parseSessionId(raw: string | undefined): string {
  if (!raw) return "default-public";
  const cleaned = raw.trim();
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(cleaned)) {
    return "default-public";
  }
  return cleaned;
}

function parseBugModes(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

function getSigningSecret(env: Env): string {
  if (env.SANDBOX_SIGNING_SECRET) {
    return env.SANDBOX_SIGNING_SECRET;
  }
  if (env.ENVIRONMENT === "local") {
    return "local-dev-ui-sandbox-secret-change-in-prod";
  }
  throw new Error("SANDBOX_SIGNING_SECRET is required in non-local environments");
}

function getTtlHours(env: Env): number {
  const parsed = Number.parseInt(env.SESSION_TTL_HOURS || "24", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 24;
}

function quotaExceededResponse(c: Context<{ Bindings: Env; Variables: AppVariables }>, reason: "requests" | "rows") {
  const retryAfter = secondsUntilUtcMidnight();
  c.header("Retry-After", String(retryAfter));
  return c.json(
    {
      error: "DAILY_QUOTA_EXCEEDED",
      reason,
      message:
        "Daily hosted sandbox limit reached. Run the Local Twin or GitHub Codespaces for unlimited local practice.",
      retryAfterSeconds: retryAfter,
      localTwinUrl: c.env.LOCAL_TWIN_REPO_URL || "https://github.com/jon-salud/taskflow-ui-sandbox",
    },
    429,
  );
}

async function checkHeavyLimit(
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
): Promise<Response | null> {
  if (c.env.ENVIRONMENT !== "local" && !c.env.HEAVY_LIMITER) {
    c.header("Retry-After", "60");
    return c.json(
      { error: "RATE_LIMITER_UNAVAILABLE", message: "Heavy-request protection is unavailable." },
      503,
    );
  }
  if (c.env.ENVIRONMENT !== "local" && c.env.HEAVY_LIMITER) {
    const ip = c.req.header("CF-Connecting-IP") || "unknown";
    const { success } = await c.env.HEAVY_LIMITER.limit({ key: `ip:${ip}` });
    if (!success) {
      c.header("Retry-After", "60");
      return c.json(
        {
          error: "RATE_LIMITED",
          message: "Too many heavy or session-creating requests from this IP. Pause briefly or run the Local Twin.",
        },
        429,
      );
    }
  }
  return null;
}

async function chargeAndEnsureSession(
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
  baseCost: number,
  seedSessionIfMissing = true,
  prefetchedCounts?: SessionRowCounts,
): Promise<Response | null> {
  const cfg = getBudgetConfig(c.env);
  const sessionId = parseSessionId(c.req.header("X-Session-Id"));
  const counts = seedSessionIfMissing
    ? (prefetchedCounts ?? (await getSessionRowCounts(c.env.DB, sessionId)))
    : { exists: true, expired: false, sessions: 0, tasks: 0, comments: 0 };

  const needsSeed = seedSessionIfMissing && (!counts.exists || counts.expired);
  if (needsSeed) {
    const limited = await checkHeavyLimit(c);
    if (limited) return limited;
  }

  let extraCost = 0;
  if (seedSessionIfMissing) {
    if (!counts.exists) {
      extraCost = ROW_COST.sessionSeed;
    } else if (counts.expired) {
      extraCost = calcSessionClearRows(counts) + ROW_COST.sessionSeed;
    }
  }

  const result = await chargeRequest(c.env.DB, cfg, baseCost + extraCost);
  if (!result.allowed) {
    return quotaExceededResponse(c, result.reason);
  }
  if (needsSeed) {
    await ensureSession(c.env.DB, sessionId, getTtlHours(c.env));
  }
  c.set("sessionId", sessionId);
  return null;
}

// Baseline security headers, zero-write per-IP rate limit, and streaming payload guard
app.use("/api/*", async (c, next) => {
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Frame-Options", "DENY");

  if (c.env.ENVIRONMENT !== "local" && !c.env.API_LIMITER) {
    return c.json(
      { error: "RATE_LIMITER_UNAVAILABLE", message: "API request protection is unavailable." },
      503,
    );
  }
  if (c.env.ENVIRONMENT !== "local" && c.env.API_LIMITER) {
    const ip = c.req.header("CF-Connecting-IP") || "unknown";
    const { success } = await c.env.API_LIMITER.limit({ key: `ip:${ip}` });
    if (!success) {
      c.header("Retry-After", "60");
      return c.json(
        {
          error: "RATE_LIMITED",
          message: "Too many requests from this IP. Pause briefly or run the Local Twin.",
        },
        429,
      );
    }
  }

  if (["POST", "PUT", "PATCH"].includes(c.req.method)) {
    const parsedMax = Number.parseInt(c.env.MAX_BODY_BYTES || "32768", 10);
    const maxBytes = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 32768;
    const contentLengthHeader = c.req.header("Content-Length");
    if (contentLengthHeader) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        return c.json({ error: "PAYLOAD_TOO_LARGE", maxBytes }, 413);
      }
    }

    const bodyStream = c.req.raw.body;
    if (!bodyStream) {
      c.set("parsedBody", {});
    } else {
      const reader = bodyStream.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel();
            return c.json({ error: "PAYLOAD_TOO_LARGE", maxBytes }, 413);
          }
          chunks.push(value);
        }
      }

      if (totalBytes === 0) {
        c.set("parsedBody", {});
      } else {
        const combined = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          combined.set(chunk, offset);
          offset += chunk.byteLength;
        }
        try {
          const text = new TextDecoder().decode(combined);
          const parsed = JSON.parse(text) as unknown;
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return c.json({ error: "INVALID_JSON", message: "Request body must be a JSON object." }, 400);
          }
          c.set("parsedBody", parsed as Record<string, unknown>);
        } catch {
          return c.json({ error: "INVALID_JSON", message: "Malformed JSON request body." }, 400);
        }
      }
    }
  }

  c.set("bugModes", parseBugModes(c.req.header("X-Bug-Mode")));
  c.set("sessionId", parseSessionId(c.req.header("X-Session-Id")));
  await next();
});

app.get("/api/health", (c) => {
  return c.json({
    status: "ok",
    app: "taskflow-ui-sandbox",
    version: "1.0.0",
    environment: c.env.ENVIRONMENT || "sandbox",
    bugModesSupported: SUPPORTED_BUG_MODES,
  });
});

app.get("/api/auth/demo-accounts", (c) => {
  return c.json({
    accounts: DEMO_ACCOUNTS.map((a) => ({
      email: a.email,
      name: a.name,
      tenantId: a.tenantId,
      role: a.role,
    })),
  });
});

app.post("/api/auth/login", async (c) => {
  const limited = await checkHeavyLimit(c);
  if (limited) return limited;

  const body = c.get("parsedBody") ?? {};
  if (typeof body.email !== "string" || typeof body.password !== "string" || !body.email.trim() || !body.password) {
    return c.json({ error: "INVALID_BODY", message: "Email and password are required." }, 400);
  }
  if (body.email.length > 120 || body.password.length > 128) {
    return c.json(
      { error: "VALIDATION_ERROR", message: "Email must be <= 120 characters and password <= 128 characters." },
      400,
    );
  }

  const denied = await chargeAndEnsureSession(c, ROW_COST.readOnly, false);
  if (denied) return denied;

  const user = await authenticateDemoUser(body.email, body.password);
  if (!user) {
    return c.json({ error: "INVALID_CREDENTIALS", message: "Invalid email or password." }, 401);
  }

  const { token, expiresIn } = await signToken(user, getSigningSecret(c.env));
  c.header("Set-Cookie", buildSessionCookie(token, c.req.url, expiresIn));
  return c.json({ token, expiresIn, user });
});

app.post("/api/auth/logout", (c) => {
  const isHttps = c.req.url.startsWith("https://");
  const clearAttrs = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isHttps) clearAttrs.push("Secure");
  c.header("Set-Cookie", clearAttrs.join("; "));
  return c.json({ ok: true });
});

// Auth middleware for protected routes
async function requireAuth(
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
): Promise<Response | null> {
  const bugs = c.get("bugModes");
  if (bugs.has("auth-expiry")) {
    return c.json(
      {
        error: "SESSION_EXPIRED",
        message: "Simulated session expiry triggered by X-Bug-Mode: auth-expiry.",
      },
      401,
    );
  }

  const token = extractSessionToken(c.req.raw);
  if (!token) {
    return c.json({ error: "UNAUTHORIZED", message: "Authentication required." }, 401);
  }
  const user = await verifyToken(token, getSigningSecret(c.env));
  if (!user) {
    return c.json({ error: "INVALID_TOKEN", message: "Session token is invalid or expired." }, 401);
  }
  c.set("user", user);
  return null;
}

app.get("/api/auth/me", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;
  return c.json({ user: c.get("user") });
});

app.post("/api/session/reset", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;

  const limited = await checkHeavyLimit(c);
  if (limited) return limited;

  const cfg = getBudgetConfig(c.env);
  const sessionId = c.get("sessionId");
  const counts = await getSessionRowCounts(c.env.DB, sessionId);
  const res = await chargeRequest(c.env.DB, cfg, calcSessionResetRows(counts));
  if (!res.allowed) return quotaExceededResponse(c, res.reason);

  await resetSession(c.env.DB, sessionId, getTtlHours(c.env));
  return c.json({ ok: true, sessionId, message: "Session reset to deterministic seed state." });
});

app.get("/api/tasks", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;

  const denied = await chargeAndEnsureSession(c, ROW_COST.readOnly, true);
  if (denied) return denied;

  const bugs = c.get("bugModes");
  const search = c.req.query("search") || "";

  // Simulated out-of-order async server latency when race-condition bug mode is enabled
  if (bugs.has("race-condition") && search.length > 0) {
    const delayMs = search.length <= 2 ? 360 : search.length <= 4 ? 170 : 25;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  const user = c.get("user");
  const result = await listTasks(c.env.DB, c.get("sessionId"), user.tenantId, {
    crossTenantBug: bugs.has("cross-tenant-ui"),
    search,
    status: c.req.query("status"),
    priority: c.req.query("priority"),
    tag: c.req.query("tag"),
    sort: c.req.query("sort"),
    order: c.req.query("order"),
    page: Number.parseInt(c.req.query("page") || "1", 10) || 1,
    pageSize: Number.parseInt(c.req.query("pageSize") || "50", 10) || 50,
  });

  return c.json(result);
});

app.get("/api/tasks/:id", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;

  const denied = await chargeAndEnsureSession(c, ROW_COST.readOnly, true);
  if (denied) return denied;

  const user = c.get("user");
  const bugs = c.get("bugModes");
  const data = await getTaskById(
    c.env.DB,
    c.get("sessionId"),
    c.req.param("id"),
    user.tenantId,
    bugs.has("cross-tenant-ui"),
  );
  if (!data) {
    return c.json({ error: "NOT_FOUND", message: "Task not found in this tenant workspace." }, 404);
  }
  return c.json(data);
});

function sanitizeAttachment(raw: unknown): AttachmentMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== "string") return null;
  const cleanedName = r.name.replace(/[\u0000-\u001f\u007f/\\]/g, "_").trim().slice(0, 120);
  if (!cleanedName) return null;

  const lastDot = cleanedName.lastIndexOf(".");
  const ext = lastDot > 0 ? cleanedName.slice(lastDot + 1).toLowerCase() : "";
  const safeName = SAFE_ATT_EXTS.has(ext) ? cleanedName : `${cleanedName.slice(0, 116)}.txt`;

  const rawMime = typeof r.mimeType === "string" ? r.mimeType.trim().toLowerCase().slice(0, 80) : "";
  const safeMime = SAFE_ATT_MIMES.has(rawMime) ? rawMime : "text/plain";

  return {
    name: safeName,
    size: typeof r.size === "number" && r.size >= 0 ? Math.min(r.size, 10_000_000) : 0,
    mimeType: safeMime,
    preview: typeof r.preview === "string" ? r.preview.slice(0, 400) : "",
  };
}

app.post("/api/tasks", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;

  const user = c.get("user");
  if (user.role === "viewer") {
    return c.json({ error: "FORBIDDEN", message: "Viewer role is read-only." }, 403);
  }

  const bugs = c.get("bugModes");
  if (bugs.has("network-500")) {
    return c.json(
      { error: "SIMULATED_500", message: "Simulated server failure from X-Bug-Mode: network-500." },
      500,
    );
  }

  const body = c.get("parsedBody") ?? {};
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (title.length < 3) {
    return c.json({ error: "VALIDATION_ERROR", message: "Task title must be at least 3 characters." }, 400);
  }

  const sessionCounts = await getSessionRowCounts(c.env.DB, c.get("sessionId"));
  if (sessionCounts.exists && !sessionCounts.expired && sessionCounts.tasks >= MAX_TASKS_PER_SESSION) {
    return c.json(
      {
        error: "SESSION_LIMIT_REACHED",
        message: `Maximum ${MAX_TASKS_PER_SESSION} tasks per session reached. Reset session to continue.`,
      },
      400,
    );
  }

  const denied = await chargeAndEnsureSession(c, ROW_COST.taskInsert, true, sessionCounts);
  if (denied) return denied;

  const status: TaskStatus =
    typeof body.status === "string" && VALID_STATUSES.has(body.status as TaskStatus)
      ? (body.status as TaskStatus)
      : "todo";
  const priority: TaskPriority =
    typeof body.priority === "string" && VALID_PRIORITIES.has(body.priority as TaskPriority)
      ? (body.priority as TaskPriority)
      : "medium";
  const description = typeof body.description === "string" ? body.description.trim().slice(0, 1000) : "";
  const assignee =
    typeof body.assignee === "string" && body.assignee.trim()
      ? body.assignee.trim().slice(0, 120)
      : user.email;
  const dueDate = typeof body.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) ? body.dueDate : null;
  const tags = Array.isArray(body.tags)
    ? body.tags
        .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        .map((t) => t.trim().slice(0, 24))
        .slice(0, 6)
    : [];
  const attachment = sanitizeAttachment(body.attachment);

  const task = await createTask(c.env.DB, c.get("sessionId"), {
    tenantId: user.tenantId,
    title: title.slice(0, 140),
    description,
    status,
    priority,
    assignee,
    tags,
    dueDate,
    attachment,
    createdBy: user.sub,
  });

  return c.json({ task }, 201);
});

app.patch("/api/tasks/:id", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;

  const user = c.get("user");
  if (user.role === "viewer") {
    return c.json({ error: "FORBIDDEN", message: "Viewer role is read-only." }, 403);
  }

  const bugs = c.get("bugModes");
  if (bugs.has("network-500")) {
    return c.json(
      { error: "SIMULATED_500", message: "Simulated server failure from X-Bug-Mode: network-500." },
      500,
    );
  }

  const body = c.get("parsedBody") ?? {};
  const patch: Parameters<typeof updateTask>[4] = {};
  if (typeof body.title === "string") {
    const trimmed = body.title.trim();
    if (trimmed.length < 3) {
      return c.json({ error: "VALIDATION_ERROR", message: "Task title must be at least 3 characters." }, 400);
    }
    patch.title = trimmed.slice(0, 140);
  }
  if (typeof body.description === "string") patch.description = body.description.trim().slice(0, 1000);
  if (typeof body.status === "string" && VALID_STATUSES.has(body.status as TaskStatus)) {
    patch.status = body.status as TaskStatus;
  }
  if (typeof body.priority === "string" && VALID_PRIORITIES.has(body.priority as TaskPriority)) {
    patch.priority = body.priority as TaskPriority;
  }
  if (typeof body.assignee === "string" && body.assignee.trim()) {
    patch.assignee = body.assignee.trim().slice(0, 120);
  }
  if (body.dueDate === null || (typeof body.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate))) {
    patch.dueDate = body.dueDate;
  }
  if (Array.isArray(body.tags)) {
    patch.tags = body.tags
      .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      .map((t) => t.trim().slice(0, 24))
      .slice(0, 6);
  }
  if (body.attachment !== undefined) {
    patch.attachment = sanitizeAttachment(body.attachment);
  }

  const denied = await chargeAndEnsureSession(c, ROW_COST.taskUpdate, true);
  if (denied) return denied;

  const updated = await updateTask(
    c.env.DB,
    c.get("sessionId"),
    c.req.param("id"),
    user.tenantId,
    patch,
    bugs.has("cross-tenant-ui"),
  );
  if (!updated) return c.json({ error: "NOT_FOUND" }, 404);
  return c.json({ task: updated });
});

app.delete("/api/tasks/:id", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;

  const user = c.get("user");
  if (user.role === "viewer") {
    return c.json({ error: "FORBIDDEN", message: "Viewer role is read-only." }, 403);
  }

  const sessionId = c.get("sessionId");
  const taskId = c.req.param("id");
  const commentCount = await countCommentsForTasks(c.env.DB, sessionId, [taskId]);
  const denied = await chargeAndEnsureSession(
    c,
    calcDeleteTasksRows(1, commentCount + 1),
    true,
  );
  if (denied) return denied;

  const ok = await deleteTask(
    c.env.DB,
    sessionId,
    taskId,
    user.tenantId,
    c.get("bugModes").has("cross-tenant-ui"),
  );
  if (!ok) return c.json({ error: "NOT_FOUND" }, 404);
  return c.json({ deleted: true });
});

app.post("/api/tasks/bulk", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;

  const user = c.get("user");
  if (user.role === "viewer") {
    return c.json({ error: "FORBIDDEN", message: "Viewer role cannot perform bulk edits." }, 403);
  }

  const bugs = c.get("bugModes");
  if (bugs.has("network-500")) {
    return c.json({ error: "SIMULATED_500", message: "Simulated server failure." }, 500);
  }

  const limited = await checkHeavyLimit(c);
  if (limited) return limited;

  const body = c.get("parsedBody") ?? {};
  const rawIds = Array.isArray(body.ids)
    ? body.ids
        .slice(0, 50)
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0 && id.length <= 64)
    : [];
  const ids = [...new Set(rawIds)].slice(0, 10);
  if (ids.length === 0) return c.json({ error: "VALIDATION_ERROR", message: "Select at least one task." }, 400);

  const statusVal = typeof body.status === "string" ? (body.status as TaskStatus) : undefined;
  const isStatusAction = body.action === "status" && Boolean(statusVal && VALID_STATUSES.has(statusVal));
  const isDeleteAction = body.action === "delete";
  if (!isStatusAction && !isDeleteAction) {
    return c.json({ error: "VALIDATION_ERROR", message: "Invalid bulk action." }, 400);
  }

  const sessionId = c.get("sessionId");
  const baseCost = isStatusAction
    ? ROW_COST.budgetUpdate + ids.length * ROW_COST.taskRow
    : calcDeleteTasksRows(
        ids.length,
        (await countCommentsForTasks(c.env.DB, sessionId, ids)) + ids.length,
      );

  const denied = await chargeAndEnsureSession(c, baseCost, true);
  if (denied) return denied;

  let affected = 0;
  if (isStatusAction && statusVal) {
    for (const id of ids) {
      const updated = await updateTask(c.env.DB, sessionId, id, user.tenantId, { status: statusVal });
      if (updated) affected += 1;
    }
  } else {
    for (const id of ids) {
      const removed = await deleteTask(c.env.DB, sessionId, id, user.tenantId);
      if (removed) affected += 1;
    }
  }

  return c.json({ ok: true, affected });
});

app.post("/api/tasks/:id/comments", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;

  const user = c.get("user");
  if (user.role === "viewer") {
    return c.json({ error: "FORBIDDEN", message: "Viewer role cannot add comments." }, 403);
  }

  const body = c.get("parsedBody") ?? {};
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (!text) return c.json({ error: "VALIDATION_ERROR", message: "Comment cannot be empty." }, 400);

  const sessionId = c.get("sessionId");
  const taskId = c.req.param("id");
  const commentCount = await countCommentsForTasks(c.env.DB, sessionId, [taskId]);
  if (commentCount >= MAX_COMMENTS_PER_TASK) {
    return c.json(
      {
        error: "TASK_COMMENT_LIMIT_REACHED",
        message: `Maximum ${MAX_COMMENTS_PER_TASK} comments per task reached.`,
      },
      400,
    );
  }

  const denied = await chargeAndEnsureSession(c, ROW_COST.commentInsert, true);
  if (denied) return denied;

  const comment = await addComment(
    c.env.DB,
    sessionId,
    taskId,
    user.tenantId,
    user.email,
    text.slice(0, 500),
  );
  if (!comment) return c.json({ error: "NOT_FOUND" }, 404);
  return c.json({ comment }, 201);
});

app.get("/api/admin/audit", async (c) => {
  const authError = await requireAuth(c);
  if (authError) return authError;

  const user = c.get("user");
  if (user.role !== "admin") {
    return c.json(
      { error: "FORBIDDEN", message: "Admin privileges are required to view workspace audit logs." },
      403,
    );
  }

  const denied = await chargeAndEnsureSession(c, ROW_COST.readOnly, true);
  if (denied) return denied;

  return c.json({
    tenantId: user.tenantId,
    sessionId: c.get("sessionId"),
    events: [
      {
        id: "aud_101",
        actor: "admin@acme.test",
        action: "POLICY_UPDATE",
        target: "storageState.gitignore",
        timestamp: "2026-12-11T08:15:00Z",
        status: "enforced",
      },
      {
        id: "aud_102",
        actor: "alice@acme.test",
        action: "SESSION_SEED",
        target: "APIRequestContext",
        timestamp: "2026-12-11T09:30:00Z",
        status: "ok",
      },
      {
        id: "aud_103",
        actor: "ci-runner@acme.test",
        action: "TRACE_REDACTION_CHECK",
        target: "shard-2/4",
        timestamp: "2026-12-11T10:05:00Z",
        status: "passed",
      },
    ],
  });
});

app.all("/api/*", (c) => {
  return c.json({ error: "NOT_FOUND", message: "Unknown API route." }, 404);
});

app.get("*", async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.text("TaskFlow UI Sandbox assets binding unavailable.", 500);
});

app.onError((err, c) => {
  console.error(
    JSON.stringify({
      message: "unhandled ui sandbox error",
      path: c.req.path,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  return c.json({ error: "INTERNAL_ERROR", message: "An unexpected sandbox error occurred." }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(purgeExpiredSessions(env.DB, getBudgetConfig(env)));
  },
};
