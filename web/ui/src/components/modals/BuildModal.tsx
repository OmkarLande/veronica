import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgDialog, OgInput, OgSelect } from "@og-ui/react";
import { can } from "@/lib/access";
import { api } from "@/lib/api";
import { errorText } from "@/lib/utils";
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
    const main = project.branch || "main";
    const list = project.deployBranches;
    setBranch(can("project.deploy.custom", project.id) || !list?.length || list.includes(main) ? main : list[0]);
    setCommit("");
    setErr("");
  }, [open, project]);

  if (!project) return null;

  // Deploy ships the latest commit of the listed branches; Manage can pick anything.
  const custom = can("project.deploy.custom", project.id);
  const branches = project.deployBranches?.length ? project.deployBranches : [project.branch || "main"];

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
      setErr(errorText(ex));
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
      <form onSubmit={submit} className="flex flex-col gap-4">
        {custom ? (<>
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
        <p className="text-xs text-muted m-0">Uses the project's saved environment variables. Leave the commit empty to build the newest one on the branch.</p>
        </>) : (
          <OgSelect label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)} hint="Builds the newest commit of this branch.">
            {branches.map((b) => <option key={b} value={b}>{b}</option>)}
          </OgSelect>
        )}
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex justify-end gap-2 pt-1">
          <OgButton variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" loading={busy}>
            {busy ? "Starting…" : "Build"}
          </OgButton>
        </div>
      </form>
    </OgDialog>
  );
}
