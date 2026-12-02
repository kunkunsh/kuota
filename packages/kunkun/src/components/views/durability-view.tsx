// Keeps the ECharts report off the Web App's initial dashboard chunk.
import { lazy, Suspense } from "react";
import { isTauri } from "../../lib/tauri.js";

const Report = lazy(() => import("./durability-report-view.js"));

export function DurabilityView() {
  const supportsLocalData =
    isTauri() ||
    (typeof window !== "undefined" &&
      ["http:", "https:"].includes(window.location.protocol) &&
      ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname));
  if (!supportsLocalData) {
    return (
      <section className="p-6">
        <h2 className="text-lg font-semibold">Durability &amp; ROI</h2>
        <p className="mt-2 text-[var(--app-text-muted)]">
          Open the local Web App with <code>kuota web --durability</code> to read this machine’s
          durability report.
        </p>
      </section>
    );
  }
  return (
    <Suspense
      fallback={
        <p role="status" className="p-6">
          Loading the durability dashboard…
        </p>
      }
    >
      <Report />
    </Suspense>
  );
}
