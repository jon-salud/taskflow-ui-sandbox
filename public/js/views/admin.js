import { apiFetch } from "../api.js";
import { esc } from "../state.js";

export async function renderAdmin(container, ctx) {
  container.innerHTML = `<section class="panel"><p class="mono">Checking admin permissions...</p></section>`;

  try {
    const data = await apiFetch("/api/admin/audit");
    container.innerHTML = `
      <div class="page-head">
        <div>
          <h1>Admin Workspace Audit</h1>
          <p>Tenant <code class="mono">${esc(data.tenantId)}</code> · Session <code class="mono">${esc(data.sessionId)}</code></p>
        </div>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Event ID</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Target</th>
              <th>Status</th>
              <th>Timestamp</th>
            </tr>
          </thead>
          <tbody>
            ${data.events
              .map(
                (ev) => `
                  <tr>
                    <td class="mono">${esc(ev.id)}</td>
                    <td class="mono">${esc(ev.actor)}</td>
                    <td>${esc(ev.action)}</td>
                    <td class="mono">${esc(ev.target)}</td>
                    <td><span class="badge">${esc(ev.status)}</span></td>
                    <td class="mono">${esc(ev.timestamp)}</td>
                  </tr>
                `,
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  } catch (err) {
    if (err.status === 401) {
      ctx.handleUnauthorized();
      return;
    }
    container.innerHTML = `
      <section class="panel" style="max-width:560px;margin:24px auto;">
        <h1 style="margin-top:0;">403 — Access Denied</h1>
        <div class="alert error" role="alert">${esc(err.message)}</div>
        <a class="btn secondary" href="/board" data-nav>← Return to Board</a>
      </section>
    `;
  }
}
