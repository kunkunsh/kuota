import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { execFile, execSync } from "node:child_process";
import { promisify } from "node:util";
import {
  QUOTA_HORIZONS,
  WEIGHT_MODES,
  type QuotaHorizon,
  type QuotaPortfolio,
  type QuotaPortfolioMember,
  type WeightMode,
} from "@kuota/core";

const execFileAsync = promisify(execFile);

export const KEYCHAIN_SERVICE = "dev.huakun.kuota";

export interface KuotaConfigFile {
  version: number;
  keys: Record<string, string>;
  endpoints?: Record<string, string>;
  visibility: Record<string, boolean>;
  agentUsageEnabled?: boolean;
  /** Explicit opt-in for reading macOS Keychain item "Claude Code-credentials" (default false, pending Owner D1). */
  claudeKeychainEnabled?: boolean;
  /** Tracks HTTP providers that have a user-saved OS Keychain credential so unconfigured providers never spawn `security`. */
  keychainProviders?: Record<string, boolean>;
  /** Saved aggregate portfolio preferences (horizon, weight mode, members, billingDay). */
  portfolio?: QuotaPortfolio;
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

export function parseConfigPatch(value: unknown): Partial<KuotaConfigFile> | null {
  if (!isRecord(value)) return null;
  if (value.agentUsageEnabled !== undefined && typeof value.agentUsageEnabled !== "boolean")
    return null;
  if (value.claudeKeychainEnabled !== undefined && typeof value.claudeKeychainEnabled !== "boolean")
    return null;
  let portfolio: QuotaPortfolio | undefined;
  if (value.portfolio !== undefined) {
    const parsedPortfolio = parsePortfolio(value.portfolio);
    if (!parsedPortfolio) return null;
    portfolio = parsedPortfolio;
  }
  return {
    ...(isRecord(value.keys) ? { keys: stringRecord(value.keys) } : {}),
    ...(isRecord(value.endpoints) ? { endpoints: stringRecord(value.endpoints) } : {}),
    ...(isRecord(value.visibility) ? { visibility: booleanRecord(value.visibility) } : {}),
    ...(isRecord(value.keychainProviders)
      ? { keychainProviders: booleanRecord(value.keychainProviders) }
      : {}),
    ...(typeof value.agentUsageEnabled === "boolean"
      ? { agentUsageEnabled: value.agentUsageEnabled }
      : {}),
    ...(typeof value.claudeKeychainEnabled === "boolean"
      ? { claudeKeychainEnabled: value.claudeKeychainEnabled }
      : {}),
    ...(portfolio !== undefined ? { portfolio } : {}),
  };
}

export function readConfigFile(path: string): KuotaConfigFile {
  try {
    if (existsSync(path)) {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
      const data = isRecord(parsed) ? parsed : {};
      const portfolio = parsePortfolio(data.portfolio);
      const keychainProviders = booleanRecord(data.keychainProviders);
      return {
        version:
          typeof data.version === "number" && Number.isSafeInteger(data.version) && data.version > 0
            ? data.version
            : 1,
        keys: stringRecord(data.keys),
        endpoints: stringRecord(data.endpoints),
        visibility: booleanRecord(data.visibility),
        ...(Object.keys(keychainProviders).length > 0 ? { keychainProviders } : {}),
        ...(typeof data.agentUsageEnabled === "boolean"
          ? { agentUsageEnabled: data.agentUsageEnabled }
          : {}),
        ...(typeof data.claudeKeychainEnabled === "boolean"
          ? { claudeKeychainEnabled: data.claudeKeychainEnabled }
          : {}),
        ...(portfolio ? { portfolio } : {}),
      };
    }
  } catch {
    // ignore
  }
  return { version: 1, keys: {}, endpoints: {}, visibility: {} };
}

export function readConfigSync(path = getConfigPath()): KuotaConfigFile {
  return readConfigFile(path);
}

export async function writeConfigFile(
  config: Partial<KuotaConfigFile>,
  path: string,
): Promise<KuotaConfigFile> {
  if (config.agentUsageEnabled !== undefined && typeof config.agentUsageEnabled !== "boolean") {
    throw new TypeError("Invalid agent usage configuration");
  }
  if (
    config.claudeKeychainEnabled !== undefined &&
    typeof config.claudeKeychainEnabled !== "boolean"
  ) {
    throw new TypeError("Invalid claudeKeychainEnabled configuration");
  }
  const current = readConfigFile(path);
  const mergedKeychain = { ...current.keychainProviders, ...config.keychainProviders };
  const mergedPortfolio = config.portfolio ?? current.portfolio;
  const resolvedAgentUsage =
    config.agentUsageEnabled !== undefined ? config.agentUsageEnabled : current.agentUsageEnabled;
  const resolvedClaudeKeychain =
    config.claudeKeychainEnabled !== undefined
      ? config.claudeKeychainEnabled
      : current.claudeKeychainEnabled;

  const updated: KuotaConfigFile = {
    version: 1,
    keys: { ...current.keys, ...config.keys },
    endpoints: { ...current.endpoints, ...config.endpoints },
    visibility: { ...current.visibility, ...config.visibility },
    ...(Object.keys(mergedKeychain).length > 0 ? { keychainProviders: mergedKeychain } : {}),
    ...(resolvedAgentUsage !== undefined ? { agentUsageEnabled: resolvedAgentUsage } : {}),
    ...(resolvedClaudeKeychain !== undefined
      ? { claudeKeychainEnabled: resolvedClaudeKeychain }
      : {}),
    ...(mergedPortfolio !== undefined ? { portfolio: mergedPortfolio } : {}),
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
