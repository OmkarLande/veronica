import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { OgAlert, OgButton, OgEmptyState, OgInput, OgMenuItem, OgMenuSeparator, OgSelect, OgSkeleton } from "@og-ui/react";
import { MessageField } from "@/components/MessageEditor";
import { MoreMenu } from "@/components/MoreMenu";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { SidePanel } from "@/components/SidePanel";
import { api } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { askBeforeClose, useEscape, useLeaveGuard } from "@/lib/escape";
import { useStreamer } from "@/lib/streamer";
import { dialogFocus } from "@/lib/utils";
import type { NotifyChannel, NotifyType } from "@/types";

const TYPES: Record<NotifyType, string> = {
  discord: "Discord webhook",
  webhook: "Generic webhook (JSON POST)",
  telegram: "Telegram bot",
  email: "Email (SMTP)",
};

const msg = (ex: unknown) => (ex instanceof Error ? ex.message : String(ex));

/** The notification channels behind one API path: a project's own, or the global ones. */
export function NotifyChannels({
  base,
  empty,
  filled,
  deleteNote,
  projectName,
  refreshKey,
  onToast,
}: {
  base: string;
  empty: string;
  filled?: string;
  deleteNote: string;
  /** Set for a project's own channels. */
  projectName?: string;
  refreshKey?: number;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const st = useStreamer();
  const confirmDialog = useConfirm();
  const [channels, setChannels] = useState<NotifyChannel[] | null>(null);
  const [err, setErr] = useState("");
  const [editing, setEditing] = useState<{ channel: NotifyChannel | null } | null>(null);
  const [testing, setTesting] = useState("");

  const load = useCallback(
    () =>
      api<NotifyChannel[]>("GET", base).then(
        (c) => {
          setChannels(c);
          setErr("");
        },
        (ex) => setErr(msg(ex))
      ),
    [base]
  );
  useEffect(() => void load(), [load, refreshKey]);

  const test = async (c: NotifyChannel) => {
    setTesting(c.id);
    try {
      onToast((await api<{ msg: string }>("POST", `${base}/${c.id}/test`)).msg);
    } catch (ex) {
      onToast(msg(ex), true);
    } finally {
      setTesting("");
    }
  };

  const remove = async (c: NotifyChannel) => {
    const { confirmed } = await confirmDialog({
      title: `Delete ${c.name}?`,
      description: deleteNote,
      confirmLabel: "Delete channel",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("DELETE", `${base}/${c.id}`);
      onToast(`Deleted ${c.name}`);
      await load();
    } catch (ex) {
      onToast(msg(ex), true);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {err && (
        <OgAlert variant="danger" role="alert">
          {err}
        </OgAlert>
      )}
      {channels === null ? (
        err ? (
          <OgButton size="sm" className="self-start" onClick={() => void load()}>
            Try again
          </OgButton>
        ) : (
          <OgSkeleton className="w-full h-16" />
        )
      ) : channels.length === 0 ? (
        <OgEmptyState compact title="No channels yet" description={empty} />
      ) : (
        <>
          <ul className="og-surface og-surface--inset divide-y divide-[var(--og-color-divider)] !rounded-[var(--og-radius-md)] list-none m-0 p-0">
            {channels.map((c) => (
              <li key={c.id} className="flex items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-sm truncate">{st.account(c.name)}</div>
                  <div className="text-xs text-muted truncate">
                    {TYPES[c.type] ?? c.type}
                    {c.target && ` · ${st.enabled ? "••••" : c.target}`}
                  </div>
                </div>
                <OgButton size="sm" variant="ghost" loading={testing === c.id} aria-label={`Test ${st.account(c.name)}`} onClick={() => void test(c)}>
                  {testing === c.id ? "Testing…" : "Test"}
                </OgButton>
                <MoreMenu size="sm" label={`More actions for ${st.account(c.name)}`}>
                  <OgMenuItem onClick={() => setEditing({ channel: c })}>Edit</OgMenuItem>
                  <OgMenuSeparator />
                  <OgMenuItem danger onClick={() => void remove(c)}>
                    Delete
                  </OgMenuItem>
                </MoreMenu>
              </li>
            ))}
          </ul>
          {filled && <p className="text-xs text-muted m-0">{filled}</p>}
        </>
      )}
      {channels && (
        <OgButton size="sm" className="self-start" onClick={() => setEditing({ channel: null })}>
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          Add channel
        </OgButton>
      )}
      {editing && (
        <ChannelPanel
          base={base}
          channel={editing.channel}
          projectName={projectName}
          onMessageSaved={() => {
            onToast("Message saved");
            void load();
          }}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            onToast(`Saved ${name}`);
            void load();
          }}
        />
      )}
    </div>
  );
}

function ChannelPanel({
  base,
  channel,
  projectName,
  onClose,
  onSaved,
  onMessageSaved,
}: {
  base: string;
  channel: NotifyChannel | null;
  projectName?: string;
  onClose: () => void;
  onSaved: (name: string) => void;
  onMessageSaved: () => void;
}) {
  const confirmDialog = useConfirm();
  const [initial] = useState({
    name: channel?.name ?? "",
    type: (channel?.type ?? "discord") as NotifyType,
    endpoint: "",
    secret: "",
    username: channel?.username ?? "",
    sender: channel?.sender ?? "",
    target: channel?.target ?? "",
    template: channel?.template ?? "",
  });
  const [f, setF] = useState(initial);
  const [editingMessage, setEditingMessage] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  // A saved channel's message is saved on its own, by the message editor.
  const dirty = JSON.stringify(f) !== JSON.stringify(channel ? { ...initial, template: f.template } : initial);

  const close = async () => {
    if (busy) return;
    if (dirty) {
      const { confirmed } = await confirmDialog({
        title: "Discard what you typed?",
        description: "The channel hasn't been saved.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        variant: "danger",
      });
      if (!confirmed) return;
    }
    onClose();
  };
  // The message editor or, while busy, the password check can be on top; Escape belongs to those.
  useEscape(editingMessage || busy ? null : () => void close());
  const guard = editingMessage ? {} : askBeforeClose(() => void close());
  useLeaveGuard(dirty && !editingMessage, () => void close());

  // The server never sends the address or secret back, so an empty field means "keep it".
  const sameType = channel?.type === f.type;
  const saved = (has: boolean | undefined, example: string) => (sameType && has ? "•••••• saved" : example);
  const keepHint = (has: boolean | undefined) => (sameType && has ? "Leave empty to keep the saved one." : undefined);

  // On a saved channel only the message changes, not what else is being edited here.
  const saveMessage = async (template: string) => {
    if (channel) {
      const { name, type, username = "", sender = "", target = "" } = channel;
      await api("PUT", `${base}/${channel.id}`, { name, type, username, sender, target, template, endpoint: null, secret: null });
      onMessageSaved();
    }
    setF((x) => ({ ...x, template }));
  };

  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const body = { ...f, endpoint: f.endpoint || null, secret: f.secret || null };
      const c = await api<NotifyChannel>(channel ? "PUT" : "POST", channel ? `${base}/${channel.id}` : base, body);
      onSaved(c.name);
    } catch (ex) {
      setErr(msg(ex));
      setBusy(false);
    }
  };

  return (
    <SidePanel
      open
      isForm
      {...guard}
      title={channel ? `Edit ${channel.name}` : "Add a notification channel"}
      footer={
        <>
          <OgButton variant="ghost" data-og-close="" disabled={busy}>
            Cancel
          </OgButton>
          <OgButton variant="primary" type="submit" form="channel-form" loading={busy}>
            {busy ? "Saving…" : channel ? "Save changes" : "Add channel"}
          </OgButton>
        </>
      }
    >
      <form
        id="channel-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
        className="flex flex-col gap-4"
      >
        <OgInput label="Name" ref={dialogFocus} required maxLength={40} value={f.name} onChange={set("name")} placeholder="e.g. alerts" />
        <OgSelect label="Type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as NotifyType })}>
          {Object.entries(TYPES).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </OgSelect>
        {(f.type === "discord" || f.type === "webhook") && (
          <OgInput
            label={f.type === "discord" ? "Discord webhook URL" : "Webhook URL"}
            type="url"
            autoComplete="off"
            required={!sameType}
            value={f.endpoint}
            onChange={set("endpoint")}
            placeholder={saved(channel?.hasEndpoint, f.type === "discord" ? "https://discord.com/api/webhooks/…" : "https://example.com/hooks/veronica")}
            hint={keepHint(channel?.hasEndpoint)}
          />
        )}
        {f.type === "telegram" && <OgInput label="Chat ID" required value={f.target} onChange={set("target")} placeholder="123456789" />}
        {f.type === "email" && (
          <>
            <OgInput label="SMTP server (host:port)" required={!sameType} value={f.endpoint} onChange={set("endpoint")} placeholder={saved(channel?.hasEndpoint, "smtp.resend.com:587")} hint={keepHint(channel?.hasEndpoint)} />
            <OgInput label="SMTP username" value={f.username} onChange={set("username")} autoComplete="off" placeholder="resend" />
            <OgInput label="From" type="email" required value={f.sender} onChange={set("sender")} placeholder="veronica@example.com" />
            <OgInput label="To" type="email" required value={f.target} onChange={set("target")} placeholder="you@example.com" />
          </>
        )}
        {f.type !== "discord" && (
          <OgPasswordInput
            label={f.type === "telegram" ? "Bot token" : f.type === "email" ? "SMTP password" : "Bearer token (optional)"}
            autoComplete="new-password"
            value={f.secret}
            onChange={set("secret")}
            placeholder={saved(channel?.hasSecret, "")}
            hint={keepHint(channel?.hasSecret)}
          />
        )}
        <MessageField value={f.template} type={f.type} projectName={projectName} saveLabel={channel ? undefined : "Use this message"} unsavedBelow={dirty} onSave={saveMessage} onOpenChange={setEditingMessage} />
        {err && (
          <OgAlert variant="danger" role="alert">
            {err}
          </OgAlert>
        )}
      </form>
    </SidePanel>
  );
}
