/** The menu closes before its item's dialog does, so the button that opened the menu stands in for the item. */
const openerOf = (el: Element | null) => {
  const menu = el?.closest("[popover]");
  return menu ? document.querySelector(`[popovertarget="${CSS.escape(menu.id)}"]`) : el;
};

/**
 * Puts focus back where it was when a dialog or panel goes away. The browser only does that for
 * dialog.close(), and React removes most of ours while they are still open. Call once.
 */
export function returnFocus() {
  const openers = new Map<Element, Element | null>();
  let last: Element | null = null;

  const lost = () => !document.activeElement || document.activeElement === document.body;
  const restore = (dialog: Element) => {
    const opener = openers.get(dialog);
    if (opener === undefined) return;
    openers.delete(dialog);
    if (lost() && opener instanceof HTMLElement) opener.focus();
  };

  document.addEventListener("focusin", (e) => {
    const target = e.target as Element;
    const dialog = target.closest("dialog");
    if (dialog && !openers.has(dialog)) openers.set(dialog, openerOf(last));
    last = target;
  });
  document.addEventListener("close", (e) => {
    const dialog = e.target as HTMLElement;
    if (dialog instanceof HTMLDialogElement && !dialog.open) restore(dialog);
  }, true);
  new MutationObserver(() => {
    // Newest first: when two close at once, the last one's opener may have gone with the other.
    const gone = [...openers.keys()].filter((dialog) => !dialog.isConnected).reverse();
    gone.forEach(restore);
    // A deleted row takes its button with it.
    if (gone.length && lost()) document.querySelector("main")?.focus();
  }).observe(document.body, { childList: true, subtree: true });
}
