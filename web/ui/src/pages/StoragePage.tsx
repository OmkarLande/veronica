import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  CornerLeftUp,
  Download,
  File as FileIcon,
  Filter,
  Folder,
  FolderPlus,
  FolderUp,
  HardDrive,
  Link2,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import {
  OgAlert,
  OgBadge,
  OgButton,
  OgCard,
  OgCheckbox,
  OgDialog,
  OgDropzone,
  OgEmptyState,
  OgInput,
  OgSelect,
  OgTextarea,
} from "@og-ui/react";
import { SecretCopyBox } from "@/components/EntityChips";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { AccountPicker } from "@/components/AccountPicker";
import { api, withAccount } from "@/lib/api";
import { isEditableTarget } from "@/lib/shortcuts";
import { useStreamer } from "@/lib/streamer";
import { ago, cn, fmtBytes, storage, dialogFocus } from "@/lib/utils";

interface Listing {
  bucket: string;
  prefix: string;
  folders: string[];
  files: { key: string; size: number; modified: string }[];
  next: string;
}
interface ShareLink {
  token: string;
  key: string;
  url: string;
  expiresAt: string;
  createdAt: string;
  createdBy: string;
}

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|ico|bmp)$/i;
const CATEGORIES: [string, RegExp][] = [
  ["Image", IMAGE],
  ["Video", /\.(mp4|mov|mkv|webm|avi)$/i],
  ["Audio", /\.(mp3|wav|flac|m4a|ogg)$/i],
  ["Document", /\.(pdf|docx?|xlsx?|pptx?|txt|md|csv|rtf)$/i],
  ["Archive", /\.(zip|tar|gz|tgz|rar|7z)$/i],
  ["Code", /\.(js|ts|tsx|jsx|json|html|css|py|go|java|c|cpp|rs|sh|ya?ml|sql)$/i],
];
const category = (k: string) => CATEGORIES.find(([, re]) => re.test(k))?.[0] ?? "Other";

const objUrl = (key: string, download = false) =>
  withAccount(`/api/storage/object?key=${encodeURIComponent(key)}${download ? "&download=1" : ""}`);
const base = (k: string) => k.replace(/\/$/, "").split("/").pop() || k;
const parentOf = (p: string) => p.replace(/[^/]+\/$/, "");
const fmtDate = (ts?: string) => {
  const d = ts ? new Date(ts) : null;
  return d && d.getFullYear() > 1 ? d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
};
type SortBy = "name" | "size" | "modified" | "type";
const SORTS: [SortBy, string][] = [["name", "Name"], ["size", "Size"], ["modified", "Last edited"], ["type", "Type"]];
const DAY = 86400000;
const AGES: [string, string, number][] = [["any", "Any time", 0], ["day", "Last 24 hours", DAY], ["week", "Last 7 days", 7 * DAY], ["month", "Last 30 days", 30 * DAY], ["year", "Last year", 365 * DAY]];
const MB = 1 << 20;
const SIZES: [string, string, number, number][] = [["any", "Any size", 0, Infinity], ["s", "Under 1 MB", 0, MB], ["m", "1 – 10 MB", MB, 10 * MB], ["l", "10 – 100 MB", 10 * MB, 100 * MB], ["xl", "Over 100 MB", 100 * MB, Infinity]];
const msg = (ex: unknown) => (ex instanceof Error ? ex.message : String(ex));

// A file picked for upload; path is relative to the current folder ("photos/a.png").
interface Staged {
  file: File;
  path: string;
  on: boolean;
}
const MAX_UPLOAD = 64 << 20; // matches the server limit

function readAll(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const next = () =>
      reader.readEntries((batch) => {
        if (batch.length) {
          all.push(...batch);
          next();
        } else resolve(all);
      }, reject);
    next();
  });
}

async function walk(e: FileSystemEntry, out: Staged[]): Promise<void> {
  if (e.isFile) {
    const f = await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej));
    out.push({ file: f, path: e.fullPath.replace(/^\//, ""), on: f.size <= MAX_UPLOAD });
  } else {
    for (const c of await readAll(e as FileSystemDirectoryEntry)) await walk(c, out);
  }
}

function saveUrl(href: string) {
  const a = document.createElement("a");
  a.href = href;
  a.click();
}

async function upload(key: string, body: Blob | null, type: string) {
  const res = await fetch(objUrl(key), {
    method: "PUT",
    headers: { "X-Veronica": "1", "Content-Type": type },
    credentials: "same-origin",
    body,
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error || res.statusText);
}

export function StoragePage({
  prefix,
  refreshKey,
  onRefresh,
  onToast,
}: {
  prefix: string;
  refreshKey: number;
  onRefresh: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [list, setList] = useState<Listing | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const [kind, setKind] = useState("all"); // all | folders | files
  const [age, setAge] = useState("any");
  const [sizeRange, setSizeRange] = useState("any");
  const [sort, setSort] = useState<{ by: SortBy; dir: "asc" | "desc" }>(() => storage.get("veronica.storage.sort", { by: "name" as SortBy, dir: "asc" as const }));
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const st = useStreamer();
  const [total, setTotal] = useState<{ bytes: number; files: number; latest?: string } | null | undefined>(undefined);
  const [sizes, setSizes] = useState<Record<string, { bytes: number; files: number; latest?: string } | null>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ mode: "folder" | "rename"; from: string } | null>(null);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [sharing, setSharing] = useState<string[] | null>(null);
  const [links, setLinks] = useState(false);
  const [staged, setStaged] = useState<Staged[] | null>(null);
  const [hist, setHist] = useState<{ stack: string[]; idx: number }>(() => ({ stack: [prefix], idx: 0 }));
  const skipPushRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (skipPushRef.current) {
      skipPushRef.current = false;
      return;
    }
    setHist((h) =>
      h.stack[h.idx] === prefix ? h : { stack: [...h.stack.slice(0, h.idx + 1), prefix], idx: h.idx + 1 }
    );
  }, [prefix]);

  const fetchPage = useCallback(
    (after: string, signal?: AbortSignal) =>
      api<Listing>("GET", `/api/storage?prefix=${encodeURIComponent(prefix)}&after=${encodeURIComponent(after)}`, undefined, signal),
    [prefix]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    setList(null);
    setErr("");
    setQ("");
    setCat("all");
    setKind("all");
    setAge("any");
    setSizeRange("any");
    setSel(new Set());
    setSizes({});
    fetchPage("", ctrl.signal)
      .then((l) => !ctrl.signal.aborted && setList(l))
      .catch((ex) => !ctrl.signal.aborted && setErr(msg(ex)));
    return () => ctrl.abort();
  }, [fetchPage, refreshKey]);

  useEffect(() => {
    const ctrl = new AbortController();
    setTotal(undefined);
    api<{ bytes: number; files: number; latest?: string }>("GET", "/api/storage/size?prefix=", undefined, ctrl.signal)
      .then((t) => !ctrl.signal.aborted && setTotal(t))
      .catch(() => !ctrl.signal.aborted && setTotal(null));
    return () => ctrl.abort();
  }, [refreshKey]);

  // Folder sizes need a walk of each folder, so fetch them a few at a time after the list shows.
  const folderKey = list?.folders.join("\n") ?? "";
  useEffect(() => {
    if (!folderKey) return;
    const ctrl = new AbortController();
    const queue = folderKey.split("\n");
    const worker = async () => {
      for (let f = queue.shift(); f && !ctrl.signal.aborted; f = queue.shift()) {
        const r = await api<{ bytes: number; files: number; latest?: string }>("GET", `/api/storage/size?prefix=${encodeURIComponent(f)}`, undefined, ctrl.signal).catch(() => null);
        if (!ctrl.signal.aborted) setSizes((s) => ({ ...s, [f]: r }));
      }
    };
    void Promise.all([worker(), worker(), worker()]);
    return () => ctrl.abort();
  }, [folderKey]);

  const more = async () => {
    if (!list) return;
    try {
      const l = await fetchPage(list.next);
      setList({ ...l, folders: [...list.folders, ...l.folders], files: [...list.files, ...l.files] });
    } catch (ex) {
      onToast(msg(ex), true);
    }
  };

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      onToast(done);
      onRefresh();
    } catch (ex) {
      onToast(msg(ex), true);
    } finally {
      setBusy(false);
    }
  };

  const uploadBatch = (picked: File[]) => {
    if (!picked.length) return;
    const n = picked.length;
    run(async () => {
      for (const f of picked) await upload(prefix + f.name, f, f.type || "application/octet-stream");
    }, `Uploaded ${n} file${n === 1 ? "" : "s"}`);
  };

  const onFiles = (files: FileList | null) => {
    if (!files?.length) return;
    uploadBatch(Array.from(files));
    if (fileInput.current) fileInput.current.value = "";
  };

  const onFolderPick = (files: FileList | null) => {
    const picked = files ? Array.from(files) : [];
    if (folderInput.current) folderInput.current.value = "";
    if (picked.length) setStaged(picked.map((f) => ({ file: f, path: f.webkitRelativePath || f.name, on: f.size <= MAX_UPLOAD })));
  };

  // Plain files upload straight away; a dropped folder is walked and shown for review first.
  const onDrop = async (dt: DataTransfer) => {
    const entries = Array.from(dt.items)
      .map((i) => i.webkitGetAsEntry())
      .filter((e): e is FileSystemEntry => !!e);
    if (!entries.some((e) => e.isDirectory)) return onFiles(dt.files);
    const out: Staged[] = [];
    try {
      for (const e of entries) await walk(e, out);
    } catch (ex) {
      return onToast(msg(ex), true);
    }
    if (out.length) setStaged(out);
    else onToast("That folder has no files", true);
  };

  const go = (p: string) => {
    location.hash = p ? `#/storage?p=${encodeURIComponent(p)}` : "#/storage";
  };
  const canBack = hist.idx > 0 || prefix !== "";
  const canForward = hist.idx < hist.stack.length - 1;
  const goBack = useCallback(() => {
    if (hist.idx > 0) {
      const nextIdx = hist.idx - 1;
      skipPushRef.current = true;
      setHist((h) => ({ ...h, idx: nextIdx }));
      go(hist.stack[nextIdx]);
    } else if (prefix) {
      go(parentOf(prefix));
    }
  }, [hist, prefix]);
  const goForward = useCallback(() => {
    if (hist.idx < hist.stack.length - 1) {
      const nextIdx = hist.idx + 1;
      skipPushRef.current = true;
      setHist((h) => ({ ...h, idx: nextIdx }));
      go(hist.stack[nextIdx]);
    }
  }, [hist]);
  const toggle = (k: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (!n.delete(k)) n.add(k);
      return n;
    });

  const downloadKeys = (keys: string[]) =>
    keys.length === 1 && !keys[0].endsWith("/")
      ? saveUrl(objUrl(keys[0], true))
      : saveUrl(withAccount("/api/storage/zip?" + keys.map((k) => "key=" + encodeURIComponent(k)).join("&")));

  const needle = q.trim().toLowerCase();
  const newer = (ts: string | undefined, ms: number) => ms === 0 || (!!ts && Date.now() - new Date(ts).getTime() <= ms);
  const ageMs = AGES.find((a) => a[0] === age)?.[2] ?? 0;
  const [, , minSize, maxSize] = SIZES.find((z) => z[0] === sizeRange) ?? SIZES[0];
  const dir = sort.dir === "asc" ? 1 : -1;
  const when = (ts?: string) => (ts ? new Date(ts).getTime() || 0 : 0);
  const nameCmp = (a: string, b: string) => base(a).localeCompare(base(b), undefined, { numeric: true, sensitivity: "base" });
  // Folder sizes and dates arrive after the list; a folder still loading is not hidden by those filters.
  const folders = (list?.folders ?? [])
    .filter((f) => {
      const z = sizes[f];
      return (
        cat === "all" && kind !== "files" && base(f).toLowerCase().includes(needle) &&
        (!z || (newer(z.latest, ageMs) && z.bytes >= minSize && z.bytes < maxSize))
      );
    })
    .sort((a, b) => {
      const za = sizes[a], zb = sizes[b];
      if (sort.by === "size") return ((za?.bytes ?? -1) - (zb?.bytes ?? -1)) * dir;
      if (sort.by === "modified") return (when(za?.latest) - when(zb?.latest)) * dir;
      return nameCmp(a, b) * dir;
    });
  const files = (list?.files ?? [])
    .filter(
      (f) =>
        kind !== "folders" && (cat === "all" || category(f.key) === cat) && base(f.key).toLowerCase().includes(needle) &&
        newer(f.modified, ageMs) && f.size >= minSize && f.size < maxSize
    )
    .sort((a, b) => {
      if (sort.by === "size") return (a.size - b.size) * dir;
      if (sort.by === "modified") return (when(a.modified) - when(b.modified)) * dir;
      if (sort.by === "type") return (category(a.key).localeCompare(category(b.key)) || nameCmp(a.key, b.key)) * dir;
      return nameCmp(a.key, b.key) * dir;
    });
  const filtering = q !== "" || cat !== "all" || kind !== "all" || age !== "any" || sizeRange !== "any";
  const resetFilters = () => {
    setQ("");
    setCat("all");
    setKind("all");
    setAge("any");
    setSizeRange("any");
  };
  const setSortBy = (by: SortBy) => {
    const next = { ...sort, by };
    setSort(next);
    storage.set("veronica.storage.sort", next);
  };
  const flipSort = () => {
    const next = { ...sort, dir: sort.dir === "asc" ? ("desc" as const) : ("asc" as const) };
    setSort(next);
    storage.set("veronica.storage.sort", next);
  };
  const allKeys = [...folders, ...files.map((f) => f.key)];
  const picked = Array.from(sel);
  const pickedFiles = picked.filter((k) => !k.endsWith("/"));

  // Keyboard: Alt+ArrowLeft/Right back/forward, Backspace/Alt+ArrowUp up, U upload, A select all, Esc clear, Delete remove selected, N new folder.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const modalOpen = !!document.querySelector('dialog[open], [role="dialog"]');
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (modalOpen) return;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          goBack();
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          goForward();
        } else if (e.key === "ArrowUp" && prefix) {
          e.preventDefault();
          go(parentOf(prefix));
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target) || modalOpen) return;
      const k = e.key.toLowerCase();
      if (k === "u") {
        e.preventDefault();
        fileInput.current?.click();
      } else if (k === "a") {
        e.preventDefault();
        setSel((cur) => (cur.size === allKeys.length ? new Set() : new Set(allKeys)));
      } else if (e.key === "Escape") {
        setSel(new Set());
      } else if ((e.key === "Delete" || k === "x") && sel.size) {
        setDeleting(Array.from(sel));
      } else if (e.key === "Backspace" && prefix) {
        e.preventDefault();
        go(parentOf(prefix));
      }
    };
    const onNew = () => setNaming({ mode: "folder", from: "" });
    window.addEventListener("keydown", onKey);
    window.addEventListener("veronica:new", onNew);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("veronica:new", onNew);
    };
  }, [allKeys.length, folders, files, sel, prefix, goBack, goForward]);

  if (err) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Storage" micro="BUCKET BROWSER" actions={<AccountPicker kind="storage" onChange={() => { go(""); onRefresh(); }} />} />
        <OgCard>
          <h3 className="text-base font-semibold flex items-center gap-2 m-0">
            <HardDrive className="w-4 h-4" aria-hidden="true" />
            Connect your bucket
          </h3>
          <p className="text-sm text-muted">{err}</p>
          <a href="#/settings" className="og-button og-button--primary og-button--sm">
            Open Settings
          </a>
        </OgCard>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Storage"
        micro="BUCKET BROWSER"
        breadcrumbs={
          prefix
            ? [
                { label: <span className="font-mono">root</span>, href: "#/storage" },
                ...prefix
                  .split("/")
                  .filter(Boolean)
                  .map((seg, idx, arr) => {
                    const subPath = arr.slice(0, idx + 1).join("/") + "/";
                    const last = idx === arr.length - 1;
                    return {
                      label: <span className="font-mono">{seg}</span>,
                      href: last ? undefined : `#/storage?p=${encodeURIComponent(subPath)}`,
                    };
                  }),
              ]
            : undefined
        }
        sub={
          <span className="font-mono text-xs">
            {list?.bucket ? st.bucket(list.bucket) : "…"}/{prefix}
            <span className="text-muted"> · {total === undefined ? "…" : total ? `${fmtBytes(total.bytes)} · ${total.files} file${total.files === 1 ? "" : "s"}` : "size unavailable"}</span>
          </span>
        }
        actions={
          <>
            <div className="inline-flex items-center gap-1">
              <OgButton icon disabled={!canBack} onClick={goBack} title="Go back (Alt+←)" aria-label="Go back">
                <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              </OgButton>
              <OgButton icon disabled={!canForward} onClick={goForward} title="Go forward (Alt+→)" aria-label="Go forward">
                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
              </OgButton>
              <OgButton icon disabled={!prefix} onClick={() => go(parentOf(prefix))} title="Up one folder (Backspace)" aria-label="Up one folder">
                <CornerLeftUp className="w-3.5 h-3.5" aria-hidden="true" />
              </OgButton>
            </div>
            <AccountPicker kind="storage" onChange={() => { setHist({ stack: [""], idx: 0 }); go(""); onRefresh(); }} />
            <OgButton onClick={() => setLinks(true)}><Link2 className="w-3.5 h-3.5" aria-hidden="true" />Links</OgButton>
            <OgButton onClick={onRefresh}><RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />Refresh</OgButton>
            <OgButton disabled={busy} onClick={() => folderInput.current?.click()}><FolderUp className="w-3.5 h-3.5" aria-hidden="true" />Upload folder</OgButton>
            <OgButton variant="primary" onClick={() => setNaming({ mode: "folder", from: "" })}><FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />New folder</OgButton>
          </>
        }
      />

      <section className="flex flex-col gap-3">
        {picked.length > 0 && (
          <div className="og-surface flex items-center gap-3 flex-wrap rounded-2xl border border-border px-4 py-3">
            <span className="text-sm text-muted">{picked.length} item{picked.length === 1 ? "" : "s"} selected</span>
            <button className="text-xs text-muted hover:text-foreground flex items-center gap-1 cursor-pointer" onClick={() => setSel(new Set())}><X className="w-3 h-3" aria-hidden="true" />Clear</button>
            <div className="flex gap-2 ml-auto flex-wrap">
              <OgButton size="sm" onClick={() => downloadKeys(picked)}><Download className="w-3.5 h-3.5" aria-hidden="true" />Download selected</OgButton>
              <OgButton size="sm" variant="danger" onClick={() => setDeleting(picked)}><Trash2 className="w-3.5 h-3.5" aria-hidden="true" />Delete selected</OgButton>
              <OgButton size="sm" disabled={pickedFiles.length === 0} onClick={() => setSharing(pickedFiles)}><Share2 className="w-3.5 h-3.5" aria-hidden="true" />Share selected</OgButton>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[220px] max-w-[380px]">
            <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
            <OgInput data-page-search="true" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files and folders… (Press F)" aria-label="Search files and folders" className="vero-input-icon" />
          </div>
          <div className="flex items-center gap-2 flex-wrap text-xs text-muted">
            <Filter className="w-3.5 h-3.5" aria-hidden="true" />
            <OgSelect value={kind} onChange={(e) => setKind(e.target.value)} className="og-select--sm" aria-label="Show">
              <option value="all">Files &amp; folders</option>
              <option value="files">Files only</option>
              <option value="folders">Folders only</option>
            </OgSelect>
            <OgSelect value={cat} onChange={(e) => setCat(e.target.value)} className="og-select--sm" aria-label="Type">
              <option value="all">All types</option>
              {[...CATEGORIES.map(([n]) => n), "Other"].map((n) => <option key={n} value={n}>{n}</option>)}
            </OgSelect>
            <OgSelect value={age} onChange={(e) => setAge(e.target.value)} className="og-select--sm" aria-label="Last edited">
              {AGES.map(([v, l]) => <option key={v} value={v}>{v === "any" ? "Edited any time" : `Edited ${l.toLowerCase()}`}</option>)}
            </OgSelect>
            <OgSelect value={sizeRange} onChange={(e) => setSizeRange(e.target.value)} className="og-select--sm" aria-label="Size">
              {SIZES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </OgSelect>
            <span className="h-5 w-px bg-border" />
            <OgSelect value={sort.by} onChange={(e) => setSortBy(e.target.value as SortBy)} className="og-select--sm" aria-label="Sort by">
              {SORTS.map(([v, l]) => <option key={v} value={v}>Sort: {l}</option>)}
            </OgSelect>
            <OgButton
              icon
              title={sort.dir === "asc" ? "Ascending" : "Descending"}
              aria-label={sort.dir === "asc" ? "Sort ascending (click for descending)" : "Sort descending (click for ascending)"}
              onClick={flipSort}
            >
              {sort.dir === "asc" ? <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" /> : <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />}
            </OgButton>
            {filtering && <OgButton size="sm" variant="ghost" onClick={resetFilters}><X className="w-3 h-3" aria-hidden="true" />Reset</OgButton>}
          </div>
        </div>

        <input ref={fileInput} type="file" multiple hidden onChange={(e) => onFiles(e.target.files)} />
        <input ref={folderInput} type="file" hidden onChange={(e) => onFolderPick(e.target.files)} {...{ webkitdirectory: "" }} />
        <div
          onDropCapture={(e) => {
            const items = e.dataTransfer?.items ? Array.from(e.dataTransfer.items) : [];
            if (items.some((i) => i.webkitGetAsEntry?.()?.isDirectory)) {
              e.preventDefault();
              e.stopPropagation();
              void onDrop(e.dataTransfer);
            }
          }}
        >
          <OgDropzone
            multiple
            disabled={busy}
            title={busy ? "Working…" : "Drop files or folders, or click to upload"}
            hint="Press U to upload · Max 64 MB per file"
            onFiles={uploadBatch}
          />
        </div>

        {!list ? (
          <PageSkeleton cards={4} />
        ) : folders.length + files.length === 0 ? (
          <OgEmptyState
            title={filtering ? "Nothing matches these filters" : "This folder is empty"}
            description={filtering ? "Try clearing your active filters." : "Drop files or folders above to upload into this prefix."}
            actions={filtering ? <OgButton onClick={resetFilters}>Reset filters</OgButton> : undefined}
          />
        ) : (
          <div className="og-surface overflow-hidden">
            <div className="flex items-center gap-3 px-4 py-3 border-b border-border bg-card-2/45 text-xs text-muted select-none">
              <OgCheckbox
                checked={allKeys.length > 0 && sel.size === allKeys.length}
                indeterminate={sel.size > 0 && sel.size < allKeys.length}
                onChange={() => setSel(sel.size === allKeys.length ? new Set() : new Set(allKeys))}
                label={`Select all (${allKeys.length})`}
              />
            </div>
            {folders.map((f) => {
              const sz = sizes[f];
              return (
                <Row key={f} checked={sel.has(f)} onCheck={() => toggle(f)}>
                  <button className="flex items-center gap-3 font-semibold hover:text-arc cursor-pointer min-w-0 flex-1 basis-40" onClick={() => go(f)}>
                    <Folder className="w-4 h-4 shrink-0 text-arc" /><span className="truncate">{base(f)}</span>
                  </button>
                  <div className="ml-auto flex items-center gap-3 shrink-0">
                    <RowActions onRename={() => setNaming({ mode: "rename", from: f })} onDelete={() => setDeleting([f])} />
                    <span className="text-xs text-muted w-36 text-right whitespace-nowrap hidden md:block" title="Newest edit inside this folder">
                      {sz ? fmtDate(sz.latest) : sz === undefined ? "…" : "—"}
                    </span>
                    <span className="text-xs text-muted w-28 text-right whitespace-nowrap">
                      {sz === undefined ? "…" : sz ? `${fmtBytes(sz.bytes)} · ${sz.files} file${sz.files === 1 ? "" : "s"}` : "—"}
                    </span>
                    <button title="Download as zip" className="text-muted hover:text-arc cursor-pointer" onClick={() => downloadKeys([f])}><Download className="w-4 h-4" /></button>
                  </div>
                </Row>
              );
            })}
            {files.map((f) => (
              <Row key={f.key} checked={sel.has(f.key)} onCheck={() => toggle(f.key)}>
                <button className="flex items-center gap-3 font-medium hover:text-arc cursor-pointer min-w-0 flex-1 basis-40" onClick={() => setOpen(f.key)}>
                  <FileIcon className="w-4 h-4 text-muted shrink-0" /><span className="truncate">{base(f.key)}</span>
                </button>
                <div className="ml-auto flex items-center gap-3 shrink-0">
                  <RowActions onRename={() => setNaming({ mode: "rename", from: f.key })} onShare={() => setSharing([f.key])} onDelete={() => setDeleting([f.key])} />
                  <OgBadge>{category(f.key).toUpperCase()}</OgBadge>
                  <span className="text-xs text-muted w-36 text-right whitespace-nowrap hidden md:block" title={`Last edited ${ago(f.modified)}`}>{fmtDate(f.modified)}</span>
                  <span className="text-xs text-muted w-16 text-right whitespace-nowrap">{fmtBytes(f.size)}</span>
                  <button title="Download" className="text-muted hover:text-arc cursor-pointer" onClick={() => saveUrl(objUrl(f.key, true))}><Download className="w-4 h-4" /></button>
                </div>
              </Row>
            ))}
          </div>
        )}
        {list?.next && <div className="text-center"><OgButton onClick={more}>Load more</OgButton></div>}
      </section>

      {naming && (
        <NameDialog
          title={naming.mode === "folder" ? "New folder" : `Rename ${base(naming.from)}`}
          initial={naming.mode === "folder" ? "" : naming.from}
          hint={naming.mode === "rename" ? "Full path: change folders here to move it." : `Created inside ${prefix || "the bucket root"}`}
          onClose={() => setNaming(null)}
          onSubmit={(v) => {
            const dir = naming.from.endsWith("/");
            const name = v.trim().replace(/^\/+/, "").replace(/\/+$/, "");
            const from = naming.from;
            const mode = naming.mode;
            setNaming(null);
            if (!name) return;
            if (mode === "folder") run(() => upload(prefix + name + "/", null, "application/x-directory"), "Folder created");
            else run(() => api("POST", "/api/storage/move", { from, to: name + (dir ? "/" : "") }), "Renamed");
          }}
        />
      )}
      {deleting && (
        <OgDialog open onOpenChange={(o) => !o && setDeleting(null)} title="Confirm delete">
          <div className="flex flex-col gap-4">
            <p className="text-sm m-0">
              Delete {deleting.length === 1 ? (deleting[0].endsWith("/") ? "this folder and everything in it" : "this file") : `these ${deleting.length} items (folders include everything in them)`}? This cannot be undone.
            </p>
            <div className="og-surface og-surface--inset rounded-xl border border-border px-3 py-2 font-mono text-xs max-h-40 overflow-y-auto">
              {deleting.map((k) => <div key={k}>{base(k)}{k.endsWith("/") ? "/" : ""}</div>)}
            </div>
            <div className="flex justify-end gap-2">
              <OgButton variant="danger" onClick={() => {
                const keys = deleting;
                setDeleting(null);
                run(async () => { for (const k of keys) await api("DELETE", objUrl(k)); }, "Deleted");
              }}>Delete</OgButton>
              <OgButton onClick={() => setDeleting(null)}>Cancel</OgButton>
            </div>
          </div>
        </OgDialog>
      )}
      {staged && (
        <UploadDialog
          items={staged}
          prefix={prefix}
          onClose={() => setStaged(null)}
          onUploaded={(n) => { onToast(`Uploaded ${n} file${n === 1 ? "" : "s"}`); onRefresh(); }}
        />
      )}
      {sharing && <ShareDialog keys={sharing} onClose={() => setSharing(null)} onToast={onToast} />}
      {links && <LinksDialog onClose={() => setLinks(false)} onToast={onToast} />}
      {open && (
        <FileDialog
          fileKey={open}
          fileKeys={files.map((f) => f.key)}
          onSelectFile={setOpen}
          onClose={() => setOpen(null)}
          onSaved={() => { onToast("Saved"); onRefresh(); }}
        />
      )}
    </div>
  );
}

function Row({ checked, onCheck, children }: { checked: boolean; onCheck: () => void; children: React.ReactNode }) {
  return (
    <div className={cn("group flex flex-wrap items-center gap-3 px-4 py-3 border-b border-border last:border-b-0 text-[13.5px] transition-colors", checked ? "bg-primary/15" : "hover:bg-card-2")}>
      <OgCheckbox checked={checked} onChange={onCheck} aria-label="Select item" />
      {children}
    </div>
  );
}

function RowActions({ onRename, onShare, onDelete }: { onRename: () => void; onShare?: () => void; onDelete: () => void }) {
  return (
    <div className="flex items-center gap-2 text-muted pointer-fine:opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
      <button aria-label="Rename or move" title="Rename or move" className="pointer-coarse:p-4 hover:text-foreground cursor-pointer" onClick={onRename}><Pencil className="w-3.5 h-3.5" /></button>
      {onShare && <button aria-label="Share" title="Share" className="pointer-coarse:p-4 hover:text-foreground cursor-pointer" onClick={onShare}><Share2 className="w-3.5 h-3.5" /></button>}
      <button aria-label="Delete" title="Delete" className="pointer-coarse:p-4 hover:text-bad cursor-pointer" onClick={onDelete}><Trash2 className="w-3.5 h-3.5" /></button>
    </div>
  );
}

function NameDialog({ title, initial, hint, onClose, onSubmit }: { title: string; initial: string; hint: string; onClose: () => void; onSubmit: (v: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <OgDialog open onOpenChange={(o) => !o && onClose()} title={title}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit(v); }} className="flex flex-col gap-4">
        <OgInput ref={dialogFocus} aria-label={title} value={v} onChange={(e) => setV(e.target.value)} hint={hint} />
        <div className="flex justify-end gap-2">
          <OgButton onClick={onClose}>Cancel</OgButton>
          <OgButton variant="primary" type="submit">OK</OgButton>
        </div>
      </form>
    </OgDialog>
  );
}

function UploadDialog({ items, prefix, onClose, onUploaded }: { items: Staged[]; prefix: string; onClose: () => void; onUploaded: (n: number) => void }) {
  const [rows, setRows] = useState(items);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);

  const chosen = rows.filter((r) => r.on);
  const total = chosen.reduce((n, r) => n + r.file.size, 0);
  const flip = (path: string) => setRows((rs) => rs.map((r) => (r.path === path && r.file.size <= MAX_UPLOAD ? { ...r, on: !r.on } : r)));
  const setAll = (on: boolean) => setRows((rs) => rs.map((r) => ({ ...r, on: on && r.file.size <= MAX_UPLOAD })));

  const push = async () => {
    setRunning(true);
    setFailed([]);
    const bad: Staged[] = [];
    let ok = 0;
    for (const r of chosen) {
      try {
        await upload(prefix + r.path, r.file, r.file.type || "application/octet-stream");
        ok++;
      } catch (ex) {
        bad.push(r);
        setFailed((f) => [...f, `${r.path}: ${msg(ex)}`]);
      }
      setDone(ok + bad.length);
    }
    setRunning(false);
    if (ok) onUploaded(ok);
    if (bad.length) {
      setRows(bad); // keep only what failed so the retry is one click
      setDone(0);
    } else onClose();
  };

  return (
    <OgDialog
      open
      onOpenChange={(o) => !o && !running && onClose()}
      onCancel={(e) => {
        if (running) e.preventDefault();
      }}
      title={`Upload ${rows.length} file${rows.length === 1 ? "" : "s"}`}
      className="og-dialog--wide"
    >
      <div className="flex flex-col gap-3">
        <p className="text-xs text-muted m-0">
          Into <span className="font-mono">/{prefix}</span>. Files with the same path are overwritten. Empty folders aren't uploaded.
        </p>
        <div className="flex items-center gap-3 text-xs">
          <span className="text-muted">{chosen.length} selected · {fmtBytes(total)}</span>
          <button disabled={running} className="text-arc hover:underline cursor-pointer" onClick={() => setAll(true)}>Select all</button>
          <button disabled={running} className="text-arc hover:underline cursor-pointer" onClick={() => setAll(false)}>None</button>
        </div>
        <div className="rounded-xl border border-border max-h-[45vh] overflow-y-auto">
          {rows.map((r) => {
            const big = r.file.size > MAX_UPLOAD;
            return (
              <div key={r.path} className={cn("flex items-center gap-3 px-3 py-2 border-b border-border last:border-b-0 text-[13px]", big ? "opacity-50" : "hover:bg-card-2")}>
                <OgCheckbox checked={r.on} disabled={big || running} onChange={() => flip(r.path)} aria-label={r.path} />
                <span className="font-mono truncate flex-1 cursor-pointer" title={r.path} onClick={() => !big && !running && flip(r.path)}>{r.path}</span>
                <span className="text-xs text-muted whitespace-nowrap">{big ? "over 64 MB: skipped" : fmtBytes(r.file.size)}</span>
              </div>
            );
          })}
        </div>
        {failed.length > 0 && (
          <OgAlert variant="danger" role="alert" className="max-h-24 overflow-y-auto">
            {failed.map((f) => <div key={f}>{f}</div>)}
          </OgAlert>
        )}
        <div className="flex items-center justify-end gap-2">
          {running && <span className="text-xs text-muted mr-auto">Uploading {done}/{chosen.length}…</span>}
          <OgButton disabled={running} onClick={onClose}>Cancel</OgButton>
          <OgButton variant="primary" disabled={chosen.length === 0} loading={running} onClick={push}>
            {running ? "Uploading…" : failed.length ? `Retry ${chosen.length} failed` : `Upload ${chosen.length} file${chosen.length === 1 ? "" : "s"}`}
          </OgButton>
        </div>
      </div>
    </OgDialog>
  );
}

const UNITS = { minutes: 60, hours: 3600, days: 86400 } as const;
const QUICK: [string, number, keyof typeof UNITS][] = [["15 min", 15, "minutes"], ["1 hour", 1, "hours"], ["1 day", 1, "days"], ["1 week", 7, "days"]];

function ShareDialog({ keys, onClose, onToast }: { keys: string[]; onClose: () => void; onToast: (m: string, bad?: boolean) => void }) {
  const [kind, setKind] = useState<"veronica" | "s3">("veronica");
  const [never, setNever] = useState(false);
  const [n, setN] = useState("1");
  const [unit, setUnit] = useState<keyof typeof UNITS>("hours");
  const [out, setOut] = useState<{ key: string; url: string }[] | null>(null);
  const [busy, setBusy] = useState(false);

  const seconds = never && kind === "veronica" ? 0 : Math.round(Number(n) * UNITS[unit]);
  const generate = async () => {
    setBusy(true);
    try {
      const res: { key: string; url: string }[] = [];
      for (const key of keys) {
        const r = await api<{ url: string }>("POST", "/api/storage/shares", { key, seconds, kind });
        res.push({ key, url: r.url });
      }
      setOut(res);
    } catch (ex) {
      onToast(msg(ex), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <OgDialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      title={keys.length === 1 ? `Share "${base(keys[0])}"` : `Share ${keys.length} files`}
    >
      {out ? (
        <div className="space-y-2">
          {out.map((o) => (
            <div className="flex flex-col gap-1" key={o.key}>
              {out.length > 1 && <div className="text-xs text-muted">{base(o.key)}</div>}
              <SecretCopyBox value={o.url} onCopied={() => onToast("Link copied")} />
            </div>
          ))}
          <div className="flex justify-end"><OgButton onClick={onClose}>Done</OgButton></div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 text-xs">
            {([["veronica", "Veronica link", "Any duration or never expires. Revocable under Links."], ["s3", "Direct S3 link", "Straight from the bucket. 7 days max, can't be revoked."]] as const).map(([k, t, d]) => (
              <button key={k} onClick={() => setKind(k)} className={cn("text-left flex flex-col gap-1 rounded-xl border p-3 cursor-pointer", kind === k ? "border-arc bg-arc/5" : "border-border hover:border-border-hi")}>
                <div className="font-semibold text-[13px]">{t}</div>
                <div className="text-muted">{d}</div>
              </button>
            ))}
          </div>
          {kind === "veronica" && (
            <OgCheckbox checked={never} onChange={(e) => setNever(e.target.checked)} label="Never expires" />
          )}
          {!(never && kind === "veronica") && (
            <>
              <div className="text-xs text-muted">Valid for</div>
              <div className="grid grid-cols-2 gap-3">
                <OgInput type="number" min={1} aria-label="Duration" value={n} onChange={(e) => setN(e.target.value)} />
                <OgSelect value={unit} onChange={(e) => setUnit(e.target.value as keyof typeof UNITS)} aria-label="Unit">
                  {Object.keys(UNITS).map((u) => <option key={u} value={u}>{u}</option>)}
                </OgSelect>
              </div>
              <div className="flex gap-2 flex-wrap">
                {QUICK.map(([l, v, u]) => <OgButton key={l} className="og-button--xs" onClick={() => { setN(String(v)); setUnit(u); }}>{l}</OgButton>)}
              </div>
            </>
          )}
          <OgButton variant="primary" block disabled={!(seconds > 0 || (never && kind === "veronica"))} loading={busy} onClick={generate}>
            {busy ? "Generating…" : "Generate share link"}
          </OgButton>
        </div>
      )}
    </OgDialog>
  );
}

function LinksDialog({ onClose, onToast }: { onClose: () => void; onToast: (m: string, bad?: boolean) => void }) {
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const st = useStreamer();
  const load = useCallback(() => {
    api<ShareLink[]>("GET", "/api/storage/shares").then(setLinks).catch((ex) => onToast(msg(ex), true));
  }, [onToast]);
  useEffect(load, [load]);
  const revoke = async (t: string) => {
    try {
      await api("DELETE", `/api/storage/shares/${t}`);
      onToast("Link revoked");
      load();
    } catch (ex) {
      onToast(msg(ex), true);
    }
  };
  const state = (l: ShareLink) =>
    l.expiresAt.startsWith("0001") ? "Never expires" : new Date(l.expiresAt) < new Date() ? "Expired" : `Expires ${new Date(l.expiresAt).toLocaleString()}`;
  return (
    <OgDialog open onOpenChange={(o) => !o && onClose()} title="Veronica share links" className="og-dialog--wide">
      {!links ? (
        <PageSkeleton cards={2} />
      ) : links.length === 0 ? (
        <OgEmptyState
          compact
          title="No links yet"
          description="Direct S3 links aren't listed: they live outside Veronica."
        />
      ) : (
        <div className="space-y-2">
          {links.map((l) => (
            <div key={l.token} className="og-surface og-surface--inset flex items-center gap-3 rounded-xl border border-border px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{l.key}</div>
                <div className="text-xs text-muted">{state(l)} · by {l.createdBy ? st.user(l.createdBy) : "?"} · {ago(l.createdAt)}</div>
              </div>
              <OgButton className="og-button--xs" onClick={() => navigator.clipboard?.writeText(l.url).then(() => onToast("Link copied"), () => onToast("Copy failed", true))}>Copy</OgButton>
              <OgButton className="og-button--xs" variant="danger" onClick={() => revoke(l.token)}>Revoke</OgButton>
            </div>
          ))}
        </div>
      )}
    </OgDialog>
  );
}

// Images show inline; anything else is tried as text and edited in place.
function FileDialog({
  fileKey,
  fileKeys,
  onSelectFile,
  onClose,
  onSaved,
}: {
  fileKey: string;
  fileKeys: string[];
  onSelectFile: (nextKey: string) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isImg = IMAGE.test(fileKey);
  const [text, setText] = useState<string | null>(null);
  const [orig, setOrig] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  const idx = fileKeys.indexOf(fileKey);
  const hasPrev = idx > 0;
  const hasNext = idx >= 0 && idx < fileKeys.length - 1;

  useEffect(() => {
    setErr("");
    if (isImg) {
      setText(null);
      return;
    }
    setText(null);
    api<{ content: string }>("GET", `/api/storage/text?key=${encodeURIComponent(fileKey)}`)
      .then((r) => { setText(r.content); setOrig(r.content); })
      .catch((ex) => setErr(msg(ex)));
  }, [fileKey, isImg]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const goPrev = (e.altKey && e.key === "ArrowLeft") || (!e.altKey && !e.ctrlKey && !e.metaKey && !isEditableTarget(e.target) && e.key === "ArrowLeft");
      const goNext = (e.altKey && e.key === "ArrowRight") || (!e.altKey && !e.ctrlKey && !e.metaKey && !isEditableTarget(e.target) && e.key === "ArrowRight");
      if (goPrev && hasPrev) {
        e.preventDefault();
        onSelectFile(fileKeys[idx - 1]);
      } else if (goNext && hasNext) {
        e.preventDefault();
        onSelectFile(fileKeys[idx + 1]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [idx, fileKeys, hasPrev, hasNext, onSelectFile]);

  const save = async () => {
    setSaving(true);
    try {
      await api("PUT", `/api/storage/text?key=${encodeURIComponent(fileKey)}`, { content: text });
      setOrig(text ?? "");
      onSaved();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setSaving(false);
    }
  };

  return (
    <OgDialog
      open
      onOpenChange={(o) => !o && !saving && onClose()}
      onCancel={(e) => {
        if (saving) e.preventDefault();
      }}
      title={fileKey}
      className="og-dialog--wide"
    >
      <div className="flex flex-col gap-4">
        {isImg && <img src={objUrl(fileKey)} alt={base(fileKey)} className="og-surface og-surface--inset max-w-full max-h-[65vh] mx-auto !rounded-[var(--og-radius-md)]" />}
        {text !== null && <OgTextarea value={text} onChange={(e) => setText(e.target.value)} aria-label={`Edit ${fileKey}`} spellCheck={false} className="font-mono text-[12.5px] min-h-[360px]" />}
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="inline-flex items-center gap-2">
            <OgButton size="sm" disabled={!hasPrev} onClick={() => hasPrev && onSelectFile(fileKeys[idx - 1])} title="Previous file (Alt+←)">
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              Back
            </OgButton>
            {idx >= 0 && (
              <span className="font-mono text-xs text-muted px-2">
                {idx + 1} / {fileKeys.length}
              </span>
            )}
            <OgButton size="sm" disabled={!hasNext} onClick={() => hasNext && onSelectFile(fileKeys[idx + 1])} title="Next file (Alt+→)">
              Forward
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </OgButton>
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <OgButton onClick={() => saveUrl(objUrl(fileKey, true))}><Download className="w-3.5 h-3.5" aria-hidden="true" />Download</OgButton>
            {text !== null && <OgButton variant="primary" disabled={text === orig} loading={saving} onClick={save}>{saving ? "Saving…" : "Save"}</OgButton>}
            <OgButton variant="ghost" disabled={saving} onClick={onClose}>Close</OgButton>
          </div>
        </div>
      </div>
    </OgDialog>
  );
}
