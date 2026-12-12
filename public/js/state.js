export const BUG_CATALOG = [
  { id: "slow-hydration", label: "slow-hydration", desc: "900ms loading skeleton before Board becomes interactive (T2 auto-waiting)" },
  { id: "dom-reorder", label: "dom-reorder", desc: "Inserts banner + shifts non-semantic attributes after 350ms (T2 resilient locators)" },
  { id: "stale-dom", label: "stale-dom", desc: "Re-mounts Board DOM mid-filter to catch detached element handles (T3)" },
  { id: "flaky-toast", label: "flaky-toast", desc: "Dismisses confirmation toast in 450ms instead of 4000ms (T3)" },
  { id: "network-500", label: "network-500", desc: "Task mutations fail with HTTP 500 + UI rollback alert (T4 mocking/error handling)" },
  { id: "auth-expiry", label: "auth-expiry", desc: "API returns 401 SESSION_EXPIRED mid-session (T5 auth state)" },
  { id: "cross-tenant-ui", label: "cross-tenant-ui", desc: "Exposes Globex tenant rows to Acme users (T5 BOLA / cross-tenant check)" },
  { id: "visual-shift", label: "visual-shift", desc: "Shifts CTA 12px and clips release badge text (T7 visual regression)" },
  { id: "race-condition", label: "race-condition", desc: "Out-of-order search responses overwrite newer query results (T8 Trace forensics)" },
];

const SESSION_KEY = "tf-ui.sessionId";
const BUGS_KEY = "tf-ui.bugModes";

function initSessionId() {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get("session");
  if (fromQuery && /^[a-zA-Z0-9_-]{4,64}$/.test(fromQuery)) {
    sessionStorage.setItem(SESSION_KEY, fromQuery);
    return fromQuery;
  }
  const existing = sessionStorage.getItem(SESSION_KEY);
  if (existing && /^[a-zA-Z0-9_-]{4,64}$/.test(existing)) {
    return existing;
  }
  const generated =
    "sess_" +
    (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 10));
  sessionStorage.setItem(SESSION_KEY, generated);
  return generated;
}

function initBugModes() {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get("bug");
  if (fromQuery !== null) {
    const set = new Set(
      fromQuery
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    sessionStorage.setItem(BUGS_KEY, JSON.stringify([...set]));
    return set;
  }
  try {
    const raw = sessionStorage.getItem(BUGS_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

export const store = {
  sessionId: initSessionId(),
  bugModes: initBugModes(),
  user: null,
};

export function hasBug(name) {
  return store.bugModes.has(name);
}

export function setBugMode(name, enabled) {
  if (enabled) {
    store.bugModes.add(name);
  } else {
    store.bugModes.delete(name);
  }
  sessionStorage.setItem(BUGS_KEY, JSON.stringify([...store.bugModes]));
}

export function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
