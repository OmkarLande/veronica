import { OgCard, OgSkeleton } from "@og-ui/react";

export function PageSkeleton({ cards = 3 }: { cards?: number }) {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <OgCard>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="space-y-2 flex-1 min-w-[200px]">
            <OgSkeleton shape="text" className="w-44 h-5" />
            <OgSkeleton shape="text" className="w-72" />
          </div>
          <OgSkeleton className="w-28 h-9 rounded-full" />
        </div>
      </OgCard>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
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
      </div>
    </div>
  );
}
