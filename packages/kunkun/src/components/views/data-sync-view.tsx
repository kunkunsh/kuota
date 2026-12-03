import * as React from "react";
import {
  decodeSessionStorageReport,
  formatSessionStorageBytes,
  redactSnapshot,
  type QuotaHistoryEventV1,
  type QuotaSnapshot,
  type SessionStorageReport,
} from "@kuota/core";
import { HardDrive, FolderSync, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { AnimatedCodeBlock } from "../ui/animated-code-block.js";
import { invokeTauri, isTauri } from "../../lib/tauri.js";
import { useI18n } from "../../lib/i18n.js";

export interface DataSyncViewProps {
  events?: readonly QuotaHistoryEventV1[];
  snapshots?: readonly QuotaSnapshot[];
}

type StorageLoadState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; report: SessionStorageReport };

function isAbsoluteDir(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

export function selectLatestTelemetryPayload(
  events: readonly QuotaHistoryEventV1[],
  snapshots: readonly QuotaSnapshot[],
): { kind: "event" | "snapshot"; payload: QuotaHistoryEventV1 | QuotaSnapshot } | null {
  if (events.length > 0) {
    let latest = events[0]!;
    let latestMs = Date.parse(latest.observedAt);
    for (const ev of events) {
      const ms = Date.parse(ev.observedAt);
      if (!Number.isFinite(latestMs) || (Number.isFinite(ms) && ms >= latestMs)) {
        latest = ev;
        latestMs = ms;
      }
    }
    return { kind: "event", payload: latest };
  }

  if (snapshots.length > 0) {
    let latest = snapshots[0]!;
    let latestMs = Date.parse(latest.fetchedAt);
    for (const snap of snapshots) {
      const ms = Date.parse(snap.fetchedAt);
      if (
        !Number.isFinite(latestMs) ||
        (Number.isFinite(ms) && ms > latestMs) ||
        (ms === latestMs && snap.status === "ok" && latest.status !== "ok")
      ) {
        latest = snap;
        latestMs = ms;
      }
    }
    return { kind: "snapshot", payload: redactSnapshot(latest) };
  }

  return null;
}

const numberFmt = new Intl.NumberFormat("en-US");

export function DataSyncView({ events = [], snapshots = [] }: DataSyncViewProps) {
  const { t } = useI18n();
  const [syncDirectory, setSyncDirectory] = React.useState<string | null>(null);
  const [directoryInput, setDirectoryInput] = React.useState<string>("");
  const [syncSaving, setSyncSaving] = React.useState(false);
  const [syncNotice, setSyncNotice] = React.useState<string | null>(null);
  const [storageState, setStorageState] = React.useState<StorageLoadState>({ status: "loading" });

  React.useEffect(() => {
    let active = true;
    const controller = new AbortController();

    async function loadConfig() {
      try {
        const cfg = isTauri()
          ? await invokeTauri<Record<string, unknown>>("get_user_config")
          : await fetch("/api/config", { signal: controller.signal }).then((res) =>
              res.ok ? (res.json() as Promise<Record<string, unknown>>) : null,
            );
        if (!active || !cfg) return;
        const ledgerSync = cfg.ledgerSync as { directory?: unknown } | undefined;
        if (ledgerSync && typeof ledgerSync.directory === "string" && ledgerSync.directory.trim()) {
          setSyncDirectory(ledgerSync.directory);
          setDirectoryInput(ledgerSync.directory);
        } else {
          setSyncDirectory(null);
        }
      } catch {
        // ignore offline
      }
    }

    async function loadStorage() {
      try {
        const raw = isTauri()
          ? await invokeTauri<unknown>("get_session_storage")
          : await fetch("/api/storage", { signal: controller.signal }).then((res) => {
              if (!res.ok) throw new Error("Storage unavailable");
              return res.json() as Promise<unknown>;
            });
        const report = decodeSessionStorageReport(raw);
        if (!active) return;
        if (report) {
          setStorageState({ status: "ready", report });
        } else {
          setStorageState({ status: "error" });
        }
      } catch {
        if (active) setStorageState({ status: "error" });
      }
    }

    void loadConfig();
    void loadStorage();

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const persistLedgerSync = async (directory: string | null) => {
    setSyncSaving(true);
    setSyncNotice(null);
    try {
      const patch = { ledgerSync: { directory } };
      if (isTauri()) {
        const existing = (await invokeTauri<Record<string, unknown>>("get_user_config")) || {};
        await invokeTauri("save_user_config", { config: { ...existing, ...patch } });
      } else {
        const res = await fetch("/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error("Failed to save ledger sync settings");
      }
      setSyncDirectory(directory);
      setSyncNotice(
        directory
          ? "Ledger sync directory saved."
          : "Ledger sync disabled.",
      );
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : "Failed to save sync settings.");
    } finally {
      setSyncSaving(false);
    }
  };

  const handleSaveDirectory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = directoryInput.trim();
    if (!trimmed || !isAbsoluteDir(trimmed)) {
      setSyncNotice("Enter an absolute folder path (for example, /Users/you/kuota-sync).");
      return;
    }
    await persistLedgerSync(trimmed);
  };

  const syncEnabled = syncDirectory !== null;
  const latestPayload = React.useMemo(
    () => selectLatestTelemetryPayload(events, snapshots),
    [events, snapshots],
  );

  const storageTotals = React.useMemo(() => {
    if (storageState.status !== "ready") return null;
    const allocatedBytes = storageState.report.providers.reduce(
      (sum, p) => sum + p.allocatedBytes,
      0,
    );
    const logicalBytes = storageState.report.providers.reduce((sum, p) => sum + p.logicalBytes, 0);
    const files = storageState.report.providers.reduce((sum, p) => sum + p.files, 0);
    return { allocatedBytes, logicalBytes, files, providers: storageState.report.providers };
  }, [storageState]);

  const latestEventObservedAt = React.useMemo(() => {
    if (events.length === 0) return null;
    let maxIso = events[0]!.observedAt;
    for (const ev of events) {
      if (ev.observedAt > maxIso) maxIso = ev.observedAt;
    }
    return maxIso;
  }, [events]);

  return (
    <div className="flex flex-col space-y-6">
      <div className="flex flex-col space-y-1">
        <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
          {t("ui.data_sync_storage_center", "Data, Sync & Storage Center")}
        </h2>
        <p className="text-xs text-slate-500 dark:text-zinc-400">
          {t("ui.local_jsonl_journal_telemetry_folder_bas", "Local JSONL journal telemetry, folder-based checkpoint ledger sync, and measured session storage footprint.")}
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Local Journal & Disk Footprint */}
        <Card className="border-slate-300 dark:border-zinc-700 bg-slate-50/70 dark:bg-zinc-900/60">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <HardDrive className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <CardTitle className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  {t("ui.local_journal_disk_footprint", "Local Journal & Disk Footprint")}
                </CardTitle>
              </div>
              <Badge variant={events.length > 0 ? "success" : "outline"}>
                {events.length > 0
                  ? `${numberFmt.format(events.length)} ${events.length === 1 ? "Event" : "Events"}`
                  : "Empty"}
              </Badge>
            </div>
            <CardDescription className="text-slate-500 dark:text-zinc-400">
              {t("ui.append_only_utc_day_jsonl_files_under", "Append-only UTC-day JSONL files under")}{" "}
              <code className="font-mono text-[11px]">kuota/history/</code>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <p className="text-slate-600 dark:text-zinc-400">
              {t("ui.stores_sanitized_stock_percentages_parti", "Stores sanitized stock percentages partitioned by UTC day. Credentials, prompts, and raw tokens are never written to the quota journal.")}
            </p>
            <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-950/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-zinc-400">{t("ui.journal_events_loaded", "Journal events loaded")}</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-zinc-100">
                  {numberFmt.format(events.length)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-zinc-400">{t("ui.latest_journal_sample", "Latest journal sample")}</span>
                <span className="font-mono text-[11px] text-slate-700 dark:text-zinc-300">
                  {latestEventObservedAt ?? "None recorded"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-zinc-400">{t("ui.session_storage_on_disk", "Session storage on disk")}</span>
                <span className="font-mono text-[11px] text-slate-800 dark:text-zinc-200">
                  {storageState.status === "loading"
                    ? "Measuring…"
                    : storageState.status === "error" || !storageTotals
                      ? "Unavailable"
                      : `${formatSessionStorageBytes(storageTotals.allocatedBytes)} (${numberFmt.format(storageTotals.files)} files)`}
                </span>
              </div>
              {storageTotals && storageTotals.providers.length > 0 && (
                <div className="pt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-zinc-400 border-t border-slate-200/70 dark:border-zinc-800/70">
                  {storageTotals.providers.map((p) => (
                    <span key={p.provider} className="capitalize tabular-nums">
                      {p.provider}: {formatSessionStorageBytes(p.allocatedBytes)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Ledger Sync Configuration */}
        <Card
          className={
            syncEnabled
              ? "border-slate-300 dark:border-zinc-700 bg-slate-50/70 dark:bg-zinc-900/60"
              : ""
          }
        >
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <FolderSync className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <CardTitle className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  {t("ui.checkpoint_ledger_sync", "Checkpoint Ledger Sync")}
                </CardTitle>
              </div>
              <Badge variant={syncEnabled ? "success" : "outline"}>
                {syncEnabled ? t("ui.enabled_df174a", "Enabled") : t("ui.disabled_f4f447", "Disabled")}
              </Badge>
            </div>
            <CardDescription className="text-slate-500 dark:text-zinc-400">
              {t("ui.publish_sanitized_capacity_rollups_to_a_", "Publish sanitized capacity rollups to a synced local folder (e.g. Drive or iCloud)")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <p className="text-slate-600 dark:text-zinc-400">
              {t("ui.configured_via", "Configured via")} <code className="font-mono text-[11px]">ledgerSync.directory</code>{t("ui.only_capacity_checkpoints_and_sanitized_", ". Only capacity checkpoints and sanitized rollups are written.")}
            </p>
            <form onSubmit={handleSaveDirectory} className="space-y-2">
              <label
                htmlFor="ledger-sync-directory"
                className="block text-[11px] font-medium text-slate-600 dark:text-zinc-400"
              >
                {t("ui.sync_directory_absolute_path", "Sync Directory (absolute path)")}
              </label>
              <input
                id="ledger-sync-directory"
                type="text"
                placeholder="/Users/you/Library/CloudStorage/.../kuota-ledger"
                value={directoryInput}
                onChange={(e) => setDirectoryInput(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-slate-900 dark:text-zinc-100 font-mono text-[11px]"
              />
              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={syncSaving}
                    className="text-xs cursor-pointer"
                  >
                    {syncEnabled ? t("ui.update_directory_645bf9", "Update Directory") : t("ui.enable_ledger_sync_e143ae", "Enable Ledger Sync")}
                  </Button>
                  {syncEnabled && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={syncSaving}
                      onClick={() => void persistLedgerSync(null)}
                      className="text-xs cursor-pointer"
                    >
                      {t("ui.disable", "Disable")}
                    </Button>
                  )}
                </div>
                {syncNotice && (
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
                    {syncNotice}
                  </span>
                )}
              </div>
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Sanitized Payload Inspector */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-semibold text-slate-900 dark:text-zinc-100 flex items-center space-x-2">
              <ShieldCheck className="w-4 h-4 text-emerald-500" />
              <span>{t("ui.sanitized_payload_inspector", "Sanitized Payload Inspector")}</span>
            </CardTitle>
            {latestPayload && (
              <Badge variant="outline" className="text-[11px] font-mono">
                {latestPayload.kind === "event"
                  ? t("ui.latest_history_event_a49385", "Latest History Event")
                  : t("ui.latest_redacted_snapshot_e2e0fb", "Latest Redacted Snapshot")}
              </Badge>
            )}
          </div>
          <CardDescription className="text-slate-500 dark:text-zinc-400">
            {t("ui.live_normalized_json_payload_from_your_l", "Live normalized JSON payload from your local journal or latest redacted probe. Secrets, tokens, and system paths are excluded by Effect Schema validation.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {latestPayload ? (
            <AnimatedCodeBlock
              code={JSON.stringify(latestPayload.payload, null, 2)}
              language="json"
              streamAnimation={false}
            />
          ) : (
            <div className="rounded-lg border border-dashed border-slate-300 dark:border-zinc-800 p-6 text-center text-xs text-slate-500 dark:text-zinc-400">
              {t("ui.no_telemetry_payloads_recorded_yet_trigg", "No telemetry payloads recorded yet. Trigger a provider refresh or collect quota history to inspect a live sanitized payload.")}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
