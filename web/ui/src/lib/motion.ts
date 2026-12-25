import { useEffect, type RefObject } from "react";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Fades elements in one after the other (no-op under reduced motion). Returns the cleanup.
 * Uses the browser's own animations: they leave no inline transform behind, which would blur
 * backdrop-filter and trap fixed children.
 */
export function fadeIn(els: Element[]) {
  if (reducedMotion()) return;
  const running = els.map((el, i) =>
    el.animate([{ transform: "translateY(12px)", opacity: 0 }, { transform: "none", opacity: 1 }], {
      duration: 360,
      delay: Math.min(i, 5) * 40, // capped, so lower cards aren't held back
      easing: "cubic-bezier(0.165, 0.84, 0.44, 1)",
      fill: "backwards",
    })
  );
  return () => running.forEach((a) => a.cancel());
}

/** Fades cards, stats, tables, and headers in on route navigation. */
export function useRouteMotion(containerRef: RefObject<HTMLElement | null>, routeKey: string) {
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const targets = Array.from(
      root.querySelectorAll<HTMLElement>(":scope > div > div:first-child, .og-card, .og-stat, .og-table-wrap, .og-surface")
    )
      .filter((el) => !el.closest(".og-card")?.contains(el) || el.classList.contains("og-card") || el.classList.contains("og-stat"))
      .slice(0, 18);

    return fadeIn(targets);
  }, [containerRef, routeKey]);
}

/** Quick tactile pop for interactive toggles (no-op under reduced motion). */
export function pulseElement(el: Element | null) {
  if (!el || reducedMotion()) return;
  el.animate([{ transform: "scale(0.94)" }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(0.34, 1.8, 0.64, 1)" });
}

export const EASE_SPRING = "cubic-bezier(0.34, 1.56, 0.64, 1)";

/** element.animate, or nothing under reduced motion. */
export function animate(el: Element | null, frames: PropertyIndexedKeyframes, options: KeyframeAnimationOptions): Animation[] {
  if (!el || reducedMotion()) return [];
  return [el.animate(frames, { easing: "cubic-bezier(0.215, 0.61, 0.355, 1)", fill: "backwards", ...options })];
}

export const cancelAll = (running: Animation[]) => running.forEach((a) => a.cancel());
