import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { Deployment, Stage } from "@/types";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function ago(ts?: string | number | null): string {
  if (!ts) return "—";
  const str = String(ts);
  if (str.startsWith("0001")) return "—";
  const ms = typeof ts === "number" ? ts : new Date(ts).getTime();
  if (Number.isNaN(ms)) return "—";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function duration(d: Pick<Deployment, "createdAt" | "finishedAt">): string {
  if (!d.finishedAt || d.finishedAt.startsWith("0001")) return "";
  const s = Math.max(0, Math.round((new Date(d.finishedAt).getTime() - new Date(d.createdAt).getTime()) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function stageDuration(st: Stage): string {
  if (!st.started || st.started.startsWith("0001")) return "";
  const end = st.finished && !st.finished.startsWith("0001") ? new Date(st.finished).getTime() : Date.now();
  const s = Math.max(0, Math.round((end - new Date(st.started).getTime()) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

export function shortHash(c?: string): string {
  return c ? c.slice(0, 7) : "—";
}

export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) throw new Error(`Bad env line: ${line}`);
    env[line.slice(0, i).trim()] = line.slice(i + 1);
  }
  return env;
}

export const storage = {
  get<T>(k: string, d: T): T {
    try {
      const v = localStorage.getItem(k);
      return v === null ? d : (JSON.parse(v) as T);
    } catch {
      return d;
    }
  },
  set(k: string, v: unknown): void {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* storage unavailable */
    }
  },
};

export function balancedGridClass(count: number): string {
  if (count <= 2 || count === 4) return "grid grid-cols-1 md:grid-cols-2 gap-4";
  if (count === 3) return "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4";
  return "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-4";
}

export function balancedCardSpan(index: number, count: number): string {
  if (count <= 4) return "";
  const rem = count % 3;
  if (rem === 2 && index >= count - 2) return "xl:col-span-3";
  if (rem === 1 && index >= count - 4) return "xl:col-span-3";
  return "xl:col-span-2";
}

export const errorText = (ex: unknown): string => (ex instanceof Error ? ex.message : String(ex));

/** Use as `ref` on the field a dialog should start in. React's autoFocus runs before the
 * dialog opens and is then lost; the attribute is what the browser reads when it opens. */
export const dialogFocus = (el: HTMLElement | null): void => el?.setAttribute("autofocus", "");
