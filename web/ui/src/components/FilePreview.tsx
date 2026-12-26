import { useEffect, useRef, useState } from "react";
import { OgAlert, OgSelect, OgSkeleton } from "@og-ui/react";
import { ResultGrid } from "@/components/ResultGrid";
import type { PreviewKind } from "@/lib/filePreview";
import type { QueryResultSet } from "@/types";

type Toast = (msg: string, bad?: boolean) => void;

const BROKEN = "This file couldn't be shown. It may be damaged or password-protected. Download it to open it on your device.";

/** Fetches a file from the bucket, with the server's own message when it fails. */
export async function fetchFile(url: string, signal: AbortSignal): Promise<Response> {
  const res = await fetch(url, { credentials: "same-origin", signal });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error || res.statusText || "The file couldn't be loaded.");
  return res;
}

/** Shows one file read-only. Give it a new `key` for each file. */
export function FilePreview({ kind, name, url, onToast }: { kind: Exclude<PreviewKind, "text">; name: string; url: string; onToast: Toast }) {
  const [failed, setFailed] = useState(false);
  const onError = () => setFailed(true);
  if (failed) {
    return (
      <OgAlert variant="danger" role="alert">
        {kind === "image" ? "This image couldn't be loaded." : "Your browser can't play this file. Download it to play it on your device."}
      </OgAlert>
    );
  }
  switch (kind) {
    case "image":
      return <img onError={onError} src={url} alt={name} className="og-surface og-surface--inset max-w-full min-h-64 object-contain mx-auto !rounded-[var(--og-radius-md)]" />;
    case "video":
      return <video controls playsInline preload="metadata" onError={onError} src={url} aria-label={name} className="w-full max-h-[70vh] rounded-lg bg-black" />;
    case "audio":
      return <audio controls preload="metadata" onError={onError} src={url} aria-label={name} className="w-full" />;
    case "pdf":
      return (
        <>
          <iframe src={url} title={name} className="w-full h-[70vh] rounded-lg border border-border" />
          {/* Phones often can't show a PDF inside a page. */}
          <a href={url} target="_blank" rel="noopener noreferrer" className="og-button self-start">Open in a new tab</a>
        </>
      );
    case "sheet":
      return <Sheets name={name} url={url} onToast={onToast} />;
    default:
      return <OfficeDoc kind={kind} name={name} url={url} />;
  }
}

function OfficeDoc({ kind, name, url }: { kind: "docx" | "pptx"; name: string; url: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [err, setErr] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    const { signal } = ctrl;
    const el = document.createElement("div");
    host.current!.append(el);
    let destroy = () => {};
    const show = async () => {
      let file: Blob;
      try {
        file = await (await fetchFile(url, signal)).blob();
      } catch (ex) {
        if (!signal.aborted) setErr(ex instanceof Error ? ex.message : String(ex));
        throw ex;
      }
      if (kind === "docx") {
        const { renderAsync } = await import("docx-preview");
        if (signal.aborted) return;
        // The document brings its own CSS; a shadow root keeps it off the dashboard.
        const root = el.attachShadow({ mode: "open" });
        const [css, body, fit] = [document.createElement("div"), document.createElement("div"), document.createElement("style")];
        fit.textContent = ".docx-wrapper { background: none !important; padding: 0 !important; width: max-content; min-width: 100%; }";
        root.append(css, body, fit);
        await renderAsync(file, body, css, { useBase64URL: true, renderAltChunks: false });
      } else {
        const { PptxViewer, RECOMMENDED_ZIP_LIMITS } = await import("@aiden0z/pptx-renderer");
        if (signal.aborted) return;
        const options = {
          externalMedia: "block" as const,
          pdfjs: false as const,
          zipLimits: RECOMMENDED_ZIP_LIMITS,
          lazyMedia: true,
          lazySlides: true,
          listOptions: { windowed: true },
          signal,
        };
        const viewer = new PptxViewer(el, options);
        destroy = () => viewer.destroy(); // set before opening, so closing the file midway cleans up too
        await viewer.open(file, options);
      }
      if (!signal.aborted) setState("ready");
    };
    show().catch((ex) => {
      if (signal.aborted) return;
      console.error(ex);
      setState("failed");
    });
    return () => {
      ctrl.abort();
      destroy();
      el.remove();
    };
  }, [kind, url]);

  // Links in a document must not move the dashboard: web links open in a new tab, bookmarks scroll.
  const onClick = (e: React.MouseEvent) => {
    const a = e.nativeEvent.composedPath().find((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement);
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href");
    if (!href) return;
    if (href.startsWith("#")) (a.getRootNode() as Document | ShadowRoot).getElementById(href.slice(1))?.scrollIntoView();
    else if (/^https?:/i.test(href)) window.open(href, "_blank", "noopener,noreferrer");
  };

  return (
    <>
      {state === "loading" && <OgSkeleton className="w-full h-64" aria-label="Loading file" />}
      {state === "failed" && <OgAlert variant="danger" role="alert">{err || BROKEN}</OgAlert>}
      {/* `contain` keeps anything the document positions inside this box. */}
      <div ref={host} hidden={state === "failed"} onClick={onClick} onAuxClick={onClick} tabIndex={0} role="region" aria-label={name} className="overflow-x-auto [contain:content]" />
    </>
  );
}

function Sheets({ name, url, onToast }: { name: string; url: string; onToast: Toast }) {
  const [sheets, setSheets] = useState<{ name: string; result: QueryResultSet }[] | null>(null);
  const [at, setAt] = useState(0);
  const [err, setErr] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    const load = async () => {
      const buf = await (await fetchFile(url, ctrl.signal)).arrayBuffer();
      const { read, utils } = await import("xlsx");
      if (ctrl.signal.aborted) return;
      try {
        // shortcut: parsed on the main thread, move to a worker if big workbooks freeze the tab
        const book = read(buf, { dense: true });
        setSheets(book.SheetNames.map((sheet) => ({ name: sheet, result: toResult(book.Sheets[sheet]["!data"] ?? [], utils) })));
      } catch (ex) {
        console.error(ex);
        setErr(BROKEN);
      }
    };
    load().catch((ex) => !ctrl.signal.aborted && setErr(ex instanceof Error ? ex.message : String(ex)));
    return () => ctrl.abort();
  }, [url]);

  if (err) return <OgAlert variant="danger" role="alert">{err}</OgAlert>;
  if (!sheets) return <OgSkeleton className="w-full h-64" aria-label="Loading file" />;
  if (!sheets.length) return <OgAlert>This workbook has no sheets.</OgAlert>;
  return (
    <>
      {sheets.length > 1 && (
        <OgSelect value={at} onChange={(e) => setAt(Number(e.target.value))} label="Sheet">
          {sheets.map((s, i) => <option key={s.name} value={i}>{s.name}</option>)}
        </OgSelect>
      )}
      <div className="border border-border rounded-lg overflow-hidden">
        <ResultGrid key={at} result={sheets[at].result} dbName={`${name}-${sheets[at].name}`} empty="" onToast={onToast} />
      </div>
    </>
  );
}

function toResult(data: import("xlsx").CellObject[][], utils: typeof import("xlsx").utils): QueryResultSet {
  const width = data.reduce((n, r) => Math.max(n, r?.length ?? 0), 0);
  // Array.from also fills the gaps: empty rows and cells are holes in a dense sheet.
  const rows = Array.from(data, (r) => Array.from({ length: width }, (_, c) => (r?.[c] && utils.format_cell(r[c])) || null));
  const columns = Array.from({ length: width }, (_, c) => ({ name: utils.encode_col(c), type: "" }));
  return { kind: "rows", sql: "", ms: 0, columns, rows, rowCount: rows.length };
}
