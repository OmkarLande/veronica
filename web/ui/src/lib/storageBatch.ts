/** What a bulk action works on: the selected items that are in view, not those a search or filter hides. */
export const visiblePicked = (visible: string[], selected: Set<string>) => visible.filter((k) => selected.has(k));

/** Ties a request to one account, so a batch stays in its bucket if the choice changes. Empty is the server's default. */
export const pinAccount = (path: string, account: string) =>
  `${path}${path.includes("?") ? "&" : "?"}account=${encodeURIComponent(account)}`;
