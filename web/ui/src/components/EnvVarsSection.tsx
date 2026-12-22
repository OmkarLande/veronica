import { useState } from "react";
import { Eye, EyeOff, KeyRound, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { OgAlert, OgButton, OgDialog, OgEmptyState, OgInput, OgTextarea } from "@og-ui/react";
import { SectionTitle } from "@/components/PageHeader";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { dialogFocus, parseEnv } from "@/lib/utils";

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
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");

  const sorted = [...keys].sort();
  const rows = q ? sorted.filter((k) => k.toLowerCase().includes(q.toLowerCase())) : sorted;
  const fail = (ex: unknown) => onToast(ex instanceof Error ? ex.message : String(ex), true);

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
    if (!edit) return;
    try {
      await patch({ set: { [edit.key]: edit.value } });
      onToast(`Updated ${edit.key}`);
      setEdit(null);
    } catch (ex) {
      fail(ex);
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

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const set = parseEnv(text);
      if (!Object.keys(set).length) throw new Error("Add at least one KEY=value line");
      await patch({ set });
      onToast(`Saved ${Object.keys(set).length} variable${Object.keys(set).length > 1 ? "s" : ""}`);
      setAdding(false);
      setText("");
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <SectionTitle
        icon={<KeyRound className="w-3.5 h-3.5 text-gold" />}
        right={
          <OgButton size="sm" variant="primary" onClick={() => { setErr(""); setAdding(true); }}>
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add variable
          </OgButton>
        }
      >
        Environment Variables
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
                className="!pl-8 !h-8 text-xs"
              />
            </div>
          )}
          <ul className="m-0 p-0 list-none">
            {rows.map((k) => (
              <li
                key={k}
                className="flex items-center gap-3 px-4 py-3 border-b border-[var(--og-color-divider)] last:border-b-0"
              >
                <code className="font-mono text-[13px] font-semibold w-[38%] min-w-0 truncate" title={k}>{k}</code>
                {edit?.key === k ? (
                  <form
                    className="flex flex-1 items-center gap-2 min-w-0"
                    onSubmit={(e) => {
                      e.preventDefault();
                      saveEdit();
                    }}
                  >
                    <OgInput
                      autoFocus
                      aria-label={`Value for ${k}`}
                      className="!h-8 flex-1 min-w-0 font-mono text-xs"
                      value={edit.value}
                      onChange={(e) => setEdit({ key: k, value: e.target.value })}
                      onKeyDown={(e) => e.key === "Escape" && setEdit(null)}
                    />
                    <OgButton size="sm" variant="primary" type="submit">Save</OgButton>
                    <OgButton size="sm" type="button" onClick={() => setEdit(null)}>Cancel</OgButton>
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
                      <OgButton
                        icon
                        size="sm"
                        variant="ghost"
                        title="Edit"
                        aria-label={`Edit ${k}`}
                        onClick={() => startEdit(k)}
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                      </OgButton>
                      <OgButton
                        icon
                        size="sm"
                        variant="ghost"
                        title="Delete"
                        aria-label={`Delete ${k}`}
                        onClick={() => remove(k)}
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </OgButton>
                    </div>
                  </>
                )}
              </li>
            ))}
            {rows.length === 0 && <li className="px-4 py-3 text-xs text-muted">No variables match “{q}”.</li>}
          </ul>
        </div>
      )}

      <OgDialog
        open={adding}
        onOpenChange={(o) => !busy && setAdding(o)}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        title="Add environment variables"
      >
        <form onSubmit={add} className="flex flex-col gap-4">
          <OgTextarea
            label="One KEY=value per line — paste a whole .env to add many at once"
            ref={dialogFocus}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={"DATABASE_URL=postgres://app:pass@pg:5432/app\nNODE_ENV=production"}
            className="font-mono text-[12.5px]"
            hint="Existing variables are kept. A key that already exists is overwritten."
          />
          {err && (
            <OgAlert variant="danger" role="alert">
              {err}
            </OgAlert>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <OgButton variant="ghost" type="button" disabled={busy} onClick={() => setAdding(false)}>Cancel</OgButton>
            <OgButton variant="primary" type="submit" loading={busy}>{busy ? "Saving…" : "Save"}</OgButton>
          </div>
        </form>
      </OgDialog>
    </section>
  );
}
