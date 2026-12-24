import * as React from "react";
import { OgDialog, type OgDialogProps } from "@og-ui/react";
import { cn } from "../lib/utils";

/**
 * Right-hand panel for long forms and large data; short questions stay in a dialog.
 * Put the buttons in `footer` so they stay in view, and give a form's submit button `form="<form id>"`.
 */
export function SidePanel({
  size = "lg",
  isForm,
  className,
  onClick,
  ...props
}: Omit<OgDialogProps, "drawer"> & { size?: "lg" | "wide"; isForm?: boolean }) {
  return (
    <OgDialog
      {...props}
      drawer
      className={cn(`og-dialog--${size}`, className)}
      onClick={(e: React.MouseEvent<HTMLDialogElement>) => {
        onClick?.(e);
        // OG UI closes on a backdrop click, which would throw away what was typed
        if (isForm && e.target === e.currentTarget) e.stopPropagation();
      }}
    />
  );
}
