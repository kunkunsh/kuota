// Displays metadata-only filesystem totals for local AI agents.
import { useEffect, useState } from "react";
import { decodeSessionStorageReport, formatSessionStorageBytes, type SessionStorageReport } from "@kuota/core";
import { invokeTauri, isTauri } from "../../lib/tauri.js";

const PROVIDER_NAMES = { codex: "Codex", claude: "Claude", antigravity: "Antigravity" };
const CATEGORY_NAMES = {
  session: "Session logs", workspace: "Worktree data", support: "Support data", mixed: "Mixed data",
};
const count = new Intl.NumberFormat("en-US");

type StorageState =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; report: SessionStorageReport };

export function SessionStorageView() {
  const [result, setResult] = useState<StorageState>({ state: "loading" });
  useEffect(() => {
    const signal = new AbortController();
    void (async () => {
      try {
        const raw = isTauri()
          ? await invokeTauri<unknown>("get_session_storage")
          : await fetch("/api/storage", { signal: signal.signal }).then((response) => {
              if (!response.ok) throw new Error("Storage inventory unavailable");
              return response.json() as Promise<unknown>;
            });
        const report = decodeSessionStorageReport(raw);
        if (report === null) throw new Error("Invalid storage inventory");
        if (!signal.signal.aborted) setResult({ state: "ready", report });
      } catch {
        if (!signal.signal.aborted) setResult({ state: "error" });
      }
    })();
    return () => signal.abort();
  }, []);

  return <section className="mx-auto w-full max-w-[1200px] space-y-5 px-6 py-6" aria-labelledby="session-storage-title">
    <header className="space-y-2">
      <h2 id="session-storage-title" className="text-2xl font-semibold tracking-tight">Session Storage &amp; Footprint</h2>
      <p className="text-sm text-[var(--app-text-muted)]">Read-only inventory of session logs, worktrees, and supporting files on this machine.</p>
    </header>
    {result.state === "loading" && <p role="status" className="text-sm text-[var(--app-text-muted)]">Measuring local file and directory metadata…</p>}
    {result.state === "error" && <p role="alert" className="text-sm text-[var(--app-text-muted)]">Storage inventory is unavailable. Reopen this panel to try again.</p>}
    {result.state === "ready" && <>
      <div className="grid gap-3 sm:grid-cols-3">
        {[...result.report.providers].sort((a, b) => b.allocatedBytes - a.allocatedBytes).map((provider) =>
          <div key={provider.provider} className="rounded-xl border border-[var(--app-border)] bg-[var(--app-raised)] px-4 py-3">
            <p className="text-sm text-[var(--app-text-muted)]">{PROVIDER_NAMES[provider.provider]}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{formatSessionStorageBytes(provider.allocatedBytes)}</p>
            <p className="mt-1 text-xs text-[var(--app-text-muted)]">{count.format(provider.files)} files · allocated space</p>
          </div>,
        )}
      </div>
      <div className="overflow-x-auto rounded-xl border border-[var(--app-border)] bg-[var(--app-raised)]">
        <table className="w-full min-w-[44rem] text-left text-sm">
          <thead className="border-b border-[var(--app-border)] text-xs text-[var(--app-text-muted)]">
            <tr><th className="p-3">Directory</th><th className="p-3">Contents</th>
              <th className="p-3 text-right">Allocated</th><th className="p-3 text-right">Logical</th><th className="p-3 text-right">Files</th></tr>
          </thead>
          <tbody>
            {result.report.providers.flatMap((provider) => provider.groups)
              .sort((a, b) => b.allocatedBytes - a.allocatedBytes || a.id.localeCompare(b.id))
              .map((group) => <tr key={group.id} className="border-b border-[var(--app-border)] last:border-0">
                <td className="p-3">
                  <span className="break-all font-mono text-xs">{group.pathHint}</span>
                  {group.rootSymlink && <small className="ml-2 text-[var(--app-text-muted)]">Linked directory</small>}
                </td>
                <td className="p-3">
                  <span className={group.category === "workspace" ? "font-semibold text-amber-300 dark:text-amber-300" : "text-[var(--app-text-muted)]"}>{CATEGORY_NAMES[group.category]}</span>
                  {group.status !== "ok" && <small className="ml-2 text-[var(--app-text-muted)]">{group.status}</small>}
                </td>
                <td className="whitespace-nowrap p-3 text-right tabular-nums">{formatSessionStorageBytes(group.allocatedBytes)}</td>
                <td className="whitespace-nowrap p-3 text-right tabular-nums">{formatSessionStorageBytes(group.logicalBytes)}</td>
                <td className="whitespace-nowrap p-3 text-right tabular-nums">{count.format(group.files)}</td>
              </tr>)}
          </tbody>
        </table>
      </div>
      {result.report.providers.flatMap((provider) => provider.groups).filter((group) => group.months.length > 0).map((group) =>
        <details key={group.id} open className="rounded-xl border border-[var(--app-border)] bg-[var(--app-raised)] px-4 py-3">
          <summary className="cursor-pointer font-semibold">Codex session logs by month</summary>
          <div className="mt-2 max-h-72 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-[var(--app-text-muted)]"><tr>
                <th className="py-2">Month</th><th className="py-2 text-right">Allocated</th><th className="py-2 text-right">Logical</th><th className="py-2 text-right">Files</th>
              </tr></thead>
              <tbody>{group.months.map((month) => <tr key={month.month} className="border-t border-[var(--app-border)] tabular-nums">
                <td className="py-2">{month.month}</td>
                <td className="py-2 text-right">{formatSessionStorageBytes(month.allocatedBytes)}</td>
                <td className="py-2 text-right">{formatSessionStorageBytes(month.logicalBytes)}</td>
                <td className="py-2 text-right">{count.format(month.files)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </details>,
      )}
      <footer className="space-y-1 text-xs text-[var(--app-text-muted)]">
        <p>Measured {new Date(result.report.generatedAt).toLocaleString()}. Allocated space counts filesystem blocks for regular files and deduplicates hard links. Shared clone blocks may be counted more than once.</p>
        <p>{count.format(result.report.providers.flatMap((provider) => provider.groups).reduce((total, group) => total + group.symlinksSkipped, 0))} symbolic links skipped.
        {" "}{count.format(result.report.providers.flatMap((provider) => provider.groups).reduce((total, group) => total + group.readErrors + group.mountsSkipped, 0))} read issues or mount boundaries.</p>
      </footer>
    </>}
  </section>;
}
