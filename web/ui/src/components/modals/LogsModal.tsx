import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

export function LogsModal({
  open,
  onOpenChange,
  title,
  text,
  onCopied,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  text: string;
  onCopied: () => void;
}) {
  const preRef = useRef<HTMLPreElement | null>(null);
  useEffect(() => {
    if (open && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [open, text]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} wide>
        <div className="flex justify-end mb-2">
          <Button
            size="sm"
            onClick={async () => {
              await navigator.clipboard.writeText(text || "");
              onCopied();
            }}
          >
            Copy logs
          </Button>
        </div>
        <pre
          ref={preRef}
          className="og-code-block og-code-block--terminal m-0 max-h-[68vh] overflow-y-auto rounded-xl p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-words"
        >
          {text || "(no output)"}
        </pre>
      </DialogContent>
    </Dialog>
  );
}
