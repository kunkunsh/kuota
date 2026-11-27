// Hosts the local durability report in its own Web App route.
import { useState } from "react";
import { Download } from "lucide-react";

export function DurabilityView() {
  const [days, setDays] = useState(7);
  const [loadedDays, setLoadedDays] = useState<number | null>(null);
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
        <label className="flex items-center gap-2 text-sm text-[var(--app-text-muted)]">
          Lookback
          <select className="rounded-md border border-[var(--app-border)] bg-[var(--app-raised)] px-2 py-1 text-[var(--app-text)]"
            value={days} onChange={(event) => { setLoadedDays(null); setDays(Number(event.target.value)); }}>
            <option value={1}>1 day</option><option value={7}>7 days</option><option value={14}>14 days</option><option value={30}>30 days</option>
          </select>
        </label>
        <a href={`${endpoint}&download=1`} download className="flex items-center gap-2 rounded-md border border-[var(--app-border)] px-3 py-1.5 text-sm hover:bg-[var(--app-raised)]">
          <Download className="h-4 w-4" aria-hidden="true" /> Export Drive HTML
        </a>
      </div>
      {loadedDays !== days && <p role="status" className="px-6 py-2 text-sm text-[var(--app-text-muted)]">Reading local quota history and token counters…</p>}
      <iframe key={days} title="Subscription durability and ROI report" src={endpoint}
        sandbox="allow-popups allow-popups-to-escape-sandbox" className="w-full h-[calc(100dvh-100px)] min-h-[420px] border-0"
        onLoad={() => setLoadedDays(days)} />
    </section>
  );
}
