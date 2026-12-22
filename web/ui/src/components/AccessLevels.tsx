import { OgSelect } from "@og-ui/react";
import { LEVELS } from "@/lib/access";
import type { GrantInfo } from "@/types";

/** Rows of things or people, each with its access level. */
export function AccessLevels({
  kind,
  rows,
  disabled,
  onChange,
}: {
  kind: GrantInfo["kind"];
  rows: { id: string; name: string; note?: string; level: string }[];
  disabled?: boolean;
  onChange: (id: string, level: string) => void;
}) {
  return (
    <ul className="og-surface og-surface--inset divide-y divide-[var(--og-color-divider)] !rounded-[var(--og-radius-md)] list-none m-0 p-0">
      {rows.map((r) => (
        <li key={r.id} className="flex items-center justify-between gap-3 p-3">
          <span className="min-w-0">
            <span className="block text-sm break-words">{r.name}</span>
            {r.note && <span className="block text-xs text-muted">{r.note}</span>}
          </span>
          <OgSelect aria-label={`Access for ${r.name}`} className="w-36 shrink-0" value={r.level} disabled={disabled} onChange={(e) => onChange(r.id, e.target.value)}>
            <option value="">No access</option>
            {LEVELS[kind].map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </OgSelect>
        </li>
      ))}
    </ul>
  );
}

/** grants with one level changed; "" takes the access away. */
export function withLevel(grants: GrantInfo[], kind: GrantInfo["kind"], id: string, level: string): GrantInfo[] {
  const rest = grants.filter((g) => g.kind !== kind || g.id !== id);
  return level ? [...rest, { kind, id, level }] : rest;
}
