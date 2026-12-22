import * as React from "react";
import { OgButton, OgCheckbox, OgDialog, OgInput, type OgButtonProps } from "@og-ui/react";
import { useEscape } from "@/lib/escape";
import { dialogFocus } from "@/lib/utils";

export interface ConfirmOptions {
  title: string;
  description?: React.ReactNode;
  details?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: OgButtonProps["variant"] | "warning";
  /** If set, the user must type this exact string to enable the confirm button. */
  confirmText?: string;
  /** Optional checkbox (e.g. "Also delete data volumes"). */
  checkbox?: {
    label: React.ReactNode;
    defaultChecked?: boolean;
  };
}

export interface ConfirmResult {
  confirmed: boolean;
  checked: boolean;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<ConfirmResult>;

const ConfirmContext = React.createContext<ConfirmFn | null>(null);

interface PendingRequest {
  opts: ConfirmOptions;
  resolve: (result: ConfirmResult) => void;
}

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [req, setReq] = React.useState<PendingRequest | null>(null);
  const [typed, setTyped] = React.useState("");
  const [checked, setChecked] = React.useState(false);

  const confirm = React.useCallback<ConfirmFn>((opts) => {
    return new Promise<ConfirmResult>((resolve) => {
      setTyped("");
      setChecked(Boolean(opts.checkbox?.defaultChecked));
      setReq({ opts, resolve });
    });
  }, []);

  const close = React.useCallback(
    (confirmed: boolean) => {
      setReq((current) => {
        if (current) {
          current.resolve({ confirmed, checked });
        }
        return null;
      });
    },
    [checked]
  );
  useEscape(req ? () => close(false) : null);

  const opts = req?.opts;
  const needsType = Boolean(opts?.confirmText);
  const matches = !needsType || typed === opts?.confirmText;

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {opts && (
        <OgDialog
          open
          onOpenChange={(open) => {
            if (!open) close(false);
          }}
          title={opts.title}
          className={opts.variant === "danger" ? "og-dialog--danger" : undefined}
          footer={
            <>
              <OgButton variant="ghost" onClick={() => close(false)}>
                {opts.cancelLabel ?? "Cancel"}
              </OgButton>
              <OgButton
                variant={opts.variant === "warning" ? undefined : opts.variant ?? "primary"}
                className={opts.variant === "warning" ? "og-button--warning" : undefined}
                disabled={!matches}
                onClick={() => close(true)}
              >
                {opts.confirmLabel ?? "Confirm"}
              </OgButton>
            </>
          }
        >
          <div className="flex flex-col gap-4 text-sm">
            {opts.description && <div className="text-muted-fg m-0">{opts.description}</div>}
            {opts.details}

            {opts.confirmText && (
              <OgInput
                label={
                  <span>
                    Type <code className="font-mono text-foreground select-all">{opts.confirmText}</code> to confirm
                  </span>
                }
                ref={dialogFocus}
                autoComplete="off"
                spellCheck={false}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && matches) {
                    e.preventDefault();
                    close(true);
                  }
                }}
                className="font-mono"
                invalid={typed !== "" && !matches}
              />
            )}

            {opts.checkbox && (
              <OgCheckbox
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
                label={opts.checkbox.label}
              />
            )}
          </div>
        </OgDialog>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  const fn = React.useContext(ConfirmContext);
  if (!fn) {
    throw new Error("useConfirm must be used inside <ConfirmProvider>");
  }
  return fn;
}
