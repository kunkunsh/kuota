import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { execFile, execSync } from "node:child_process";
import { promisify } from "node:util";
import {
  QUOTA_HORIZONS,
  redactSnapshot,
  WEIGHT_MODES,
  type MenuBarDisplayMode,
  type QuotaHorizon,
  type QuotaPortfolio,
  type QuotaPortfolioMember,
  type QuotaSnapshot,
  type WeightMode,
} from "@kuota/core";

const execFileAsync = promisify(execFile);

export const KEYCHAIN_SERVICE = "dev.huakun.kuota";

export const MULTI_ACCOUNT_PROVIDERS = ["codex", "claude", "antigravity"] as const;
export type MultiAccountProviderId = (typeof MULTI_ACCOUNT_PROVIDERS)[number];

export interface QuotaAccountConfig {
  id: string;
  provider: MultiAccountProviderId;
  label?: string;
  dir?: string;
  monthlyPriceUsd?: number;
  billingDay?: number;
  included?: boolean;
}

export interface CheckpointConfig {
  intervalHours: 6 | 12 | 24;
  anchorLocalTime: string;
}

export interface LedgerSyncConfig {
  directory: string | null;
}

export const ALERT_RULE_METRICS = ["remaining_below", "pace_above", "rate_limit"] as const;
export type AlertRuleMetric = (typeof ALERT_RULE_METRICS)[number];

export interface AlertRuleConfig {
  id: string;
  providerId: string;
  windowId?: string;
  metric: AlertRuleMetric;
  threshold: number;
  enabled: boolean;
}

export const CUSTOM_PROVIDER_BILLING_MODELS = ["subscription", "balance", "usage"] as const;
export type CustomProviderBillingModel = (typeof CUSTOM_PROVIDER_BILLING_MODELS)[number];

export interface CustomProviderEntry {
  id: string;
  name: string;
  endpoint: string;
  billingModel: CustomProviderBillingModel;
}

export const MENU_BAR_DISPLAY_MODES = [
  "icon_only",
  "aggregate",
  "frontmost_app",
  "primary_percent",
  "lowest_quota",
  "wallet_spend",
  "provider_label",
] as const satisfies readonly MenuBarDisplayMode[];

export interface KuotaConfigFile {
  version: number;
  importOpenCodeKeys?: boolean;
  creditGrants?: { provider: string; accountLabel: string; currency: string; amount: number; day: number; timezone: string }[];
  keys: Record<string, string>;
  endpoints?: Record<string, string>;
  visibility: Record<string, boolean>;
  showMenuBarIcon?: boolean;
  menuBarDisplayMode?: MenuBarDisplayMode;
  enableNotifications?: boolean;
  notificationThreshold?: number;
  agentUsageEnabled?: boolean;
  /** Opt-in CLI PTY /usage fallback for Claude (zero OS Keychain access). */
  claudeCliFallbackEnabled?: boolean;
  /** @deprecated Disabled by default per Owner no-keychain directive. */
  claudeKeychainEnabled?: boolean;
  /** Tracks HTTP providers that have a user-saved OS Keychain credential. */
  keychainProviders?: Record<string, boolean>;
  /** Multi-account definitions for Codex (CODEX_HOME), Claude (CLAUDE_CONFIG_DIR), and Antigravity. */
  accounts?: QuotaAccountConfig[];
  /** Currently active Antigravity account attribution ID. */
  activeAntigravityAccountId?: string;
  /** Saved redacted Antigravity snapshots keyed by accountId for rotation comparison. */
  antigravityCachedSnapshots?: Record<string, QuotaSnapshot>;
  /** Saved aggregate portfolio preferences (horizon, weight mode, members, billingDay). */
  portfolio?: QuotaPortfolio;
  checkpoint?: Partial<CheckpointConfig>;
  ledgerSync?: LedgerSyncConfig;
  alertRules?: AlertRuleConfig[];
  customProviders?: CustomProviderEntry[];
}

export function sanitizeAccountId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

export function defaultAccountDir(provider: MultiAccountProviderId, accountId: string): string {
  const safeId = sanitizeAccountId(accountId) || "default";
  return join(homedir(), ".kuota", "accounts", provider, safeId);
}

export function getConfigPath(): string {
  return join(homedir(), ".kuota", "config.json");
}

const KEYCHAIN_CACHE_TTL_MS = 60_000;
const keychainCache = new Map<string, { value: string | null; expiresAt: number }>();

export function clearKeychainCache(providerId?: string): void {
  if (providerId) keychainCache.delete(providerId);
  else keychainCache.clear();
}

/**
 * Asynchronous, cached OS Keychain lookup for a specific provider API key.
 * Prevents blocking the event loop and avoids repeated spawns when absent.
 */
export async function readKeychainPassword(providerId: string): Promise<string | null> {
  if (platform() !== "darwin") return null;
  const now = Date.now();
  const cached = keychainCache.get(providerId);
  if (cached && now < cached.expiresAt) {
    return cached.value;
  }
  try {
    const { stdout } = await execFileAsync(
      "security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", `api_key:${providerId}`, "-w"],
      { encoding: "utf8", timeout: 1500 },
    );
    const trimmed = stdout.trim();
    const value = trimmed.length > 0 ? trimmed : null;
    keychainCache.set(providerId, { value, expiresAt: now + KEYCHAIN_CACHE_TTL_MS });
    return value;
  } catch {
    keychainCache.set(providerId, { value: null, expiresAt: now + KEYCHAIN_CACHE_TTL_MS });
    return null;
  }
}

export function readKeychainPasswordSync(providerId: string): string | null {
  if (platform() === "darwin") {
    try {
      const stdout = execSync(
        `security find-generic-password -s "${KEYCHAIN_SERVICE}" -a "api_key:${providerId}" -w`,
        { encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], timeout: 1500 },
      );
      const trimmed = stdout.trim();
      return trimmed.length > 0 ? trimmed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function writeKeychainPasswordSync(providerId: string, secret: string): boolean {
  clearKeychainCache(providerId);
  if (platform() === "darwin") {
    try {
      execSync(
        `security add-generic-password -s "${KEYCHAIN_SERVICE}" -a "api_key:${providerId}" -w "${secret.replace(/"/g, '\\"')}" -A -U`,
        { stdio: ["pipe", "pipe", "ignore"], timeout: 2000 },
      );
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function deleteKeychainPasswordSync(providerId: string): boolean {
  clearKeychainCache(providerId);
  if (platform() === "darwin") {
    try {
      execSync(
        `security delete-generic-password -s "${KEYCHAIN_SERVICE}" -a "api_key:${providerId}"`,
        { stdio: ["pipe", "pipe", "ignore"], timeout: 2000 },
      );
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function booleanRecord(value: unknown): Record<string, boolean> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
    ),
  );
}

function parsePortfolio(value: unknown): QuotaPortfolio | null {
  if (!isRecord(value)) return null;
  const horizon = value.horizon;
  const weightMode = value.weightMode;
  if (
    typeof horizon !== "string" ||
    !(QUOTA_HORIZONS as readonly string[]).includes(horizon) ||
    typeof weightMode !== "string" ||
    !(WEIGHT_MODES as readonly string[]).includes(weightMode) ||
    !Array.isArray(value.members)
  ) {
    return null;
  }

  const members: QuotaPortfolioMember[] = [];
  for (const item of value.members) {
    if (
      !isRecord(item) ||
      typeof item.providerId !== "string" ||
      typeof item.included !== "boolean"
    ) {
      return null;
    }
    members.push({
      providerId: item.providerId,
      ...(typeof item.accountId === "string" ? { accountId: item.accountId } : {}),
      ...(typeof item.windowId === "string" ? { windowId: item.windowId } : {}),
      ...(typeof item.weight === "number" && Number.isFinite(item.weight)
        ? { weight: item.weight }
        : {}),
      ...(typeof item.monthlyPriceUsd === "number" && Number.isFinite(item.monthlyPriceUsd)
        ? { monthlyPriceUsd: item.monthlyPriceUsd }
        : {}),
      ...(typeof item.billingDay === "number" &&
      Number.isSafeInteger(item.billingDay) &&
      item.billingDay >= 1 &&
      item.billingDay <= 31
        ? { billingDay: item.billingDay }
        : {}),
      included: item.included,
    });
  }

  return {
    id: typeof value.id === "string" && value.id.trim() ? value.id : "default",
    horizon: horizon as QuotaHorizon,
    weightMode: weightMode as WeightMode,
    members,
  };
}

function parseAccounts(value: unknown): QuotaAccountConfig[] | null {
  if (!Array.isArray(value)) return null;
  const out: QuotaAccountConfig[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.provider !== "string") {
      return null;
    }
    if (!(MULTI_ACCOUNT_PROVIDERS as readonly string[]).includes(item.provider)) {
      return null;
    }
    const safeId = sanitizeAccountId(item.id);
    if (!safeId) return null;
    const key = `${item.provider}:${safeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: safeId,
      provider: item.provider as MultiAccountProviderId,
      ...(typeof item.label === "string" && item.label.trim() ? { label: item.label.trim() } : {}),
      ...(typeof item.dir === "string" && item.dir.trim() ? { dir: item.dir.trim() } : {}),
      ...(typeof item.monthlyPriceUsd === "number" &&
      Number.isFinite(item.monthlyPriceUsd) &&
      item.monthlyPriceUsd > 0
        ? { monthlyPriceUsd: item.monthlyPriceUsd }
        : {}),
      ...(typeof item.billingDay === "number" &&
      Number.isSafeInteger(item.billingDay) &&
      item.billingDay >= 1 &&
      item.billingDay <= 31
        ? { billingDay: item.billingDay }
        : {}),
      ...(typeof item.included === "boolean" ? { included: item.included } : {}),
    });
  }
  return out;
}

function parseAntigravityCachedSnapshots(value: unknown): Record<string, QuotaSnapshot> | null {
  if (!isRecord(value)) return null;
  const out: Record<string, QuotaSnapshot> = {};
  for (const [k, rawSnap] of Object.entries(value)) {
    const safeId = sanitizeAccountId(k);
    if (!safeId || !isRecord(rawSnap)) continue;
    out[safeId] = redactSnapshot({ ...rawSnap, provider: "antigravity", accountId: safeId });
  }
  return out;
}

function parseCheckpointConfig(value: unknown): Partial<CheckpointConfig> | null {
  if (!isRecord(value)) return null;
  const { intervalHours, anchorLocalTime } = value;
  if (intervalHours !== undefined && intervalHours !== 6 && intervalHours !== 12 && intervalHours !== 24) return null;
  if (anchorLocalTime !== undefined &&
      (typeof anchorLocalTime !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(anchorLocalTime))) return null;
  return {
    ...(intervalHours === undefined ? {} : { intervalHours }),
    ...(anchorLocalTime === undefined ? {} : { anchorLocalTime }),
  };
}

function parseLedgerSyncConfig(value: unknown): LedgerSyncConfig | null {
  if (!isRecord(value)) return null;
  const directory = value.directory ?? null;
  if (directory !== null &&
      (typeof directory !== "string" || !isAbsolute(directory) || directory.includes("\0"))) return null;
  return { directory };
}

function parseAlertRules(value: unknown): AlertRuleConfig[] | null {
  if (!Array.isArray(value)) return null;
  const out: AlertRuleConfig[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item)) return null;
    if (typeof item.id !== "string" || typeof item.providerId !== "string") return null;
    const id = item.id.trim();
    const providerId = item.providerId.trim();
    if (!id || id.length > 64 || !providerId || providerId.length > 64) return null;
    if (item.windowId !== undefined && typeof item.windowId !== "string") return null;
    if (
      typeof item.metric !== "string" ||
      !(ALERT_RULE_METRICS as readonly string[]).includes(item.metric)
    ) {
      return null;
    }
    const metric = item.metric as AlertRuleMetric;
    if (typeof item.threshold !== "number" || !Number.isFinite(item.threshold) || item.threshold < 0) {
      return null;
    }
    if (metric === "remaining_below" && item.threshold > 100) return null;
    if (typeof item.enabled !== "boolean") return null;
    if (seen.has(id)) continue;
    seen.add(id);
    const windowId = typeof item.windowId === "string" && item.windowId.trim() ? item.windowId.trim() : undefined;
    out.push({
      id,
      providerId,
      ...(windowId !== undefined ? { windowId } : {}),
      metric,
      threshold: item.threshold,
      enabled: item.enabled,
    });
  }
  return out;
}

function isValidHttpEndpoint(endpoint: string): boolean {
  try {
    const parsed = new URL(endpoint);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function parseCustomProviders(value: unknown): CustomProviderEntry[] | null {
  if (!Array.isArray(value)) return null;
  const out: CustomProviderEntry[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item)) return null;
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.endpoint !== "string" ||
      typeof item.billingModel !== "string"
    ) {
      return null;
    }
    const id = sanitizeAccountId(item.id);
    const name = item.name.trim();
    const endpoint = item.endpoint.trim();
    if (!id || !name || name.length > 128 || !isValidHttpEndpoint(endpoint)) return null;
    if (!(CUSTOM_PROVIDER_BILLING_MODELS as readonly string[]).includes(item.billingModel)) {
      return null;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      endpoint,
      billingModel: item.billingModel as CustomProviderBillingModel,
    });
  }
  return out;
}

function isValidMenuBarDisplayMode(value: unknown): value is MenuBarDisplayMode {
  return typeof value === "string" && (MENU_BAR_DISPLAY_MODES as readonly string[]).includes(value);
}

function isValidNotificationThreshold(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

export function parseConfigPatch(value: unknown): Partial<KuotaConfigFile> | null {
  if (!isRecord(value)) return null;
  if (value.showMenuBarIcon !== undefined && typeof value.showMenuBarIcon !== "boolean")
    return null;
  if (value.menuBarDisplayMode !== undefined && !isValidMenuBarDisplayMode(value.menuBarDisplayMode))
    return null;
  if (value.enableNotifications !== undefined && typeof value.enableNotifications !== "boolean")
    return null;
  if (
    value.notificationThreshold !== undefined &&
    !isValidNotificationThreshold(value.notificationThreshold)
  )
    return null;
  if (value.agentUsageEnabled !== undefined && typeof value.agentUsageEnabled !== "boolean")
    return null;
  if (
    value.claudeCliFallbackEnabled !== undefined &&
    typeof value.claudeCliFallbackEnabled !== "boolean"
  )
    return null;
  if (value.claudeKeychainEnabled !== undefined && typeof value.claudeKeychainEnabled !== "boolean")
    return null;
  if (
    value.activeAntigravityAccountId !== undefined &&
    typeof value.activeAntigravityAccountId !== "string"
  )
    return null;
  const checkpoint = value.checkpoint === undefined ? undefined : parseCheckpointConfig(value.checkpoint);
  const ledgerSync = value.ledgerSync === undefined ? undefined : parseLedgerSyncConfig(value.ledgerSync);
  if (checkpoint === null || ledgerSync === null) return null;
  let portfolio: QuotaPortfolio | undefined;
  if (value.portfolio !== undefined) {
    const parsedPortfolio = parsePortfolio(value.portfolio);
    if (!parsedPortfolio) return null;
    portfolio = parsedPortfolio;
  }
  let accounts: QuotaAccountConfig[] | undefined;
  if (value.accounts !== undefined) {
    const parsedAccounts = parseAccounts(value.accounts);
    if (!parsedAccounts) return null;
    accounts = parsedAccounts;
  }
  let antigravityCachedSnapshots: Record<string, QuotaSnapshot> | undefined;
  if (value.antigravityCachedSnapshots !== undefined) {
    const parsedSnaps = parseAntigravityCachedSnapshots(value.antigravityCachedSnapshots);
    if (!parsedSnaps) return null;
    antigravityCachedSnapshots = parsedSnaps;
  }
  let alertRules: AlertRuleConfig[] | undefined;
  if (value.alertRules !== undefined) {
    const parsedRules = parseAlertRules(value.alertRules);
    if (!parsedRules) return null;
    alertRules = parsedRules;
  }
  let customProviders: CustomProviderEntry[] | undefined;
  if (value.customProviders !== undefined) {
    const parsedCustom = parseCustomProviders(value.customProviders);
    if (!parsedCustom) return null;
    customProviders = parsedCustom;
  }
  return {
    ...(isRecord(value.keys) ? { keys: stringRecord(value.keys) } : {}),
    ...(isRecord(value.endpoints) ? { endpoints: stringRecord(value.endpoints) } : {}),
    ...(isRecord(value.visibility) ? { visibility: booleanRecord(value.visibility) } : {}),
    ...(isRecord(value.keychainProviders)
      ? { keychainProviders: booleanRecord(value.keychainProviders) }
      : {}),
    ...(typeof value.showMenuBarIcon === "boolean"
      ? { showMenuBarIcon: value.showMenuBarIcon }
      : {}),
    ...(isValidMenuBarDisplayMode(value.menuBarDisplayMode)
      ? { menuBarDisplayMode: value.menuBarDisplayMode }
      : {}),
    ...(typeof value.enableNotifications === "boolean"
      ? { enableNotifications: value.enableNotifications }
      : {}),
    ...(isValidNotificationThreshold(value.notificationThreshold)
      ? { notificationThreshold: value.notificationThreshold }
      : {}),
    ...(typeof value.agentUsageEnabled === "boolean"
      ? { agentUsageEnabled: value.agentUsageEnabled }
      : {}),
    ...(typeof value.claudeCliFallbackEnabled === "boolean"
      ? { claudeCliFallbackEnabled: value.claudeCliFallbackEnabled }
      : {}),
    ...(typeof value.claudeKeychainEnabled === "boolean"
      ? { claudeKeychainEnabled: value.claudeKeychainEnabled }
      : {}),
    ...(typeof value.activeAntigravityAccountId === "string"
      ? { activeAntigravityAccountId: sanitizeAccountId(value.activeAntigravityAccountId) }
      : {}),
    ...(accounts !== undefined ? { accounts } : {}),
    ...(antigravityCachedSnapshots !== undefined ? { antigravityCachedSnapshots } : {}),
    ...(portfolio !== undefined ? { portfolio } : {}),
    ...(checkpoint ? { checkpoint } : {}),
    ...(ledgerSync ? { ledgerSync } : {}),
    ...(alertRules !== undefined ? { alertRules } : {}),
    ...(customProviders !== undefined ? { customProviders } : {}),
  };
}

export function readConfigFile(path: string): KuotaConfigFile {
  try {
    if (existsSync(path)) {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
      const data = isRecord(parsed) ? parsed : {};
      const portfolio = parsePortfolio(data.portfolio);
      const checkpoint = parseCheckpointConfig(data.checkpoint);
      const ledgerSync = parseLedgerSyncConfig(data.ledgerSync) ?? { directory: null };
      const keychainProviders = booleanRecord(data.keychainProviders);
      const accounts = parseAccounts(data.accounts);
      const antigravityCachedSnapshots = parseAntigravityCachedSnapshots(
        data.antigravityCachedSnapshots,
      );
      const alertRules = parseAlertRules(data.alertRules);
      const customProviders = parseCustomProviders(data.customProviders);
      return {
        version:
          typeof data.version === "number" && Number.isSafeInteger(data.version) && data.version > 0
            ? data.version
            : 1,
        ...(data.importOpenCodeKeys === true ? { importOpenCodeKeys: true } : {}),
        ...(Array.isArray(data.creditGrants) ? { creditGrants: data.creditGrants.filter((r): r is NonNullable<KuotaConfigFile["creditGrants"]>[number] => isRecord(r) && typeof r.provider === "string" && /^[a-z0-9_-]{1,64}$/.test(r.provider) && typeof r.accountLabel === "string" && /^[a-zA-Z0-9._ -]{1,64}$/.test(r.accountLabel) && typeof r.currency === "string" && /^[A-Z]{3}$/.test(r.currency) && typeof r.amount === "number" && Number.isFinite(r.amount) && r.amount >= 0 && typeof r.day === "number" && Number.isInteger(r.day) && r.day >= 1 && r.day <= 28 && typeof r.timezone === "string") } : {}),
        keys: stringRecord(data.keys),
        endpoints: stringRecord(data.endpoints),
        visibility: booleanRecord(data.visibility),
        ...(Object.keys(keychainProviders).length > 0 ? { keychainProviders } : {}),
        ...(typeof data.showMenuBarIcon === "boolean"
          ? { showMenuBarIcon: data.showMenuBarIcon }
          : {}),
        ...(isValidMenuBarDisplayMode(data.menuBarDisplayMode)
          ? { menuBarDisplayMode: data.menuBarDisplayMode }
          : {}),
        ...(typeof data.enableNotifications === "boolean"
          ? { enableNotifications: data.enableNotifications }
          : {}),
        ...(isValidNotificationThreshold(data.notificationThreshold)
          ? { notificationThreshold: data.notificationThreshold }
          : {}),
        ...(typeof data.agentUsageEnabled === "boolean"
          ? { agentUsageEnabled: data.agentUsageEnabled }
          : {}),
        ...(typeof data.claudeCliFallbackEnabled === "boolean"
          ? { claudeCliFallbackEnabled: data.claudeCliFallbackEnabled }
          : {}),
        ...(typeof data.claudeKeychainEnabled === "boolean"
          ? { claudeKeychainEnabled: data.claudeKeychainEnabled }
          : {}),
        ...(typeof data.activeAntigravityAccountId === "string" &&
        data.activeAntigravityAccountId.trim()
          ? { activeAntigravityAccountId: sanitizeAccountId(data.activeAntigravityAccountId) }
          : {}),
        ...(accounts && accounts.length > 0 ? { accounts } : {}),
        ...(antigravityCachedSnapshots && Object.keys(antigravityCachedSnapshots).length > 0
          ? { antigravityCachedSnapshots }
          : {}),
        ...(portfolio ? { portfolio } : {}),
        ...(checkpoint ? { checkpoint } : {}),
        ledgerSync,
        ...(alertRules !== null ? { alertRules } : {}),
        ...(customProviders !== null ? { customProviders } : {}),
      };
    }
  } catch {
    // ignore
  }
  return { version: 1, keys: {}, endpoints: {}, visibility: {}, ledgerSync: { directory: null } };
}

export function readConfigSync(path = getConfigPath()): KuotaConfigFile {
  return readConfigFile(path);
}

export async function writeConfigFile(
  config: Partial<KuotaConfigFile>,
  path: string,
): Promise<KuotaConfigFile> {
  if (config.showMenuBarIcon !== undefined && typeof config.showMenuBarIcon !== "boolean") {
    throw new TypeError("Invalid showMenuBarIcon configuration");
  }
  if (
    config.menuBarDisplayMode !== undefined &&
    !isValidMenuBarDisplayMode(config.menuBarDisplayMode)
  ) {
    throw new TypeError("Invalid menuBarDisplayMode configuration");
  }
  if (
    config.enableNotifications !== undefined &&
    typeof config.enableNotifications !== "boolean"
  ) {
    throw new TypeError("Invalid enableNotifications configuration");
  }
  if (
    config.notificationThreshold !== undefined &&
    !isValidNotificationThreshold(config.notificationThreshold)
  ) {
    throw new TypeError("Invalid notificationThreshold configuration");
  }
  if (config.agentUsageEnabled !== undefined && typeof config.agentUsageEnabled !== "boolean") {
    throw new TypeError("Invalid agent usage configuration");
  }
  if (
    config.claudeCliFallbackEnabled !== undefined &&
    typeof config.claudeCliFallbackEnabled !== "boolean"
  ) {
    throw new TypeError("Invalid claudeCliFallbackEnabled configuration");
  }
  if (
    config.claudeKeychainEnabled !== undefined &&
    typeof config.claudeKeychainEnabled !== "boolean"
  ) {
    throw new TypeError("Invalid claudeKeychainEnabled configuration");
  }
  if (config.checkpoint !== undefined && !parseCheckpointConfig(config.checkpoint)) {
    throw new TypeError("Invalid checkpoint configuration");
  }
  if (config.ledgerSync !== undefined && !parseLedgerSyncConfig(config.ledgerSync)) {
    throw new TypeError("Invalid ledgerSync configuration");
  }
  let parsedAlertRules: AlertRuleConfig[] | undefined;
  if (config.alertRules !== undefined) {
    const parsed = parseAlertRules(config.alertRules);
    if (!parsed) {
      throw new TypeError("Invalid alertRules configuration");
    }
    parsedAlertRules = parsed;
  }
  let parsedCustomProviders: CustomProviderEntry[] | undefined;
  if (config.customProviders !== undefined) {
    const parsed = parseCustomProviders(config.customProviders);
    if (!parsed) {
      throw new TypeError("Invalid customProviders configuration");
    }
    parsedCustomProviders = parsed;
  }
  const current = readConfigFile(path);
  const mergedKeychain = { ...current.keychainProviders, ...config.keychainProviders };
  const mergedPortfolio = config.portfolio ?? current.portfolio;
  const resolvedShowMenuBarIcon =
    config.showMenuBarIcon !== undefined ? config.showMenuBarIcon : current.showMenuBarIcon;
  const resolvedMenuBarDisplayMode =
    config.menuBarDisplayMode !== undefined
      ? config.menuBarDisplayMode
      : current.menuBarDisplayMode;
  const resolvedEnableNotifications =
    config.enableNotifications !== undefined
      ? config.enableNotifications
      : current.enableNotifications;
  const resolvedNotificationThreshold =
    config.notificationThreshold !== undefined
      ? config.notificationThreshold
      : current.notificationThreshold;
  const resolvedAgentUsage =
    config.agentUsageEnabled !== undefined ? config.agentUsageEnabled : current.agentUsageEnabled;
  const resolvedCliFallback =
    config.claudeCliFallbackEnabled !== undefined
      ? config.claudeCliFallbackEnabled
      : current.claudeCliFallbackEnabled;
  const resolvedClaudeKeychain =
    config.claudeKeychainEnabled !== undefined
      ? config.claudeKeychainEnabled
      : current.claudeKeychainEnabled;
  const resolvedAccounts = config.accounts !== undefined ? config.accounts : current.accounts;
  const resolvedActiveAgy =
    config.activeAntigravityAccountId !== undefined
      ? config.activeAntigravityAccountId
      : current.activeAntigravityAccountId;
  const resolvedAgySnaps =
    config.antigravityCachedSnapshots !== undefined
      ? { ...current.antigravityCachedSnapshots, ...config.antigravityCachedSnapshots }
      : current.antigravityCachedSnapshots;
  const resolvedAlertRules =
    parsedAlertRules !== undefined ? parsedAlertRules : current.alertRules;
  const resolvedCustomProviders =
    parsedCustomProviders !== undefined ? parsedCustomProviders : current.customProviders;

  const updated: KuotaConfigFile = {
    version: 1,
    ...((config.importOpenCodeKeys ?? current.importOpenCodeKeys) !== undefined ? { importOpenCodeKeys: config.importOpenCodeKeys ?? current.importOpenCodeKeys } : {}),
    ...((config.creditGrants ?? current.creditGrants) ? { creditGrants: config.creditGrants ?? current.creditGrants } : {}),
    keys: { ...current.keys, ...config.keys },
    endpoints: { ...current.endpoints, ...config.endpoints },
    visibility: { ...current.visibility, ...config.visibility },
    ...(Object.keys(mergedKeychain).length > 0 ? { keychainProviders: mergedKeychain } : {}),
    ...(resolvedShowMenuBarIcon !== undefined
      ? { showMenuBarIcon: resolvedShowMenuBarIcon }
      : {}),
    ...(resolvedMenuBarDisplayMode !== undefined
      ? { menuBarDisplayMode: resolvedMenuBarDisplayMode }
      : {}),
    ...(resolvedEnableNotifications !== undefined
      ? { enableNotifications: resolvedEnableNotifications }
      : {}),
    ...(resolvedNotificationThreshold !== undefined
      ? { notificationThreshold: resolvedNotificationThreshold }
      : {}),
    ...(resolvedAgentUsage !== undefined ? { agentUsageEnabled: resolvedAgentUsage } : {}),
    ...(resolvedCliFallback !== undefined ? { claudeCliFallbackEnabled: resolvedCliFallback } : {}),
    ...(resolvedClaudeKeychain !== undefined
      ? { claudeKeychainEnabled: resolvedClaudeKeychain }
      : {}),
    ...(resolvedActiveAgy ? { activeAntigravityAccountId: resolvedActiveAgy } : {}),
    ...(resolvedAccounts && resolvedAccounts.length > 0 ? { accounts: resolvedAccounts } : {}),
    ...(resolvedAgySnaps && Object.keys(resolvedAgySnaps).length > 0
      ? { antigravityCachedSnapshots: resolvedAgySnaps }
      : {}),
    ...(mergedPortfolio !== undefined ? { portfolio: mergedPortfolio } : {}),
    ...(current.checkpoint || config.checkpoint
      ? { checkpoint: { ...current.checkpoint, ...config.checkpoint } } : {}),
    ledgerSync: config.ledgerSync ?? current.ledgerSync ?? { directory: null },
    ...(resolvedAlertRules !== undefined ? { alertRules: resolvedAlertRules } : {}),
    ...(resolvedCustomProviders !== undefined ? { customProviders: resolvedCustomProviders } : {}),
  };
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  await writeFile(path, JSON.stringify(updated, null, 2), {
    mode: 0o600,
  });
  return updated;
}

export async function writeConfig(config: Partial<KuotaConfigFile>): Promise<KuotaConfigFile> {
  return writeConfigFile(config, getConfigPath());
}
