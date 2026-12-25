import * as React from "react";
import { OgDialog, type OgDialogProps } from "@og-ui/react";
import { cn } from "../lib/utils";

/**
 * Right-hand panel for long forms and large data; short questions stay in a dialog.
 * Put the buttons in `footer` so they stay in view, and give a form's submit button `form="<form id>"`.
 * Long read-only content needs a `tabIndex={0}` element so the keyboard can scroll it.
 */
export function SidePanel({
  size = "lg",
  isForm,
  className,
  open,
  onOpenChange,
  onClick,
  onPointerDown,
  ...props
}: Omit<OgDialogProps, "drawer"> & { size?: "lg" | "wide"; isForm?: boolean }) {
  const pressedBackdrop = React.useRef(false);
  const dialog = React.useRef<HTMLDialogElement>(null);
  // The back gesture can close every open dialog at once, without asking. A form comes back when
  // the one above it reports that, so only the top one asks what to do.
  React.useEffect(() => {
    if (!isForm || !open) return;
    const onClose = (e: Event) => {
      const el = dialog.current;
      if (el && e.target !== el && !el.open) el.showModal();
    };
    document.addEventListener("close", onClose, true);
    return () => document.removeEventListener("close", onClose, true);
  }, [isForm, open]);
  return (
    <OgDialog
      {...props}
      ref={dialog}
      open={open}
      onOpenChange={(o) => {
        const el = dialog.current;
        if (isForm && open && !o && el) {
          if (el.open) return; // already back, see above
          el.showModal(); // stays until the parent decides
        }
        onOpenChange?.(o);
      }}
      drawer
      className={cn(`og-dialog--${size}`, className)}
      onPointerDown={(e: React.PointerEvent<HTMLDialogElement>) => {
        onPointerDown?.(e);
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e: React.MouseEvent<HTMLDialogElement>) => {
        onClick?.(e);
        // OG UI closes on a backdrop click. That would throw away what was typed in a form,
        // and it also fires when a text selection ends outside the panel.
        if (e.target === e.currentTarget && (isForm || !pressedBackdrop.current)) e.stopPropagation();
        pressedBackdrop.current = false;
      }}
    />
  );
}
