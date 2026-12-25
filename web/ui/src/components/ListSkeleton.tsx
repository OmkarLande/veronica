import { OgCard, OgSkeleton } from "@og-ui/react";

/** Stands in for a table (`rows`) or a card grid (`cards`) under a page header that is already on screen. */
export function ListSkeleton({ rows = 0, cards = 0 }: { rows?: number; cards?: number }) {
  const many = (n: number) => Array.from({ length: n }, (_, i) => i);
  return (
    <div role="status" aria-label="Loading">
      {rows > 0 && (
        <div className="og-surface divide-y divide-[var(--og-color-divider)] !rounded-[var(--og-radius-md)]">
          {many(rows).map((i) => (
            <div key={i} className="flex items-center gap-4 min-h-16 px-4 py-3">
              <OgSkeleton shape="text" className="flex-1" />
              <OgSkeleton shape="text" className="flex-1 max-sm:hidden" />
              <OgSkeleton className="w-24 h-9 rounded-full" />
            </div>
          ))}
        </div>
      )}
      {cards > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {many(cards).map((i) => (
            <OgCard key={i}>
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-3">
                  <OgSkeleton shape="circle" />
                  <OgSkeleton shape="text" className="flex-1" />
                </div>
                <OgSkeleton className="w-full h-16 rounded-xl" />
                <OgSkeleton shape="text" className="w-1/2" />
                <OgSkeleton className="w-full h-9 rounded-full" />
              </div>
            </OgCard>
          ))}
        </div>
      )}
    </div>
  );
}
