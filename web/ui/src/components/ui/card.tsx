import * as React from "react";
import { useOgUI } from "@og-ui/react";
import { cn } from "@/lib/utils";

export interface CardProps extends React.HTMLAttributes<HTMLElement> {
  tint?: 1 | 2 | 3 | 4 | 5 | 6;
  spotlight?: boolean;
  beam?: boolean;
}

export const Card = React.forwardRef<HTMLElement, CardProps>(
  ({ className, tint, spotlight, beam, ...props }, ref) => {
    useOgUI();
    return (
      <article
        ref={ref}
        className={cn(
          "og-card min-w-0",
          tint && `og-card--tint-${tint}`,
          spotlight && "og-spotlight",
          beam && "og-beam",
          className
        )}
        {...props}
      />
    );
  }
);
Card.displayName = "Card";

export const CardHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("flex items-center justify-between gap-3 flex-wrap mb-1", className)} {...props} />
);

export const CardTitle = ({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h3 className={cn("og-card__title flex items-center gap-2 m-0", className)} {...props} />
);

export const CardDescription = ({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
  <p className={cn("og-card__description m-0", className)} {...props} />
);

export const CardContent = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("og-card__body min-w-0", className)} {...props} />
);

export const CardFooter = ({ className, ...props }: React.HTMLAttributes<HTMLElement>) => (
  <footer
    className={cn(
      "og-card__footer pt-3 border-t border-[var(--og-color-divider)] justify-between",
      className
    )}
    {...props}
  />
);
