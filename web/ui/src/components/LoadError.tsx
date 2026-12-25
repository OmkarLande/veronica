import { OgAlert, OgButton } from "@og-ui/react";

/** A failed load with its Retry button. OgAlert puts children in a <p>, so only spans fit inside. */
export function LoadError({ title, error, onRetry }: { title: string; error: string; onRetry: () => void }) {
  return (
    <OgAlert variant="danger" role="alert" title={title}>
      <span className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0 break-words">{error}</span>
        <OgButton size="sm" onClick={onRetry}>Retry</OgButton>
      </span>
    </OgAlert>
  );
}
