import { useEffect, useRef, type MouseEvent, type SyntheticEvent } from "react";

/**
 * Handles Escape in place of the browser. When it's pressed again without a click in
 * between, Chrome closes every open dialog at once and doesn't let onCancel stop it.
 */
export function useEscape(onEscape: (() => void) | null) {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || !latest.current) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);
}

/** OgDialog props that ask close() first, however the dialog is dismissed. Use with useEscape. */
export const askBeforeClose = (close: () => void) => ({
  onOpenChange: (open: boolean) => {
    if (!open) close();
  },
  onCancel: (e: SyntheticEvent) => {
    e.preventDefault(); // the back gesture; useEscape handles the key
    close();
  },
  onClickCapture: (e: MouseEvent) => {
    if (!(e.target as Element).closest("[data-og-close]")) return;
    e.stopPropagation(); // OG UI would close it before we can ask
    close();
  },
});

/** The back gesture closes a dialog without asking; this brings it back around el. */
export function keepOpen(el: Element | null) {
  const dialog = el?.closest("dialog");
  if (dialog && !dialog.open) dialog.showModal();
}
