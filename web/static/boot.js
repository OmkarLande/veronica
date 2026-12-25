// Runs before first paint. Applies the saved theme, and drops the prerendered landing page
// (web/ui/scripts/prerender.mjs) when the visitor was signed in or is not on the home route.
(function () {
  function get(k) {
    try {
      return JSON.parse(localStorage.getItem(k));
    } catch (e) {
      return null;
    }
  }
  var d = document.documentElement;
  var theme = get("veronica.theme"), mode = get("veronica.mode"), density = get("veronica.density");
  if (theme) d.setAttribute("data-og-theme", theme);
  if (density) d.setAttribute("data-og-density", density);
  if (mode === "auto") d.removeAttribute("data-og-mode");
  else if (mode) d.setAttribute("data-og-mode", mode);

  // Absolute canonical for whichever domain this install runs on (index.html can only say "/").
  var canon = document.querySelector('link[rel="canonical"]');
  if (canon) canon.setAttribute("href", canon.href);

  var h = location.hash.split("?")[0];
  var home = h === "" || h === "#" || h === "#/" || h === "#/home";
  var root = document.getElementById("root");
  if (root && (!home || get("veronica.signedIn"))) {
    root.textContent = "";
  } else if (root && root.firstElementChild) {
    var meta = document.querySelector('meta[name="veronica-landing-preload"]');
    var list = meta ? meta.getAttribute("content") : "";
    if (list) {
      var urls = list.split(",");
      for (var i = 0; i < urls.length; i++) {
        if (!urls[i]) continue;
        var link = document.createElement("link");
        link.rel = "modulepreload";
        link.crossOrigin = "";
        link.href = urls[i];
        document.head.appendChild(link);
      }
    }
  }
})();
