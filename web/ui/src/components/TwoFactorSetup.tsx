import { useEffect, useMemo, useRef, useState } from "react";
import { OgAlert, OgButton, OgCheckbox, OgInput, OgSkeleton } from "@og-ui/react";
import { Copy, Download } from "lucide-react";
import { api } from "@/lib/api";
import { qrCells } from "@/lib/qr";
import { errorText } from "@/lib/utils";

function QrCode({ text }: { text: string }) {
  const cells = useMemo(() => qrCells(text), [text]);
  if (!cells) return null; // too long to draw: the typed key below still works
  const path = cells.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
  return (
    <svg viewBox="-4 -4 49 49" role="img" aria-label="QR code for your authenticator app" shapeRendering="crispEdges" className="w-48 h-48 shrink-0 rounded-[var(--og-radius-md)]">
      <rect x="-4" y="-4" width="49" height="49" fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

function CopyButton({ text, onFail }: { text: string; onFail: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <OgButton type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), onFail)}>
      <Copy className="w-4 h-4" aria-hidden="true" />
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </OgButton>
  );
}

/** Turns two-factor login on: scan, prove it with a code, save the recovery codes. */
export function TwoFactorSetup({ onDone, onBusyChange }: { onDone: () => void; onBusyChange?: (busy: boolean) => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const start = () => {
    setErr("");
    api<{ secret: string; uri: string }>("POST", "/api/me/2fa/start").then(setSetup, (ex) => setErr(errorText(ex)));
  };
  useEffect(() => {
    if (started.current) return; // each start replaces the key, so only one
    started.current = true;
    start();
  }, []);

  useEffect(() => {
    onBusyChange?.(busy || Boolean(codes));
  }, [busy, codes, onBusyChange]);

  const enable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      setCodes((await api<{ recoveryCodes: string[] }>("POST", "/api/me/2fa", { code })).recoveryCodes);
    } catch (ex) {
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };

  if (codes) {
    const text = codes.join("\n");
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm m-0">
          Two-factor login is on. Save these recovery codes somewhere other than your phone. Each one signs you in once if you lose it, and they won't be shown again.
        </p>
        <ul aria-label="Recovery codes" className="og-surface og-surface--inset !rounded-[var(--og-radius-md)] list-none m-0 p-4 grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-sm select-all">
          {codes.map((c) => <li key={c}>{c}</li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          <CopyButton text={text} onFail={() => setErr("Copying didn't work. Select the codes or download them.")} />
          <a className="og-button" download="veronica-recovery-codes.txt" href={`data:text/plain,${encodeURIComponent(text + "\n")}`}>
            <Download className="w-4 h-4" aria-hidden="true" />
            Download
          </a>
        </div>
        {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        <OgCheckbox checked={saved} onChange={(e) => setSaved(e.target.checked)} label="I saved these codes" />
        <OgButton type="button" variant="primary" disabled={!saved} onClick={onDone}>Continue</OgButton>
      </div>
    );
  }

  return (
    <form onSubmit={enable} className="flex flex-col gap-4">
      <p className="text-sm m-0">Scan this with an authenticator app, such as Google Authenticator, 1Password or Aegis.</p>
      <div className="flex justify-center">{setup ? <QrCode text={setup.uri} /> : <OgSkeleton className="w-48 h-48" />}</div>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm" id="totp-key">Or type this key</span>
          <CopyButton text={setup?.secret ?? ""} onFail={() => setErr("Copying didn't work. Select the key instead.")} />
        </div>
        {/* All of it, in groups of four, because people type it into a phone. */}
        <p aria-labelledby="totp-key" className="m-0 font-mono text-sm flex flex-wrap gap-x-3 gap-y-1 min-h-12">
          {setup?.secret.match(/.{4}/g)?.map((g, i) => <span key={i}>{g}</span>)}
        </p>
      </div>
      <OgInput
        label="6-digit code from the app"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
        error={setup && err ? err : undefined}
        className="font-mono"
      />
      {!setup && err && (
        <OgAlert variant="danger" role="alert">
          {err} <button type="button" className="underline cursor-pointer pointer-coarse:min-h-11" onClick={start}>Try again</button>
        </OgAlert>
      )}
      <OgButton type="submit" variant="primary" loading={busy} disabled={!setup}>Turn on two-factor login</OgButton>
    </form>
  );
}
