import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { api } from "@/lib/api";
import { parseEnv } from "@/lib/utils";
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
  const [envText, setEnvText] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !project) return;
    setBranch(project.branch || "main");
    setCommit("");
    setEnvText("");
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
        env: envText.trim() ? parseEnv(envText) : {},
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Build · ${project.name}`}>
        <form onSubmit={submit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-muted">
              Branch
              <Input value={branch} onChange={(e) => setBranch(e.target.value)} className="mt-1.5" />
            </label>
            <label className="block text-xs text-muted">
              Exact commit (optional)
              <Input
                value={commit}
                onChange={(e) => setCommit(e.target.value)}
                placeholder="a1b2c3d"
                pattern="[0-9a-f]{7,40}"
                className="mt-1.5"
              />
            </label>
          </div>
          <label className="block text-xs text-muted">
            Extra env for this run (optional)
            <Textarea
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
              placeholder={"FEATURE_FLAG=on\nLOG_LEVEL=debug"}
              className="mt-1.5"
            />
          </label>
          <p className="text-xs text-muted">
            {project.mode === "compose"
              ? "Compose: env is exported for docker compose and passed to pipeline steps."
              : "Image: env is added to the new container and pipeline steps."}
          </p>
          {err && <p className="text-xs text-bad">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button variant="primary" type="submit" loading={busy}>
              {busy ? "Starting…" : "▸ Build"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
