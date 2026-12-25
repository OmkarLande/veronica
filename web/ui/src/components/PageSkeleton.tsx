import { OgCard, OgSkeleton } from "@og-ui/react";

/** `rows` stands in for a list or table instead of cards; `header={false}` is for pages that already show theirs. */
export function PageSkeleton({ cards = 3, rows, header = true }: { cards?: number; rows?: number; header?: boolean }) {
  return (
    <div className="space-y-4" role="status" aria-busy="true" aria-label="Loading">
      {header && <OgCard>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="space-y-2 flex-1 min-w-[200px]">
            <OgSkeleton shape="text" className="w-44 h-5" />
            <OgSkeleton shape="text" className="w-72" />
          </div>
          <OgSkeleton className="w-28 h-9 rounded-full" />
        </div>
      </OgCard>}
      {rows ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: rows }).map((_, i) => <OgSkeleton key={i} className="w-full h-16" />)}
        </div>
      ) : <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {Array.from({ length: cards }).map((_, i) => (
          <OgCard key={i}>
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <OgSkeleton shape="circle" />
                <div className="space-y-2 flex-1">
                  <OgSkeleton shape="text" className="w-2/3" />
                  <OgSkeleton shape="text" className="w-1/2" />
                </div>
              </div>
              <OgSkeleton className="w-full h-14 rounded-xl" />
              <div className="flex justify-between gap-2">
                <OgSkeleton shape="text" className="w-24" />
                <OgSkeleton className="w-20 h-7 rounded-full" />
              </div>
            </div>
          </OgCard>
        ))}
      </div>}
    </div>
  );
}
