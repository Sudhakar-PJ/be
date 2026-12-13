// Runs before the first paint so a saved theme never flashes the other one.
// Mirrors readPreference() in src/lib/theme.ts; initTheme() takes over once the app loads.
(function () {
  var stored = null;
  try {
    stored = localStorage.getItem("docket-theme");
  } catch (e) {
    // storage blocked: follow the system
  }
  var dark =
    stored === "dark" ||
    (stored !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
})();
