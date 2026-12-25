import { useCallback, useEffect, useState } from "react";
import { Users } from "lucide-react";
import { OgAlert, OgButton, OgCard, OgEmptyState, OgSkeleton } from "@og-ui/react";
import { AccessLevels, withLevel } from "@/components/AccessLevels";
import { SectionTitle } from "@/components/PageHeader";
import { api } from "@/lib/api";
import { useStreamer } from "@/lib/streamer";
import { errorText } from "@/lib/utils";
import type { TeamResp } from "@/types";

/** Who can reach this project. Edits the same access as the team page. */
export function ProjectAccessCard({ projectId, onToast }: { projectId: string; onToast: (msg: string, bad?: boolean) => void }) {
  const st = useStreamer();
  const [team, setTeam] = useState<TeamResp | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<TeamResp>("GET", "/api/team").then((t) => {
    setTeam(t);
    setErr("");
  }, (ex) => setErr(errorText(ex))), []);
  useEffect(() => void load(), [load]);

  const members = (team?.people ?? []).filter((p) => p.role === "member");
  const save = async (id: string, level: string) => {
    const p = members.find((m) => m.id === id)!;
    setBusy(true);
    try {
      await api("PUT", `/api/team/members/${id}`, { ...p, grants: withLevel(p.grants, "project", projectId, level) });
      onToast(`Access saved for ${st.user(p.username)}`);
    } catch (ex) {
      onToast(errorText(ex), true);
    }
    await load();
    setBusy(false);
  };

  return (
    <section className="flex flex-col gap-3">
      <SectionTitle icon={<Users className="w-3.5 h-3.5 text-arc" />}>Access</SectionTitle>
      <OgCard>
        <div className="flex flex-col gap-3">
          {err ? (
            <OgAlert variant="danger" role="alert" title="Could not load who has access">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="min-w-0 break-words">{err}</span>
                <OgButton size="sm" onClick={() => void load()}>Retry</OgButton>
              </div>
            </OgAlert>
          ) : !team ? (
            <OgSkeleton shape="text" className="w-40" />
          ) : members.length === 0 ? (
            <OgEmptyState compact title="Only you and other admins" description="Members you give access show up here." actions={<a href="#/settings/team" className="og-button og-button--sm">Manage team</a>} />
          ) : (
            <>
              <p className="text-xs text-muted m-0">The owner and admins can always do everything. A change here applies at once.</p>
              <AccessLevels
                kind="project"
                disabled={busy}
                rows={members.map((p) => ({
                  id: p.id,
                  name: st.user(p.username),
                  note: p.disabled ? "Disabled" : undefined,
                  level: p.grants.find((g) => g.kind === "project" && g.id === projectId)?.level ?? "",
                }))}
                onChange={(id, level) => void save(id, level)}
              />
            </>
          )}
        </div>
      </OgCard>
    </section>
  );
}
