import { OgDialog } from "@og-ui/react";
import { SecretCopyBox } from "@/components/EntityChips";

export function WebhookModal({
  open,
  onOpenChange,
  webhook,
  onCopied,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  webhook: { url: string; secret: string; contentType: string } | null;
  onCopied: () => void;
}) {
  return (
    <OgDialog open={open} onOpenChange={onOpenChange} title="GitHub webhook">
      {webhook ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted-fg m-0">
            In your repo: <strong>Settings → Webhooks → Add webhook</strong>
          </p>
          <div className="flex flex-col gap-1">
            <div className="text-xs text-muted">Payload URL</div>
            <SecretCopyBox value={webhook.url} onCopied={onCopied} />
          </div>
          <div className="flex flex-col gap-1">
            <div className="text-xs text-muted">Content type</div>
            <SecretCopyBox value={webhook.contentType} onCopied={onCopied} />
          </div>
          <div className="flex flex-col gap-1">
            <div className="text-xs text-muted">Secret</div>
            <SecretCopyBox value={webhook.secret} onCopied={onCopied} />
          </div>
          <p className="text-xs text-muted">
            Pick "Just the push event". Pushes to the deploy branch trigger test → build → deploy.
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted">Loading webhook…</p>
      )}
    </OgDialog>
  );
}
