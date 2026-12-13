import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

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
    <div className="flex items-center justify-between gap-2 mb-3 text-xs text-muted">
      <span>
        Showing <strong className="text-foreground font-mono">{shown}</strong> of{" "}
        <strong className="text-foreground font-mono">{total}</strong> {label}
      </span>
      {hasActiveFilters && (
        <Button size="xs" variant="ghost" onClick={onReset} className="text-arc hover:text-foreground">
          <RotateCcw className="w-3 h-3" />
          Clear filters
        </Button>
      )}
    </div>
  );
}
