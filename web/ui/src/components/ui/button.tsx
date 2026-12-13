import * as React from "react";
import { OgButton, type OgButtonProps } from "@og-ui/react";
import { cn } from "@/lib/utils";

export interface ButtonProps extends Omit<OgButtonProps, "variant" | "size"> {
  variant?: "default" | "primary" | "gold" | "danger" | "ghost" | "outline";
  size?: "default" | "sm" | "xs" | "lg" | "icon";
}

const extraVariantClass: Record<string, string> = {
  gold: "border-[color-mix(in_oklab,var(--og-color-warning)_45%,transparent)] bg-[color-mix(in_oklab,var(--og-color-warning)_12%,transparent)] text-[color-mix(in_oklab,var(--og-color-warning)_55%,var(--og-color-text))] hover:border-[var(--og-color-warning)]",
  outline: "bg-transparent border-[var(--og-surface-raised-border)]",
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "default", size = "default", icon, ...props }, ref) => {
    const ogVariant =
      variant === "primary" || variant === "danger" || variant === "ghost" ? variant : undefined;
    const ogSize = size === "sm" || size === "xs" ? "sm" : size === "lg" ? "lg" : undefined;
    const isIcon = icon || size === "icon";

    return (
      <OgButton
        ref={ref}
        variant={ogVariant}
        size={ogSize}
        icon={isIcon}
        className={cn(
          extraVariantClass[variant],
          size === "xs" && "!h-6 !px-2.5 !text-[11px]",
          className
        )}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
