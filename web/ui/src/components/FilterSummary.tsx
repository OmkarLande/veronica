import { OgButton } from "@og-ui/react";
import { RotateCcw } from "lucide-react";

export function FilterSummary({
  shown,
  total,
  label,
  hasActiveFilters,
  onReset,
}: {
  shown: number;
  total: number;
  label: string;
  hasActiveFilters: boolean;
  onReset: () => void;
}) {
  if (total === 0) return null;
  return (
    <div className="flex items-center justify-between gap-2 min-h-7 pointer-coarse:min-h-11 text-xs text-muted">
      <span>
        Showing <strong className="text-foreground font-mono">{shown}</strong> of{" "}
        <strong className="text-foreground font-mono">{total}</strong> {label}
      </span>
      {hasActiveFilters && (
        <OgButton variant="ghost" onClick={onReset} className="og-button--xs text-arc hover:text-foreground">
          <RotateCcw className="w-3 h-3" aria-hidden="true" />
          Clear filters
        </OgButton>
      )}
    </div>
  );
}
