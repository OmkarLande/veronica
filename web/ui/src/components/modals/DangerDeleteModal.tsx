import { useEffect, useState } from "react";
import { Pause, Trash2 } from "lucide-react";
import { OgAlert, OgButton, OgDialog, OgInput } from "@og-ui/react";
import { dialogFocus } from "@/lib/utils";

export type LostStat = { label: string; value: string };

// Permanent deletes (Vercel projects, Render services) can't be undone, so the
// dialog spells out what goes, offers the reversible alternative, and only
// enables Delete once the exact name is typed (the server checks it again).
export function DangerDeleteModal({
  open,
  onOpenChange,
  title,
  name,
  intro,
  loadStats,
  note,
  reversible,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  name: string;
  intro: React.ReactNode;
  /** what is lost, e.g. deployments / env vars / domains; loaded when the dialog opens */
  loadStats?: (signal: AbortSignal) => Promise<LostStat[]>;
  note?: React.ReactNode;
  /** the undoable alternative (Pause / Suspend), shown while it still applies */
  reversible?: { text: string; label: string; onClick: () => void };
  onDelete: (confirmName: string) => Promise<void>;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [stats, setStats] = useState<LostStat[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setTyped("");
    setErr("");
    setStats(null);
    if (!loadStats) return;
    const ctrl = new AbortController();
    loadStats(ctrl.signal)
      .then((s) => !ctrl.signal.aborted && setStats(s))
      .catch(() => {}); // the counts are a courtesy; deleting still works without them
    return () => ctrl.abort();
  }, [open, loadStats]);

  const matches = typed === name;

  const del = async () => {
    if (!matches || busy) return;
    setBusy(true);
    setErr("");
    try {
      await onDelete(typed);
      onOpenChange(false);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <OgDialog
      open={open}
      onOpenChange={(o) => !busy && onOpenChange(o)}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      title={title}
      className="og-dialog--danger"
    >
      <div className="flex flex-col gap-4 text-sm">
        <p className="m-0 text-muted-fg">
          {intro} It can&apos;t be undone.
        </p>

        {loadStats && (
          <ul className="m-0 pl-0 list-none grid grid-cols-3 gap-2 text-xs">
            {(stats || [{ label: "…", value: "…" }, { label: "…", value: "…" }, { label: "…", value: "…" }]).map((s, i) => (
              <li key={i} className="rounded-xl border border-bad/20 bg-bad/[0.05] px-3 py-2">
                <span className="block text-xs text-muted">{s.label}</span>
                <span className="block text-base font-semibold text-foreground tabular-nums">{s.value}</span>
              </li>
            ))}
          </ul>
        )}
        {note && <div className="m-0 text-xs text-muted">{note}</div>}

        {reversible && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-gold/35 bg-gold/[0.07] px-4 py-3 text-xs">
            <span className="text-muted-fg">
              <strong className="text-gold">Not sure yet?</strong> {reversible.text}
            </span>
            <OgButton size="sm" className="og-button--warning" onClick={reversible.onClick}>
              <Pause className="w-3 h-3" aria-hidden="true" />
              {reversible.label}
            </OgButton>
          </div>
        )}

        <OgInput
          label={
            <span>
              Type <code className="font-mono text-foreground select-all">{name}</code> to confirm
            </span>
          }
          ref={dialogFocus}
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && del()}
          className="font-mono"
          invalid={typed !== "" && !matches}
        />

        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}

        <div className="flex justify-end gap-2">
          <OgButton onClick={() => onOpenChange(false)} disabled={busy}>Cancel</OgButton>
          <OgButton variant="danger" onClick={del} disabled={!matches} loading={busy} className="min-w-[150px]">
            {!busy && <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
            {busy ? "Deleting…" : "Delete"}
          </OgButton>
        </div>
      </div>
    </OgDialog>
  );
}
