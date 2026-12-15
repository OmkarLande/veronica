// The landing page is rendered to HTML at build time (scripts/prerender.mjs). When the browser keeps that
// HTML (a signed-out visitor on the home route, see web/static/boot.js), React hydrates it instead of
// drawing the "Initializing" card first, and the entrance animation is skipped so nothing flickers.
export const prerendered =
  typeof document !== "undefined" && document.getElementById("root")?.firstElementChild != null;

let pending = prerendered;
/** True until the first auth check finishes: keep showing the prerendered landing page meanwhile. */
export const showPrerenderWhileChecking = () => pending;
export const prerenderSettled = () => {
  pending = false;
};
