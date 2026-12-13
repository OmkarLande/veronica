import { useEffect, type RefObject } from "react";
import gsap from "gsap";

/**
 * Animates cards, stats, tables, and headers on route navigation using GSAP.
 * Clears transform/opacity on completion so backdrop-filter and fixed children stay sharp.
 */
export function useRouteMotion(containerRef: RefObject<HTMLElement | null>, routeKey: string) {
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      const targets = Array.from(
        root.querySelectorAll<HTMLElement>(":scope > div > div:first-child, .og-card, .og-stat, .og-table-wrap, .og-surface")
      ).filter((el) => !el.closest(".og-card")?.contains(el) || el.classList.contains("og-card") || el.classList.contains("og-stat"));

      const unique = Array.from(new Set(targets)).slice(0, 18);
      if (!unique.length) return;

      gsap.fromTo(
        unique,
        { y: 12, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.36,
          stagger: 0.04,
          ease: "power3.out",
          clearProps: "transform,opacity",
          overwrite: "auto",
        }
      );
    });

    return () => mm.revert();
  }, [containerRef, routeKey]);
}

/** Quick tactile pop for interactive toggles (no-op under reduced motion). */
export function pulseElement(el: Element | null) {
  if (!el || typeof window === "undefined") return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  gsap.fromTo(
    el,
    { scale: 0.94 },
    { scale: 1, duration: 0.32, ease: "back.out(2.4)", clearProps: "transform", overwrite: "auto" }
  );
}
