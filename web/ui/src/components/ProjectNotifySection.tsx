import { useEffect, useState } from "react";
import { Bell, Pencil, Plus, Trash2 } from "lucide-react";
import { OgButton, OgCard, OgSelect, OgTextarea } from "@og-ui/react";
import { SectionTitle } from "@/components/PageHeader";
import { AccountDialog } from "@/pages/SettingsPage";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import type { Account, Project, ProjectNotify } from "@/types";

const EVENTS: [string, string][] = [
  ["build_started", "Build started"],
  ["deploy_ok", "Build succeeded"],
  ["deploy_failed", "Build failed"],
  ["down", "Down or unhealthy"],
  ["recovered", "Recovered"],
];

// Per-project notifications. A project with channels of its own sends only to them;
// without any it uses the global channels from Settings. Events and template left on
// default follow Settings too.
export function ProjectNotifySection({
  project,
  onSaved,
  onToast,
}: {
  project: Project;
  onSaved: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [channels, setChannels] = useState<Account[] | null>(null);
  const [f, setF] = useState<Required<ProjectNotify>>(() => fromProject(project.notify));
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ account: Account | null } | null>(null);
  const [testing, setTesting] = useState("");
  const confirmDialog = useConfirm();
  const fail = (ex: unknown) => onToast(ex instanceof Error ? ex.message : String(ex), true);

  const loadChannels = () =>
    api<Account[]>("GET", `/api/accounts?kind=notify&project=${project.id}`).then(setChannels).catch(() => setChannels([]));
  useEffect(() => void loadChannels(), [project.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setF(fromProject(project.notify)), [project.notify]);

  const test = async (a: Account) => {
    setTesting(a.id);
    try {
      onToast((await api<{ msg: string }>("POST", `/api/accounts/${a.id}/test`)).msg);
    } catch (ex) {
      fail(ex);
    } finally {
      setTesting("");
    }
  };

  const remove = async (a: Account) => {
    const { confirmed } = await confirmDialog({
      title: `Delete ${a.name}?`,
      description: "This project stops sending to it. Without channels of its own it uses the global ones.",
      confirmLabel: "Delete channel",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("DELETE", `/api/accounts/${a.id}`);
      onToast(`Removed ${a.name}`);
      await loadChannels();
    } catch (ex) {
      fail(ex);
    }
  };

  const setEvent = (kind: string, v: string) =>
    setF((x) => {
      const events = { ...x.events };
      if (v === "") delete events[kind];
      else events[kind] = v === "on";
      return { ...x, events };
    });

  const save = async () => {
    setBusy(true);
    try {
      await api("PUT", `/api/projects/${project.id}/notify`, f);
      onToast("Notifications saved");
      onSaved();
    } catch (ex) {
      fail(ex);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SectionTitle icon={<Bell className="w-3.5 h-3.5 text-gold" />}>Notifications</SectionTitle>
      <OgCard>
        <p className="text-xs text-muted mt-0 mb-5">
          Builds, deploys and health alerts of this project. Anything left on default follows Settings → Notifications.
        </p>
        <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-3">Channels</div>
            {channels === null ? null : (
              <div className="space-y-2">
                {channels.map((c) => (
                  <div key={c.id} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2">
                    <span className="text-sm flex-1 min-w-0 truncate">
                      {c.name} <span className="text-muted">({c.type})</span>
                    </span>
                    <OgButton className="og-button--xs" disabled={testing === c.id} onClick={() => void test(c)}>
                      {testing === c.id ? "Testing…" : "Test"}
                    </OgButton>
                    <OgButton className="og-button--xs" icon variant="ghost" title="Edit" aria-label={`Edit ${c.name}`} onClick={() => setEditing({ account: c })}>
                      <Pencil className="w-3 h-3" aria-hidden="true" />
                    </OgButton>
                    <OgButton className="og-button--xs hover:!text-bad" icon variant="ghost" title="Delete" aria-label={`Delete ${c.name}`} onClick={() => void remove(c)}>
                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                    </OgButton>
                  </div>
                ))}
                <p className="text-xs text-muted mt-1 mb-3">
                  {channels.length === 0
                    ? "No channels of its own: alerts go to the global channels in Settings."
                    : "Alerts go only to these channels, not the global ones."}
                </p>
                <OgButton size="sm" onClick={() => setEditing({ account: null })}>
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add channel
                </OgButton>
              </div>
            )}
          </div>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-3">Events</div>
            <div className="space-y-4">
              {EVENTS.map(([kind, label]) => (
                <OgSelect
                  key={kind}
                  label={label}
                  value={kind in f.events ? (f.events[kind] ? "on" : "off") : ""}
                  onChange={(e) => setEvent(kind, e.target.value)}
                >
                  <option value="">Default (global setting)</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </OgSelect>
              ))}
            </div>
          </div>
        </div>
        <div className="mt-6 pt-5 border-t border-border">
        <OgTextarea
          className="font-mono text-[12.5px]"
          label="Message template (optional)"
          rows={3}
          value={f.template}
          onChange={(e) => setF((x) => ({ ...x, template: e.target.value }))}
          placeholder={"**{{title}}**\n{{detail}}"}
          hint="Replaces each channel's template for this project. Placeholders: {{kind}}, {{name}}, {{detail}}, {{title}}, {{body}}. Empty keeps the channel's own."
        />
        </div>
        <div className="mt-5 flex justify-end">
          <OgButton variant="primary" size="sm" disabled={busy} onClick={() => void save()}>
            Save notifications
          </OgButton>
        </div>
      </OgCard>
      {editing && (
        <AccountDialog
          kind="notify"
          account={editing.account}
          project={project.id}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            onToast(`Saved ${name}`);
            void loadChannels();
          }}
        />
      )}
    </>
  );
}

function fromProject(n?: ProjectNotify): Required<ProjectNotify> {
  return { events: n?.events ?? {}, template: n?.template ?? "" };
}
