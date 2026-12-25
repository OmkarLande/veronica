import { useState, type ReactNode } from "react";
import { OgButton, OgMenuItem, OgMenuSeparator } from "@og-ui/react";
import { Database, Play, RotateCcw, Square, Terminal } from "lucide-react";
import { MoreMenu } from "@/components/MoreMenu";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { errorText } from "@/lib/utils";

/** Logs plus a menu for one container row. `children` are extra menu items of the page. */
export function ContainerRowActions({
  name,
  serverId,
  serverName,
  running,
  onConnectDb,
  onShowLogs,
  onChanged,
  onToast,
  children,
}: {
  name: string;
  serverId: string;
  /** Added to the log title where the list mixes servers. */
  serverName?: string;
  running: boolean;
  onConnectDb?: () => void;
  onShowLogs: (title: string, text: string) => void;
  onChanged: () => void;
  onToast: (msg: string, bad?: boolean) => void;
  children?: ReactNode;
}) {
  const confirmDialog = useConfirm();
  const [busy, setBusy] = useState(false);
  const url = (op: string) => `/api/containers/${encodeURIComponent(name)}/${op}?server=${encodeURIComponent(serverId)}`;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (ex) {
      onToast(errorText(ex), true);
    } finally {
      setBusy(false);
    }
  };
  const logs = () =>
    run(async () => {
      const r = await api<{ logs: string }>("GET", url("logs"));
      onShowLogs(`Logs · ${name}${serverName ? ` (${serverName})` : ""}`, r.logs);
    });
  const act = (op: "start" | "stop" | "restart") =>
    run(async () => {
      await api("POST", url(op));
      onToast(`${name}: ${op} complete`);
      onChanged();
    });
  const stop = async () => {
    const { confirmed } = await confirmDialog({
      title: `Stop ${name}?`,
      description: "Anything it serves goes offline until you start it again.",
      confirmLabel: "Stop container",
      variant: "danger",
    });
    if (confirmed) await act("stop");
  };

  return (
    <div className="flex items-center justify-end gap-2">
      <OgButton size="sm" loading={busy} aria-label={`Logs of ${name}`} onClick={logs}>
        <Terminal className="w-3 h-3" aria-hidden="true" />
        Logs
      </OgButton>
      <MoreMenu label={`More actions for ${name}`} size="sm">
        {running ? (
          <OgMenuItem disabled={busy} onClick={() => act("restart")}>
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            Restart
          </OgMenuItem>
        ) : (
          <OgMenuItem disabled={busy} onClick={() => act("start")}>
            <Play className="w-4 h-4" aria-hidden="true" />
            Start
          </OgMenuItem>
        )}
        {onConnectDb && (
          <OgMenuItem onClick={onConnectDb}>
            <Database className="w-4 h-4" aria-hidden="true" />
            Connect as database…
          </OgMenuItem>
        )}
        {children}
        {running && (
          <>
            <OgMenuSeparator />
            <OgMenuItem danger disabled={busy} onClick={stop}>
              <Square className="w-4 h-4" aria-hidden="true" />
              Stop…
            </OgMenuItem>
          </>
        )}
      </MoreMenu>
    </div>
  );
}
