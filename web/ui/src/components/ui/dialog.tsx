import * as React from "react";
import { cn } from "@/lib/utils";

interface DialogContextValue {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
}

const DialogContext = React.createContext<DialogContextValue>({ open: false });

export function Dialog({
  open = false,
  onOpenChange,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return <DialogContext.Provider value={{ open, onOpenChange }}>{children}</DialogContext.Provider>;
}

export const DialogTrigger = ({ children }: { children: React.ReactNode }) => <>{children}</>;

export const DialogClose = ({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) => {
  const { onOpenChange } = React.useContext(DialogContext);
  return (
    <button
      type="button"
      onClick={() => onOpenChange?.(false)}
      className={cn("og-dialog__close", className)}
      aria-label="Close"
    >
      {children}
    </button>
  );
};

export function DialogContent({
  className,
  children,
  title,
  description,
  wide = false,
  size = "default",
  drawer = false,
  ...props
}: React.HTMLAttributes<HTMLDialogElement> & {
  title?: string;
  description?: string;
  wide?: boolean;
  size?: "default" | "lg" | "wide";
  drawer?: boolean | "left" | "bottom";
}) {
  const { open, onOpenChange } = React.useContext(DialogContext);
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={ref}
      aria-labelledby={title !== undefined ? titleId : undefined}
      onClose={() => onOpenChange?.(false)}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const box = e.currentTarget.getBoundingClientRect();
          const inside =
            e.clientX >= box.left &&
            e.clientX <= box.right &&
            e.clientY >= box.top &&
            e.clientY <= box.bottom;
          if (!inside) onOpenChange?.(false);
        }
      }}
      className={cn(
        "og-dialog",
        drawer && "og-drawer",
        typeof drawer === "string" && `og-drawer--${drawer}`,
        size === "lg" && !wide && "!w-[min(46rem,calc(100vw-2rem))]",
        (wide || size === "wide") && "!w-[min(62rem,calc(100vw-2rem))]",
        className
      )}
      {...props}
    >
      {title !== undefined && (
        <header className="og-dialog__header">
          <div>
            <h2 className="og-dialog__title" id={titleId}>
              {title}
            </h2>
            {description && <p className="og-dialog__description">{description}</p>}
          </div>
          <button
            type="button"
            className="og-dialog__close"
            onClick={() => onOpenChange?.(false)}
            aria-label="Close"
          />
        </header>
      )}
      <div className="og-dialog__body pb-[var(--_pad)]">{children}</div>
    </dialog>
  );
}
