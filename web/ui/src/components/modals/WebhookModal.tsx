import { SecretCopyBox } from "@/components/EntityChips";
import { Dialog, DialogContent } from "@/components/ui/dialog";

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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="GitHub webhook">
        {webhook ? (
          <div className="space-y-3 text-sm">
            <p className="text-muted-fg m-0">
              In your repo: <strong>Settings → Webhooks → Add webhook</strong>
            </p>
            <div>
              <div className="text-xs text-muted mb-1">Payload URL</div>
              <SecretCopyBox value={webhook.url} onCopied={onCopied} />
            </div>
            <div>
              <div className="text-xs text-muted mb-1">Content type</div>
              <SecretCopyBox value={webhook.contentType} onCopied={onCopied} />
            </div>
            <div>
              <div className="text-xs text-muted mb-1">Secret</div>
              <SecretCopyBox value={webhook.secret} onCopied={onCopied} />
            </div>
            <p className="text-xs text-muted">
              Pick "Just the push event". Pushes to the deploy branch trigger test → build → deploy.
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted">Loading webhook…</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
