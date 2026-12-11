import { apiFetch } from "../api.js";
import { esc, hasBug, store } from "../state.js";

export async function renderVisual(container, ctx) {
  let tasks = [];
  try {
    const data = await apiFetch("/api/tasks?page=1&pageSize=100");
    tasks = data.items || [];
  } catch (err) {
    if (err.status === 401) {
      ctx.handleUnauthorized();
      return;
    }
  }

  const counts = {
    todo: tasks.filter((t) => t.status === "todo").length,
    in_progress: tasks.filter((t) => t.status === "in_progress").length,
    review: tasks.filter((t) => t.status === "review").length,
    done: tasks.filter((t) => t.status === "done").length,
  };
  const total = Math.max(1, tasks.length);
  const shifted = hasBug("visual-shift");

  container.innerHTML = `
    <div id="visual-root" class="${shifted ? "bug-visual-shift" : ""}">
      <div class="page-head">
        <div>
          <h1>Sprint Release Overview</h1>
          <p>Visual regression testbed with live dynamic mask targets, CSS animations, and layout-shift toggles.</p>
        </div>
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="badge release-badge" data-testid="session-avatar">${esc(store.sessionId)}</span>
          <a class="btn release-cta" href="/wizard" data-nav>Create Release Task</a>
        </div>
      </div>

      <section class="panel" data-testid="release-summary-card" style="margin-bottom:18px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="pulse-dot" data-testid="sync-pulse" aria-hidden="true"></span>
            <strong>Live Telemetry Snapshot</strong>
          </div>
          <span class="mono" data-testid="live-clock" style="font-size:12px;color:var(--muted);">
            ${esc(new Date().toISOString())}
          </span>
        </div>

        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="mono" style="font-size:12px;color:var(--muted);">ACTIVE TASKS</div>
            <div class="kpi-num">${tasks.length}</div>
            <div style="font-size:12px;color:var(--muted);">Deterministic seed + user items</div>
          </div>
          <div class="kpi-card">
            <div class="mono" style="font-size:12px;color:var(--muted);">IN REVIEW / DONE</div>
            <div class="kpi-num">${counts.review + counts.done}</div>
            <div style="font-size:12px;color:var(--muted);">Ready for release gate</div>
          </div>
          <div class="kpi-card">
            <div class="mono" style="font-size:12px;color:var(--muted);">SYNC STREAM</div>
            <div class="kpi-num">99.9%</div>
            <div class="shimmer-bar" data-testid="shimmer-bar" aria-hidden="true"></div>
          </div>
        </div>
      </section>

      <section class="panel" data-testid="status-matrix">
        <h2 style="margin-top:0;font-size:16px;">Status Distribution</h2>
        <div class="status-bars">
          ${[
            ["Todo", counts.todo],
            ["In Progress", counts.in_progress],
            ["Review", counts.review],
            ["Done", counts.done],
          ]
            .map(([label, n]) => {
              const pct = Math.round((n / total) * 100);
              return `
                <div class="bar-row">
                  <span>${esc(label)}</span>
                  <div class="bar-track"><div class="bar-fill" style="width:${pct}%;"></div></div>
                  <span>${n} (${pct}%)</span>
                </div>
              `;
            })
            .join("")}
        </div>
      </section>
    </div>
  `;

  const clockEl = container.querySelector('[data-testid="live-clock"]');
  const timer = setInterval(() => {
    if (!clockEl.isConnected) {
      clearInterval(timer);
      return;
    }
    clockEl.textContent = new Date().toISOString();
  }, 500);
}
