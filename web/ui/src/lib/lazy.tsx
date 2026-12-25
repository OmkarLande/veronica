import { lazy, Suspense, useRef, useState, type ComponentType } from "react";

type Named<M, K extends keyof M> = Extract<M[K], ComponentType<any>>;

/** React.lazy that can be fetched ahead with preload(), and then renders at once instead of showing a fallback. */
export function lazyNamed<M, K extends keyof M>(load: () => Promise<M>, key: K) {
  let loaded: Named<M, K> | undefined;
  const fetchChunk = () => load().then((m) => (loaded = m[key] as Named<M, K>));
  const Lazy = lazy(() => fetchChunk().then((c) => ({ default: c })));
  function View(props: any) {
    // State, so a chunk that arrives later doesn't change the component type and remount the page.
    const [C] = useState<ComponentType<any>>(() => loaded ?? Lazy);
    return <C {...props} />;
  }
  return Object.assign(View as unknown as Named<M, K>, {
    /** Never rejects: if it fails, rendering tries again. */
    preload: (): Promise<unknown> => (loaded ? Promise.resolve() : fetchChunk().catch(() => {})),
  });
}

/** A lazy modal: nothing loads or mounts until it first opens; then it stays mounted so closing can animate. */
export function lazyModal<M, K extends keyof M>(load: () => Promise<M>, key: K) {
  const Modal = lazyNamed(load, key);
  const Inner = Modal as ComponentType<any>;
  function View(props: { open: boolean }) {
    const opened = useRef(false);
    opened.current ||= props.open;
    return opened.current ? (
      <Suspense fallback={null}>
        <Inner {...props} />
      </Suspense>
    ) : null;
  }
  return Object.assign(View as unknown as Named<M, K>, { preload: Modal.preload });
}
