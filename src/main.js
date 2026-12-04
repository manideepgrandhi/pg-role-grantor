import { initTheme } from "./theme.js";
import { initWizard } from "./wizard.js";
initTheme();
initWizard();
// Deep links such as #more or #builder open the full builder.
const openMore = () => {
  if (/^#(more|builder)$/.test(location.hash))
    document.getElementById("more").open = true;
};
openMore();
window.addEventListener("hashchange", openMore);
