import * as React from "react";
import { OgBadge, type OgBadgeProps } from "@og-ui/react";
import { cn } from "@/lib/utils";

export interface BadgeProps extends Omit<OgBadgeProps, "variant"> {
  variant?: "default" | "ok" | "bad" | "gold" | "arc" | "red" | "outline" | OgBadgeProps["variant"];
}

const variantMap: Record<string, OgBadgeProps["variant"]> = {
  ok: "success",
  bad: "danger",
  gold: "warning",
  arc: 6,
  red: "accent",
  default: undefined,
  outline: undefined,
};

export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant = "default", ...props }, ref) => {
    const ogVariant =
      typeof variant === "string" && variant in variantMap
        ? variantMap[variant]
        : (variant as OgBadgeProps["variant"]);

    return (
      <OgBadge
        ref={ref}
        variant={ogVariant}
        className={cn(variant === "outline" && "bg-transparent", className)}
        {...props}
      />
    );
  }
);
Badge.displayName = "Badge";
