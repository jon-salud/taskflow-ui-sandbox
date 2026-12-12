const params = new URLSearchParams(window.location.search);
const taskId = params.get("taskId") || "unknown";
document.getElementById("widget-task-id").textContent = "task_id=" + taskId;

document.getElementById("run-preflight-btn").addEventListener("click", async () => {
  const statusEl = document.getElementById("preflight-status");
  statusEl.textContent = "Running preflight check...";
  try {
    const res = await fetch("/api/health");
    if (res.ok) {
      statusEl.textContent = "Preflight passed for " + taskId + " (sandbox healthy)";
      statusEl.style.color = "var(--accent)";
      window.parent.postMessage({ type: "preflight-complete", taskId }, window.location.origin);
    } else {
      statusEl.textContent = "Preflight failed (" + res.status + ")";
      statusEl.style.color = "var(--danger)";
    }
  } catch {
    statusEl.textContent = "Preflight network error";
    statusEl.style.color = "var(--danger)";
  }
});
