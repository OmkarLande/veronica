import * as React from "react";
import { OgCheckbox } from "@og-ui/react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export interface ConfirmOptions {
  title: string;
  description?: React.ReactNode;
  details?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: ButtonProps["variant"];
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

  const opts = req?.opts;
  const needsType = Boolean(opts?.confirmText);
  const matches = !needsType || typed === opts?.confirmText;

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Dialog
        open={Boolean(req)}
        onOpenChange={(open) => {
          if (!open) close(false);
        }}
      >
        {opts && (
          <DialogContent
            title={opts.title}
            className={opts.variant === "danger" ? "border-t-bad" : undefined}
          >
            <div className="space-y-4 text-sm">
              {opts.description && <div className="text-muted-fg m-0">{opts.description}</div>}
              {opts.details}

              {opts.confirmText && (
                <label className="block text-xs text-muted space-y-1.5">
                  <span>
                    Type <code className="font-mono text-foreground select-all">{opts.confirmText}</code> to confirm
                  </span>
                  <Input
                    autoFocus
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
                    aria-invalid={typed !== "" && !matches}
                  />
                </label>
              )}

              {opts.checkbox && (
                <OgCheckbox
                  checked={checked}
                  onChange={(e) => setChecked(e.target.checked)}
                  label={opts.checkbox.label}
                />
              )}

              <div className="flex justify-end gap-2 pt-1">
                <Button variant="ghost" onClick={() => close(false)}>
                  {opts.cancelLabel ?? "Cancel"}
                </Button>
                <Button
                  variant={opts.variant ?? "primary"}
                  disabled={!matches}
                  onClick={() => close(true)}
                >
                  {opts.confirmLabel ?? "Confirm"}
                </Button>
              </div>
            </div>
          </DialogContent>
        )}
      </Dialog>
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
