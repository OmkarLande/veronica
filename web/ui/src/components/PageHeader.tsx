import * as React from "react";
import { Badge } from "@/components/ui/badge";

export function PageHeader({
  title,
  micro,
  sub,
  actions,
  breadcrumbs,
}: {
  title: React.ReactNode;
  micro?: string;
  sub?: React.ReactNode;
  actions?: React.ReactNode;
  breadcrumbs?: React.ReactNode;
}) {
  return (
    <div className="mb-6">
      {breadcrumbs && (
        <nav aria-label="Breadcrumb" className="og-breadcrumb mb-2">
          <div className="og-breadcrumb__list">{breadcrumbs}</div>
        </nav>
      )}
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="m-0 font-[var(--og-font-display)] text-[24px] font-bold tracking-tight flex items-center gap-2.5 flex-wrap">
              <span className="font-medium tracking-wider text-muted">VERONICA</span>
              <span className="text-primary font-extrabold">//</span>
              <span>{title}</span>
            </h1>
            {micro && (
              <Badge variant="outline" className="font-mono text-[10.5px] uppercase tracking-[0.12em]">
                {micro}
              </Badge>
            )}
          </div>
          {sub && <div className="mt-1.5 text-muted flex items-center gap-2 flex-wrap">{sub}</div>}
        </div>
        {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
      </div>
    </div>
  );
}

export function SectionTitle({
  icon,
  children,
  right,
}: {
  icon?: React.ReactNode;
  children: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div className="mt-7 mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted">
      {icon}
      <span>{children}</span>
      <span className="h-px flex-1 bg-[var(--og-color-divider)]" />
      {right}
    </div>
  );
}
