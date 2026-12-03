// Keeps the ECharts report off the Web App's initial dashboard chunk.
import { lazy, Suspense } from "react";
import { isTauri } from "../../lib/tauri.js";
import { useI18n } from "../../lib/i18n.js";

const Report = lazy(() => import("./durability-report-view.js"));

export function DurabilityView() {
  const { t } = useI18n();
  const supportsLocalData =
    isTauri() ||
    (typeof window !== "undefined" &&
      ["http:", "https:"].includes(window.location.protocol) &&
      ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname));
  if (!supportsLocalData) {
    return (
      <section className="p-6">
        <h2 className="text-lg font-semibold">{t("ui.durability_roi", "Durability & ROI")}</h2>
        <p className="mt-2 text-[var(--app-text-muted)]">
          {t("ui.open_the_local_web_app_with", "Open the local Web App with")} <code>{t("ui.kuota_web_durability", "kuota web --durability")}</code> {t("ui.to_read_this_machine_s_durability_report", "to read this machine’s durability report.")}
        </p>
      </section>
    );
  }
  return (
    <Suspense
      fallback={
        <p role="status" className="p-6">
          {t("ui.loading_the_durability_dashboard", "Loading the durability dashboard…")}
        </p>
      }
    >
      <Report />
    </Suspense>
  );
}
