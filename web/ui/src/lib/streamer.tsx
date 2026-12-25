import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { storage } from "./utils";

const STORAGE_KEY = "veronica.streamerMode";

function hashNum(input: string, mod: number): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % mod;
}

const IP_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

type Mask = (val?: string | null) => string;

/** Stand-ins for real names. With masking off, or no value, the input comes back unchanged. */
function masks(enabled: boolean) {
  const when = (mask: (s: string) => string): Mask => (val) => (enabled && val ? mask(val) : (val ?? ""));

  const ip = when((s) => (s === "-" || s === "localhost" || s === "127.0.0.1" ? s : `203.0.113.${10 + hashNum(s, 230)}`));
  const domain = when((s) => `app-${1 + hashNum(s, 48)}.example.dev`);
  return {
    ip,
    domain,
    host: when((s) => {
      if (s === "local" || s === "localhost" || s.startsWith("vero-")) return s;
      return IP_RE.test(s) ? ip(s) : `node-${1 + hashNum(s, 12)}.internal`;
    }),
    url: when((s) => {
      try {
        const u = new URL(s);
        if (u.hostname === "github.com" || u.hostname.endsWith(".github.com")) {
          const parts = u.pathname.split("/").filter(Boolean);
          return `${u.protocol}//github.com/acme${parts.length >= 2 ? `/${parts[1]}` : ""}`;
        }
        return `${u.protocol}//${domain(u.hostname)}${u.pathname}${u.search}`;
      } catch {
        return domain(s);
      }
    }),
    repo: when((s) => {
      const cleaned = s.replace(/^https?:\/\/[^/]+\//, "").replace(/\.git$/, "");
      return `acme/${cleaned.split("/").filter(Boolean).pop() || "service"}`;
    }),
    path: when((s) => `/srv/apps/${s.replace(/\/+$/, "").split("/").pop() || "app"}`),
    user: when((s) => {
      if (s === "veronica" || s === "github" || s === "oauth" || s === "-") return s;
      return s.startsWith("mcp:") ? "mcp:assistant" : "admin";
    }),
    bucket: when((s) => `prod-storage-${1 + hashNum(s, 9)}`),
    account: when((s) => `production-${1 + hashNum(s, 9)}`),
    secret: (val?: string | null, prefix = "") => when(() => `${prefix}••••••••••••••••••••••••`)(val),
  };
}

type StreamerContextValue = ReturnType<typeof masks> & { enabled: boolean; setEnabled: (v: boolean) => void };

const StreamerContext = createContext<StreamerContextValue | null>(null);

export function StreamerProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabledState] = useState<boolean>(() => storage.get<boolean>(STORAGE_KEY, false));

  useEffect(() => {
    document.documentElement.dataset.streamer = enabled ? "on" : "off";
  }, [enabled]);

  const value = useMemo(() => {
    const setEnabled = (v: boolean) => {
      setEnabledState(v);
      storage.set(STORAGE_KEY, v);
    };
    return { enabled, setEnabled, ...masks(enabled) };
  }, [enabled]);

  return <StreamerContext.Provider value={value}>{children}</StreamerContext.Provider>;
}

export function useStreamer(): StreamerContextValue {
  const ctx = useContext(StreamerContext);
  if (!ctx) throw new Error("useStreamer must be used inside StreamerProvider");
  return ctx;
}
