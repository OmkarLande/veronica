import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { OgAlert, OgButton } from "@og-ui/react";
import { ChevronRight } from "lucide-react";
import { SidePanel } from "@/components/SidePanel";
import { useConfirm } from "@/lib/confirm";
import { askBeforeClose, keepOpen, useEscape, useLeaveGuard } from "@/lib/escape";
import type { ServerItem } from "@/types";

/** A form in a side panel: the buttons stay in view, and closing it asks before typed input is lost. */
export function FormPanel({
  open,
  onClose,
  title,
  submitLabel,
  submitDisabled,
  busy,
  error,
  onSubmit,
  actions,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  submitLabel: string;
  submitDisabled?: boolean;
  busy: boolean;
  error?: string;
  onSubmit: () => void;
  /** Secondary buttons, shown before Cancel. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const errorBox = useRef<HTMLDivElement>(null);
  const confirmDialog = useConfirm();
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const askingRef = useRef(false);

  useEffect(() => setDirty(false), [open]);
  useEffect(() => {
    if (error) errorBox.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  const mayClose = async () => {
    if (busy || askingRef.current) return false;
    if (!dirty) return true;
    askingRef.current = true;
    setAsking(true);
    try {
      const { confirmed } = await confirmDialog({
        title: "Discard your changes?",
        description: "What you typed here has not been saved.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        variant: "danger",
      });
      return confirmed;
    } finally {
      askingRef.current = false;
      setAsking(false);
    }
  };
  const close = async () => {
    if (await mayClose()) onClose();
    else keepOpen(form.current);
  };
  // While asking or saving, a question may be open on top, and Escape belongs to that.
  useEscape(open && !asking && !busy ? () => void close() : null);
  useLeaveGuard(open && dirty && !busy, () => void close());

  return (
    <SidePanel
      isForm
      open={open}
      {...askBeforeClose(() => void close())}
      title={title}
      footer={
        <>
          {actions}
          <OgButton data-og-close disabled={busy}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" form={id} loading={busy} disabled={submitDisabled}>
            {submitLabel}
          </OgButton>
        </>
      }
    >
      <form
        id={id}
        ref={form}
        onChange={() => setDirty(true)}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) onSubmit();
        }}
        className="flex flex-col gap-6"
      >
        {children}
        <div ref={errorBox}>{error && <OgAlert variant="danger" role="alert">{error}</OgAlert>}</div>
      </form>
    </SidePanel>
  );
}

export function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** Rarely used fields. Keep required ones out: the browser can't point at an error in a closed section. */
export function MoreOptions({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group">
      <summary className="flex items-center gap-2 min-h-11 cursor-pointer text-sm font-semibold list-none [&::-webkit-details-marker]:hidden">
        <ChevronRight className="w-4 h-4 group-open:rotate-90" aria-hidden="true" />
        {title}
      </summary>
      <div className="flex flex-col gap-4 pt-2">{children}</div>
    </details>
  );
}

/** Options for a Server select, keeping the current value selectable even before the server list loads. */
export function ServerOptions({ servers, value }: { servers: ServerItem[]; value: string }) {
  const id = value || "local";
  const label = (sid: string) => (sid === "local" ? "local (this server)" : sid);
  if (!servers.length) return <option value={id}>{label(id)}</option>;
  return (
    <>
      {value && !servers.some((s) => s.id === value) && <option value={value}>{label(value)}</option>}
      {servers.map((s) => (
        <option key={s.id} value={s.id}>
          {s.local ? "local (this server)" : `${s.name} · ${s.user}@${s.host}`}
        </option>
      ))}
    </>
  );
}
