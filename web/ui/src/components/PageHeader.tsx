import * as React from "react";
import { OgBadge, OgBreadcrumb, type OgBreadcrumbItem } from "@og-ui/react";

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
  breadcrumbs?: OgBreadcrumbItem[];
}) {
  const titleRef = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    document.title = `${titleRef.current?.textContent ?? ""} · Veronica`;
  }, [title]);

  return (
    <div className="flex flex-col gap-2">
      {breadcrumbs && breadcrumbs.length > 0 && (
        <OgBreadcrumb items={breadcrumbs} />
      )}
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div className="flex flex-col gap-2 min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="m-0 font-[var(--og-font-display)] text-[24px] font-bold tracking-tight flex items-center gap-3 flex-wrap">
              <span className="font-medium tracking-wider text-muted">VERONICA</span>
              <span className="text-primary font-extrabold">//</span>
              <span ref={titleRef} className="min-w-0 break-words">{title}</span>
            </h1>
            {micro && (
              <OgBadge className="bg-transparent font-mono text-xs uppercase tracking-[0.12em]">
                {micro}
              </OgBadge>
            )}
          </div>
          {sub && <div className="text-muted flex items-center gap-2 flex-wrap">{sub}</div>}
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
    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted">
      {icon}
      <span>{children}</span>
      <span className="h-px flex-1 bg-[var(--og-color-divider)]" />
      {right}
    </div>
  );
}
