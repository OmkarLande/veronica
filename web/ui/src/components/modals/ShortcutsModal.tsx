import { OgDialog, OgKbd, OgSurface } from "@og-ui/react";
import { isAdmin } from "@/lib/access";
import { SHORTCUT_GROUPS } from "@/lib/shortcuts";

export function ShortcutsModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  return (
    <OgDialog open={open} onOpenChange={onOpenChange} title="Keyboard shortcuts" className="og-dialog--wide">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {SHORTCUT_GROUPS.filter((g) => isAdmin() || !g.admin).map((group) => (
          <OgSurface key={group.title} variant="inset" className="rounded-[var(--og-radius-md)] p-4 flex flex-col gap-3">
            <div className="font-mono text-xs uppercase tracking-[0.12em] text-muted">
              {group.title}
            </div>
            <div className="flex flex-col gap-2">
              {group.items.filter((i) => isAdmin() || !i.admin).map((item) => (
                <div key={item.label} className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-muted-fg">{item.label}</span>
                  <span className="inline-flex items-center gap-1 shrink-0">
                    {item.keys.map((k, idx) => (
                      <span key={k} className="inline-flex items-center gap-1">
                        {idx > 0 && <span className="text-muted text-xs">then</span>}
                        <OgKbd>{k}</OgKbd>
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </OgSurface>
        ))}
      </div>
    </OgDialog>
  );
}
