import { useEffect, useRef } from "react";
import { OgCodeBlock } from "@og-ui/react";
import { SidePanel } from "@/components/SidePanel";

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
    const pre = open && wrapRef.current?.querySelector("pre");
    if (!pre) return;
    pre.tabIndex = 0; // so the keyboard can scroll it
    pre.scrollTop = pre.scrollHeight;
  }, [open, text]);

  return (
    <SidePanel open={open} onOpenChange={onOpenChange} title={title} size="wide">
      <div ref={wrapRef}>
        <OgCodeBlock
          title="Newest lines last"
          code={text || "(no output)"}
          terminal
          wrap
          copyable
          maxHeight="calc(100dvh - 11rem)"
          onCopy={onCopied}
        />
      </div>
    </SidePanel>
  );
}
