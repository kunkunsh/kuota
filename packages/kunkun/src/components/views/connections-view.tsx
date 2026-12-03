import * as React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table.js";
import { ProviderIcon } from "../ui/provider-icon.js";
import { PROVIDER_CATALOG, type QuotaSnapshot } from "@kuota/core";
import { invokeTauri, isTauri } from "../../lib/tauri.js";
import {
  Plus,
  RefreshCw,
  Key,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Radio,
  Users,
  Trash2,
  FolderOpen,
} from "lucide-react";
import { useI18n } from "../../lib/i18n.js";

interface ConfiguredAccountItem {
  id: string;
  provider: "codex" | "claude" | "antigravity";
  label?: string;
  dir?: string;
  monthlyPriceUsd?: number;
  billingDay?: number;
  included?: boolean;
}

export type CustomProviderBillingModel = "subscription" | "balance" | "usage";

export interface CustomProviderEntry {
  id: string;
  name: string;
  endpoint: string;
  billingModel: CustomProviderBillingModel;
}

export interface ConnectionsViewProps {
  snapshots?: readonly QuotaSnapshot[];
  initialCustomProviders?: readonly CustomProviderEntry[];
  onRefresh?: () => void;
  onNavigate?: (route: string) => void;
}

function sanitizeCustomProviderId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

export function parseCustomProvidersFromConfig(raw: unknown): CustomProviderEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomProviderEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.id !== "string" ||
      typeof rec.name !== "string" ||
      typeof rec.endpoint !== "string" ||
      typeof rec.billingModel !== "string"
    ) {
      continue;
    }
    const id = sanitizeCustomProviderId(rec.id);
    const name = rec.name.trim();
    const endpoint = rec.endpoint.trim();
    if (
      !id ||
      !name ||
      !endpoint ||
      (rec.billingModel !== "subscription" &&
        rec.billingModel !== "balance" &&
        rec.billingModel !== "usage")
    ) {
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      endpoint,
      billingModel: rec.billingModel,
    });
  }
  return out;
}

export function ConnectionsView({
  snapshots = [],
  initialCustomProviders = [],
  onRefresh,
  onNavigate,
}: ConnectionsViewProps) {
  const { t } = useI18n();
  const [customModalOpen, setCustomModalOpen] = React.useState(false);
  const [customName, setCustomName] = React.useState("");
  const [customEndpoint, setCustomEndpoint] = React.useState("");
  const [customKey, setCustomKey] = React.useState("");
  const [customModel, setCustomModel] = React.useState<CustomProviderBillingModel>("balance");
  const [customList, setCustomList] = React.useState<CustomProviderEntry[]>(() => [
    ...initialCustomProviders,
  ]);
  const [customKeySaved, setCustomKeySaved] = React.useState<Record<string, boolean>>({});
  const [customSaving, setCustomSaving] = React.useState(false);
  const [customNotice, setCustomNotice] = React.useState<string | null>(null);

  const [accounts, setAccounts] = React.useState<ConfiguredAccountItem[]>([]);
  const [activeAgyId, setActiveAgyId] = React.useState<string | null>(null);
  const [accModalOpen, setAccModalOpen] = React.useState(false);
  const [accProvider, setAccProvider] = React.useState<"codex" | "claude" | "antigravity">(
    "claude",
  );
  const [accLabel, setAccLabel] = React.useState("");
  const [accPrice, setAccPrice] = React.useState("200");
  const [accSaving, setAccSaving] = React.useState(false);
  const [accMessage, setAccMessage] = React.useState<string | null>(null);

  const loadAccounts = React.useCallback(async () => {
    try {
      const data = isTauri()
        ? await invokeTauri<{
            accounts?: ConfiguredAccountItem[];
            activeAntigravityAccountId?: string | null;
          }>("list_accounts")
        : await fetch("/api/accounts").then((res) =>
            res.ok
              ? (res.json() as Promise<{
                  accounts?: ConfiguredAccountItem[];
                  activeAntigravityAccountId?: string | null;
                }>)
              : null,
          );
      if (!data) return;
      if (Array.isArray(data.accounts)) setAccounts(data.accounts);
      setActiveAgyId(data.activeAntigravityAccountId ?? null);
    } catch {
      // ignore offline
    }
  }, []);

  const loadCustomProviders = React.useCallback(async () => {
    try {
      if (isTauri()) {
        const cfg = await invokeTauri<Record<string, unknown>>("get_user_config");
        if (!cfg) return;
        const parsed = parseCustomProvidersFromConfig(cfg.customProviders);
        setCustomList(parsed);
        const kc = (cfg.keychainProviders as Record<string, boolean> | undefined) ?? {};
        const keyMap: Record<string, boolean> = {};
        for (const item of parsed) {
          if (kc[item.id]) {
            keyMap[item.id] = true;
          } else {
            try {
              const secret = await invokeTauri<string | null>("get_keychain_password", {
                provider: item.id,
              });
              if (secret && secret.length > 0) keyMap[item.id] = true;
            } catch {
              // ignore
            }
          }
        }
        setCustomKeySaved(keyMap);
      } else {
        const res = await fetch("/api/config");
        if (!res.ok) return;
        const cfg = (await res.json()) as Record<string, unknown>;
        const parsed = parseCustomProvidersFromConfig(cfg.customProviders);
        setCustomList(parsed);
        const keys = (cfg.keys as Record<string, string> | undefined) ?? {};
        const keyMap: Record<string, boolean> = {};
        for (const item of parsed) {
          if (typeof keys[item.id] === "string" && keys[item.id]!.length > 0) {
            keyMap[item.id] = true;
          }
        }
        setCustomKeySaved(keyMap);
      }
    } catch {
      // ignore offline
    }
  }, []);

  React.useEffect(() => {
    void loadAccounts();
    void loadCustomProviders();
  }, [loadAccounts, loadCustomProviders]);

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accLabel.trim()) return;
    setAccSaving(true);
    setAccMessage(null);
    const id = accLabel
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-|-$/g, "");
    const priceNum = Number(accPrice);
    const optionalPrice =
      Number.isFinite(priceNum) && priceNum > 0 ? { monthlyPriceUsd: priceNum } : {};
    try {
      let saved = false;
      if (isTauri()) {
        if (accProvider === "antigravity") {
          await invokeTauri("save_antigravity_account", {
            id,
            label: accLabel.trim(),
            ...optionalPrice,
          });
        } else {
          await invokeTauri("add_account", {
            provider: accProvider,
            id,
            label: accLabel.trim(),
            ...optionalPrice,
          });
        }
        saved = true;
      } else {
        const endpoint =
          accProvider === "antigravity" ? "/api/accounts/antigravity/save" : "/api/accounts";
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: accProvider,
            id,
            label: accLabel.trim(),
            ...optionalPrice,
          }),
        });
        saved = res.ok;
      }
      if (saved) {
        await loadAccounts();
        setAccLabel("");
        setAccModalOpen(false);
        setAccMessage(
          accProvider === "antigravity"
            ? `Saved active Antigravity snapshot as "${id}"`
            : `Provisioned isolated ${accProvider === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"} for "${id}"`,
        );
        onRefresh?.();
      }
    } catch (err) {
      setAccMessage(err instanceof Error ? err.message : "Failed to save account");
    } finally {
      setAccSaving(false);
    }
  };

  const handleRemoveAccount = async (provider: string, id: string) => {
    try {
      let removed = false;
      if (isTauri()) {
        await invokeTauri("remove_account", { provider, id });
        removed = true;
      } else {
        const res = await fetch(
          `/api/accounts?provider=${encodeURIComponent(provider)}&id=${encodeURIComponent(id)}`,
          { method: "DELETE" },
        );
        removed = res.ok;
      }
      if (removed) {
        await loadAccounts();
        onRefresh?.();
      }
    } catch {
      // ignore
    }
  };

  // Calculate live connection counts
  const activeCount = React.useMemo(() => {
    const builtInActive = PROVIDER_CATALOG.filter((p) => {
      const snap = snapshots.find((s) => s.provider === p.id);
      return snap?.status === "ok";
    }).length;
    const customActive = customList.filter((c) => {
      const snap = snapshots.find((s) => s.provider === c.id);
      return snap?.status === "ok";
    }).length;
    return builtInActive + customActive;
  }, [snapshots, customList]);

  const unconfiguredCount = PROVIDER_CATALOG.length - PROVIDER_CATALOG.filter((p) => {
    const snap = snapshots.find((s) => s.provider === p.id);
    return snap?.status === "ok";
  }).length;

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = customName.trim();
    const trimmedEndpoint = customEndpoint.trim();
    const trimmedKey = customKey.trim();
    if (!trimmedName || !trimmedEndpoint) return;

    const baseId = sanitizeCustomProviderId(trimmedName) || "custom-provider";
    let id = baseId;
    let suffix = 2;
    while (customList.some((c) => c.id === id)) {
      id = `${baseId.slice(0, 56)}-${suffix++}`;
    }

    const entry: CustomProviderEntry = {
      id,
      name: trimmedName,
      endpoint: trimmedEndpoint,
      billingModel: customModel,
    };
    const nextList = [...customList, entry];

    setCustomSaving(true);
    setCustomNotice(null);
    try {
      if (isTauri()) {
        if (trimmedKey) {
          await invokeTauri("set_keychain_password", { provider: id, secret: trimmedKey });
        }
        const existing = (await invokeTauri<Record<string, unknown>>("get_user_config")) || {};
        const existingEndpoints = (existing.endpoints as Record<string, string> | undefined) ?? {};
        const existingKeychain =
          (existing.keychainProviders as Record<string, boolean> | undefined) ?? {};
        await invokeTauri("save_user_config", {
          config: {
            ...existing,
            customProviders: nextList,
            endpoints: { ...existingEndpoints, [id]: trimmedEndpoint },
            ...(trimmedKey
              ? { keychainProviders: { ...existingKeychain, [id]: true } }
              : {}),
          },
        });
      } else {
        const res = await fetch("/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customProviders: nextList,
            endpoints: { [id]: trimmedEndpoint },
            ...(trimmedKey ? { keys: { [id]: trimmedKey } } : {}),
          }),
        });
        if (!res.ok) throw new Error("Failed to save custom provider");
      }

      setCustomList(nextList);
      if (trimmedKey) {
        setCustomKeySaved((prev) => ({ ...prev, [id]: true }));
      }
      setCustomName("");
      setCustomEndpoint("");
      setCustomKey("");
      setCustomModalOpen(false);
      setCustomNotice(`Saved custom provider "${trimmedName}".`);
      onRefresh?.();
    } catch (err) {
      setCustomNotice(err instanceof Error ? err.message : "Failed to save custom provider");
    } finally {
      setCustomSaving(false);
    }
  };

  const handleRemoveCustom = async (id: string) => {
    const nextList = customList.filter((c) => c.id !== id);
    setCustomSaving(true);
    setCustomNotice(null);
    try {
      if (isTauri()) {
        if (customKeySaved[id]) {
          try {
            await invokeTauri("delete_keychain_password", { provider: id });
          } catch {
            // ignore missing keychain entry
          }
        }
        const existing = (await invokeTauri<Record<string, unknown>>("get_user_config")) || {};
        const existingEndpoints = {
          ...((existing.endpoints as Record<string, string> | undefined) ?? {}),
        };
        delete existingEndpoints[id];
        const existingKeychain = {
          ...((existing.keychainProviders as Record<string, boolean> | undefined) ?? {}),
        };
        if (id in existingKeychain) existingKeychain[id] = false;
        await invokeTauri("save_user_config", {
          config: {
            ...existing,
            customProviders: nextList,
            endpoints: existingEndpoints,
            keychainProviders: existingKeychain,
          },
        });
      } else {
        const res = await fetch("/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customProviders: nextList,
            endpoints: { [id]: "" },
            keys: { [id]: "" },
          }),
        });
        if (!res.ok) throw new Error("Failed to remove custom provider");
      }

      setCustomList(nextList);
      setCustomKeySaved((prev) => {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
      setCustomNotice("Custom provider removed.");
      onRefresh?.();
    } catch (err) {
      setCustomNotice(err instanceof Error ? err.message : "Failed to remove custom provider");
    } finally {
      setCustomSaving(false);
    }
  };

  return (
    <div className="flex flex-col space-y-6">
      {/* 1. Header */}
      <div className="flex items-center justify-between">
        <div className="flex flex-col space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-zinc-100 flex items-center space-x-2">
            <span>{t("ui.provider_connections_telemetry", "Provider Connections & Telemetry")}</span>
            <span className="text-xs px-2 py-0.5 rounded-full font-mono font-normal bg-slate-200 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300">
              {t("ui.live_probing", "Live Probing")}
            </span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            {t("ui.zero_keychain_local_telemetry_credential", "Zero-Keychain local telemetry: `.credentials.json`, Claude Desktop history, `CODEX_HOME` app-server / session logs, and `agy` CLI (with multi-account Pool isolation).")}
          </p>
        </div>
        <div className="flex items-center space-x-2">
          <Button
            variant="outline"
            size="sm"
            className="text-xs border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-800 dark:text-zinc-200 cursor-pointer shadow-2xs"
            onClick={() => setAccModalOpen(true)}
          >
            <Users className="w-3.5 h-3.5 mr-1" />
            {t("ui.manage_accounts", "Manage Accounts")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-xs border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-800 dark:text-zinc-200 cursor-pointer shadow-2xs"
            onClick={() => setCustomModalOpen(true)}
          >
            <Plus className="w-3.5 h-3.5 mr-1" />
            {t("ui.add_custom_provider", "Add Custom Provider")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-xs border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-800 dark:text-zinc-200 cursor-pointer shadow-2xs"
            onClick={onRefresh}
          >
            <RefreshCw className="w-3.5 h-3.5 mr-1" />
            {t("ui.probe_all_adapters", "Probe All Adapters")}
          </Button>
        </div>
      </div>

      {/* 2. Top Metric Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div className="space-y-0.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                {t("ui.active_connected", "Active & Connected")}
              </div>
              <div className="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
                {activeCount}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div className="space-y-0.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                {t("ui.awaiting_credentials", "Awaiting Credentials")}
              </div>
              <div className="text-2xl font-bold font-mono text-slate-800 dark:text-zinc-300">
                {unconfiguredCount}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-100 dark:bg-zinc-800/50 border border-slate-200 dark:border-zinc-700/50 text-slate-600 dark:text-zinc-400">
              <Key className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div className="space-y-0.5">
              <div className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                {t("ui.supported_adapters", "Supported Adapters")}
              </div>
              <div className="text-2xl font-bold font-mono text-blue-600 dark:text-blue-400">
                {PROVIDER_CATALOG.length + customList.length}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-600 dark:text-blue-400">
              <Radio className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Modal / Form for Custom Provider */}
      {customModalOpen && (
        <Card className="border-emerald-500/40 shadow-xl animate-in fade-in-50 duration-200">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center justify-between">
              <span>{t("ui.add_custom_model_relay_provider", "Add Custom Model / Relay Provider")}</span>
              <button
                type="button"
                className="text-slate-400 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-zinc-200 text-xs cursor-pointer"
                onClick={() => setCustomModalOpen(false)}
              >
                ✕
              </button>
            </CardTitle>
            <CardDescription className="text-xs text-slate-500 dark:text-zinc-400">
              {t("ui.connect_any_openai_compatible_api_relay_", "Connect any OpenAI-compatible API relay, vLLM, Ollama, or custom self-hosted endpoint.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleAddCustom} className="space-y-3.5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                    {t("ui.provider_name_id", "Provider Name / ID")}
                  </label>
                  <input
                    type="text"
                    required
                    placeholder={t("ui.e_g_my_relay_local_vllm", "e.g. My relay, Local vLLM")}
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-md text-slate-900 dark:text-zinc-100 focus:outline-none focus:border-slate-400 dark:focus:border-zinc-700"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                    {t("ui.billing_model", "Billing Model")}
                  </label>
                  <select
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value as CustomProviderBillingModel)}
                    className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-md text-slate-900 dark:text-zinc-100 focus:outline-none focus:border-slate-400 dark:focus:border-zinc-700"
                  >
                    <option value="balance">{t("ui.prepaid_balance_credit", "Prepaid Balance / Credit ($ / ¥)")}</option>
                    <option value="subscription">{t("ui.subscription_quota_pace", "Subscription Quota (% pace)")}</option>
                    <option value="usage">{t("ui.usage_pay_as_you_go", "Usage / Pay-as-you-go")}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                    {t("ui.endpoint_url", "Endpoint URL")}
                  </label>
                  <input
                    type="url"
                    required
                    placeholder="https://api.example.com/v1"
                    value={customEndpoint}
                    onChange={(e) => setCustomEndpoint(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-md text-slate-900 dark:text-zinc-100 focus:outline-none focus:border-slate-400 dark:focus:border-zinc-700 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-700 dark:text-zinc-300">
                    {t("ui.api_key_token_masked", "API Key / Token (Masked)")}
                  </label>
                  <input
                    type="password"
                    placeholder="sk-..."
                    value={customKey}
                    onChange={(e) => setCustomKey(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-md text-slate-900 dark:text-zinc-100 focus:outline-none focus:border-slate-400 dark:focus:border-zinc-700 font-mono"
                  />
                </div>
              </div>

              <div className="flex justify-end space-x-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCustomModalOpen(false)}
                >
                  {t("ui.cancel", "Cancel")}
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={customSaving}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                >
                  {customSaving ? t("ui.saving_ae7e88", "Saving...") : t("ui.save_provider_8cdb9b", "Save Provider")}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Multi-Account Pool & Isolation Card (Orca CODEX_HOME / CLAUDE_CONFIG_DIR / Agy Snapshot model) */}
      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-sm font-semibold flex items-center space-x-2">
              <Users className="w-4 h-4 text-emerald-500" />
              <span>{t("ui.multi_account_pools", "Multi-Account Pools (")}{accounts.length} {t("ui.extra_configured", "extra configured)")}</span>
            </CardTitle>
            <CardDescription className="text-xs text-slate-500 dark:text-zinc-400">
              {t("ui.isolate_multiple_codex_codex_home_claude", "Isolate multiple Codex (`CODEX_HOME`) & Claude (`CLAUDE_CONFIG_DIR`) profiles or save Antigravity account snapshots. Never accesses macOS Keychain automatically.")}
            </CardDescription>
          </div>
          {accMessage && <span className="text-xs text-emerald-500 font-medium">{accMessage}</span>}
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {accModalOpen && (
            <form
              onSubmit={handleAddAccount}
              className="grid grid-cols-1 md:grid-cols-4 gap-2.5 p-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5"
            >
              <select
                value={accProvider}
                onChange={(e) => setAccProvider(e.target.value as any)}
                className="px-2.5 py-1.5 rounded-md border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-[var(--app-text)]"
              >
                <option value="claude">Claude (CLAUDE_CONFIG_DIR)</option>
                <option value="codex">Codex (CODEX_HOME)</option>
                <option value="antigravity">{t("ui.antigravity_save_current_snapshot", "Antigravity (Save Current Snapshot)")}</option>
              </select>
              <input
                type="text"
                required
                placeholder={t("ui.account_label_e_g_work_personal", "Account label (e.g. Work, Personal)")}
                value={accLabel}
                onChange={(e) => setAccLabel(e.target.value)}
                className="px-2.5 py-1.5 rounded-md border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-[var(--app-text)]"
              />
              <input
                type="number"
                min="1"
                placeholder={t("ui.monthly_price_usd_e_g_200", "Monthly price USD (e.g. 200)")}
                value={accPrice}
                onChange={(e) => setAccPrice(e.target.value)}
                className="px-2.5 py-1.5 rounded-md border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-[var(--app-text)]"
              />
              <div className="flex items-center gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={accSaving}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
                >
                  {accSaving
                    ? "Saving..."
                    : accProvider === "antigravity"
                      ? "Save Snapshot"
                      : "Create Account"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setAccModalOpen(false)}
                >
                  {t("ui.cancel", "Cancel")}
                </Button>
              </div>
            </form>
          )}

          {accounts.length === 0 ? (
            <div className="flex items-center justify-between rounded-lg border border-[var(--app-border)] bg-[var(--app-raised)] px-3 py-2.5 text-[11px] text-[var(--app-text-muted)]">
              <span>
                {t("ui.using_host_default_profiles_codex_claude", "Using host default profiles (~/.codex, ~/.claude, active agy). Add isolated profiles to track and pool multiple accounts together.")}
              </span>
              <button
                type="button"
                onClick={() => setAccModalOpen(true)}
                className="ml-3 shrink-0 rounded-md border border-[var(--app-border-strong)] bg-[var(--app-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--app-text)] cursor-pointer"
              >
                {t("ui.add_account", "+ Add Account")}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {accounts.map((acc) => {
                const live = snapshots.find(
                  (s) => s.provider === acc.provider && s.accountId === acc.id,
                );
                return (
                  <div
                    key={`${acc.provider}:${acc.id}`}
                    className="flex items-center justify-between rounded-xl border border-[var(--app-border)] bg-[var(--app-raised)] p-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ProviderIcon provider={acc.provider} size={18} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-semibold text-[var(--app-text)]">
                          <span className="truncate">{acc.label || acc.id}</span>
                          {acc.monthlyPriceUsd && (
                            <span className="text-[10px] font-normal text-[var(--app-text-tertiary)]">
                              ${acc.monthlyPriceUsd}/mo
                            </span>
                          )}
                          {acc.provider === "antigravity" && activeAgyId === acc.id && (
                            <span className="rounded px-1.5 py-0.5 text-[10px] bg-emerald-500/15 text-emerald-400">
                              {t("ui.active", "Active")}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 truncate text-[10px] font-mono text-[var(--app-text-tertiary)]">
                          <FolderOpen className="w-3 h-3 shrink-0" />
                          <span className="truncate">
                            {acc.dir ||
                              (acc.provider === "antigravity"
                                ? "agy snapshot cache"
                                : `~/.kuota/accounts/${acc.provider}/${acc.id}`)}
                          </span>
                          {live && (
                            <span className="ml-1 text-[var(--app-text-muted)]">
                              · {live.status}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveAccount(acc.provider, acc.id)}
                      className="p-1.5 rounded-md text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                      title={t("ui.remove_account", "Remove account")}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dynamic Catalog Table with Honest Live Status */}
      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-sm font-semibold flex items-center space-x-2">
              <span>{t("ui.supported_ai_providers", "Supported AI Providers (")}{PROVIDER_CATALOG.length + customList.length})</span>
              <span className="text-[10px] font-normal px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                {activeCount} {t("ui.active", "Active")}
              </span>
            </CardTitle>
            <CardDescription className="text-xs text-slate-500 dark:text-zinc-400">
              {t("ui.zero_auto_login_policy_kuota_strictly_re", "Zero auto-login policy: Kuota strictly reads existing authenticated CLI sessions or explicit OS Keychain keys.")}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {customNotice && (
              <span className="text-xs text-emerald-500 font-medium">{customNotice}</span>
            )}
            <Badge
              variant="outline"
              className="text-[10px] text-slate-500 dark:text-zinc-400 bg-slate-100 dark:bg-zinc-900 border-slate-200 dark:border-zinc-700"
            >
              {t("ui.iconify_logos", "Iconify Logos")}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-slate-200 dark:border-zinc-800">
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.provider", "Provider")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.category", "Category")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.billing_model", "Billing Model")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.telemetry_source", "Telemetry Source")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium">
                    {t("ui.auth_env_key", "Auth / Env Key")}
                  </TableHead>
                  <TableHead className="text-slate-600 dark:text-zinc-400 font-medium text-right">
                    {t("ui.connection_status", "Connection Status")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y divide-slate-200/60 dark:divide-zinc-800/60">
                {PROVIDER_CATALOG.map((a) => {
                  const snap = snapshots.find((s) => s.provider === a.id);
                  const isConnected = snap?.status === "ok";
                  const isPartial = snap?.status === "partial";
                  const isBinaryMissing = snap?.errorCode === "BINARY_NOT_FOUND";

                  return (
                    <TableRow
                      key={a.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/30 transition-colors"
                    >
                      <TableCell className="font-semibold text-slate-900 dark:text-zinc-100 whitespace-nowrap">
                        <div className="flex items-center space-x-2.5">
                          <div className="p-1.5 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center justify-center">
                            <ProviderIcon provider={a.id} size={18} />
                          </div>
                          <div>
                            <div>{a.name}</div>
                            <div className="text-[10px] font-normal text-slate-500 dark:text-zinc-500">
                              {a.defaultPlan}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-slate-600 dark:text-zinc-400 whitespace-nowrap">
                        <Badge
                          variant="outline"
                          className="text-[10px] border-slate-200 dark:border-zinc-800 bg-slate-100 dark:bg-zinc-900/60 text-slate-700 dark:text-zinc-300"
                        >
                          {a.category === "coding_agent"
                            ? "Coding Agent"
                            : a.category === "aggregator"
                              ? "Aggregator"
                              : "LLM API"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-slate-700 dark:text-zinc-300 whitespace-nowrap">
                        <Badge
                          variant="secondary"
                          className={`text-[10px] ${
                            a.billingModel === "subscription"
                              ? "bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20"
                              : a.billingModel === "hybrid"
                                ? "bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20"
                                : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20"
                          }`}
                        >
                          {a.billingModel === "subscription"
                            ? "Subscription"
                            : a.billingModel === "hybrid"
                              ? "Hybrid Credit"
                              : "Prepaid Wallet"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs font-mono text-slate-500 dark:text-zinc-400 whitespace-nowrap">
                        {snap?.source || a.source}
                      </TableCell>
                      <TableCell className="text-xs font-mono text-slate-500 dark:text-zinc-400 whitespace-nowrap">
                        {a.envKeys.length > 0 ? (
                          <div className="flex items-center space-x-1">
                            <Key className="w-3 h-3 text-slate-400 dark:text-zinc-500" />
                            <span>{a.envKeys[0]}</span>
                          </div>
                        ) : (
                          <span className="text-slate-400 dark:text-zinc-500">
                            {t("ui.local_cli_session", "Local CLI Session")}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        {isConnected ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                            <CheckCircle2 className="w-3 h-3 mr-1 inline" />
                            {t("ui.connected", "Connected")}
                          </span>
                        ) : isPartial ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                            <AlertCircle className="w-3 h-3 mr-1 inline" />
                            {t("ui.partial_quota", "Partial Quota")}
                          </span>
                        ) : isBinaryMissing ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 dark:bg-zinc-900 text-slate-500 dark:text-zinc-400 border border-slate-200 dark:border-zinc-800">
                            {t("ui.cli_missing", "CLI Missing")}
                          </span>
                        ) : (
                          <div className="flex items-center justify-end space-x-2">
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-normal bg-slate-100 dark:bg-zinc-900/80 text-slate-500 dark:text-zinc-500 border border-slate-200 dark:border-zinc-800">
                              {t("ui.not_configured", "Not Configured")}
                            </span>
                            {a.envKeys.length > 0 && onNavigate && (
                              <button
                                type="button"
                                onClick={() => onNavigate("settings")}
                                className="text-[11px] text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 font-medium hover:underline inline-flex items-center cursor-pointer"
                              >
                                <span>{t("ui.add_key", "Add Key")}</span>
                                <span className="ml-0.5">{t("ui.text", "→")}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}

                {/* Custom Providers */}
                {customList.map((c) => {
                  const snap = snapshots.find((s) => s.provider === c.id);
                  const isConnected = snap?.status === "ok";
                  const isPartial = snap?.status === "partial";
                  const isError = snap?.status === "error" || snap?.status === "unauthenticated";
                  const hasKey = Boolean(customKeySaved[c.id]);

                  return (
                    <TableRow
                      key={`custom-${c.id}`}
                      className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/30"
                    >
                      <TableCell className="font-semibold text-slate-900 dark:text-zinc-100">
                        <div className="flex items-center space-x-2">
                          <ProviderIcon provider="custom" size={18} />
                          <div>
                            <div>{c.name}</div>
                            <div className="text-[10px] font-mono font-normal text-slate-500 dark:text-zinc-500">
                              {c.id}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-slate-600 dark:text-zinc-400">
                        {t("ui.custom", "Custom")}
                      </TableCell>
                      <TableCell className="text-xs text-slate-700 dark:text-zinc-300">
                        <Badge variant="secondary" className="text-[10px] capitalize">
                          {c.billingModel}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs font-mono text-slate-500 dark:text-zinc-400 truncate max-w-[180px]">
                        {c.endpoint}
                      </TableCell>
                      <TableCell className="text-xs font-mono text-slate-500 dark:text-zinc-400">
                        {hasKey ? t("ui.key_saved_a7e158", "Key Saved") : t("ui.no_key_d5b4cf", "No Key")}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          {isConnected ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              <CheckCircle2 className="w-3 h-3 mr-1 inline" />
                              {t("ui.connected", "Connected")}
                            </span>
                          ) : isPartial ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              <AlertCircle className="w-3 h-3 mr-1 inline" />
                              {t("ui.partial_quota", "Partial Quota")}
                            </span>
                          ) : isError ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                              {snap?.errorCode ?? snap?.status}
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 border border-slate-200 dark:border-zinc-800">
                              {hasKey ? t("ui.configured_668c5f", "Configured") : t("ui.pending_probe_d12221", "Pending probe")}
                            </span>
                          )}
                          <button
                            type="button"
                            aria-label={`Remove custom provider ${c.name}`}
                            disabled={customSaving}
                            onClick={() => void handleRemoveCustom(c.id)}
                            className="p-1 rounded text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                            title={t("ui.remove_custom_provider", "Remove custom provider")}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
