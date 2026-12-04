// Light / dark / auto switch. The choice is stored under the shared
// "mg-theme" key, so it carries across all of Manideep's sites on this origin.
const KEY = "mg-theme";
const root = document.documentElement;
const media = window.matchMedia?.("(prefers-color-scheme: dark)");
const read = () => {
  try {
    const p = localStorage.getItem(KEY);
    return p === "light" || p === "dark" ? p : "auto";
  } catch {
    return "auto";
  }
};
function apply(pref, save) {
  if (save)
    try {
      localStorage.setItem(KEY, pref);
    } catch {}
  const dark = pref === "dark" || (pref === "auto" && Boolean(media?.matches));
  root.setAttribute("data-theme", dark ? "dark" : "light");
  root.setAttribute("data-theme-pref", pref);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", dark ? "#0f141b" : "#f7f8fa");
  document
    .querySelectorAll("[data-theme-choice]")
    .forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.themeChoice === pref)),
    );
}
export function initTheme() {
  apply(read(), false);
  document
    .querySelectorAll("[data-theme-choice]")
    .forEach((b) =>
      b.addEventListener("click", () => apply(b.dataset.themeChoice, true)),
    );
  media?.addEventListener?.("change", () => {
    if (read() === "auto") apply("auto", false);
  });
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) apply(read(), false);
  });
}
