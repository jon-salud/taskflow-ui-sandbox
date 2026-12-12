import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const PORT = 8789;
const BASE_URL = process.env.SANDBOX_URL || `http://127.0.0.1:${PORT}`;
const MANAGE_SERVER = !process.env.SANDBOX_URL;

async function waitForHealth(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${BASE_URL}/api/health`);
}

async function jsonReq(path, opts = {}) {
  const res = await fetch(`${BASE_URL}${path}`, opts);
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

async function login(email, password, sessionId) {
  const { res, body } = await jsonReq("/api/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Session-Id": sessionId,
    },
    body: JSON.stringify({ email, password }),
  });
  return { res, body };
}

async function runTests() {
  console.log(`Verifying TaskFlow UI Sandbox at ${BASE_URL}...`);

  // 1. Health check
  const health = await waitForHealth();
  assert.equal(health.status, "ok");
  assert.equal(health.app, "taskflow-ui-sandbox");
  assert.ok(health.bugModesSupported.includes("visual-shift"));

  // 2. Static assets, self-hosted fonts, auxiliary HTML & SPA fallbacks
  for (const [path, expectedMime] of [
    ["/", "text/html"],
    ["/board", "text/html"],
    ["/visual", "text/html"],
    ["/wizard", "text/html"],
    ["/styles.css", "text/css"],
    ["/iframe-widget.html", "text/html"],
    ["/preview.html", "text/html"],
    ["/js/theme-init.js", "javascript"],
    ["/js/preview.js", "javascript"],
    ["/js/iframe-widget.js", "javascript"],
    ["/fonts/inter-latin-wght-normal.woff2", "font/woff2"],
  ]) {
    const r = await fetch(`${BASE_URL}${path}`);
    assert.equal(r.status, 200, `Expected 200 for ${path}, got ${r.status}`);
    const ct = r.headers.get("content-type") || "";
    assert.ok(ct.includes(expectedMime) || path.endsWith(".woff2"), `Unexpected content-type for ${path}: ${ct}`);
  }

  // 2b. Static and API security headers
  const rootRes = await fetch(`${BASE_URL}/`);
  assert.equal(rootRes.headers.get("x-frame-options"), "DENY");
  assert.ok(rootRes.headers.get("content-security-policy")?.includes("script-src 'self'"));

  const widgetRes = await fetch(`${BASE_URL}/iframe-widget.html`);
  assert.equal(widgetRes.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.ok(!widgetRes.headers.get("x-frame-options")?.includes("DENY"));
  assert.ok(widgetRes.headers.get("content-security-policy")?.includes("frame-ancestors 'self'"));

  const healthRes = await fetch(`${BASE_URL}/api/health`);
  assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(healthRes.headers.get("cache-control"), "no-store");
  assert.equal(healthRes.headers.get("x-frame-options"), "DENY");

  // 3. Multi-role authentication & invalid password check
  const bad = await login("alice@acme.test", "wrong-pass", "sess-verify-a");
  assert.equal(bad.res.status, 401);

  const alice = await login("alice@acme.test", "demo-alice-pass", "sess-verify-a");
  assert.equal(alice.res.status, 200);
  const setCookie = alice.res.headers.get("set-cookie") || "";
  assert.ok(setCookie.includes("tf_session="), "Expected tf_session cookie on login");
  assert.ok(alice.body.token, "Expected JWT token on login");

  const admin = await login("admin@acme.test", "demo-admin-pass", "sess-verify-a");
  assert.equal(admin.res.status, 200);

  const viewer = await login("viewer@acme.test", "demo-viewer-pass", "sess-verify-a");
  assert.equal(viewer.res.status, 200);

  const bob = await login("bob@globex.test", "demo-bob-pass", "sess-verify-a");
  assert.equal(bob.res.status, 200);

  // 4. Role & tenant enforcement
  const viewerCreate = await jsonReq("/api/tasks", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${viewer.body.token}`,
      "X-Session-Id": "sess-verify-a",
    },
    body: JSON.stringify({ title: "Viewer should fail" }),
  });
  assert.equal(viewerCreate.res.status, 403);

  const aliceAudit = await jsonReq("/api/admin/audit", {
    headers: { Authorization: `Bearer ${alice.body.token}`, "X-Session-Id": "sess-verify-a" },
  });
  assert.equal(aliceAudit.res.status, 403);

  const adminAudit = await jsonReq("/api/admin/audit", {
    headers: { Authorization: `Bearer ${admin.body.token}`, "X-Session-Id": "sess-verify-a" },
  });
  assert.equal(adminAudit.res.status, 200);
  assert.ok(adminAudit.body.events.length >= 1);

  const crossTenantRead = await jsonReq("/api/tasks/tsk_globex_1", {
    headers: { Authorization: `Bearer ${alice.body.token}`, "X-Session-Id": "sess-verify-a" },
  });
  assert.equal(crossTenantRead.res.status, 404);

  // 5. CRUD + attachment + comments + X-Session-Id isolation + bulk + reset
  await jsonReq("/api/session/reset", {
    method: "POST",
    headers: { Authorization: `Bearer ${alice.body.token}`, "X-Session-Id": "sess-verify-a" },
  });

  const created = await jsonReq("/api/tasks", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${alice.body.token}`,
      "X-Session-Id": "sess-verify-a",
    },
    body: JSON.stringify({
      title: "Verify Playwright Trace Hygiene",
      description: "Mask auth headers before CI upload",
      priority: "urgent",
      tags: ["trace", "r3"],
      attachment: {
        name: "note.txt",
        size: 12,
        mimeType: "text/plain",
        preview: "hello world!",
      },
    }),
  });
  assert.equal(created.res.status, 201);
  const newId = created.body.task.id;

  // Session B cannot see task created in Session A
  const sessionBList = await jsonReq("/api/tasks", {
    headers: { Authorization: `Bearer ${alice.body.token}`, "X-Session-Id": "sess-verify-b" },
  });
  assert.equal(sessionBList.res.status, 200);
  assert.ok(!sessionBList.body.items.some((t) => t.id === newId), "Session B leaked Session A task");

  const commentRes = await jsonReq(`/api/tasks/${newId}/comments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${alice.body.token}`,
      "X-Session-Id": "sess-verify-a",
    },
    body: JSON.stringify({ body: "Verified locally" }),
  });
  assert.equal(commentRes.res.status, 201);

  const bulkRes = await jsonReq("/api/tasks/bulk", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${alice.body.token}`,
      "X-Session-Id": "sess-verify-a",
    },
    body: JSON.stringify({ action: "status", status: "done", ids: [newId] }),
  });
  assert.equal(bulkRes.res.status, 200);
  assert.equal(bulkRes.body.affected, 1);

  // Accumulate extra comments on newId and verify delete + reset handle multi-row cleanup cleanly
  for (let i = 0; i < 4; i++) {
    const c = await jsonReq(`/api/tasks/${newId}/comments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${alice.body.token}`,
        "X-Session-Id": "sess-verify-a",
      },
      body: JSON.stringify({ body: `Extra comment ${i}` }),
    });
    assert.equal(c.res.status, 201);
  }
  const delRes = await jsonReq(`/api/tasks/${newId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${alice.body.token}`, "X-Session-Id": "sess-verify-a" },
  });
  assert.equal(delRes.res.status, 200);
  assert.equal(delRes.body.deleted, true);

  // 6. Bug modes
  const err500 = await jsonReq("/api/tasks", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${alice.body.token}`,
      "X-Session-Id": "sess-verify-a",
      "X-Bug-Mode": "network-500",
    },
    body: JSON.stringify({ title: "Should fail 500" }),
  });
  assert.equal(err500.res.status, 500);

  const expired = await jsonReq("/api/auth/me", {
    headers: {
      Authorization: `Bearer ${alice.body.token}`,
      "X-Session-Id": "sess-verify-a",
      "X-Bug-Mode": "auth-expiry",
    },
  });
  assert.equal(expired.res.status, 401);
  assert.equal(expired.body.error, "SESSION_EXPIRED");

  const leaked = await jsonReq("/api/tasks/tsk_globex_1", {
    headers: {
      Authorization: `Bearer ${alice.body.token}`,
      "X-Session-Id": "sess-verify-a",
      "X-Bug-Mode": "cross-tenant-ui",
    },
  });
  assert.equal(leaked.res.status, 200);

  const t0 = Date.now();
  const raceShort = await jsonReq("/api/tasks?search=pa", {
    headers: {
      Authorization: `Bearer ${alice.body.token}`,
      "X-Session-Id": "sess-verify-a",
      "X-Bug-Mode": "race-condition",
    },
  });
  const shortMs = Date.now() - t0;
  assert.equal(raceShort.res.status, 200);
  assert.ok(shortMs >= 250, `Expected race-condition delay >=250ms, got ${shortMs}ms`);

  // 7. Hardening checks: chunked >32KB body 413, assignee truncation, attachment sanitization
  const oversizedPayload = JSON.stringify({ title: "Chunked too big", description: "x".repeat(34000) });
  const chunkStream = new ReadableStream({
    start(controller) {
      const encoded = new TextEncoder().encode(oversizedPayload);
      for (let i = 0; i < encoded.length; i += 4096) {
        controller.enqueue(encoded.slice(i, i + 4096));
      }
      controller.close();
    },
  });
  const chunked413 = await fetch(`${BASE_URL}/api/tasks`, {
    method: "POST",
    duplex: "half",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${alice.body.token}`,
      "X-Session-Id": "sess-verify-a",
    },
    body: chunkStream,
  });
  assert.equal(chunked413.status, 413, `Expected chunked >32KB body to return 413, got ${chunked413.status}`);

  const hardenedTask = await jsonReq("/api/tasks", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${alice.body.token}`,
      "X-Session-Id": "sess-verify-a",
    },
    body: JSON.stringify({
      title: "Hardened assignee and attachment",
      assignee: "a".repeat(200),
      attachment: {
        name: "../../evil.html",
        size: 42,
        mimeType: "text/html",
        preview: "<script>alert(1)</script>",
      },
    }),
  });
  assert.equal(hardenedTask.res.status, 201);
  assert.equal(hardenedTask.body.task.assignee.length, 120);
  assert.equal(hardenedTask.body.task.attachment.mimeType, "text/plain");
  assert.ok(!hardenedTask.body.task.attachment.name.includes("/"));
  assert.ok(hardenedTask.body.task.attachment.name.endsWith(".txt"));

  // Clean reset
  const reset = await jsonReq("/api/session/reset", {
    method: "POST",
    headers: { Authorization: `Bearer ${alice.body.token}`, "X-Session-Id": "sess-verify-a" },
  });
  assert.equal(reset.res.status, 200);

  console.log("ALL SANDBOX VERIFICATION CHECKS PASSED.");
}

async function main() {
  let child = null;
  if (MANAGE_SERVER) {
    child = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--local"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    child.stderr.on("data", (chunk) => {
      const s = chunk.toString();
      if (s.toLowerCase().includes("error")) process.stderr.write(s);
    });
  }

  try {
    await runTests();
  } finally {
    if (child && !child.killed) {
      child.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 500));
      if (!child.killed) child.kill("SIGKILL");
    }
  }
}

main().catch((err) => {
  console.error("VERIFICATION FAILED:", err);
  process.exit(1);
});
