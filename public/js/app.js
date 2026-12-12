import { apiFetch } from "./api.js";
import { BUG_CATALOG, esc, hasBug, setBugMode, store } from "./state.js";
import { renderAdmin } from "./views/admin.js";
import { renderBoard } from "./views/board.js";
import { renderDetail } from "./views/detail.js";
import { renderLogin } from "./views/login.js";
import { renderTable } from "./views/table.js";
import { renderVisual } from "./views/visual.js";
import { renderWizard } from "./views/wizard.js";

const appEl = document.getElementById("app");
const headerUser = document.getElementById("header-user");
const logoutBtn = document.getElementById("logout-btn");
const themeBtn = document.getElementById("theme-toggle");
const bugBadge = document.getElementById("bug-count-badge");
const toastRegion = document.getElementById("toast-region");
const modalBackdrop = document.getElementById("modal-backdrop");
const modalCard = document.getElementById("modal-card");
const drawer = document.getElementById("sandbox-drawer");
const drawerBtn = document.getElementById("sandbox-controls-btn");
const drawerCloseBtn = document.getElementById("drawer-close-btn");
const sessionInput = document.getElementById("session-id-input");
const sessionResetBtn = document.getElementById("session-reset-btn");
const bugListEl = document.getElementById("bug-mode-list");

function syncThemeButton() {
  const isDark = document.documentElement.dataset.theme !== "light";
  themeBtn.textContent = isDark ? "Light" : "Dark";
  themeBtn.setAttribute("aria-pressed", String(isDark));
}

themeBtn.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("tf-ui.theme", next);
  } catch {}
  syncThemeButton();
});
syncThemeButton();

function toast(message, kind = "info") {
  const el = document.createElement("div");
  el.className = `toast ${kind === "error" ? "error" : ""}`;
  el.textContent = message;
  toastRegion.appendChild(el);
  const duration = hasBug("flaky-toast") ? 450 : 4000;
  setTimeout(() => el.remove(), duration);
}

function openModal(html, onMount) {
  modalCard.innerHTML = html;
  modalBackdrop.hidden = false;
  onMount?.(modalCard);
  const firstInput = modalCard.querySelector("input, select, textarea, button");
  firstInput?.focus();
}

function closeModal() {
  modalBackdrop.hidden = true;
  modalCard.innerHTML = "";
}

modalBackdrop.addEventListener("click", (e) => {
  if (e.target === modalBackdrop) closeModal();
});

function renderDrawerControls() {
  sessionInput.value = store.sessionId;
  bugBadge.textContent = `(${store.bugModes.size})`;
  bugListEl.innerHTML = BUG_CATALOG.map(
    (b) => `
      <label class="bug-item">
        <input type="checkbox" class="bug-cb" value="${esc(b.id)}" ${hasBug(b.id) ? "checked" : ""} />
        <span>
          <strong class="mono">${esc(b.label)}</strong><br />
          <span style="color:var(--muted);">${esc(b.desc)}</span>
        </span>
      </label>
    `,
  ).join("");

  bugListEl.querySelectorAll(".bug-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      setBugMode(cb.value, cb.checked);
      bugBadge.textContent = `(${store.bugModes.size})`;
      route();
    });
  });
}

drawerBtn.addEventListener("click", () => {
  renderDrawerControls();
  drawer.hidden = false;
});

drawerCloseBtn.addEventListener("click", () => {
  drawer.hidden = true;
});

drawer.addEventListener("click", (e) => {
  if (e.target === drawer) drawer.hidden = true;
});

sessionResetBtn.addEventListener("click", async () => {
  try {
    await apiFetch("/api/session/reset", { method: "POST" });
    toast("Session reset to deterministic seed state");
    drawer.hidden = true;
    await route();
  } catch (err) {
    toast(err.message, "error");
  }
});

function syncShell() {
  if (store.user) {
    headerUser.textContent = `${store.user.email} (${store.user.role})`;
    headerUser.hidden = false;
    logoutBtn.hidden = false;
  } else {
    headerUser.hidden = true;
    logoutBtn.hidden = true;
  }
  bugBadge.textContent = `(${store.bugModes.size})`;

  const path = window.location.pathname;
  document.querySelectorAll(".nav-link").forEach((link) => {
    const href = link.getAttribute("href");
    link.setAttribute("aria-current", path === href ? "page" : "false");
  });
}

logoutBtn.addEventListener("click", async () => {
  await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  store.user = null;
  syncShell();
  navigate("/login");
});

function handleUnauthorized() {
  store.user = null;
  syncShell();
  navigate("/login?reason=expired");
}

function navigate(to) {
  window.history.pushState({}, "", to);
  route();
}

const ctx = {
  navigate,
  syncShell,
  toast,
  openModal,
  closeModal,
  handleUnauthorized,
};

async function hydrateAuth() {
  if (store.user) return true;
  try {
    const data = await apiFetch("/api/auth/me");
    store.user = data.user;
    return true;
  } catch {
    store.user = null;
    return false;
  }
}

async function route() {
  const path = window.location.pathname;

  if (path === "/login") {
    syncShell();
    renderLogin(appEl, ctx);
    return;
  }

  const authed = await hydrateAuth();
  if (!authed) {
    syncShell();
    const next = path !== "/" ? `?next=${encodeURIComponent(path + window.location.search)}` : "";
    window.history.replaceState({}, "", `/login${next}`);
    renderLogin(appEl, ctx);
    return;
  }

  if (path === "/") {
    window.history.replaceState({}, "", "/board");
  }

  const activePath = window.location.pathname;
  syncShell();

  if (activePath === "/board") {
    await renderBoard(appEl, ctx);
  } else if (activePath === "/table") {
    await renderTable(appEl, ctx);
  } else if (activePath === "/wizard") {
    renderWizard(appEl, ctx);
  } else if (activePath === "/visual") {
    await renderVisual(appEl, ctx);
  } else if (activePath === "/admin") {
    await renderAdmin(appEl, ctx);
  } else if (activePath.startsWith("/tasks/")) {
    let taskId = "";
    try {
      taskId = decodeURIComponent(activePath.slice("/tasks/".length));
    } catch {
      taskId = activePath.slice("/tasks/".length);
    }
    await renderDetail(appEl, ctx, taskId);
  } else {
    await renderBoard(appEl, ctx);
  }
}

document.addEventListener("click", (e) => {
  const link = e.target.closest("a[data-nav]");
  if (!link) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(link.getAttribute("href"));
});

window.addEventListener("popstate", route);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!modalBackdrop.hidden) closeModal();
    if (!drawer.hidden) drawer.hidden = true;
    return;
  }

  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  if (e.key === "/") {
    const sb = document.querySelector("#board-search");
    if (sb) {
      e.preventDefault();
      sb.focus();
    }
  } else if (e.key === "n" && store.user && store.user.role !== "viewer") {
    e.preventDefault();
    navigate("/wizard");
  } else if (e.key === "?") {
    e.preventDefault();
    openModal(`
      <h2 id="modal-title" style="margin-top:0;">Keyboard Shortcuts</h2>
      <ul style="font-size:13px;padding-left:18px;">
        <li><kbd>/</kbd> Focus board search</li>
        <li><kbd>n</kbd> Open New Task Wizard</li>
        <li><kbd>Esc</kbd> Close modal or sandbox drawer</li>
      </ul>
      <div style="display:flex;justify-content:flex-end;">
        <button id="kb-close" class="btn secondary sm" type="button">Close</button>
      </div>
    `, (m) => m.querySelector("#kb-close").addEventListener("click", closeModal));
  }
});

renderDrawerControls();
route();
