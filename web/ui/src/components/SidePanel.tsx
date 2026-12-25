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
  onClick,
  onPointerDown,
  ...props
}: Omit<OgDialogProps, "drawer"> & { size?: "lg" | "wide"; isForm?: boolean }) {
  const pressedBackdrop = React.useRef(false);
  return (
    <OgDialog
      {...props}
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
