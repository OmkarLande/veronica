import * as React from "react";
import { MoreHorizontal } from "lucide-react";
import { OgButton, OgMenu } from "@og-ui/react";

/** Holds secondary actions as OgMenuItem children; put OgMenuSeparator before a destructive one. */
export function MoreMenu({ label, size, children }: { label: string; size?: "sm"; children: React.ReactNode }) {
  return (
    <OgMenu
      label={label}
      // Close first: focus is then back on the trigger when an item opens a dialog, and the dialog returns it there
      onClickCapture={(e) => (e.target as Element).closest('[role="menuitem"]') && e.currentTarget.hidePopover()}
      trigger={
        <OgButton icon size={size} variant="ghost" aria-label={label} title={label}>
          <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
        </OgButton>
      }
    >
      {children}
    </OgMenu>
  );
}
