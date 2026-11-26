import { mkdir } from "node:fs/promises";
import { Effect } from "effect";
import { makeUnavailableSnapshot, type ProviderId, type QuotaSnapshot } from "@kuota/core";
import { readAntigravity } from "./antigravity/index.js";
import { readClaude } from "./claude/index.js";
import { readCodex } from "./codex/index.js";
import {
  defaultAccountDir,
  readConfigSync,
  sanitizeAccountId,
  writeConfig,
  type KuotaConfigFile,
  type MultiAccountProviderId,
  type QuotaAccountConfig,
} from "./config.js";
import { builtInProviders, readAll, type QuotaProvider } from "./registry.js";

function readAccountSnapshot(
  account: QuotaAccountConfig,
  config: KuotaConfigFile,
): Promise<QuotaSnapshot> {
  const accountLabel = account.label ?? account.id;
  if (account.provider === "codex") {
    return Effect.runPromise(
      readCodex({
        codexHome: account.dir ?? defaultAccountDir("codex", account.id),
        accountId: account.id,
        accountLabel,
      }),
    );
  }
  if (account.provider === "claude") {
    return Effect.runPromise(
      readClaude({
        configDir: account.dir ?? defaultAccountDir("claude", account.id),
        accountId: account.id,
        accountLabel,
        allowPtyFallback: config.claudeCliFallbackEnabled === true,
      }),
    );
  }
  // Antigravity uses single-binary active login attribution + saved snapshot comparison (Orca model)
  if (config.activeAntigravityAccountId === account.id) {
    return Effect.runPromise(
      readAntigravity({ accountId: account.id, accountLabel }).pipe(
        Effect.catchAll(() =>
          Effect.succeed({
            ...makeUnavailableSnapshot("antigravity", "CLI_FAILED"),
            accountId: account.id,
            accountLabel,
          }),
        ),
      ),
    );
  }
  const cached = config.antigravityCachedSnapshots?.[account.id];
  if (cached) {
    return Promise.resolve({
      ...cached,
      accountId: account.id,
      accountLabel,
    });
  }
  return Promise.resolve({
    ...makeUnavailableSnapshot("antigravity", "AUTH_REQUIRED", "unauthenticated"),
    source: "agy-account-cache",
    accountId: account.id,
    accountLabel,
  });
}

/**
 * Reads all requested providers plus any configured multi-account instances (`CODEX_HOME`,
 * `CLAUDE_CONFIG_DIR`, or Antigravity saved snapshots) concurrently without touching OS Keychain.
 */
export function readAllWithAccounts(
  ids: readonly ProviderId[],
  providers: readonly QuotaProvider[] = builtInProviders(),
  config: KuotaConfigFile = readConfigSync(),
): Effect.Effect<readonly QuotaSnapshot[]> {
  return Effect.promise(async () => {
    const baseSnapshots = await Effect.runPromise(readAll(ids, providers));
    const configuredExtras = (config.accounts ?? []).filter(
      (acc) => acc.id !== "default" && ids.includes(acc.provider),
    );
    if (configuredExtras.length === 0) return baseSnapshots;

    const extraSnapshots = await Promise.all(
      configuredExtras.map((account) => readAccountSnapshot(account, config)),
    );
    return [...baseSnapshots, ...extraSnapshots];
  });
}

/**
 * Creates an isolated workspace directory (CODEX_HOME / CLAUDE_CONFIG_DIR) when needed
 * and persists the account into `~/.kuota/config.json`.
 */
export async function upsertConfiguredAccount(input: {
  provider: MultiAccountProviderId;
  id: string;
  label?: string;
  dir?: string;
  monthlyPriceUsd?: number;
  billingDay?: number;
  included?: boolean;
}): Promise<{ account: QuotaAccountConfig; config: KuotaConfigFile }> {
  const safeId = sanitizeAccountId(input.id);
  if (!safeId) {
    throw new TypeError("Account ID must contain at least one alphanumeric character");
  }
  const resolvedDir =
    input.provider === "antigravity"
      ? input.dir
      : input.dir?.trim() || defaultAccountDir(input.provider, safeId);
  if (resolvedDir) {
    await mkdir(resolvedDir, { recursive: true, mode: 0o700 });
  }
  const entry: QuotaAccountConfig = {
    id: safeId,
    provider: input.provider,
    ...(input.label?.trim() ? { label: input.label.trim() } : {}),
    ...(resolvedDir ? { dir: resolvedDir } : {}),
    ...(typeof input.monthlyPriceUsd === "number" &&
    Number.isFinite(input.monthlyPriceUsd) &&
    input.monthlyPriceUsd > 0
      ? { monthlyPriceUsd: input.monthlyPriceUsd }
      : {}),
    ...(typeof input.billingDay === "number" &&
    Number.isSafeInteger(input.billingDay) &&
    input.billingDay >= 1 &&
    input.billingDay <= 31
      ? { billingDay: input.billingDay }
      : {}),
    ...(typeof input.included === "boolean" ? { included: input.included } : {}),
  };

  const current = readConfigSync();
  const existing = (current.accounts ?? []).filter(
    (a) => !(a.provider === entry.provider && a.id === entry.id),
  );
  const accounts = [...existing, entry];
  const updated = await writeConfig({ accounts });
  return { account: entry, config: updated };
}

export async function removeConfiguredAccount(
  provider: MultiAccountProviderId,
  accountId: string,
): Promise<KuotaConfigFile> {
  const safeId = sanitizeAccountId(accountId);
  const current = readConfigSync();
  const accounts = (current.accounts ?? []).filter(
    (a) => !(a.provider === provider && a.id === safeId),
  );
  return writeConfig({ accounts });
}
