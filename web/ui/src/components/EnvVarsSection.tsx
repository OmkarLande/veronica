import { useState } from "react";
import { Eye, EyeOff, KeyRound, Plus, Search } from "lucide-react";
import { OgButton, OgEmptyState, OgInput, OgMenuItem, OgMenuSeparator, OgTextarea } from "@og-ui/react";
import { MoreMenu } from "@/components/MoreMenu";
import { SectionTitle } from "@/components/PageHeader";
import { SidePanel } from "@/components/SidePanel";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { askBeforeClose, useEscape, useLeaveGuard } from "@/lib/escape";
import { dialogFocus, errorText, parseEnv } from "@/lib/utils";

// Per-variable env editor: changes are merged server-side (PATCH), so adding one
// variable never touches the others. Values are fetched only when first revealed or edited.
export function EnvVarsSection({
  projectId,
  keys,
  onChanged,
  onToast,
}: {
  projectId: string;
  keys: string[];
  onChanged: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const confirmDialog = useConfirm();
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [shown, setShown] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<{ key: string; value: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");

  const sorted = [...keys].sort();
  const rows = q ? sorted.filter((k) => k.toLowerCase().includes(q.toLowerCase())) : sorted;
  const fail = (ex: unknown) => onToast(errorText(ex), true);

  const ensureValues = async () => {
    if (values) return values;
    const v = await api<Record<string, string>>("GET", `/api/projects/${projectId}/env`);
    setValues(v);
    return v;
  };

  const patch = async (body: { set?: Record<string, string>; unset?: string[] }) => {
    await api("PATCH", `/api/projects/${projectId}/env`, body);
    setValues(null); // refetch lazily so the next reveal is fresh
    onChanged();
  };

  const toggle = async (k: string) => {
    try {
      await ensureValues();
      setShown((s) => {
        const n = new Set(s);
        if (n.has(k)) n.delete(k);
        else n.add(k);
        return n;
      });
    } catch (ex) {
      fail(ex);
    }
  };

  const startEdit = async (k: string) => {
    try {
      const v = await ensureValues();
      setEdit({ key: k, value: v[k] ?? "" });
    } catch (ex) {
      fail(ex);
    }
  };

  const saveEdit = async () => {
    if (!edit || busy) return;
    setBusy(true);
    try {
      await patch({ set: { [edit.key]: edit.value } });
      onToast(`Updated ${edit.key}`);
      setEdit(null);
    } catch (ex) {
      fail(ex);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (k: string) => {
    const { confirmed } = await confirmDialog({
      title: `Delete ${k}?`,
      description: "It is removed from this project. Redeploy for running containers to lose it.",
      confirmLabel: "Delete variable",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await patch({ unset: [k] });
      onToast(`Deleted ${k}`);
    } catch (ex) {
      fail(ex);
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <SectionTitle
        icon={<KeyRound className="w-3.5 h-3.5 text-gold" />}
        right={
          <OgButton size="sm" onClick={() => setAdding(true)}>
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add variables
          </OgButton>
        }
      >
        Environment variables
      </SectionTitle>

      {keys.length === 0 ? (
        <OgEmptyState
          compact
          title="No environment variables"
          description="Stored encrypted and passed to every build and container of this project."
        />
      ) : (
        <div className="og-surface overflow-hidden">
          {keys.length > 6 && (
            <div className="relative border-b border-[var(--og-color-divider)] p-2">
              <Search className="w-3.5 h-3.5 absolute left-5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
              <OgInput
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search variables…"
                aria-label="Search variables"
                className="og-input--sm !pl-8"
              />
            </div>
          )}
          <ul className="m-0 p-0 list-none">
            {rows.map((k) => (
              <li
                key={k}
                className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 px-4 py-2 border-b border-[var(--og-color-divider)] last:border-b-0"
              >
                <code className="font-mono text-[13px] font-semibold w-full sm:w-[38%] min-w-0 truncate" title={k}>{k}</code>
                {edit?.key === k ? (
                  <form
                    className="flex flex-1 flex-wrap items-center gap-2 min-w-0"
                    onSubmit={(e) => {
                      e.preventDefault();
                      saveEdit();
                    }}
                  >
                    <OgInput
                      autoFocus
                      aria-label={`Value for ${k}`}
                      className="og-input--sm flex-1 basis-40 min-w-0 font-mono"
                      disabled={busy}
                      value={edit.value}
                      onChange={(e) => setEdit({ key: k, value: e.target.value })}
                      onKeyDown={(e) => e.key === "Escape" && !busy && setEdit(null)}
                    />
                    <OgButton size="sm" variant="primary" type="submit" loading={busy}>Save</OgButton>
                    <OgButton size="sm" variant="ghost" type="button" disabled={busy} onClick={() => setEdit(null)}>Cancel</OgButton>
                  </form>
                ) : (
                  <>
                    <span className="flex-1 min-w-0 truncate font-mono text-xs text-muted">
                      {shown.has(k) && values ? values[k] : "••••••••••••"}
                    </span>
                    <div className="flex items-center gap-1">
                      <OgButton
                        icon
                        size="sm"
                        variant="ghost"
                        title={shown.has(k) ? "Hide" : "Reveal"}
                        aria-label={shown.has(k) ? `Hide value for ${k}` : `Reveal value for ${k}`}
                        onClick={() => toggle(k)}
                      >
                        {shown.has(k) ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
                      </OgButton>
                      <MoreMenu size="sm" label={`More actions for ${k}`}>
                        <OgMenuItem onClick={() => void startEdit(k)}>Edit value</OgMenuItem>
                        <OgMenuSeparator />
                        <OgMenuItem danger onClick={() => void remove(k)}>
                          Delete
                        </OgMenuItem>
                      </MoreMenu>
                    </div>
                  </>
                )}
              </li>
            ))}
            {rows.length === 0 && (
              <li className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-muted">
                No variables match “{q}”.
                <OgButton size="sm" variant="ghost" onClick={() => setQ("")}>
                  Clear search
                </OgButton>
              </li>
            )}
          </ul>
        </div>
      )}

      {adding && (
        <AddPanel
          onClose={() => setAdding(false)}
          onSave={async (set) => {
            await patch({ set });
            const n = Object.keys(set).length;
            onToast(`Saved ${n} variable${n > 1 ? "s" : ""}`);
            setAdding(false);
          }}
        />
      )}
    </section>
  );
}

function AddPanel({ onClose, onSave }: { onClose: () => void; onSave: (set: Record<string, string>) => Promise<void> }) {
  const confirmDialog = useConfirm();
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = !!text.trim();

  const close = async () => {
    if (busy) return;
    if (dirty) {
      const { confirmed } = await confirmDialog({
        title: "Discard what you typed?",
        description: "The variables haven't been saved.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        variant: "danger",
      });
      if (!confirmed) return;
    }
    onClose();
  };
  // While busy the password check may be open on top, and Escape belongs to that.
  useEscape(busy ? null : () => void close());
  useLeaveGuard(dirty, () => void close());

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErr("");
    setBusy(true);
    try {
      const set = parseEnv(text);
      if (!Object.keys(set).length) throw new Error("Add at least one KEY=value line");
      await onSave(set);
    } catch (ex) {
      setErr(errorText(ex));
      setBusy(false);
    }
  };

  return (
    <SidePanel
      open
      isForm
      {...askBeforeClose(() => void close())}
      title="Add environment variables"
      footer={
        <>
          <OgButton variant="ghost" data-og-close="" disabled={busy}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" form="env-form" loading={busy}>{busy ? "Saving…" : "Save variables"}</OgButton>
        </>
      }
    >
      <form id="env-form" onSubmit={submit}>
        <OgTextarea
          label="One KEY=value per line. Paste a whole .env to add many at once."
          ref={dialogFocus}
          rows={14}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={"DATABASE_URL=postgres://app:pass@pg:5432/app\nNODE_ENV=production"}
          className="font-mono text-base sm:text-[12.5px]"
          hint="Existing variables are kept. A key that already exists is overwritten."
          error={err || undefined}
        />
      </form>
    </SidePanel>
  );
}
