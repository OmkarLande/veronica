import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { OgAlert, OgButton, useOgTheme } from "@og-ui/react";
import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { storage } from "@/lib/utils";

export function LoginPage({ onSuccess, onBackHome }: { onSuccess: () => void; onBackHome?: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const { mode, setMode } = useOgTheme();
  const cardRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(
        card,
        { y: 18, scale: 0.98, opacity: 0 },
        { y: 0, scale: 1, opacity: 1, duration: 0.45, ease: "power3.out", clearProps: "transform,opacity" }
      );
      gsap.fromTo(
        card.children,
        { y: 10, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.36, stagger: 0.05, delay: 0.08, ease: "power2.out", clearProps: "transform,opacity" }
      );
    });
    return () => mm.revert();
  }, []);

  const isDark =
    mode === "dark" ||
    (mode === "auto" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);

  const toggleMode = () => {
    const next = isDark ? "light" : "dark";
    setMode(next);
    storage.set("veronica.mode", next);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      await api("POST", "/api/login", { username: username.trim(), password });
      setUsername("");
      setPassword("");
      onSuccess();
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen grid place-items-center p-6 relative">
      {onBackHome && (
        <OgButton
          variant="ghost"
          size="sm"
          onClick={onBackHome}
          className="fixed top-4 left-4 z-10"
        >
          ← Home
        </OgButton>
      )}
      <OgButton
        size="sm"
        icon
        onClick={toggleMode}
        aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
        title={isDark ? "Switch to light mode" : "Switch to dark mode"}
        className="fixed top-4 right-4 z-10"
      >
        {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
      </OgButton>

      <form
        ref={cardRef}
        onSubmit={submit}
        className="og-card og-beam w-full max-w-[400px] !p-8 text-center"
      >
        <img
          src="/logo.svg"
          alt="Veronica"
          className="w-[78px] h-[78px] mx-auto drop-shadow-[0_0_24px_color-mix(in_oklab,var(--og-palette-6)_45%,transparent)]"
        />
        <h1 className="mt-3.5 mb-1 text-[22px] font-extrabold tracking-[0.24em]">VERONICA</h1>
        <p className="text-gold m-0 mb-6 text-xs font-semibold tracking-[0.14em] uppercase">
          Drop in. Suit up. Ship.
        </p>

        <div className="space-y-3.5 text-left">
          <label className="og-field">
            <span className="og-label">Username</span>
            <Input
              name="username"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label className="og-field">
            <span className="og-label">Password</span>
            <Input
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        </div>

        <Button type="submit" variant="primary" shine block loading={busy} className="mt-5">
          {busy ? "Authenticating…" : "Authenticate"}
        </Button>

        {err && (
          <OgAlert variant="danger" role="alert" className="mt-4 text-left">
            {err}
          </OgAlert>
        )}
      </form>
    </div>
  );
}
