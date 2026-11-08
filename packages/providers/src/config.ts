import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";

export const KEYCHAIN_SERVICE = "dev.huakun.kuota";

export interface KuotaConfigFile {
  version: number;
  keys: Record<string, string>;
  endpoints?: Record<string, string>;
  visibility: Record<string, boolean>;
  agentUsageEnabled?: boolean;
}

export function getConfigPath(): string {
  return join(homedir(), ".kuota", "config.json");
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
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function booleanRecord(value: unknown): Record<string, boolean> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
}

export function parseConfigPatch(value: unknown): Partial<KuotaConfigFile> | null {
  if (!isRecord(value)) return null;
  if (value.agentUsageEnabled !== undefined && typeof value.agentUsageEnabled !== "boolean") return null;
  return {
    ...(isRecord(value.keys) ? { keys: stringRecord(value.keys) } : {}),
    ...(isRecord(value.endpoints) ? { endpoints: stringRecord(value.endpoints) } : {}),
    ...(isRecord(value.visibility) ? { visibility: booleanRecord(value.visibility) } : {}),
    ...(typeof value.agentUsageEnabled === "boolean" ? { agentUsageEnabled: value.agentUsageEnabled } : {}),
  };
}

export function readConfigFile(path: string): KuotaConfigFile {
  try {
    if (existsSync(path)) {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
      const data = isRecord(parsed) ? parsed : {};
      return {
        version: typeof data.version === "number" && Number.isSafeInteger(data.version) && data.version > 0
          ? data.version
          : 1,
        keys: stringRecord(data.keys),
        endpoints: stringRecord(data.endpoints),
        visibility: booleanRecord(data.visibility),
        ...(typeof data.agentUsageEnabled === "boolean" ? { agentUsageEnabled: data.agentUsageEnabled } : {}),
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
  const current = readConfigFile(path);
  const updated: KuotaConfigFile = {
    version: 1,
    keys: { ...current.keys, ...config.keys },
    endpoints: { ...current.endpoints, ...config.endpoints },
    visibility: { ...current.visibility, ...config.visibility },
    ...(config.agentUsageEnabled !== undefined
      ? { agentUsageEnabled: config.agentUsageEnabled }
      : current.agentUsageEnabled === undefined
        ? {}
        : { agentUsageEnabled: current.agentUsageEnabled }),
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
