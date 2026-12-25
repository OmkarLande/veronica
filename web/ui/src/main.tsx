import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { OgThemeProvider } from "@og-ui/react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ConfirmProvider } from "@/lib/confirm";
import { StreamerProvider } from "@/lib/streamer";
import { prerendered } from "@/lib/prerender";
import { returnFocus } from "@/lib/returnFocus";
import { storage } from "@/lib/utils";
import { App, preloadFirstPage } from "./App";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";

const VALID_THEMES = new Set([
  "clean",
  "glass",
  "liquid-glass",
  "neumorphism",
  "clay",
  "brutal",
  "aurora",
]);

const rawTheme = storage.get<string>("veronica.theme", "clean");
const savedTheme = VALID_THEMES.has(rawTheme) ? rawTheme : "clean";
const savedMode = storage.get<"light" | "dark" | "auto">("veronica.mode", "light");
const savedDensity = storage.get<"comfortable" | "compact">("veronica.density", "comfortable");
document.documentElement.setAttribute("data-og-theme", savedTheme);
document.documentElement.setAttribute("data-og-density", savedDensity);
if (savedMode === "auto") {
  document.documentElement.removeAttribute("data-og-mode");
} else {
  document.documentElement.setAttribute("data-og-mode", savedMode);
}

returnFocus();

const app = (
  <StrictMode>
    <OgThemeProvider theme={savedTheme} mode={savedMode} density={savedDensity}>
      <ErrorBoundary fullScreen>
        <StreamerProvider>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </StreamerProvider>
      </ErrorBoundary>
    </OgThemeProvider>
  </StrictMode>
);
const rootEl = document.getElementById("root")!;
const firstPage = preloadFirstPage();
// Hydrating before the landing page's code is here would replace its HTML with a fallback.
// If the landing chunk fails to load, keep the static HTML intact instead of wiping it.
if (prerendered) {
  void firstPage.then((ok) => {
    if (ok) hydrateRoot(rootEl, app);
    else
      rootEl.addEventListener("click", (e) => {
        if ((e.target as Element).closest("button")) location.reload(); // its buttons do nothing without the chunk
      });
  });
} else {
  createRoot(rootEl).render(app);
}
