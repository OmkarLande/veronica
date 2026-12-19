import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgDialog, OgInput } from "@og-ui/react";
import { api } from "@/lib/api";
import type { Deployment, Project } from "@/types";

export function BuildModal({
  open,
  onOpenChange,
  project,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  project: Project | null;
}) {
  const [branch, setBranch] = useState("");
  const [commit, setCommit] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !project) return;
    setBranch(project.branch || "main");
    setCommit("");
    setErr("");
  }, [open, project]);

  if (!project) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const body = {
        branch: branch.trim(),
        commit: commit.trim(),
      };
      const d = await api<Deployment>("POST", `/api/projects/${project.id}/deploy`, body);
      onOpenChange(false);
      location.hash = `#/deployments/${d.id}`;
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
      title={`Build · ${project.name}`}
    >
      <form onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <OgInput label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
          <OgInput
            label="Exact commit (optional)"
            value={commit}
            onChange={(e) => setCommit(e.target.value)}
            placeholder="a1b2c3d"
            pattern="[0-9a-f]{7,40}"
          />
        </div>
        <p className="text-xs text-muted m-0">Uses the project's saved env. Leave the commit empty to build the branch head.</p>
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2 pt-1">
          <OgButton variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" loading={busy}>
            {busy ? "Starting…" : "▸ Build"}
          </OgButton>
        </div>
      </form>
    </OgDialog>
  );
}
