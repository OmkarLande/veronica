import { OgDialog, OgKbd, OgSurface } from "@og-ui/react";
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
        {SHORTCUT_GROUPS.map((group) => (
          <OgSurface key={group.title} variant="inset" className="rounded-[var(--og-radius-md)] p-3.5">
            <div className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted mb-2.5">
              {group.title}
            </div>
            <div className="space-y-2">
              {group.items.map((item) => (
                <div key={item.label} className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-muted-fg">{item.label}</span>
                  <span className="inline-flex items-center gap-1 shrink-0">
                    {item.keys.map((k, idx) => (
                      <span key={k} className="inline-flex items-center gap-1">
                        {idx > 0 && <span className="text-muted text-[10px]">then</span>}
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
