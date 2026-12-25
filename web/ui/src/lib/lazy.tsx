import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from "react";
import { OgButton, OgDialog, OgSkeleton } from "@og-ui/react";
import { ErrorBoundary, onChunkErrorReset } from "@/components/ErrorBoundary";

type Named<M, K extends keyof M> = Extract<M[K], ComponentType<any>>;

/** React.lazy that can be fetched ahead with preload(), and then renders at once instead of showing a fallback. */
export function lazyNamed<M, K extends keyof M>(load: () => Promise<M>, key: K) {
  let loaded: Named<M, K> | undefined;
  let Lazy: ComponentType<any> | undefined;
  const fetchChunk = () => load().then((m) => (loaded = m[key] as Named<M, K>));
  const makeLazy = () => {
    const l = lazy(() =>
      fetchChunk().then(
        (c) => ({ default: c }),
        (err) => {
          // Clear only after ErrorBoundary catches this rejection; clearing here would loop Suspense retries.
          onChunkErrorReset(() => {
            if (Lazy === l) Lazy = undefined;
          });
          throw err;
        }
      )
    );
    return l;
  };
  function View(props: any) {
    // State, so a chunk that arrives later doesn't change the component type and remount the page.
    const [C] = useState<ComponentType<any>>(() => loaded ?? (Lazy ??= makeLazy()));
    return <C {...props} />;
  }
  return Object.assign(View as unknown as Named<M, K>, {
    isLoaded: () => !!loaded,
    /** Never rejects: returns whether the chunk is now loaded. */
    preload: (): Promise<boolean> =>
      loaded ? Promise.resolve(true) : fetchChunk().then(() => true, () => false),
  });
}

function PendingModal({ onClose }: { onClose: () => void }) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const cancel = () => closeRef.current();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener("hashchange", cancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("hashchange", cancel);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <OgDialog open onOpenChange={(o) => !o && closeRef.current()} title="Loading…">
      <div className="flex flex-col gap-3" aria-busy="true">
        <OgSkeleton shape="text" className="w-48" />
        <OgSkeleton shape="text" className="w-full" />
        <div className="flex justify-end pt-2">
          <OgButton variant="ghost" onClick={() => closeRef.current()}>Cancel</OgButton>
        </div>
      </div>
    </OgDialog>
  );
}

function MarkRendered({ flag }: { flag: { current: boolean } }) {
  useEffect(() => {
    flag.current = true;
  }, [flag]);
  return null;
}

/** A lazy modal: nothing loads or mounts until it first opens; then it stays mounted so closing can animate. */
export function lazyModal<M, K extends keyof M>(load: () => Promise<M>, key: K) {
  const Modal = lazyNamed(load, key);
  const Inner = Modal as ComponentType<any>;
  function View(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const hadOpen = useRef(false);
    if (props.open && Modal.isLoaded()) hadOpen.current = true;
    // Before the chunk has ever rendered, cancelling (Escape or route change) unmounts cleanly so it can't pop up later.
    if (!props.open && !hadOpen.current) return null;
    const close = () => props.onOpenChange(false);
    return (
      <ErrorBoundary
        resetKey={props.open}
        fallback={
          props.open ? (
            <OgDialog open onOpenChange={(o) => !o && close()} title="Couldn't load dialog">
              <div className="flex flex-col gap-4">
                <p className="text-sm text-muted m-0">
                  This dialog couldn't load. A new version may have been deployed, or the connection dropped.
                </p>
                <div className="flex justify-end gap-2">
                  <OgButton variant="ghost" onClick={close}>Close</OgButton>
                  <OgButton variant="primary" onClick={() => location.reload()}>Reload</OgButton>
                </div>
              </div>
            </OgDialog>
          ) : null
        }
      >
        <Suspense fallback={props.open ? <PendingModal onClose={close} /> : null}>
          <Inner {...props} />
          <MarkRendered flag={hadOpen} />
        </Suspense>
      </ErrorBoundary>
    );
  }
  return Object.assign(View as unknown as Named<M, K>, { preload: Modal.preload });
}
