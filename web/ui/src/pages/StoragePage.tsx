import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  CornerLeftUp,
  Download,
  File as FileIcon,
  Filter,
  Folder,
  FolderPlus,
  HardDrive,
  Search,
  Upload,
} from "lucide-react";
import {
  OgAlert,
  OgButton,
  OgCheckbox,
  OgDropzone,
  OgEmptyState,
  OgInput,
  OgMenuItem,
  OgMenuSeparator,
  OgSelect,
  OgSkeleton,
  OgTextarea,
} from "@og-ui/react";
import { SecretCopyBox } from "@/components/EntityChips";
import { FilePreview, fetchFile } from "@/components/FilePreview";
import { FilterSummary } from "@/components/FilterSummary";
import { MoreMenu } from "@/components/MoreMenu";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { AccountPicker } from "@/components/AccountPicker";
import { SafeDialog } from "@/components/SafeDialog";
import { SidePanel } from "@/components/SidePanel";
import { api, getAccount, withAccount } from "@/lib/api";
import { useConfirm } from "@/lib/confirm";
import { askBeforeClose, useEscape, useLeaveGuard } from "@/lib/escape";
import { IMAGE, previewKind, readText } from "@/lib/filePreview";
import { isEditableTarget } from "@/lib/shortcuts";
import { pinAccount, visiblePicked } from "@/lib/storageBatch";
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

const CATEGORIES: [string, RegExp][] = [
  ["Image", IMAGE],
  ["Video", /\.(mp4|mov|mkv|webm|avi)$/i],
  ["Audio", /\.(mp3|wav|flac|m4a|ogg)$/i],
  ["Document", /\.(pdf|docx?|xlsx?|pptx?|txt|md|csv|rtf)$/i],
  ["Archive", /\.(zip|tar|gz|tgz|rar|7z)$/i],
  ["Code", /\.(js|ts|tsx|jsx|json|html|css|py|go|java|c|cpp|rs|sh|ya?ml|sql)$/i],
];
const category = (k: string) => CATEGORIES.find(([, re]) => re.test(k))?.[0] ?? "Other";

const objUrl = (key: string, download = false, account = getAccount("storage")) =>
  pinAccount(`/api/storage/object?key=${encodeURIComponent(key)}${download ? "&download=1" : ""}`, account);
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
const stage = (file: File, path: string): Staged => ({ file, path, on: file.size <= MAX_UPLOAD });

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
    out.push(stage(f, e.fullPath.replace(/^\//, "")));
  } else {
    for (const c of await readAll(e as FileSystemDirectoryEntry)) await walk(c, out);
  }
}

function saveUrl(href: string) {
  const a = document.createElement("a");
  a.href = href;
  a.click();
}

async function upload(key: string, body: Blob | null, type: string, account?: string) {
  const res = await fetch(objUrl(key, false, account), {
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
  const confirm = useConfirm();
  const [list, setList] = useState<Listing | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const [kind, setKind] = useState("all"); // all | folders | files
  const [age, setAge] = useState("any");
  const [sizeRange, setSizeRange] = useState("any");
  const [sort, setSort] = useState<{ by: SortBy; dir: "asc" | "desc" }>(() => storage.get("veronica.storage.sort", { by: "name" as SortBy, dir: "asc" as const }));
  const [showFilters, setShowFilters] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const st = useStreamer();
  const [total, setTotal] = useState<{ bytes: number; files: number; latest?: string } | null | undefined>(undefined);
  const [sizes, setSizes] = useState<Record<string, { bytes: number; files: number; latest?: string } | null>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ mode: "folder" | "rename"; from: string } | null>(null);
  const [sharing, setSharing] = useState<string[] | null>(null);
  const [links, setLinks] = useState(false);
  const [staged, setStaged] = useState<{ items: Staged[]; start?: boolean } | null>(null);
  const [hist, setHist] = useState<{ stack: string[]; idx: number }>(() => ({ stack: [prefix], idx: 0 }));
  const skipPushRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const moreCtrl = useRef<AbortController | null>(null);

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

  // Only another folder starts from scratch. A refresh keeps the list and filters until the new list is in.
  useEffect(() => {
    setList(null);
    setErr("");
    setQ("");
    setCat("all");
    setKind("all");
    setAge("any");
    setSizeRange("any");
    setSizes({});
  }, [prefix]);

  useEffect(() => {
    const ctrl = new AbortController();
    setSel(new Set());
    setLoadingMore(false);
    fetchPage("", ctrl.signal)
      .then((l) => {
        if (ctrl.signal.aborted) return;
        setList(l);
        setErr("");
      })
      .catch((ex) => !ctrl.signal.aborted && setErr(msg(ex)));
    return () => {
      ctrl.abort();
      moreCtrl.current?.abort(); // it belongs to the list being replaced
    };
  }, [fetchPage, refreshKey]);

  useEffect(() => {
    const ctrl = new AbortController();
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
  }, [folderKey, refreshKey]);

  const more = async () => {
    if (!list) return;
    const { signal } = (moreCtrl.current = new AbortController());
    setLoadingMore(true);
    try {
      const l = await fetchPage(list.next, signal);
      setList((cur) => (cur === list ? { ...l, folders: [...list.folders, ...l.folders], files: [...list.files, ...l.files] } : cur));
    } catch (ex) {
      if (!signal.aborted) onToast(msg(ex), true);
    } finally {
      if (!signal.aborted) setLoadingMore(false);
    }
  };

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      onToast(done);
    } catch (ex) {
      onToast(msg(ex), true);
    } finally {
      setBusy(false);
      onRefresh(); // part of a batch may have gone through
    }
  };

  const uploadBatch = (picked: File[]) => {
    const items = picked.map((f) => stage(f, f.name));
    const start = items.every((i) => i.on);
    // One file goes up from here. The panel shows progress for several, and what is too big.
    if (items.length === 1 && start) {
      const [f] = picked;
      void run(() => upload(prefix + f.name, f, f.type || "application/octet-stream"), `Uploaded ${f.name}`);
    } else if (items.length) setStaged({ items, start });
  };

  const onFiles = (files: FileList | null) => {
    if (!files?.length) return;
    uploadBatch(Array.from(files));
    if (fileInput.current) fileInput.current.value = "";
  };

  const onFolderPick = (files: FileList | null) => {
    const picked = files ? Array.from(files) : [];
    if (folderInput.current) folderInput.current.value = "";
    if (picked.length) setStaged({ items: picked.map((f) => stage(f, f.webkitRelativePath || f.name)) });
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
    if (out.length) setStaged({ items: out });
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
  const activeFilters = [cat, kind, age, sizeRange].filter((v) => v !== "all" && v !== "any").length;
  const filtering = q !== "" || activeFilters > 0;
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
  const picked = visiblePicked(allKeys, sel);
  const allPicked = picked.length === allKeys.length;
  const pickedFiles = picked.filter((k) => !k.endsWith("/"));

  const remove = async (keys: string[]) => {
    if (busy) return;
    const account = getAccount("storage");
    const one = keys.length === 1;
    const { confirmed } = await confirm({
      title: one ? `Delete ${base(keys[0])}?` : `Delete ${keys.length} items?`,
      description: `${keys.some((k) => k.endsWith("/")) ? "Folders are deleted with everything in them. " : ""}This can't be undone.`,
      details: !one && (
        <div className="og-surface og-surface--inset rounded-xl border border-border px-3 py-2 font-mono text-xs max-h-40 overflow-y-auto" tabIndex={0}>
          {keys.map((k) => <div key={k} className="break-all">{base(k)}{k.endsWith("/") ? "/" : ""}</div>)}
        </div>
      ),
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (confirmed) await run(async () => { for (const k of keys) await api("DELETE", objUrl(k, false, account)); }, "Deleted");
  };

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
        if (!busy) fileInput.current?.click();
      } else if (k === "a") {
        e.preventDefault();
        setSel(new Set(allPicked ? [] : allKeys));
      } else if (e.key === "Escape") {
        setSel(new Set());
      } else if ((e.key === "Delete" || k === "x") && picked.length) {
        void remove(picked);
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
  }, [allKeys.length, folders, files, sel, busy, prefix, goBack, goForward]);

  // The old bucket's files must not show under the new one's name.
  const switchAccount = () => {
    setList(null);
    setErr("");
    resetFilters();
    setSizes({});
    setTotal(undefined);
    setHist({ stack: [""], idx: 0 });
    go("");
    onRefresh();
  };

  if (err && !list) {
    const noBucket = err.startsWith("No storage bucket");
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Storage" micro="BUCKET BROWSER" actions={<AccountPicker kind="storage" onChange={switchAccount} />} />
        <OgEmptyState
          icon={<HardDrive className="w-5 h-5" aria-hidden="true" />}
          title={noBucket ? "Connect your bucket" : "Couldn't load this folder"}
          description={err}
          actions={
            noBucket ? (
              <a href="#/settings" className="og-button og-button--primary">Open Settings</a>
            ) : (
              <>
                <OgButton variant="primary" onClick={onRefresh}>Try again</OgButton>
                {prefix && <OgButton onClick={() => go("")}>Go to the top folder</OgButton>}
              </>
            )
          }
        />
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
            <AccountPicker kind="storage" disabled={busy} onChange={switchAccount} />
            <OgButton disabled={busy} onClick={() => setNaming({ mode: "folder", from: "" })}><FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />New folder</OgButton>
            <OgButton variant="primary" loading={busy} onClick={() => fileInput.current?.click()} title="Upload files (U)"><Upload className="w-3.5 h-3.5" aria-hidden="true" />{busy ? "Working…" : "Upload files"}</OgButton>
            <MoreMenu label="More storage actions">
              <OgMenuItem disabled={busy} onClick={() => folderInput.current?.click()}>Upload a folder</OgMenuItem>
              <OgMenuItem onClick={() => setLinks(true)}>Share links</OgMenuItem>
              <OgMenuItem onClick={onRefresh}>Refresh</OgMenuItem>
            </MoreMenu>
          </>
        }
      />

      {err && <OgAlert variant="danger" role="alert" title="Couldn't refresh this folder">{err}</OgAlert>}

      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <OgButton icon variant="ghost" disabled={!canBack} onClick={goBack} title="Go back (Alt+←)" aria-label="Go back">
            <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          </OgButton>
          <OgButton icon variant="ghost" disabled={!canForward} onClick={goForward} title="Go forward (Alt+→)" aria-label="Go forward">
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </OgButton>
          <OgButton icon variant="ghost" disabled={!prefix} onClick={() => go(parentOf(prefix))} title="Up one folder (Backspace)" aria-label="Up one folder">
            <CornerLeftUp className="w-4 h-4" aria-hidden="true" />
          </OgButton>
          <div className="relative flex-1 min-w-[220px] max-sm:order-1 max-sm:basis-full">
            <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" aria-hidden="true" />
            <OgInput data-page-search="true" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search this folder… (Press F)" aria-label="Search this folder" className="vero-input-icon" />
          </div>
          <OgSelect value={sort.by} onChange={(e) => setSortBy(e.target.value as SortBy)} aria-label="Sort by" className="max-sm:order-1">
            {SORTS.map(([v, l]) => <option key={v} value={v}>Sort: {l}</option>)}
          </OgSelect>
          <OgButton
            icon
            variant="ghost"
            className="max-sm:order-1"
            title={sort.dir === "asc" ? "Ascending" : "Descending"}
            aria-label={sort.dir === "asc" ? "Sort ascending (click for descending)" : "Sort descending (click for ascending)"}
            onClick={flipSort}
          >
            {sort.dir === "asc" ? <ArrowUp className="w-4 h-4" aria-hidden="true" /> : <ArrowDown className="w-4 h-4" aria-hidden="true" />}
          </OgButton>
          <OgButton variant="ghost" className="max-sm:order-1" aria-expanded={showFilters} aria-controls="storage-filters" onClick={() => setShowFilters((v) => !v)}>
            <Filter className="w-3.5 h-3.5" aria-hidden="true" />
            Filters{activeFilters > 0 && ` (${activeFilters})`}
          </OgButton>
        </div>
        <div id="storage-filters" hidden={!showFilters} className={cn(showFilters && "grid grid-cols-2 lg:grid-cols-4 gap-3")}>
          <OgSelect value={kind} onChange={(e) => setKind(e.target.value)} label="Show">
            <option value="all">Files &amp; folders</option>
            <option value="files">Files only</option>
            <option value="folders">Folders only</option>
          </OgSelect>
          <OgSelect value={cat} onChange={(e) => setCat(e.target.value)} label="Type">
            <option value="all">All types</option>
            {[...CATEGORIES.map(([n]) => n), "Other"].map((n) => <option key={n} value={n}>{n}</option>)}
          </OgSelect>
          <OgSelect value={age} onChange={(e) => setAge(e.target.value)} label="Last edited">
            {AGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </OgSelect>
          <OgSelect value={sizeRange} onChange={(e) => setSizeRange(e.target.value)} label="Size">
            {SIZES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </OgSelect>
        </div>
        {filtering && list && (
          <FilterSummary shown={allKeys.length} total={list.folders.length + list.files.length} label="items" hasActiveFilters onReset={resetFilters} />
        )}

        <input ref={fileInput} type="file" multiple hidden onChange={(e) => onFiles(e.target.files)} />
        <input ref={folderInput} type="file" hidden onChange={(e) => onFolderPick(e.target.files)} {...{ webkitdirectory: "" }} />
        {/* The whole list takes drops. Capture runs before OgDropzone, which can't read folders. */}
        <div
          className={cn("flex flex-col gap-3 rounded-2xl", dragging && "outline-2 outline-dashed outline-arc")}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            if (!busy) setDragging(true);
          }}
          onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragging(false)}
          onDropCapture={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragging(false);
            if (!busy) void onDrop(e.dataTransfer);
          }}
        >
          {!list ? (
            <PageSkeleton rows={8} header={false} />
          ) : allKeys.length === 0 && filtering ? (
            <OgEmptyState
              title="Nothing matches these filters"
              description={list.next ? "Only the items loaded so far were searched." : "Try a different search or fewer filters."}
              actions={<OgButton onClick={resetFilters}>Clear filters</OgButton>}
            />
          ) : allKeys.length === 0 ? (
            <OgDropzone
              multiple
              disabled={busy}
              title={busy ? "Working…" : "This folder is empty"}
              description="Drop files or folders here, or click to choose files."
              hint="Max 64 MB per file"
              onFiles={uploadBatch}
            />
          ) : (
            <div className="og-surface overflow-hidden">
              <div className="flex items-center gap-3 px-4 py-2 min-h-14 border-b border-border bg-card-2/45 text-xs text-muted">
                <OgCheckbox
                  checked={allPicked}
                  indeterminate={picked.length > 0 && !allPicked}
                  onChange={() => setSel(new Set(allPicked ? [] : allKeys))}
                  label={picked.length ? `${picked.length} selected` : `Select all (${allKeys.length})`}
                />
                {picked.length > 0 ? (
                  <div className="flex items-center gap-2 ml-auto">
                    <OgButton size="sm" onClick={() => downloadKeys(picked)}><Download className="w-3.5 h-3.5" aria-hidden="true" />Download</OgButton>
                    <MoreMenu size="sm" label="More actions for the selected items">
                      <OgMenuItem disabled={pickedFiles.length === 0} onClick={() => setSharing(pickedFiles)}>Share files</OgMenuItem>
                      <OgMenuItem onClick={() => setSel(new Set())}>Clear selection</OgMenuItem>
                      <OgMenuSeparator />
                      <OgMenuItem danger disabled={busy} onClick={() => remove(picked)}>Delete selected</OgMenuItem>
                    </MoreMenu>
                  </div>
                ) : (
                  <span className="ml-auto max-sm:hidden pointer-coarse:hidden">Drop files or folders here to upload · Max 64 MB per file</span>
                )}
              </div>
              {folders.map((f) => {
                const sz = sizes[f];
                return (
                  <Row
                    key={f}
                    itemKey={f}
                    checked={sel.has(f)}
                    onCheck={() => toggle(f)}
                    onOpen={() => go(f)}
                    onDownload={() => downloadKeys([f])}
                    size={sz === undefined ? "…" : sz ? `${fmtBytes(sz.bytes)} · ${sz.files} file${sz.files === 1 ? "" : "s"}` : "—"}
                    date={sz === undefined ? "…" : sz ? fmtDate(sz.latest) : "—"}
                    actions={
                      <>
                        <OgMenuItem onClick={() => downloadKeys([f])}>Download as zip</OgMenuItem>
                        <OgMenuItem onClick={() => setNaming({ mode: "rename", from: f })}>Rename or move</OgMenuItem>
                        <OgMenuSeparator />
                        <OgMenuItem danger disabled={busy} onClick={() => remove([f])}>Delete folder</OgMenuItem>
                      </>
                    }
                  />
                );
              })}
              {files.map((f) => (
                <Row
                  key={f.key}
                  itemKey={f.key}
                  checked={sel.has(f.key)}
                  onCheck={() => toggle(f.key)}
                  onOpen={() => setOpen(f.key)}
                  onDownload={() => downloadKeys([f.key])}
                  size={fmtBytes(f.size)}
                  date={fmtDate(f.modified)}
                  type={category(f.key)}
                  actions={
                    <>
                      <OgMenuItem onClick={() => downloadKeys([f.key])}>Download</OgMenuItem>
                      <OgMenuItem onClick={() => setSharing([f.key])}>Share</OgMenuItem>
                      <OgMenuItem onClick={() => setNaming({ mode: "rename", from: f.key })}>Rename or move</OgMenuItem>
                      <OgMenuSeparator />
                      <OgMenuItem danger disabled={busy} onClick={() => remove([f.key])}>Delete file</OgMenuItem>
                    </>
                  }
                />
              ))}
            </div>
          )}
        </div>
        {list?.next && <div className="text-center"><OgButton loading={loadingMore} onClick={more}>Load more</OgButton></div>}
      </section>

      {naming && (
        <NameDialog
          title={naming.mode === "folder" ? "New folder" : `Rename or move ${base(naming.from)}`}
          label={naming.mode === "folder" ? "Folder name" : "Full path"}
          submitLabel={naming.mode === "folder" ? "Create folder" : "Save"}
          initial={naming.from}
          hint={naming.mode === "rename" ? "Change the folders in the path to move it." : `Created inside ${prefix || "the bucket root"}`}
          onClose={() => setNaming(null)}
          onSubmit={async (name) => {
            const { mode, from } = naming;
            if (mode === "folder") await upload(prefix + name + "/", null, "application/x-directory");
            else await api("POST", "/api/storage/move", { from, to: name + (from.endsWith("/") ? "/" : "") });
            onToast(mode === "folder" ? "Folder created" : "Renamed");
            onRefresh();
          }}
        />
      )}
      {staged && (
        <UploadPanel
          items={staged.items}
          start={staged.start}
          prefix={prefix}
          onClose={() => setStaged(null)}
          onUploaded={(n) => { onToast(`Uploaded ${n} file${n === 1 ? "" : "s"}`); onRefresh(); }}
        />
      )}
      {sharing && <ShareDialog keys={sharing} onClose={() => setSharing(null)} onToast={onToast} />}
      {links && <LinksPanel onClose={() => setLinks(false)} onToast={onToast} />}
      {open && (
        <FilePanel
          fileKey={open}
          fileKeys={files.map((f) => f.key)}
          onSelectFile={setOpen}
          onClose={() => setOpen(null)}
          onSaved={() => { onToast("Saved"); onRefresh(); }}
          onToast={onToast}
        />
      )}
    </div>
  );
}

function Row({
  itemKey,
  checked,
  onCheck,
  onOpen,
  onDownload,
  size,
  date,
  type,
  actions,
}: {
  itemKey: string;
  checked: boolean;
  onCheck: () => void;
  onOpen: () => void;
  onDownload: () => void;
  size: string;
  date: string;
  type?: string;
  actions: React.ReactNode;
}) {
  const name = base(itemKey);
  const isFolder = itemKey.endsWith("/");
  const Icon = isFolder ? Folder : FileIcon;
  return (
    <div className={cn("flex items-center gap-3 px-4 py-2 border-b border-border last:border-b-0 text-[13.5px] transition-colors", checked ? "bg-primary/15" : "hover:bg-card-2")}>
      <OgCheckbox checked={checked} onChange={onCheck} aria-label={`Select ${name}`} />
      <button type="button" className="flex items-center gap-3 py-1 text-left font-medium hover:text-arc cursor-pointer min-w-0 flex-1 rounded-[var(--og-radius-sm)] focus-visible:outline-2 focus-visible:outline-[var(--og-color-focus-ring)]" onClick={onOpen}>
        <Icon className={cn("w-4 h-4 shrink-0", isFolder ? "text-arc" : "text-muted")} aria-hidden="true" />
        <span className="flex flex-col min-w-0">
          <span className="truncate" title={name}>{name}</span>
          <span className="md:hidden text-xs font-normal text-muted truncate">{size} · {date}</span>
        </span>
      </button>
      {type && <span className="hidden lg:block text-xs text-muted w-24">{type}</span>}
      <span className="hidden md:block text-xs text-muted w-36 text-right whitespace-nowrap">{size}</span>
      <span className="hidden md:block text-xs text-muted w-36 text-right whitespace-nowrap" title={isFolder ? "Newest edit inside this folder" : undefined}>{date}</span>
      <div className="flex items-center gap-2">
        <OgButton icon size="sm" variant="ghost" className="max-sm:hidden" title={isFolder ? "Download as zip" : "Download"} aria-label={`Download ${name}`} onClick={onDownload}>
          <Download className="w-4 h-4" aria-hidden="true" />
        </OgButton>
        <MoreMenu size="sm" label={`More actions for ${name}`}>{actions}</MoreMenu>
      </div>
    </div>
  );
}

function NameDialog({
  title,
  label,
  submitLabel,
  initial,
  hint,
  onClose,
  onSubmit,
}: {
  title: string;
  label: string;
  submitLabel: string;
  initial: string;
  hint: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<unknown>;
}) {
  const [v, setV] = useState(initial);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const name = v.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  return (
    <SafeDialog
      open
      busy={busy}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      footer={
        <>
          <OgButton variant="ghost" data-og-close="" disabled={busy}>Cancel</OgButton>
          <OgButton variant="primary" type="submit" form="storage-name" loading={busy} disabled={!name}>{submitLabel}</OgButton>
        </>
      }
    >
      <form
        id="storage-name"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name || busy) return;
          setBusy(true);
          setErr("");
          try {
            await onSubmit(name);
            onClose();
          } catch (ex) {
            setErr(msg(ex));
            setBusy(false);
          }
        }}
      >
        <OgInput ref={dialogFocus} label={label} value={v} onChange={(e) => setV(e.target.value)} hint={hint} error={err || undefined} />
      </form>
    </SafeDialog>
  );
}

/** With `start` it uploads at once and only waits for an answer when something fails. */
function UploadPanel({ items, start, prefix, onClose, onUploaded }: { items: Staged[]; start?: boolean; prefix: string; onClose: () => void; onUploaded: (n: number) => void }) {
  const [account] = useState(() => getAccount("storage"));
  const [folder] = useState(prefix);
  const [rows, setRows] = useState(items);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);

  const chosen = rows.filter((r) => r.on);
  const allOn = chosen.length > 0 && rows.every((r) => r.on || r.file.size > MAX_UPLOAD);
  const close = () => { if (!running) onClose(); };
  useEscape(close);
  useLeaveGuard(running, () => {}); // leaving would hide what fails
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
        await upload(folder + r.path, r.file, r.file.type || "application/octet-stream", account);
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
  const started = useRef(false);
  useEffect(() => {
    if (!start || started.current) return;
    started.current = true;
    void push();
  }, []);

  return (
    <SidePanel
      open
      isForm
      {...askBeforeClose(close)}
      title={`Upload ${rows.length} file${rows.length === 1 ? "" : "s"}`}
      description={<>Into <span className="font-mono">/{folder}</span>. Files with the same path are overwritten. Empty folders aren't uploaded.</>}
      footer={
        <>
          <span className="text-xs text-muted mr-auto self-center" role="status">
            {running ? `Uploading ${done}/${chosen.length}…` : `${chosen.length} selected · ${fmtBytes(total)}`}
          </span>
          <OgButton variant="ghost" disabled={running} data-og-close="">Cancel</OgButton>
          <OgButton variant="primary" disabled={chosen.length === 0} loading={running} onClick={push}>
            {running ? "Uploading…" : failed.length ? `Retry ${chosen.length} failed` : `Upload ${chosen.length} file${chosen.length === 1 ? "" : "s"}`}
          </OgButton>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {failed.length > 0 && (
          <OgAlert variant="danger" role="alert">
            {failed.map((f) => <div key={f} className="break-all">{f}</div>)}
          </OgAlert>
        )}
        <div className="rounded-xl border border-border">
          <div className="px-3 py-2 border-b border-border">
            <OgCheckbox disabled={running} checked={allOn} indeterminate={chosen.length > 0 && !allOn} onChange={() => setAll(!allOn)} label="Select all" />
          </div>
          {rows.map((r) => {
            const big = r.file.size > MAX_UPLOAD;
            return (
              <div key={r.path} className="flex items-center gap-3 px-3 py-2 border-b border-border last:border-b-0">
                <div className="min-w-0 flex-1">
                  <OgCheckbox
                    checked={r.on}
                    disabled={big || running}
                    onChange={() => flip(r.path)}
                    label={<span className="font-mono text-[13px] break-all">{r.path}</span>}
                  />
                </div>
                <span className="text-xs text-muted whitespace-nowrap">{big ? "Over 64 MB, skipped" : fmtBytes(r.file.size)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </SidePanel>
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
  const [err, setErr] = useState("");

  const seconds = never && kind === "veronica" ? 0 : Math.round(Number(n) * UNITS[unit]);
  const generate = async () => {
    const path = pinAccount("/api/storage/shares", getAccount("storage"));
    setBusy(true);
    setErr("");
    try {
      const res: { key: string; url: string }[] = [];
      for (const key of keys) {
        const r = await api<{ url: string }>("POST", path, { key, seconds, kind });
        res.push({ key, url: r.url });
      }
      setOut(res);
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    // Direct S3 links aren't listed under Share links, so keep the result dialog sticky until dismissed by its buttons.
    <SafeDialog
      open
      busy={busy}
      sticky={!!out && kind === "s3"}
      onOpenChange={(o) => !o && onClose()}
      title={keys.length === 1 ? `Share "${base(keys[0])}"` : `Share ${keys.length} files`}
    >
      {out ? (
        <div className="space-y-2">
          {out.map((o) => (
            <div className="flex flex-col gap-1" key={o.key}>
              {out.length > 1 && <div className="text-xs text-muted break-all">{base(o.key)}</div>}
              <SecretCopyBox value={o.url} onCopied={() => onToast("Link copied")} />
            </div>
          ))}
          <div className="flex justify-end"><OgButton variant="primary" data-og-close="">Done</OgButton></div>
        </div>
      ) : (
        <div className="space-y-4">
          <div role="group" aria-label="Link type" className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            {([["veronica", "Veronica link", "Any duration or never expires. Revocable under Share links."], ["s3", "Direct S3 link", "Straight from the bucket. 7 days max, can't be revoked."]] as const).map(([k, t, d]) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={cn("text-left flex flex-col gap-1 rounded-xl border p-3 cursor-pointer", kind === k ? "border-arc bg-arc/5" : "border-border hover:border-border-hi")}>
                <span className="font-semibold text-[13px] flex items-center justify-between gap-2">{t}{kind === k && <Check className="w-3.5 h-3.5 text-arc" aria-hidden="true" />}</span>
                <span className="text-muted">{d}</span>
              </button>
            ))}
          </div>
          {kind === "veronica" && (
            <OgCheckbox checked={never} onChange={(e) => setNever(e.target.checked)} label="Never expires" />
          )}
          {!(never && kind === "veronica") && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <OgInput type="number" min={1} label="Valid for" value={n} onChange={(e) => setN(e.target.value)} />
                <OgSelect value={unit} onChange={(e) => setUnit(e.target.value as keyof typeof UNITS)} label="Unit">
                  {Object.keys(UNITS).map((u) => <option key={u} value={u}>{u}</option>)}
                </OgSelect>
              </div>
              <div className="flex gap-2 flex-wrap">
                {QUICK.map(([l, v, u]) => <OgButton key={l} variant="ghost" className="og-button--xs" onClick={() => { setN(String(v)); setUnit(u); }}>{l}</OgButton>)}
              </div>
            </>
          )}
          {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
          <OgButton variant="primary" block disabled={!(seconds > 0 || (never && kind === "veronica"))} loading={busy} onClick={generate}>
            {busy ? "Creating…" : keys.length === 1 ? "Create link" : `Create ${keys.length} links`}
          </OgButton>
        </div>
      )}
    </SafeDialog>
  );
}

function LinksPanel({ onClose, onToast }: { onClose: () => void; onToast: (m: string, bad?: boolean) => void }) {
  const confirm = useConfirm();
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [err, setErr] = useState("");
  const st = useStreamer();
  const load = useCallback(() => {
    setErr("");
    api<ShareLink[]>("GET", "/api/storage/shares").then(setLinks).catch((ex) => setErr(msg(ex)));
  }, []);
  useEffect(load, [load]);
  const revoke = async (l: ShareLink) => {
    const { confirmed } = await confirm({
      title: `Revoke the link to ${base(l.key)}?`,
      description: "Anyone who has this link loses access straight away. The file itself stays.",
      confirmLabel: "Revoke link",
      variant: "danger",
    });
    if (!confirmed) return;
    try {
      await api("DELETE", `/api/storage/shares/${l.token}`);
      onToast("Link revoked");
      load();
    } catch (ex) {
      onToast(msg(ex), true);
    }
  };
  const state = (l: ShareLink) =>
    l.expiresAt.startsWith("0001") ? "Never expires" : new Date(l.expiresAt) < new Date() ? "Expired" : `Expires ${new Date(l.expiresAt).toLocaleString()}`;
  return (
    <SidePanel
      open
      onOpenChange={(o) => !o && onClose()}
      title="Share links"
      description="Direct S3 links aren't listed: they live outside Veronica."
    >
      {err ? (
        <OgAlert variant="danger" role="alert">
          <div className="flex items-center justify-between gap-3 flex-wrap">{err}<OgButton size="sm" onClick={load}>Try again</OgButton></div>
        </OgAlert>
      ) : !links ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading links">
          <OgSkeleton className="w-full h-14" />
          <OgSkeleton className="w-full h-14" />
        </div>
      ) : links.length === 0 ? (
        <OgEmptyState compact title="No links yet" description="Choose Share in a file's menu to create one." />
      ) : (
        <ul className="flex flex-col gap-2 list-none m-0 p-0">
          {links.map((l) => (
            <li key={l.token} className="og-surface og-surface--inset flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium" title={l.key}>{l.key}</div>
                <div className="text-xs text-muted">{state(l)} · by {l.createdBy ? st.user(l.createdBy) : "?"} · {ago(l.createdAt)}</div>
              </div>
              <OgButton size="sm" aria-label={`Copy the link to ${base(l.key)}`} onClick={() => navigator.clipboard?.writeText(l.url).then(() => onToast("Link copied"), () => onToast("Copy failed", true))}>Copy</OgButton>
              <MoreMenu size="sm" label={`More actions for the link to ${base(l.key)}`}>
                <OgMenuItem danger onClick={() => revoke(l)}>Revoke link</OgMenuItem>
              </MoreMenu>
            </li>
          ))}
        </ul>
      )}
    </SidePanel>
  );
}

// Images, media and documents show read-only; anything else is tried as text and edited in place.
function FilePanel({
  fileKey,
  fileKeys,
  onSelectFile,
  onClose,
  onSaved,
  onToast,
}: {
  fileKey: string;
  fileKeys: string[];
  onSelectFile: (nextKey: string) => void;
  onClose: () => void;
  onSaved: () => void;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const confirm = useConfirm();
  const kind = previewKind(fileKey);
  const [text, setText] = useState<string | null>(null);
  const [orig, setOrig] = useState("");
  const [cut, setCut] = useState(false); // only the start is loaded, so saving would lose the rest
  const [binary, setBinary] = useState(false);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const dirty = text !== null && text !== orig;

  const idx = fileKeys.indexOf(fileKey);
  const hasPrev = idx > 0;
  const hasNext = idx >= 0 && idx < fileKeys.length - 1;

  const leave = async (then: () => void) => {
    if (saving) return;
    if (dirty) {
      const { confirmed } = await confirm({
        title: `Discard your changes to ${base(fileKey)}?`,
        description: "What you typed hasn't been saved.",
        confirmLabel: "Discard changes",
        cancelLabel: "Keep editing",
        variant: "danger",
      });
      if (!confirmed) return;
    }
    then();
  };
  const close = () => void leave(onClose);
  useEscape(close);
  useLeaveGuard(dirty, close);

  useEffect(() => {
    const ctrl = new AbortController();
    setErr("");
    setText(null);
    setCut(false);
    setBinary(false);
    if (kind !== "text") return;
    fetchFile(objUrl(fileKey), ctrl.signal)
      .then((res) => readText(res.body!, MAX_UPLOAD))
      .then((r) => {
        if (ctrl.signal.aborted) return;
        if (!r) return setBinary(true);
        setText(r.text);
        setOrig(r.text);
        setCut(r.cut);
      })
      .catch((ex) => !ctrl.signal.aborted && setErr(msg(ex)));
    return () => ctrl.abort();
  }, [fileKey, kind]);

  const onArrow = useRef<(e: KeyboardEvent) => void>(() => {});
  onArrow.current = (e) => {
    if (e.defaultPrevented || e.target instanceof HTMLMediaElement) return; // the grid and the player use the arrows
    if (e.ctrlKey || e.metaKey || (!e.altKey && isEditableTarget(e.target))) return;
    if (!e.altKey && e.target instanceof HTMLElement && e.target.role === "region" && e.target.scrollWidth > e.target.clientWidth) return; // a wide document scrolls
    if (document.querySelectorAll("dialog[open]").length > 1) return; // a question is on top
    const next = e.key === "ArrowLeft" && hasPrev ? fileKeys[idx - 1] : e.key === "ArrowRight" && hasNext ? fileKeys[idx + 1] : null;
    if (next === null) return;
    e.preventDefault();
    void leave(() => onSelectFile(next));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onArrow.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const save = async () => {
    setSaving(true);
    setErr("");
    try {
      const body = new Blob([text ?? ""]);
      if (body.size > MAX_UPLOAD) throw new Error("This file is now over 64 MB, the most that can be saved here.");
      await upload(fileKey, body, "");
      setOrig(text ?? "");
      onSaved();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SidePanel
      open
      isForm={kind === "text"}
      size="wide"
      {...askBeforeClose(close)}
      title={<span className="break-all">{base(fileKey)}</span>}
      description={<span className="font-mono text-xs break-all">{fileKey}</span>}
      footer={
        <>
          <div className="flex items-center gap-2 mr-auto">
            <OgButton icon variant="ghost" disabled={!hasPrev || saving} onClick={() => leave(() => onSelectFile(fileKeys[idx - 1]))} title="Previous file (Alt+←)" aria-label="Previous file">
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
            </OgButton>
            {idx >= 0 && <span className="font-mono text-xs text-muted whitespace-nowrap">{idx + 1} / {fileKeys.length}</span>}
            <OgButton icon variant="ghost" disabled={!hasNext || saving} onClick={() => leave(() => onSelectFile(fileKeys[idx + 1]))} title="Next file (Alt+→)" aria-label="Next file">
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </OgButton>
          </div>
          <OgButton onClick={() => saveUrl(objUrl(fileKey, true))}><Download className="w-3.5 h-3.5" aria-hidden="true" />Download</OgButton>
          {text !== null && !cut && <OgButton variant="primary" disabled={!dirty} loading={saving} onClick={save}>{saving ? "Saving…" : "Save"}</OgButton>}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        {cut && <OgAlert>This file is over 64 MB. You're seeing the first 64 MB, read-only. Download it for the rest.</OgAlert>}
        {kind !== "text" ? (
          <FilePreview key={fileKey} kind={kind} name={base(fileKey)} url={objUrl(fileKey)} onToast={onToast} />
        ) : binary ? (
          <OgEmptyState icon={<FileIcon className="w-5 h-5" aria-hidden="true" />} title="No preview for this file type" description="Download it to open it on your device." />
        ) : text !== null ? (
          <OgTextarea readOnly={cut} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Edit ${fileKey}`} spellCheck={false} className="font-mono text-[12.5px] pointer-coarse:text-base min-h-[65vh]" />
        ) : (
          !err && <OgSkeleton className="w-full h-64" aria-label="Loading file" />
        )}
      </div>
    </SidePanel>
  );
}
