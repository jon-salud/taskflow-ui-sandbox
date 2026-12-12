import { apiFetch } from "../api.js";
import { esc, store } from "../state.js";

export async function renderTable(container, ctx) {
  let sort = "updatedAt";
  let order = "desc";
  let page = 1;
  const pageSize = 4;
  let items = [];
  let total = 0;
  const selected = new Set();

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Task Table &amp; Exports</h1>
        <p>Sortable columns, bulk actions with confirmation dialogs, pagination, and CSV/JSON exports.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button id="export-csv-btn" class="btn secondary sm" type="button">Export CSV</button>
        <button id="export-json-btn" class="btn secondary sm" type="button">Export JSON</button>
      </div>
    </div>

    <div id="table-alert" class="alert error" role="alert" hidden></div>

    <div class="toolbar">
      <button id="bulk-done-btn" class="btn secondary sm" type="button" disabled>Mark Done</button>
      <button id="bulk-delete-btn" class="btn danger sm" type="button" disabled>Delete Selected</button>
      <span id="selected-count" class="mono" style="font-size:12px;color:var(--muted);">0 selected</span>
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th><input id="select-all-cb" type="checkbox" aria-label="Select all rows on page" /></th>
            <th aria-sort="none"><button class="sort-btn" type="button" data-sort="title">Title</button></th>
            <th aria-sort="none"><button class="sort-btn" type="button" data-sort="status">Status</button></th>
            <th aria-sort="none"><button class="sort-btn" type="button" data-sort="priority">Priority</button></th>
            <th>Assignee</th>
            <th aria-sort="none"><button class="sort-btn" type="button" data-sort="dueDate">Due Date</button></th>
          </tr>
        </thead>
        <tbody id="table-body"></tbody>
      </table>
    </div>

    <div class="pagination">
      <button id="prev-page-btn" class="btn secondary sm" type="button">Previous</button>
      <span id="page-indicator">Page 1</span>
      <button id="next-page-btn" class="btn secondary sm" type="button">Next</button>
    </div>
  `;

  const tbody = container.querySelector("#table-body");
  const alertEl = container.querySelector("#table-alert");
  const selectAllCb = container.querySelector("#select-all-cb");
  const bulkDoneBtn = container.querySelector("#bulk-done-btn");
  const bulkDelBtn = container.querySelector("#bulk-delete-btn");
  const selCountEl = container.querySelector("#selected-count");
  const prevBtn = container.querySelector("#prev-page-btn");
  const nextBtn = container.querySelector("#next-page-btn");
  const pageIndicator = container.querySelector("#page-indicator");

  function syncBulkState() {
    const isViewer = store.user?.role === "viewer";
    const count = selected.size;
    selCountEl.textContent = `${count} selected`;
    bulkDoneBtn.disabled = isViewer || count === 0;
    bulkDelBtn.disabled = isViewer || count === 0;
  }

  function renderRows() {
    if (items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="color:var(--muted);">No tasks on this page.</td></tr>`;
    } else {
      tbody.innerHTML = items
        .map(
          (t) => `
            <tr>
              <td>
                <input
                  type="checkbox"
                  class="row-cb"
                  data-id="${esc(t.id)}"
                  aria-label="Select ${esc(t.title)}"
                  ${selected.has(t.id) ? "checked" : ""}
                />
              </td>
              <td><a href="/tasks/${esc(t.id)}" data-nav>${esc(t.title)}</a></td>
              <td><span class="badge">${esc(t.status)}</span></td>
              <td><span class="badge ${esc(t.priority)}">${esc(t.priority)}</span></td>
              <td class="mono">${esc(t.assignee)}</td>
              <td class="mono">${esc(t.dueDate || "—")}</td>
            </tr>
          `,
        )
        .join("");
    }

    tbody.querySelectorAll(".row-cb").forEach((cb) => {
      cb.addEventListener("change", () => {
        if (cb.checked) selected.add(cb.dataset.id);
        else selected.delete(cb.dataset.id);
        syncBulkState();
      });
    });

    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    pageIndicator.textContent = `Page ${page} of ${totalPages} (${total} total)`;
    prevBtn.disabled = page <= 1;
    nextBtn.disabled = page >= totalPages;
    selectAllCb.checked = items.length > 0 && items.every((t) => selected.has(t.id));
    syncBulkState();
  }

  async function loadPage() {
    alertEl.hidden = true;
    try {
      const data = await apiFetch(
        `/api/tasks?sort=${encodeURIComponent(sort)}&order=${encodeURIComponent(order)}&page=${page}&pageSize=${pageSize}`,
      );
      items = data.items;
      total = data.total;
      renderRows();
    } catch (err) {
      if (err.status === 401) {
        ctx.handleUnauthorized();
        return;
      }
      alertEl.textContent = err.message;
      alertEl.hidden = false;
    }
  }

  container.querySelectorAll(".sort-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const col = btn.dataset.sort;
      if (sort === col) {
        order = order === "asc" ? "desc" : "asc";
      } else {
        sort = col;
        order = "asc";
      }
      container.querySelectorAll("th[aria-sort]").forEach((th) => th.setAttribute("aria-sort", "none"));
      btn.closest("th")?.setAttribute("aria-sort", order === "asc" ? "ascending" : "descending");
      page = 1;
      loadPage();
    });
  });

  selectAllCb.addEventListener("change", () => {
    items.forEach((t) => {
      if (selectAllCb.checked) selected.add(t.id);
      else selected.delete(t.id);
    });
    renderRows();
  });

  bulkDoneBtn.addEventListener("click", async () => {
    try {
      await apiFetch("/api/tasks/bulk", {
        method: "POST",
        body: JSON.stringify({ action: "status", status: "done", ids: [...selected] }),
      });
      selected.clear();
      ctx.toast("Updated selected tasks to done");
      await loadPage();
    } catch (err) {
      alertEl.textContent = err.message;
      alertEl.hidden = false;
    }
  });

  bulkDelBtn.addEventListener("click", async () => {
    const confirmed = window.confirm(`Delete ${selected.size} selected task(s)? This cannot be undone.`);
    if (!confirmed) return;
    try {
      await apiFetch("/api/tasks/bulk", {
        method: "POST",
        body: JSON.stringify({ action: "delete", ids: [...selected] }),
      });
      selected.clear();
      ctx.toast("Deleted selected tasks");
      page = 1;
      await loadPage();
    } catch (err) {
      alertEl.textContent = err.message;
      alertEl.hidden = false;
    }
  });

  prevBtn.addEventListener("click", () => {
    if (page > 1) {
      page -= 1;
      loadPage();
    }
  });

  nextBtn.addEventListener("click", () => {
    page += 1;
    loadPage();
  });

  function triggerDownload(filename, mimeType, text) {
    const blob = new Blob([text], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  container.querySelector("#export-csv-btn").addEventListener("click", async () => {
    try {
      const all = await apiFetch("/api/tasks?page=1&pageSize=100");
      const header = "id,title,status,priority,assignee,dueDate";
      const lines = all.items.map((t) =>
        [t.id, t.title, t.status, t.priority, t.assignee, t.dueDate || ""]
          .map((v) => {
            const s = String(v);
            const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
            return `"${safe.replace(/"/g, '""')}"`;
          })
          .join(","),
      );
      triggerDownload("taskflow-export.csv", "text/csv;charset=utf-8", [header, ...lines].join("\n"));
    } catch (err) {
      ctx.toast(err.message || "CSV export failed", "error");
    }
  });

  container.querySelector("#export-json-btn").addEventListener("click", async () => {
    try {
      const all = await apiFetch("/api/tasks?page=1&pageSize=100");
      triggerDownload("taskflow-export.json", "application/json", JSON.stringify(all.items, null, 2));
    } catch (err) {
      ctx.toast(err.message || "JSON export failed", "error");
    }
  });

  await loadPage();
}
