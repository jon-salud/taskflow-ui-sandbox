import { apiFetch } from "../api.js";
import { esc, store } from "../state.js";

export async function renderDetail(container, ctx, taskId) {
  let task = null;
  let comments = [];

  async function load() {
    try {
      const data = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}`);
      task = data.task;
      comments = data.comments || [];
      draw();
    } catch (err) {
      if (err.status === 401) {
        ctx.handleUnauthorized();
        return;
      }
      container.innerHTML = `
        <div class="alert error" role="alert">${esc(err.message)}</div>
        <a class="btn secondary" href="/board" data-nav>← Back to Board</a>
      `;
    }
  }

  function draw() {
    const isViewer = store.user?.role === "viewer";
    const previewHref = `/preview.html?id=${encodeURIComponent(task.id)}&session=${encodeURIComponent(store.sessionId)}`;

    container.innerHTML = `
      <div class="page-head">
        <div>
          <a href="/board" data-nav class="mono" style="font-size:12px;">← Back to Board</a>
          <h1 style="margin-top:6px;">${esc(task.title)}</h1>
          <p class="mono">${esc(task.id)} · tenant=${esc(task.tenantId)} · status=${esc(task.status)} · priority=${esc(task.priority)}</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <a class="btn secondary sm" href="${esc(previewHref)}" target="_blank" rel="noopener noreferrer">
            Open Print Preview ↗
          </a>
          <button id="edit-task-btn" class="btn secondary sm" type="button" ${isViewer ? "disabled" : ""}>
            Edit Task
          </button>
          <button id="delete-task-btn" class="btn danger sm" type="button" ${isViewer ? "disabled" : ""}>
            Delete Task
          </button>
        </div>
      </div>

      <div id="detail-err" class="alert error" role="alert" hidden></div>

      <div class="detail-grid">
        <section class="panel">
          <h2 style="margin-top:0;font-size:16px;">Details &amp; Comments</h2>
          <p>${esc(task.description || "No description provided.")}</p>
          <dl style="display:grid;grid-template-columns:110px 1fr;gap:6px;font-size:13px;margin:14px 0;">
            <dt>Assignee</dt><dd class="mono">${esc(task.assignee)}</dd>
            <dt>Due Date</dt><dd class="mono">${esc(task.dueDate || "None")}</dd>
            <dt>Tags</dt><dd class="mono">${esc(task.tags.join(", ") || "None")}</dd>
          </dl>

          <hr style="border:0;border-top:1px solid var(--border);margin:16px 0;" />
          <h3 style="font-size:14px;">Comments (${comments.length})</h3>
          <div id="comment-list" style="display:grid;gap:8px;margin-bottom:12px;">
            ${
              comments.length === 0
                ? `<p style="font-size:13px;color:var(--muted);">No comments yet.</p>`
                : comments
                    .map(
                      (c) => `
                        <div style="padding:10px;border:1px solid var(--border);border-radius:var(--radius);">
                          <div class="mono" style="font-size:11px;color:var(--muted);">${esc(c.authorEmail)} · ${esc(c.createdAt)}</div>
                          <div style="margin-top:4px;font-size:13px;">${esc(c.body)}</div>
                        </div>
                      `,
                    )
                    .join("")
            }
          </div>

          <form id="comment-form">
            <div class="field">
              <label for="new-comment-input">Add Comment</label>
              <textarea id="new-comment-input" rows="2" placeholder="Write a comment..." ${isViewer ? "disabled" : ""}></textarea>
            </div>
            <button class="btn sm" type="submit" ${isViewer ? "disabled" : ""}>Post Comment</button>
          </form>
        </section>

        <aside style="display:grid;gap:16px;align-content:start;">
          <section class="panel">
            <h2 style="margin-top:0;font-size:15px;">Attachment</h2>
            ${
              task.attachment
                ? `
                  <p class="mono" style="font-size:12px;margin:4px 0;">${esc(task.attachment.name)} (${task.attachment.size} bytes)</p>
                  <pre style="font-size:11px;background:var(--bg);padding:8px;border:1px solid var(--border);overflow:auto;max-height:120px;">${esc(task.attachment.preview || "")}</pre>
                  <button id="download-att-btn" class="btn secondary sm" type="button">Download Preview</button>
                `
                : `<p style="font-size:13px;color:var(--muted);">No attachment uploaded.</p>`
            }
            <div class="field" style="margin-top:12px;margin-bottom:0;">
              <label for="replace-att-input">Upload / Replace File</label>
              <input id="replace-att-input" type="file" ${isViewer ? "disabled" : ""} />
            </div>
          </section>

          <section class="panel">
            <h2 style="margin-top:0;font-size:15px;">Preflight Widget (iframe)</h2>
            <iframe
              class="widget-frame"
              title="Task Preflight Health Widget"
              src="/iframe-widget.html?taskId=${encodeURIComponent(task.id)}"
            ></iframe>
          </section>
        </aside>
      </div>
    `;

    const errEl = container.querySelector("#detail-err");

    container.querySelector("#download-att-btn")?.addEventListener("click", () => {
      const safeExts = new Set(["txt", "json", "csv", "md", "log", "png", "jpg", "jpeg", "pdf"]);
      const rawName = String(task.attachment.name || "attachment.txt")
        .replace(/[\u0000-\u001f\u007f/\\]/g, "_")
        .trim()
        .slice(0, 120) || "attachment.txt";
      const dotIdx = rawName.lastIndexOf(".");
      const ext = dotIdx > 0 ? rawName.slice(dotIdx + 1).toLowerCase() : "";
      const safeName = safeExts.has(ext) ? rawName : `${rawName.slice(0, 116)}.txt`;
      const blob = new Blob([task.attachment.preview || ""], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    container.querySelector("#replace-att-input")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      let preview = "";
      try {
        preview = (await file.slice(0, 1024).text()).slice(0, 300);
      } catch {
        preview = "[binary file]";
      }
      try {
        const res = await apiFetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            attachment: {
              name: file.name,
              size: file.size,
              mimeType: file.type || "application/octet-stream",
              preview,
            },
          }),
        });
        task = res.task;
        ctx.toast(`Uploaded ${file.name}`);
        draw();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    container.querySelector("#comment-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      errEl.hidden = true;
      const input = container.querySelector("#new-comment-input");
      const text = input.value.trim();
      if (!text) return;
      try {
        const res = await apiFetch(`/api/tasks/${encodeURIComponent(task.id)}/comments`, {
          method: "POST",
          body: JSON.stringify({ body: text }),
        });
        comments.push(res.comment);
        ctx.toast("Comment posted");
        draw();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    container.querySelector("#delete-task-btn")?.addEventListener("click", async () => {
      if (!window.confirm(`Delete task "${task.title}"?`)) return;
      try {
        await apiFetch(`/api/tasks/${encodeURIComponent(task.id)}`, { method: "DELETE" });
        ctx.toast("Task deleted");
        ctx.navigate("/board");
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    container.querySelector("#edit-task-btn")?.addEventListener("click", () => {
      ctx.openModal(`
        <h2 id="modal-title" style="margin-top:0;">Edit Task</h2>
        <div id="edit-err" class="alert error" role="alert" hidden></div>
        <form id="edit-task-form">
          <div class="field">
            <label for="edit-title">Title</label>
            <input id="edit-title" type="text" value="${esc(task.title)}" required />
          </div>
          <div class="field">
            <label for="edit-desc">Description</label>
            <textarea id="edit-desc" rows="3">${esc(task.description)}</textarea>
          </div>
          <div class="field">
            <label for="edit-status">Status</label>
            <select id="edit-status">
              <option value="todo" ${task.status === "todo" ? "selected" : ""}>Todo</option>
              <option value="in_progress" ${task.status === "in_progress" ? "selected" : ""}>In Progress</option>
              <option value="review" ${task.status === "review" ? "selected" : ""}>Review</option>
              <option value="done" ${task.status === "done" ? "selected" : ""}>Done</option>
            </select>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
            <button type="button" class="btn secondary" id="edit-cancel">Cancel</button>
            <button type="submit" class="btn">Save Changes</button>
          </div>
        </form>
      `, (modalEl) => {
        modalEl.querySelector("#edit-cancel").addEventListener("click", ctx.closeModal);
        modalEl.querySelector("#edit-task-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const mErr = modalEl.querySelector("#edit-err");
          mErr.hidden = true;
          try {
            const res = await apiFetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
              method: "PATCH",
              body: JSON.stringify({
                title: modalEl.querySelector("#edit-title").value,
                description: modalEl.querySelector("#edit-desc").value,
                status: modalEl.querySelector("#edit-status").value,
              }),
            });
            task = res.task;
            ctx.closeModal();
            ctx.toast("Task updated");
            draw();
          } catch (err) {
            mErr.textContent = err.message;
            mErr.hidden = false;
          }
        });
      });
    });
  }

  await load();
}
