import { apiFetch } from "../api.js";
import { esc, hasBug, store } from "../state.js";

const COLUMNS = [
  { key: "todo", label: "Todo" },
  { key: "in_progress", label: "In Progress" },
  { key: "review", label: "Review" },
  { key: "done", label: "Done" },
];

export async function renderBoard(container, ctx) {
  let tasks = [];
  let search = "";
  let priority = "all";
  let requestSeq = 0;

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Kanban Board</h1>
        <p>Tenant <code class="mono">${esc(store.user?.tenantId)}</code> · Role <code class="mono">${esc(store.user?.role)}</code></p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button id="quick-create-btn" class="btn" type="button" ${store.user?.role === "viewer" ? "disabled" : ""}>
          + Quick Task
        </button>
        <a class="btn secondary" href="/wizard" data-nav>Full Wizard</a>
      </div>
    </div>

    <div id="board-alert" class="alert error" role="alert" hidden></div>
    <div id="reorder-banner-slot"></div>

    <div class="toolbar">
      <div class="search-box">
        <label class="sr-only" for="board-search">Search tasks</label>
        <input id="board-search" type="search" role="searchbox" placeholder="Search tasks (press /)..." />
      </div>
      <div>
        <label class="sr-only" for="board-priority">Filter by priority</label>
        <select id="board-priority" aria-label="Filter by priority">
          <option value="all">All priorities</option>
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
      </div>
    </div>

    <div id="board-stage"></div>
  `;

  const stage = container.querySelector("#board-stage");
  const alertEl = container.querySelector("#board-alert");
  const bannerSlot = container.querySelector("#reorder-banner-slot");
  const searchInput = container.querySelector("#board-search");
  const prioritySelect = container.querySelector("#board-priority");

  function showError(msg) {
    alertEl.textContent = msg;
    alertEl.hidden = false;
  }

  function renderColumns() {
    if (!stage.isConnected) return;
    const isViewer = store.user?.role === "viewer";

    stage.innerHTML = `
      <div class="kanban-grid">
        ${COLUMNS.map((col) => {
          const colTasks = tasks.filter((t) => t.status === col.key);
          return `
            <section class="kanban-col" data-status="${col.key}" aria-label="${esc(col.label)} column">
              <div class="col-head">
                <h2>${esc(col.label)}</h2>
                <span class="count-badge">${colTasks.length}</span>
              </div>
              ${
                colTasks.length === 0
                  ? `<p style="font-size:12px;color:var(--muted);margin:8px 0;">No tasks</p>`
                  : colTasks
                      .map((t) => {
                        const crossTenant = store.user && t.tenantId !== store.user.tenantId;
                        return `
                          <article class="task-card" draggable="${!isViewer}" data-task-id="${esc(t.id)}">
                            <a class="task-card-title" href="/tasks/${esc(t.id)}" data-nav>${esc(t.title)}</a>
                            <div class="badge-row">
                              <span class="badge ${esc(t.priority)}">${esc(t.priority)}</span>
                              ${crossTenant ? `<span class="badge tenant-leak">tenant:${esc(t.tenantId)}</span>` : ""}
                              ${t.tags.map((tg) => `<span class="badge">${esc(tg)}</span>`).join("")}
                            </div>
                            <div class="card-footer">
                              <span class="mono">${esc(t.assignee.split("@")[0])}</span>
                              <label class="sr-only" for="status-${esc(t.id)}">Status for ${esc(t.title)}</label>
                              <select
                                id="status-${esc(t.id)}"
                                class="card-status-select"
                                data-task-id="${esc(t.id)}"
                                aria-label="Change status for ${esc(t.title)}"
                                style="width:auto;padding:3px 6px;font-size:11px;"
                                ${isViewer ? "disabled" : ""}
                              >
                                ${COLUMNS.map(
                                  (opt) =>
                                    `<option value="${opt.key}" ${opt.key === t.status ? "selected" : ""}>${esc(opt.label)}</option>`,
                                ).join("")}
                              </select>
                            </div>
                          </article>
                        `;
                      })
                      .join("")
              }
            </section>
          `;
        }).join("")}
      </div>
    `;

    stage.querySelectorAll(".card-status-select").forEach((sel) => {
      sel.addEventListener("change", () => moveTask(sel.dataset.taskId, sel.value));
    });

    stage.querySelectorAll(".task-card").forEach((card) => {
      card.addEventListener("dragstart", (e) => {
        e.dataTransfer?.setData("text/plain", card.dataset.taskId || "");
      });
    });

    stage.querySelectorAll(".kanban-col").forEach((colEl) => {
      colEl.addEventListener("dragover", (e) => {
        e.preventDefault();
        colEl.classList.add("drag-over");
      });
      colEl.addEventListener("dragleave", () => colEl.classList.remove("drag-over"));
      colEl.addEventListener("drop", (e) => {
        e.preventDefault();
        colEl.classList.remove("drag-over");
        const id = e.dataTransfer?.getData("text/plain");
        if (id && colEl.dataset.status) {
          moveTask(id, colEl.dataset.status);
        }
      });
    });
  }

  async function moveTask(taskId, nextStatus) {
    alertEl.hidden = true;
    const prev = tasks.map((t) => ({ ...t }));
    const target = tasks.find((t) => t.id === taskId);
    if (!target || target.status === nextStatus) return;

    target.status = nextStatus;
    renderColumns();

    try {
      const res = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextStatus }),
      });
      tasks = tasks.map((t) => (t.id === taskId ? res.task : t));
      renderColumns();
      ctx.toast(`Moved "${res.task.title}" to ${nextStatus}`);
    } catch (err) {
      tasks = prev;
      renderColumns();
      showError(`Update failed and rolled back: ${err.message}`);
    }
  }

  let activeController = null;
  async function loadTasks() {
    alertEl.hidden = true;
    const mySeq = ++requestSeq;

    if (!hasBug("race-condition") && activeController) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;

    if (hasBug("stale-dom")) {
      stage.innerHTML = `<p class="mono" style="color:var(--muted);">Refreshing board...</p>`;
    }

    const qs = new URLSearchParams();
    if (search) qs.set("search", search);
    if (priority !== "all") qs.set("priority", priority);

    try {
      const data = await apiFetch(`/api/tasks?${qs.toString()}`, {
        signal: hasBug("race-condition") ? undefined : controller.signal,
      });
      if (!hasBug("race-condition") && mySeq !== requestSeq) return;
      tasks = data.items;
      renderColumns();
    } catch (err) {
      if (err.name === "AbortError") return;
      if (err.status === 401) {
        ctx.handleUnauthorized();
        return;
      }
      showError(err.message);
    }
  }

  searchInput.addEventListener("input", () => {
    search = searchInput.value.trim();
    loadTasks();
  });

  prioritySelect.addEventListener("change", () => {
    priority = prioritySelect.value;
    loadTasks();
  });

  container.querySelector("#quick-create-btn")?.addEventListener("click", () => {
    ctx.openModal(`
      <h2 id="modal-title" style="margin-top:0;">Quick Create Task</h2>
      <div id="modal-err" class="alert error" role="alert" hidden></div>
      <form id="quick-create-form">
        <div class="field">
          <label for="qc-title">Title</label>
          <input id="qc-title" type="text" required minlength="3" />
        </div>
        <div class="field">
          <label for="qc-priority">Priority</label>
          <select id="qc-priority">
            <option value="medium">Medium</option>
            <option value="low">Low</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
          </select>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
          <button type="button" class="btn secondary" id="qc-cancel">Cancel</button>
          <button type="submit" class="btn">Create Task</button>
        </div>
      </form>
    `, (modalEl) => {
      modalEl.querySelector("#qc-cancel").addEventListener("click", ctx.closeModal);
      modalEl.querySelector("#quick-create-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const errBox = modalEl.querySelector("#modal-err");
        errBox.hidden = true;
        try {
          const res = await apiFetch("/api/tasks", {
            method: "POST",
            body: JSON.stringify({
              title: modalEl.querySelector("#qc-title").value,
              priority: modalEl.querySelector("#qc-priority").value,
              status: "todo",
            }),
          });
          tasks = [res.task, ...tasks];
          ctx.closeModal();
          renderColumns();
          ctx.toast(`Created "${res.task.title}"`);
        } catch (err) {
          errBox.textContent = err.message;
          errBox.hidden = false;
        }
      });
    });
  });

  if (hasBug("slow-hydration")) {
    stage.innerHTML = `
      <div class="skeleton-grid" aria-busy="true" aria-label="Loading board skeleton">
        <div class="skeleton-box"></div>
        <div class="skeleton-box"></div>
        <div class="skeleton-box"></div>
        <div class="skeleton-box"></div>
      </div>
    `;
    await new Promise((r) => setTimeout(r, 900));
  }

  await loadTasks();

  if (hasBug("dom-reorder")) {
    setTimeout(() => {
      if (!bannerSlot.isConnected) return;
      bannerSlot.innerHTML = `
        <div class="alert info" data-testid="dynamic-announcement">
          Notice: Scheduled sandbox maintenance window resets sessions every 24 hours.
        </div>
      `;
      stage.querySelectorAll(".kanban-col").forEach((col, i) => {
        col.style.order = String(4 - i);
      });
    }, 350);
  }
}
