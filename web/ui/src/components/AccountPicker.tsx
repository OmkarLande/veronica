import { useEffect, useState } from "react";
import { OgSelect } from "@og-ui/react";
import { api, getAccount, setAccount } from "@/lib/api";
import { useStreamer } from "@/lib/streamer";
import type { Account, AccountKind } from "@/types";

// The accounts of one kind, or null while loading.
export function useAccounts(kind: AccountKind): Account[] | null {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  useEffect(() => {
    api<Account[]>("GET", `/api/accounts?kind=${kind}`).then(setAccounts).catch(() => setAccounts([]));
  }, [kind]);
  return accounts;
}

// A switcher for pages that look at one account at a time. Hidden when there is only one.
export function AccountPicker({ kind, disabled, onChange }: { kind: AccountKind; disabled?: boolean; onChange: () => void }) {
  const accounts = useAccounts(kind);
  const st = useStreamer();
  const stored = getAccount(kind);
  const stale = !!accounts && !!stored && !accounts.some((a) => a.id === stored);
  useEffect(() => {
    if (stale) {
      setAccount(kind, "");
      onChange();
    }
  }, [stale, kind, onChange]);
  if (!accounts || accounts.length < 2) return null;
  const current = accounts.some((a) => a.id === stored) ? stored : accounts[0].id;
  return (
    <OgSelect
      value={current}
      aria-label="Account"
      disabled={disabled}
      onChange={(e) => {
        setAccount(kind, e.target.value);
        onChange();
      }}
      className="w-auto min-w-[140px]"
    >
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {st.account(a.name)}
        </option>
      ))}
    </OgSelect>
  );
}
