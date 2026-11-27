// Hosts the local durability report in its own Web App route.
import { useState } from "react";
import { Download } from "lucide-react";
import { SessionStorageView } from "./session-storage-view.js";

export function DurabilityView() {
  const [days, setDays] = useState("7");
  const [loadedDays, setLoadedDays] = useState<string | null>(null);
  const [view, setView] = useState<"usage" | "storage">("usage");
  const endpoint = `/api/durability?format=html&days=${days}`;
  const supportsServer = typeof window !== "undefined" &&
    ["http:", "https:"].includes(window.location.protocol) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname) &&
    !("__TAURI_INTERNALS__" in window);
  if (!supportsServer) {
    return <section className="p-6">
      <h2 className="text-lg font-semibold">Durability &amp; ROI</h2>
      <p className="mt-2 text-[var(--app-text-muted)]">Open the local Web App with <code>kuota web --durability</code> to read this machine’s durability report.</p>
    </section>;
  }
  return (
    <section aria-label="Durability & ROI report" className="flex min-h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 border-b border-[var(--app-border)]">
        <div role="group" aria-label="Report panel" className="flex flex-wrap gap-2">
          <button type="button" aria-pressed={view === "usage"}
            className="rounded-md border border-[var(--app-border)] px-3 py-1.5 text-sm aria-pressed:bg-[var(--app-raised)]"
            onClick={() => { if (view !== "usage") setLoadedDays(null); setView("usage"); }}>Usage history</button>
          <button type="button" aria-pressed={view === "storage"}
            className="rounded-md border border-[var(--app-border)] px-3 py-1.5 text-sm aria-pressed:bg-[var(--app-raised)]"
            onClick={() => setView("storage")}>Session storage</button>
        </div>
        {view === "usage" && <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-sm text-[var(--app-text-muted)]">
            Lookback
            <select className="rounded-md border border-[var(--app-border)] bg-[var(--app-raised)] px-2 py-1 text-[var(--app-text)]"
              value={days} onChange={(event) => { setLoadedDays(null); setDays(event.target.value); }}>
              <option value="1">1 day</option><option value="7">7 days</option><option value="14">14 days</option>
              <option value="30">30 days</option><option value="90">90 days</option><option value="all">All history</option>
            </select>
          </label>
          <a href={`${endpoint}&download=1`} download className="flex items-center gap-2 rounded-md border border-[var(--app-border)] px-3 py-1.5 text-sm hover:bg-[var(--app-raised)]">
            <Download className="h-4 w-4" aria-hidden="true" /> Export Drive HTML
          </a>
        </div>}
      </div>
      {view === "storage" ? <SessionStorageView /> : <>
        {loadedDays !== days && <p role="status" className="px-6 py-2 text-sm text-[var(--app-text-muted)]">Reading local quota history and token counters…</p>}
        {/* A same-origin, script-disabled frame preserves native links to report dates. */}
        <iframe key={days} title="Subscription durability and ROI report" src={endpoint}
          sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" className="w-full h-[calc(100dvh-100px)] min-h-[420px] border-0"
          onLoad={() => setLoadedDays(days)} />
      </>}
    </section>
  );
}
