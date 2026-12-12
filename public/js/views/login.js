import { apiFetch } from "../api.js";
import { esc, store } from "../state.js";

const QUICK_ACCOUNTS = [
  { label: "Admin (Acme)", email: "admin@acme.test", pass: "demo-admin-pass" },
  { label: "Alice — Member (Acme)", email: "alice@acme.test", pass: "demo-alice-pass" },
  { label: "Viewer — Read-only (Acme)", email: "viewer@acme.test", pass: "demo-viewer-pass" },
  { label: "Bob — Member (Globex)", email: "bob@globex.test", pass: "demo-bob-pass" },
];

export function renderLogin(container, ctx) {
  const params = new URLSearchParams(window.location.search);
  const expired = params.get("reason") === "expired";

  container.innerHTML = `
    <section class="panel login-wrap" aria-labelledby="login-heading">
      <h1 id="login-heading" style="margin-top:0;">Sign in to TaskFlow</h1>
      <p style="color:var(--muted);font-size:14px;">
        Session namespace: <code class="mono">${esc(store.sessionId)}</code>
      </p>

      ${
        expired
          ? `<div class="alert warning" role="alert">Your session expired. Sign in again to continue.</div>`
          : ""
      }
      <div id="login-error" class="alert error" role="alert" hidden></div>

      <form id="login-form" novalidate>
        <div class="field">
          <label for="login-email">Email</label>
          <input id="login-email" name="email" type="email" autocomplete="username" required />
        </div>

        <div class="field">
          <label for="login-password">Password</label>
          <div class="pw-row">
            <input id="login-password" name="password" type="password" autocomplete="current-password" required />
            <button id="toggle-pw-btn" class="btn secondary sm" type="button" aria-pressed="false">Show</button>
          </div>
        </div>

        <button id="login-submit" class="btn" type="submit" style="width:100%;">Sign in</button>
      </form>

      <hr style="border:0;border-top:1px solid var(--border);margin:20px 0;" />
      <p style="margin:0 0 8px;font-size:12px;color:var(--muted);" class="mono">Quick-fill synthetic accounts</p>
      <div class="demo-grid">
        ${QUICK_ACCOUNTS.map(
          (a, i) =>
            `<button class="btn secondary sm quick-fill" type="button" data-idx="${i}">${esc(a.label)}</button>`,
        ).join("")}
      </div>
    </section>
  `;

  const emailEl = container.querySelector("#login-email");
  const passEl = container.querySelector("#login-password");
  const errEl = container.querySelector("#login-error");
  const toggleBtn = container.querySelector("#toggle-pw-btn");

  toggleBtn.addEventListener("click", () => {
    const isHidden = passEl.type === "password";
    passEl.type = isHidden ? "text" : "password";
    toggleBtn.textContent = isHidden ? "Hide" : "Show";
    toggleBtn.setAttribute("aria-pressed", String(isHidden));
  });

  container.querySelectorAll(".quick-fill").forEach((btn) => {
    btn.addEventListener("click", () => {
      const acct = QUICK_ACCOUNTS[Number(btn.dataset.idx)];
      emailEl.value = acct.email;
      passEl.value = acct.pass;
      errEl.hidden = true;
    });
  });

  container.querySelector("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const email = emailEl.value.trim();
    const password = passEl.value;

    if (!email || !email.includes("@")) {
      errEl.textContent = "Enter a valid email address.";
      errEl.hidden = false;
      return;
    }
    if (!password) {
      errEl.textContent = "Password is required.";
      errEl.hidden = false;
      return;
    }

    try {
      const data = await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      store.user = data.user;
      ctx.syncShell();
      ctx.toast(`Signed in as ${data.user.email} (${data.user.role})`);
      const next = params.get("next");
      ctx.navigate(next && next.startsWith("/") && !next.startsWith("//") ? next : "/board");
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  });
}
