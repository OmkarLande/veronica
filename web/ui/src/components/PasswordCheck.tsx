import { useEffect, useRef, useState } from "react";
import { OgButton } from "@og-ui/react";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { SafeDialog } from "@/components/SafeDialog";
import { api, setPasswordPrompt } from "@/lib/api";
import { dialogFocus, errorText } from "@/lib/utils";

/** Asks for the password when the server wants it for a sensitive change. The change then goes on by itself. */
export function PasswordCheck() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const waiting = useRef<((ok: boolean) => void)[]>([]);

  useEffect(() => {
    setPasswordPrompt(
      () =>
        new Promise((resolve) => {
          waiting.current.push(resolve);
          setOpen(true);
        })
    );
    return () => setPasswordPrompt(null);
  }, []);

  const finish = (ok: boolean) => {
    setOpen(false);
    setPassword("");
    setErr("");
    waiting.current.splice(0).forEach((resolve) => resolve(ok));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await api("POST", "/api/me/confirm", { password });
      finish(true);
    } catch (ex) {
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;
  return (
    <SafeDialog open busy={busy} onOpenChange={(o) => !o && finish(false)} title="Enter your password">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-sm text-muted m-0">This change affects who can sign in, so Veronica checks that it's you.</p>
        <OgPasswordInput
          ref={dialogFocus}
          label="Password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={err || undefined}
        />
        <div className="flex justify-end gap-2">
          <OgButton type="button" variant="ghost" disabled={busy} onClick={() => finish(false)}>Cancel</OgButton>
          <OgButton type="submit" variant="primary" loading={busy}>Continue</OgButton>
        </div>
      </form>
    </SafeDialog>
  );
}
