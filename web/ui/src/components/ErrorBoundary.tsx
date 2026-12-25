import { Component, type ReactNode } from "react";
import { OgButton, OgCard, OgEmptyState } from "@og-ui/react";

const failedChunks = new Set<() => void>();

/** Registers a reset callback run once an ErrorBoundary catches a failed lazy chunk. */
export function onChunkErrorReset(fn: () => void) {
  failedChunks.add(fn);
}

type Props = {
  children: ReactNode;
  /** Changing this clears a caught error (e.g. navigating to another route or closing a dialog). */
  resetKey?: unknown;
  /** Custom fallback; defaults to an inline page error with a Reload button. */
  fallback?: ReactNode;
  /** Full-screen card for the top-level app boundary. */
  fullScreen?: boolean;
};

type State = { failed: boolean };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch() {
    // Runs only after commit, never during React 18's concurrent error retry.
    failedChunks.forEach((fn) => fn());
    failedChunks.clear();
  }

  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    const reload = (
      <OgButton variant="primary" onClick={() => location.reload()}>
        Reload
      </OgButton>
    );
    if (this.props.fullScreen) {
      return (
        <div className="min-h-screen grid place-items-center p-6">
          <OgCard className="w-full max-w-[400px] text-center">
            <div className="flex flex-col items-center gap-3">
              <h1 className="text-lg font-bold m-0">This page couldn't load</h1>
              <p className="text-sm text-muted m-0">
                A new version may have been deployed, or the connection dropped. Reload to get the latest files.
              </p>
              {reload}
            </div>
          </OgCard>
        </div>
      );
    }
    return (
      <OgEmptyState
        title="This view couldn't load"
        description="A new version may have been deployed, or the connection dropped. Reload to get the latest files."
        actions={reload}
      />
    );
  }
}
