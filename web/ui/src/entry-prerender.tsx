// Build-time entry: renders the signed-out landing page to HTML (scripts/prerender.mjs).
// Keep the providers in step with main.tsx so hydration matches.
import { renderToString } from "react-dom/server";
import { OgThemeProvider } from "@og-ui/react";
import { ConfirmProvider } from "@/lib/confirm";
import { StreamerProvider } from "@/lib/streamer";
import { HomePage } from "@/pages/HomePage";

export function render(): string {
  return renderToString(
    <OgThemeProvider theme="clean" mode="light" density="comfortable">
      <StreamerProvider>
        <ConfirmProvider>
          <HomePage onSignIn={() => {}} />
        </ConfirmProvider>
      </StreamerProvider>
    </OgThemeProvider>
  );
}
