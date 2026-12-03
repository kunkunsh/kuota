import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table.js";
import { PacedProgress } from "../paced-progress.js";
import {
  resolveIdealPace,
  windowPace,
  getProviderMeta,
  formatCurrencyAmount,
  type QuotaSnapshot,
} from "@kuota/core";
import { ProviderIcon } from "../ui/provider-icon.js";
import { Wallet, ShieldCheck } from "lucide-react";
import { useI18n } from "../../lib/i18n.js";

export function ProviderDetailView({
  snapshots,
  selectedId: propSelectedId,
  onSelectProvider,
}: {
  snapshots: readonly QuotaSnapshot[];
  selectedId?: string;
  onSelectProvider?: (id: string) => void;
}) {
  const { t } = useI18n();
  const [activeId, setActiveId] = React.useState<string>(() => {
    return propSelectedId ?? snapshots[0]?.provider ?? "codex";
  });

  React.useEffect(() => {
    if (propSelectedId && propSelectedId !== activeId) {
      setActiveId(propSelectedId);
    }
  }, [propSelectedId]);

  const handleSelect = (id: string) => {
    setActiveId(id);
    onSelectProvider?.(id);
  };

  const currentId = activeId;
  const snapshot = snapshots.find((s) => s.provider === currentId) ?? snapshots[0];
  const meta = getProviderMeta(currentId);

  const hasBalance = Boolean(snapshot?.balance && snapshot.balance.balances.length > 0);
  const hasWindows = Boolean(snapshot && snapshot.windows.length > 0);

  return (
    <div className="flex flex-col space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-col space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
            {t("ui.provider_detail", "Provider Detail:")} {meta.name}
          </h2>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            {t("ui.rate_limits_reset_semantics_and_financia", "Rate limits, reset semantics, and financial wallet balance telemetry.")}
          </p>
        </div>

        {/* Provider switch buttons */}
        <div className="flex flex-wrap gap-1.5">
          {snapshots.map((s) => {
            const m = getProviderMeta(s.provider);
            const isSelected = s.provider === currentId;
            return (
              <button
                key={s.provider}
                type="button"
                className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  isSelected
                    ? "bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 border border-slate-300 dark:border-zinc-700 shadow-xs font-semibold"
                    : "bg-slate-200/60 dark:bg-zinc-900/60 text-slate-600 dark:text-zinc-400 border border-slate-200 dark:border-zinc-800/80 hover:text-slate-900 dark:hover:text-zinc-200 hover:bg-slate-200 dark:hover:bg-zinc-800"
                }`}
                onClick={() => handleSelect(s.provider)}
              >
                <ProviderIcon provider={s.provider} size={13} />
                <span>{m.shortName}</span>
              </button>
            );
          })}
        </div>
      </div>

      {snapshot && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 space-y-5">
            {/* Balance / Wallet Section if present */}
            {hasBalance && snapshot.balance && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-semibold flex items-center space-x-2">
                    <Wallet className="w-4 h-4 text-emerald-500 dark:text-emerald-400" />
                    <span>{t("ui.prepaid_credit_wallet_balances", "Prepaid Credit & Wallet Balances")}</span>
                  </CardTitle>
                  <CardDescription className="text-xs text-slate-500 dark:text-zinc-400">
                    {t("ui.current_funds_cash_vs_granted_credit_bre", "Current funds, cash vs granted credit breakdown, and usage limits.")}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow className="border-slate-200 dark:border-zinc-800">
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.currency", "Currency")}
                        </TableHead>
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.total_balance", "Total Balance")}
                        </TableHead>
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.paid_cash", "Paid Cash")}
                        </TableHead>
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.granted", "Granted")}
                        </TableHead>
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.usage", "Usage")}
                        </TableHead>
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium text-right">
                          {t("ui.limit", "Limit")}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="divide-y divide-slate-200 dark:divide-zinc-800/60">
                      {snapshot.balance.balances.map((b, idx) => (
                        <TableRow key={`${b.currency}-${idx}`}>
                          <TableCell className="font-semibold text-slate-800 dark:text-zinc-200">
                            <Badge
                              variant="outline"
                              className="text-[10px] font-mono border-slate-300 dark:border-zinc-700"
                            >
                              {b.currency}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-bold text-slate-900 dark:text-zinc-100 text-sm">
                            {formatCurrencyAmount(b.totalBalance, b.currency)}
                          </TableCell>
                          <TableCell className="text-slate-700 dark:text-zinc-300 font-mono text-xs">
                            {formatCurrencyAmount(b.toppedUpBalance, b.currency)}
                          </TableCell>
                          <TableCell className="text-slate-700 dark:text-zinc-300 font-mono text-xs">
                            {formatCurrencyAmount(b.grantedBalance, b.currency)}
                          </TableCell>
                          <TableCell className="text-slate-500 dark:text-zinc-400 font-mono text-xs">
                            {formatCurrencyAmount(b.usage, b.currency)}
                          </TableCell>
                          <TableCell className="text-right text-slate-500 dark:text-zinc-400 font-mono text-xs">
                            {formatCurrencyAmount(b.limit, b.currency)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}

            {/* Quota Windows Table if present */}
            {hasWindows && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-semibold flex items-center space-x-2">
                    <ProviderIcon provider={snapshot.provider} size={18} />
                    <span>{meta.name} {t("ui.quota_windows", "Quota Windows")}</span>
                  </CardTitle>
                  <CardDescription className="text-xs text-slate-500 dark:text-zinc-400">
                    {t("ui.detailed_percentage_utilization_and_cycl", "Detailed percentage utilization and cycle reset boundaries.")}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow className="border-slate-200 dark:border-zinc-800">
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.window_id", "Window ID")}
                        </TableHead>
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.used_851951", "Used %")}
                        </TableHead>
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.remaining", "Remaining %")}
                        </TableHead>
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.reset_at", "Reset At")}
                        </TableHead>
                        <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                          {t("ui.progress", "Progress")}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="divide-y divide-slate-200 dark:divide-zinc-800/60">
                      {snapshot.windows.map((w) => {
                        const wPace = windowPace(w, new Date(), { fetchedAt: snapshot.fetchedAt });
                        const legacyPace =
                          wPace?.idealRemainingPercent == null
                            ? resolveIdealPace(w, snapshot.provider, new Date())
                            : null;
                        const idealRemaining =
                          wPace?.idealRemainingPercent ?? legacyPace?.idealRemainingPercent ?? null;

                        return (
                          <TableRow key={w.windowId}>
                            <TableCell className="font-mono text-xs text-slate-800 dark:text-zinc-200">
                              {w.windowId}
                            </TableCell>
                            <TableCell className="font-mono text-xs text-slate-700 dark:text-zinc-300">
                              {w.usedPercent?.toFixed(1) ?? "—"}%
                            </TableCell>
                            <TableCell className="font-mono text-xs font-semibold text-slate-900 dark:text-zinc-100">
                              {w.remainingPercent?.toFixed(1) ?? "—"}%
                            </TableCell>
                            <TableCell className="text-slate-500 dark:text-zinc-400 text-xs">
                              {w.resetAt ? new Date(w.resetAt).toLocaleTimeString() : "—"}
                            </TableCell>
                            <TableCell className="w-36">
                              <PacedProgress
                                remainingPercent={w.remainingPercent}
                                idealRemainingPercent={idealRemaining}
                                quality={wPace?.quality ?? legacyPace?.quality ?? "inferred"}
                                freshness={wPace?.freshness ?? "fresh"}
                                notStarted={wPace?.status === "idle"}
                                heightClass="h-2"
                                showLegend={false}
                                barColor={
                                  currentId === "claude"
                                    ? "bg-[#da7756]"
                                    : currentId === "codex"
                                      ? "bg-[#5c82ff]"
                                      : "bg-emerald-500"
                                }
                              />
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}
          </div>

          {/* Metadata & Provenance Card */}
          <Card className="h-fit">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold flex items-center space-x-2">
                <ShieldCheck className="w-4 h-4 text-emerald-500 dark:text-emerald-400" />
                <span>{t("ui.provenance_diagnostics", "Provenance & Diagnostics")}</span>
              </CardTitle>
              <CardDescription className="text-xs text-slate-500 dark:text-zinc-400">
                {t("ui.technical_acquisition_details_probe_para", "Technical acquisition details & probe parameters")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="flex items-center justify-between py-1.5 border-b border-slate-200 dark:border-zinc-800">
                <span className="text-slate-500 dark:text-zinc-400">{t("ui.status", "Status")}</span>
                <Badge
                  variant="outline"
                  className={
                    snapshot.status === "ok"
                      ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/10 text-[10px]"
                      : "text-amber-600 dark:text-amber-400 border-amber-500/30 bg-amber-500/10 text-[10px]"
                  }
                >
                  {snapshot.status}
                </Badge>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-200 dark:border-zinc-800">
                <span className="text-slate-500 dark:text-zinc-400">{t("ui.category", "Category")}</span>
                <span className="text-slate-800 dark:text-zinc-300 font-medium capitalize">
                  {meta.category.replace("_", " ")}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-200 dark:border-zinc-800">
                <span className="text-slate-500 dark:text-zinc-400">{t("ui.billing_model", "Billing Model")}</span>
                <span className="text-slate-800 dark:text-zinc-300 capitalize">
                  {meta.billingModel}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-200 dark:border-zinc-800">
                <span className="text-slate-500 dark:text-zinc-400">{t("ui.source_method", "Source Method")}</span>
                <span className="font-mono text-[11px] text-slate-800 dark:text-zinc-300">
                  {snapshot.source}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-200 dark:border-zinc-800">
                <span className="text-slate-500 dark:text-zinc-400">{t("ui.observed_at", "Observed At")}</span>
                <span className="text-slate-800 dark:text-zinc-300">
                  {new Date(snapshot.fetchedAt).toLocaleTimeString()}
                </span>
              </div>
              <div className="flex items-center justify-between py-1.5">
                <span className="text-slate-500 dark:text-zinc-400">{t("ui.error_code", "Error Code")}</span>
                <span className="text-slate-800 dark:text-zinc-300 font-mono">
                  {snapshot.errorCode ?? "None"}
                </span>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
