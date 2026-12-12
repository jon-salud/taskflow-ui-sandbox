import { apiFetch } from "../api.js";
import { esc, store } from "../state.js";

const ASSIGNEE_OPTIONS = [
  "alice@acme.test",
  "admin@acme.test",
  "viewer@acme.test",
  "bob@globex.test",
];

export function renderWizard(container, ctx) {
  let step = 1;
  const draft = {
    title: "",
    description: "",
    assignee: store.user?.email || "alice@acme.test",
    dueDate: "",
    priority: "medium",
    tags: [],
    attachment: null,
  };

  function render() {
    const isViewer = store.user?.role === "viewer";

    container.innerHTML = `
      <section class="panel" style="max-width:680px;margin:0 auto;">
        <div class="page-head">
          <div>
            <h1>New Task Wizard</h1>
            <p>Step ${step} of 3 — ARIA combobox, date input, tag chips, and file upload.</p>
          </div>
        </div>

        <div class="stepper" aria-label="Wizard progress">
          <span class="step-pill ${step === 1 ? "active" : ""}">1. Details</span>
          <span class="step-pill ${step === 2 ? "active" : ""}">2. Tags &amp; File</span>
          <span class="step-pill ${step === 3 ? "active" : ""}">3. Review</span>
        </div>

        ${isViewer ? `<div class="alert warning">Viewer role is read-only; submission will return 403.</div>` : ""}
        <div id="wiz-err" class="alert error" role="alert" hidden></div>

        ${
          step === 1
            ? `
              <div class="field">
                <label for="wiz-title">Task Title</label>
                <input id="wiz-title" type="text" value="${esc(draft.title)}" placeholder="e.g. Stabilize checkout modal" />
              </div>

              <div class="field">
                <label for="wiz-desc">Description</label>
                <textarea id="wiz-desc" rows="3">${esc(draft.description)}</textarea>
              </div>

              <div class="field combobox-wrap">
                <label for="wiz-assignee">Assignee</label>
                <input
                  id="wiz-assignee"
                  type="text"
                  role="combobox"
                  aria-expanded="false"
                  aria-autocomplete="list"
                  aria-controls="assignee-listbox"
                  value="${esc(draft.assignee)}"
                />
                <ul id="assignee-listbox" class="listbox" role="listbox" hidden>
                  ${ASSIGNEE_OPTIONS.map(
                    (opt) =>
                      `<li role="option" aria-selected="${opt === draft.assignee}" data-value="${esc(opt)}">${esc(opt)}</li>`,
                  ).join("")}
                </ul>
              </div>

              <div class="field">
                <label for="wiz-due">Due Date</label>
                <input id="wiz-due" type="date" value="${esc(draft.dueDate)}" />
              </div>

              <fieldset style="border:1px solid var(--border);border-radius:var(--radius);padding:10px 12px;margin-bottom:16px;">
                <legend class="mono" style="font-size:12px;color:var(--muted);">Priority</legend>
                <div style="display:flex;gap:16px;flex-wrap:wrap;">
                  ${["low", "medium", "high", "urgent"]
                    .map(
                      (p) => `
                        <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;">
                          <input type="radio" name="wiz-priority" value="${p}" ${draft.priority === p ? "checked" : ""} />
                          ${p}
                        </label>
                      `,
                    )
                    .join("")}
                </div>
              </fieldset>

              <div style="display:flex;justify-content:flex-end;">
                <button id="wiz-next-1" class="btn" type="button">Next: Tags &amp; File →</button>
              </div>
            `
            : step === 2
              ? `
                <div class="field">
                  <label for="wiz-tag-input">Add Tag</label>
                  <div style="display:flex;gap:8px;">
                    <input id="wiz-tag-input" type="text" placeholder="e.g. e2e" />
                    <button id="wiz-add-tag" class="btn secondary" type="button">Add Tag</button>
                  </div>
                  <div class="chip-list" id="wiz-chips">
                    ${draft.tags
                      .map(
                        (tg, idx) => `
                          <span class="chip">
                            ${esc(tg)}
                            <button type="button" class="btn secondary sm remove-tag" data-idx="${idx}" aria-label="Remove tag ${esc(tg)}">×</button>
                          </span>
                        `,
                      )
                      .join("")}
                  </div>
                </div>

                <div class="field">
                  <label for="wiz-file">Attachment (optional)</label>
                  <input id="wiz-file" type="file" />
                  ${
                    draft.attachment
                      ? `<p class="mono" style="font-size:12px;color:var(--accent);margin:6px 0 0;">Attached: ${esc(draft.attachment.name)} (${draft.attachment.size} bytes)</p>`
                      : ""
                  }
                </div>

                <div style="display:flex;justify-content:space-between;margin-top:18px;">
                  <button id="wiz-back-2" class="btn secondary" type="button">← Back</button>
                  <button id="wiz-next-2" class="btn" type="button">Next: Review →</button>
                </div>
              `
              : `
                <dl style="display:grid;grid-template-columns:130px 1fr;gap:8px;font-size:14px;">
                  <dt>Title</dt><dd>${esc(draft.title)}</dd>
                  <dt>Description</dt><dd>${esc(draft.description || "—")}</dd>
                  <dt>Assignee</dt><dd class="mono">${esc(draft.assignee)}</dd>
                  <dt>Due Date</dt><dd class="mono">${esc(draft.dueDate || "—")}</dd>
                  <dt>Priority</dt><dd class="mono">${esc(draft.priority)}</dd>
                  <dt>Tags</dt><dd class="mono">${esc(draft.tags.join(", ") || "None")}</dd>
                  <dt>Attachment</dt><dd class="mono">${esc(draft.attachment ? draft.attachment.name : "None")}</dd>
                </dl>

                <div style="display:flex;justify-content:space-between;margin-top:20px;">
                  <button id="wiz-back-3" class="btn secondary" type="button">← Back</button>
                  <button id="wiz-submit" class="btn" type="button">Create Task</button>
                </div>
              `
        }
      </section>
    `;

    const errEl = container.querySelector("#wiz-err");

    if (step === 1) {
      const combo = container.querySelector("#wiz-assignee");
      const listbox = container.querySelector("#assignee-listbox");

      function openList() {
        listbox.hidden = false;
        combo.setAttribute("aria-expanded", "true");
      }
      function closeList() {
        listbox.hidden = true;
        combo.setAttribute("aria-expanded", "false");
      }

      combo.addEventListener("focus", openList);
      combo.addEventListener("input", () => {
        draft.assignee = combo.value;
        openList();
        const q = combo.value.toLowerCase();
        listbox.querySelectorAll("[role='option']").forEach((opt) => {
          opt.hidden = q ? !opt.dataset.value.toLowerCase().includes(q) : false;
        });
      });

      listbox.querySelectorAll("[role='option']").forEach((opt) => {
        opt.addEventListener("mousedown", (e) => {
          e.preventDefault();
          draft.assignee = opt.dataset.value;
          combo.value = draft.assignee;
          closeList();
        });
      });

      combo.addEventListener("blur", () => setTimeout(closeList, 150));

      container.querySelector("#wiz-next-1").addEventListener("click", () => {
        draft.title = container.querySelector("#wiz-title").value.trim();
        draft.description = container.querySelector("#wiz-desc").value.trim();
        draft.assignee = combo.value.trim() || "alice@acme.test";
        draft.dueDate = container.querySelector("#wiz-due").value;
        draft.priority = container.querySelector("input[name='wiz-priority']:checked")?.value || "medium";

        if (draft.title.length < 3) {
          errEl.textContent = "Task title must be at least 3 characters.";
          errEl.hidden = false;
          return;
        }
        step = 2;
        render();
      });
    } else if (step === 2) {
      container.querySelector("#wiz-add-tag").addEventListener("click", () => {
        const val = container.querySelector("#wiz-tag-input").value.trim();
        if (val && !draft.tags.includes(val) && draft.tags.length < 6) {
          draft.tags.push(val);
          render();
        }
      });

      container.querySelectorAll(".remove-tag").forEach((btn) => {
        btn.addEventListener("click", () => {
          draft.tags.splice(Number(btn.dataset.idx), 1);
          render();
        });
      });

      container.querySelector("#wiz-file").addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        let preview = "";
        try {
          preview = (await file.slice(0, 1024).text()).slice(0, 300);
        } catch {
          preview = "[binary file]";
        }
        draft.attachment = {
          name: file.name,
          size: file.size,
          mimeType: file.type || "application/octet-stream",
          preview,
        };
        render();
      });

      container.querySelector("#wiz-back-2").addEventListener("click", () => {
        step = 1;
        render();
      });
      container.querySelector("#wiz-next-2").addEventListener("click", () => {
        step = 3;
        render();
      });
    } else {
      container.querySelector("#wiz-back-3").addEventListener("click", () => {
        step = 2;
        render();
      });
      container.querySelector("#wiz-submit").addEventListener("click", async () => {
        errEl.hidden = true;
        try {
          const res = await apiFetch("/api/tasks", {
            method: "POST",
            body: JSON.stringify({ ...draft, status: "todo" }),
          });
          ctx.toast(`Created "${res.task.title}"`);
          ctx.navigate(`/tasks/${encodeURIComponent(res.task.id)}`);
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      });
    }
  }

  render();
}
