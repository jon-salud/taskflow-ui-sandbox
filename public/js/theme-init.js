try {
  const t = localStorage.getItem("tf-ui.theme");
  document.documentElement.dataset.theme = t === "light" ? "light" : "dark";
} catch {
  document.documentElement.dataset.theme = "dark";
}
