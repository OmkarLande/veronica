import { useEffect, useRef } from "react";
import { OgCodeBlock, OgDialog } from "@og-ui/react";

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
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (open && wrapRef.current) {
      const pre = wrapRef.current.querySelector("pre");
      if (pre) pre.scrollTop = pre.scrollHeight;
    }
  }, [open, text]);

  return (
    <OgDialog open={open} onOpenChange={onOpenChange} title={title} className="og-dialog--wide">
      <div ref={wrapRef}>
        <OgCodeBlock
          title={title}
          code={text || "(no output)"}
          terminal
          wrap
          copyable
          maxHeight="68vh"
          onCopy={onCopied}
        />
      </div>
    </OgDialog>
  );
}
