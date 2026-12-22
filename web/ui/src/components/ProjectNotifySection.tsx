import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { OgButton, OgCard, OgSelect } from "@og-ui/react";
import { MessageField } from "@/components/MessageEditor";
import { NotifyChannels } from "@/components/NotifyChannels";
import { SectionTitle } from "@/components/PageHeader";
import { api } from "@/lib/api";
import type { Project, ProjectNotify } from "@/types";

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
  const [f, setF] = useState<Required<ProjectNotify>>(() => fromProject(project.notify));
  const [busy, setBusy] = useState(false);
  const fail = (ex: unknown) => onToast(ex instanceof Error ? ex.message : String(ex), true);

  // By value: the project is reloaded all the time, and that must not undo what's being edited.
  const saved = JSON.stringify(fromProject(project.notify).events);
  useEffect(() => setF((x) => ({ ...x, events: JSON.parse(saved) })), [saved]);
  const template = project.notify?.template ?? "";
  useEffect(() => setF((x) => ({ ...x, template })), [template]);

  const setEvent = (kind: string, v: string) =>
    setF((x) => {
      const events = { ...x.events };
      if (v === "") delete events[kind];
      else events[kind] = v === "on";
      return { ...x, events };
    });

  // Saved on its own, so events still being edited stay unsaved.
  const saveMessage = async (template: string) => {
    await api("PUT", `/api/projects/${project.id}/notify`, { events: project.notify?.events ?? {}, template });
    setF((x) => ({ ...x, template }));
    onToast("Message saved");
    onSaved();
  };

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
    <section className="flex flex-col gap-3">
      <SectionTitle icon={<Bell className="w-3.5 h-3.5 text-gold" />}>Notifications</SectionTitle>
      <OgCard>
        <p className="text-xs text-muted m-0">
          Builds, deploys and health alerts of this project. Anything left on default follows Settings → Notifications.
        </p>
        <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted">Channels</div>
            <NotifyChannels
              base={`/api/projects/${project.id}/channels`}
              empty="Alerts go to the global channels in Settings."
              filled="Alerts go only to these channels, not the global ones."
              deleteNote="This project stops sending to it. Without channels of its own it uses the global ones."
              projectName={project.name}
              onToast={onToast}
            />
          </div>
          <div className="flex flex-col gap-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted">Events</div>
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
        <div className="pt-4 border-t border-border">
          <MessageField value={f.template} projectName={project.name} onSave={saveMessage} />
        </div>
        <div className="flex justify-end">
          <OgButton variant="primary" size="sm" disabled={busy} onClick={() => void save()}>
            Save notifications
          </OgButton>
        </div>
      </OgCard>
    </section>
  );
}

function fromProject(n?: ProjectNotify): Required<ProjectNotify> {
  return { events: n?.events ?? {}, template: n?.template ?? "" };
}
