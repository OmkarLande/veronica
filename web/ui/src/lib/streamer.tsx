import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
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

export interface StreamerContextValue {
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  toggle: () => void;
  ip: (val?: string | null) => string;
  host: (val?: string | null) => string;
  domain: (val?: string | null) => string;
  url: (val?: string | null) => string;
  repo: (val?: string | null) => string;
  path: (val?: string | null) => string;
  user: (val?: string | null) => string;
  bucket: (val?: string | null) => string;
  account: (val?: string | null) => string;
  secret: (val?: string | null, prefix?: string) => string;
}

const StreamerContext = createContext<StreamerContextValue | null>(null);

export function StreamerProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabledState] = useState<boolean>(() => storage.get<boolean>(STORAGE_KEY, false));

  const setEnabled = useCallback((v: boolean) => {
    setEnabledState(v);
    storage.set(STORAGE_KEY, v);
  }, []);

  const toggle = useCallback(() => {
    setEnabledState((prev) => {
      const next = !prev;
      storage.set(STORAGE_KEY, next);
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.dataset.streamer = enabled ? "on" : "off";
  }, [enabled]);

  const ip = useCallback(
    (val?: string | null) => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      if (s === "-" || s === "localhost" || s === "127.0.0.1") return s;
      const octet = 10 + hashNum(s, 230);
      return `203.0.113.${octet}`;
    },
    [enabled]
  );

  const domain = useCallback(
    (val?: string | null) => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      const idx = 1 + hashNum(s, 48);
      return `app-${idx}.example.dev`;
    },
    [enabled]
  );

  const host = useCallback(
    (val?: string | null) => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      if (s === "local" || s === "localhost" || s.startsWith("vero-")) return s;
      if (IP_RE.test(s)) return ip(s);
      return `node-${1 + hashNum(s, 12)}.internal`;
    },
    [enabled, ip]
  );

  const url = useCallback(
    (val?: string | null) => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      try {
        const u = new URL(s);
        if (u.hostname === "github.com" || u.hostname.endsWith(".github.com")) {
          const parts = u.pathname.split("/").filter(Boolean);
          if (parts.length >= 2) {
            return `${u.protocol}//github.com/acme/${parts[1]}`;
          }
          return `${u.protocol}//github.com/acme`;
        }
        return `${u.protocol}//${domain(u.hostname)}${u.pathname}${u.search}`;
      } catch {
        return domain(s);
      }
    },
    [enabled, domain]
  );

  const repo = useCallback(
    (val?: string | null) => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      const cleaned = s.replace(/^https?:\/\/[^/]+\//, "").replace(/\.git$/, "");
      const parts = cleaned.split("/").filter(Boolean);
      const name = parts[parts.length - 1] || "service";
      return `acme/${name}`;
    },
    [enabled]
  );

  const path = useCallback(
    (val?: string | null) => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      const trimmed = s.replace(/\/+$/, "");
      const base = trimmed.split("/").pop() || "app";
      return `/srv/apps/${base}`;
    },
    [enabled]
  );

  const user = useCallback(
    (val?: string | null) => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      if (s === "veronica" || s === "github" || s === "oauth" || s === "-") return s;
      if (s.startsWith("mcp:")) return "mcp:assistant";
      return "admin";
    },
    [enabled]
  );

  const bucket = useCallback(
    (val?: string | null) => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      return `prod-storage-${1 + hashNum(s, 9)}`;
    },
    [enabled]
  );

  const account = useCallback(
    (val?: string | null) => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      return `production-${1 + hashNum(s, 9)}`;
    },
    [enabled]
  );

  const secret = useCallback(
    (val?: string | null, prefix = "") => {
      const s = val ?? "";
      if (!enabled || !s) return s;
      return `${prefix}••••••••••••••••••••••••`;
    },
    [enabled]
  );

  return (
    <StreamerContext.Provider
      value={{ enabled, setEnabled, toggle, ip, host, domain, url, repo, path, user, bucket, account, secret }}
    >
      {children}
    </StreamerContext.Provider>
  );
}

export function useStreamer(): StreamerContextValue {
  const ctx = useContext(StreamerContext);
  if (!ctx) throw new Error("useStreamer must be used inside StreamerProvider");
  return ctx;
}
