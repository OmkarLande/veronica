// Loaded async from <head>, because boot.js has to wait for the stylesheet. Fetches the landing
// page's code early, unless the visitor is headed for the dashboard (the same test as in boot.js).
(function () {
  try {
    if (localStorage.getItem("veronica.signedIn") === "true") return;
  } catch (e) {}
  if (!/^(#\/?|#\/home)?$/.test(location.hash.split("?")[0])) return;
  document.currentScript.dataset.files.split(",").forEach(function (href) {
    var link = document.createElement("link");
    link.rel = "modulepreload";
    link.crossOrigin = "";
    link.href = href;
    document.head.appendChild(link);
  });
})();
