import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { OgAlert, OgButton, OgInput, useOgTheme } from "@og-ui/react";
import { Moon, Sun } from "lucide-react";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { api, ApiError } from "@/lib/api";
import { errorText, storage } from "@/lib/utils";

export function LoginPage({ onSuccess, onBackHome }: { onSuccess: () => void; onBackHome?: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState(""); // set once the password was right and a code is needed
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const codeRef = useRef<HTMLInputElement | null>(null);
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

  useEffect(() => {
    if (step) codeRef.current?.focus();
  }, [step, recovery]);

  const restart = () => {
    setStep("");
    setCode("");
    setPassword("");
    setRecovery(false);
  };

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
      const res = await api<{ step?: string }>("POST", "/api/login", step ? { step, code } : { username: username.trim(), password });
      if (res.step) {
        setStep(res.step);
        setPassword("");
        return;
      }
      onSuccess();
    } catch (ex) {
      setErr(errorText(ex));
      if (ex instanceof ApiError && ex.code === "restart") restart();
      else if (step) codeRef.current?.select();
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
        <div className="flex flex-col gap-1">
          <h1 className="text-[22px] font-extrabold tracking-[0.24em] m-0">VERONICA</h1>
          <p className="text-gold m-0 text-xs font-semibold tracking-[0.14em] uppercase">
            Drop in. Suit up. Ship.
          </p>
        </div>

        {step ? (
          <div className="flex flex-col gap-4 text-left">
            <OgInput
              key={recovery ? "recovery" : "app"}
              ref={codeRef}
              label={recovery ? "Recovery code" : "6-digit code from your authenticator app"}
              name="code"
              inputMode={recovery ? "text" : "numeric"}
              autoComplete={recovery ? "off" : "one-time-code"}
              spellCheck={false}
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="font-mono"
            />
            <OgButton type="submit" variant="primary" shine block loading={busy}>
              Sign in
            </OgButton>
            <div className="flex flex-wrap justify-between gap-2">
              <OgButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  setRecovery(!recovery);
                  setCode("");
                  setErr("");
                }}
              >
                {recovery ? "Use the app instead" : "Use a recovery code"}
              </OgButton>
              <OgButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  setErr("");
                  restart();
                }}
              >
                Start over
              </OgButton>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4 text-left">
            <OgInput
              label="Username"
              name="username"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            <OgPasswordInput
              label="Password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <OgButton type="submit" variant="primary" shine block loading={busy}>
              Sign in
            </OgButton>
          </div>
        )}

        {err && (
          <OgAlert variant="danger" role="alert" className="text-left">
            {err}
          </OgAlert>
        )}
      </form>
    </div>
  );
}
