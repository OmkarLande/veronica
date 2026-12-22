import { useEffect, useState } from "react";
import { OgAlert, OgButton, OgCard, OgInput, OgSkeleton } from "@og-ui/react";
import { OgPasswordInput } from "@/components/OgPasswordInput";
import { api, ApiError } from "@/lib/api";
import { errorText } from "@/lib/utils";

/** Opens a one-time link: create the invited account, or choose a new password. */
export function JoinPage({ token, onDone }: { token: string; onDone: (signedIn: boolean) => void }) {
  const [link, setLink] = useState<{ kind: "join" | "reset"; name: string } | null>(null);
  const [dead, setDead] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<{ field: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = "Join · Veronica";
    api<{ kind: "join" | "reset"; name: string }>("POST", "/api/invite/check", { token }).then(setLink, (ex) => setDead(errorText(ex)));
  }, [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const { signedIn } = await api<{ signedIn: boolean }>("POST", "/api/invite/accept", { token, username, password });
      onDone(signedIn);
    } catch (ex) {
      setErr({ field: ex instanceof ApiError ? ex.code : "", text: errorText(ex) });
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen grid place-items-center px-4 py-8">
      <OgCard className="w-full max-w-[440px]">
        <div className="flex flex-col gap-4">
          <img src="/logo.svg" alt="" className="w-12 h-12" />
          {dead ? (
            <>
              <h1 className="text-lg font-bold m-0">This link doesn't work</h1>
              <OgAlert variant="danger" role="alert">{dead}</OgAlert>
              <a href="#/login" className="og-button self-start">Go to sign in</a>
            </>
          ) : !link ? (
            <OgSkeleton shape="text" className="w-40" />
          ) : (
            <>
              <h1 className="text-lg font-bold m-0">{link.kind === "join" ? `Welcome, ${link.name}` : "Choose a new password"}</h1>
              <p className="text-sm text-muted m-0">
                {link.kind === "join" ? "You've been invited to Veronica. Choose how you'll sign in." : `For the account ${link.name}. Every other browser gets signed out.`}
              </p>
              <form onSubmit={submit} className="flex flex-col gap-4">
                {link.kind === "join" ? (
                  <OgInput
                    label="Username"
                    name="username"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    required
                    hint="Lowercase letters, numbers, dots and dashes."
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    error={err?.field === "username" ? err.text : undefined}
                  />
                ) : (
                  <input type="hidden" name="username" autoComplete="username" value={link.name} readOnly />
                )}
                <OgPasswordInput
                  label="Password"
                  name="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  hint="At least 12 characters."
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  error={err?.field === "password" ? err.text : undefined}
                />
                {err && !err.field && <OgAlert variant="danger" role="alert">{err.text}</OgAlert>}
                <OgButton type="submit" variant="primary" block loading={busy}>
                  {link.kind === "join" ? "Create account" : "Save password"}
                </OgButton>
              </form>
            </>
          )}
        </div>
      </OgCard>
    </main>
  );
}
