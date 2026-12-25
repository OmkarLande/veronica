/** The menu closes before its item's dialog does, so the button that opened the menu stands in for the item. */
const openerOf = (el: Element | null) => {
  const menu = el?.closest("[popover]");
  return menu?.id ? document.querySelector(`[popovertarget="${CSS.escape(menu.id)}"]`) : el;
};

/**
 * Puts focus back where it was when a dialog or panel goes away. The browser only does that for
 * dialog.close(), and React removes most of ours while they are still open. Call once.
 */
export function returnFocus() {
  const openers = new Map<Element, Element | null>();
  let last: Element | null = null;

  const lost = () => !document.activeElement || document.activeElement === document.body;
  const focus = (el?: Element | null) => (el as HTMLElement | null | undefined)?.focus();

  /** Newest first: when two close at once, the last one's opener may have gone with the other. */
  const restore = (dialogs: Element[]) => {
    const back = dialogs.map((d) => openers.get(d));
    dialogs.forEach((d) => openers.delete(d));
    if (!openers.size) observer.disconnect();
    for (const el of back) if (lost()) focus(el);
    // The opener can be gone (a deleted row) or disabled. Behind an open dialog, main can't take focus.
    if (!lost()) return;
    const top = [...openers.keys()].filter((d) => (d as HTMLDialogElement).open).pop();
    if (top) focus(top.querySelector("[data-og-close]"));
    else if (back.some(Boolean)) focus(document.querySelector("main"));
  };
  const observer = new MutationObserver(() => {
    const gone = [...openers.keys()].filter((d) => !d.isConnected).reverse();
    if (gone.length) restore(gone);
  });

  // Safari doesn't focus a clicked button, and a click on nothing leaves no opener.
  document.addEventListener("pointerdown", (e) => {
    last = (e.target as Element).closest("a[href], button, input, select, textarea, [tabindex]");
  }, true);
  document.addEventListener("focusin", (e) => {
    const target = e.target as Element;
    const dialog = target.closest("dialog");
    if (dialog && !openers.has(dialog)) {
      if (!openers.size) observer.observe(document.body, { childList: true, subtree: true });
      openers.set(dialog, openerOf(last));
    }
    last = target;
  });
  document.addEventListener("close", (e) => {
    const dialog = e.target as HTMLDialogElement;
    if (openers.has(dialog) && !dialog.open) restore([dialog]);
  }, true);
}
