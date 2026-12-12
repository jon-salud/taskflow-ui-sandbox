const params = new URLSearchParams(window.location.search);
const id = params.get("id") || "";
const sessionId = params.get("session") || sessionStorage.getItem("tf-ui.sessionId") || "default-public";
const bodyEl = document.getElementById("preview-body");
const metaEl = document.getElementById("preview-meta");

document.getElementById("print-btn")?.addEventListener("click", () => {
  window.print();
});

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

fetch("/api/tasks/" + encodeURIComponent(id), {
  credentials: "same-origin",
  headers: { "X-Session-Id": sessionId },
})
  .then(async (res) => {
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
  })
  .then((data) => {
    const t = data.task;
    metaEl.textContent = t.id + " · tenant=" + t.tenantId + " · session=" + sessionId;
    bodyEl.innerHTML =
      '<h2 style="margin-top:0;">' + esc(t.title) + "</h2>" +
      "<p>" + esc(t.description || "No description provided.") + "</p>" +
      '<dl style="display:grid;grid-template-columns:120px 1fr;gap:8px;font-size:13px;">' +
      '<dt>Status</dt><dd class="mono">' + esc(t.status) + "</dd>" +
      '<dt>Priority</dt><dd class="mono">' + esc(t.priority) + "</dd>" +
      '<dt>Assignee</dt><dd class="mono">' + esc(t.assignee) + "</dd>" +
      '<dt>Due Date</dt><dd class="mono">' + esc(t.dueDate || "None") + "</dd>" +
      '<dt>Tags</dt><dd class="mono">' + esc((t.tags || []).join(", ") || "None") + "</dd>" +
      "</dl>";
  })
  .catch((err) => {
    metaEl.textContent = "Unable to load preview";
    bodyEl.innerHTML = '<div class="alert error">Failed to load task: ' + esc(err.message) + "</div>";
  });
