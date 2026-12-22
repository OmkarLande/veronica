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

/** While dirty, going to another page (Back, a link, an edited address) calls ask() and stays here; a reload gets the browser's own question. */
export function useLeaveGuard(dirty: boolean, ask: () => void) {
  const latest = useRef(ask);
  latest.current = ask;
  useEffect(() => {
    if (!dirty) return;
    const here = location.hash;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    // popstate comes before the hashchange App listens to, so App sees the old address again.
    const onPop = () => {
      if (location.hash === here) return;
      history.pushState(null, "", here);
      latest.current();
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("popstate", onPop);
    };
  }, [dirty]);
}
