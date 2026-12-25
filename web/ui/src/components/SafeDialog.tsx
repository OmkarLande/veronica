import { useRef, type ComponentProps, type MouseEvent } from "react";
import { OgDialog } from "@og-ui/react";
import { keepOpen, useEscape } from "@/lib/escape";

/** OgDialog that can't be lost by accident: nothing closes it while `busy`; a `sticky` one closes only with its own buttons. */
export function SafeDialog({
  busy = false,
  sticky = false,
  open,
  onOpenChange,
  ...props
}: Omit<ComponentProps<typeof OgDialog>, "ref"> & { busy?: boolean; sticky?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const locked = !!open && (busy || sticky);
  useEscape(locked ? () => {} : null);

  return (
    <OgDialog
      {...props}
      ref={ref}
      open={open}
      onOpenChange={(o) => {
        // The back gesture can force it closed while React still has it open
        if (!o && locked) keepOpen(ref.current);
        else onOpenChange?.(o);
      }}
      onCancel={(e) => {
        if (locked) e.preventDefault();
      }}
      onClickCapture={(e: MouseEvent<HTMLDialogElement>) => {
        const button = (e.target as Element).closest("[data-og-close]");
        if (!locked || (!button && e.target !== e.currentTarget)) return;
        e.stopPropagation(); // OG UI closes on these buttons and on the backdrop
        if (button && !busy) onOpenChange?.(false);
      }}
    />
  );
}
