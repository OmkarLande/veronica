export interface ShortcutDef {
  keys: string[];
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutDef[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "Global",
    items: [
      { keys: ["Ctrl/⌘", "K"], label: "Open quick search & command palette" },
      { keys: ["/"], label: "Open quick search" },
      { keys: ["Shift+S"], label: "Toggle Streamer Mode (mask IPs, domains & secrets)" },
      { keys: ["?"], label: "Show keyboard shortcuts" },
      { keys: ["Esc"], label: "Close modal or palette" },
    ],
  },
  {
    title: "Current Page",
    items: [
      { keys: ["F"], label: "Focus listing search / filter input" },
      { keys: ["N"], label: "Create new item (Project / DB / Server / Folder)" },
      { keys: ["R"], label: "Refresh current view" },
    ],
  },
  {
    title: "Storage page",
    items: [
      { keys: ["U"], label: "Upload files" },
      { keys: ["A"], label: "Select / deselect all" },
      { keys: ["Delete"], label: "Delete selected (also X)" },
      { keys: ["Backspace"], label: "Up one folder" },
      { keys: ["Alt", "←"], label: "Go back (folder / viewer)" },
      { keys: ["Alt", "→"], label: "Go forward (folder / viewer)" },
      { keys: ["Esc"], label: "Clear selection" },
    ],
  },
  {
    title: "Go To (press G, then…)",
    items: [
      { keys: ["G", "H"], label: "Home page (product & architecture)" },
      { keys: ["G", "O"], label: "Overview" },
      { keys: ["G", "P"], label: "Projects" },
      { keys: ["G", "V"], label: "Services" },
      { keys: ["G", "D"], label: "Databases" },
      { keys: ["G", "E"], label: "Vercel" },
      { keys: ["G", "R"], label: "Render" },
      { keys: ["G", "T"], label: "Storage" },
      { keys: ["G", "C"], label: "Containers" },
      { keys: ["G", "S"], label: "Servers" },
      { keys: ["G", "A"], label: "Audit log" },
      { keys: ["G", ","], label: "Settings" },
    ],
  },
  {
    title: "Create (press C, then…)",
    items: [
      { keys: ["C", "P"], label: "New project" },
      { keys: ["C", "D"], label: "Add database connection" },
      { keys: ["C", "S"], label: "Add server" },
    ],
  },
];

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  if (target.closest(".cm-editor")) return true;
  return false;
}
