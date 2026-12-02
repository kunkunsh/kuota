import { Command, Options } from "@effect/cli";
import { Effect, Option } from "effect";
import type { QuotaSnapshot } from "@kuota/core";
import {
  MULTI_ACCOUNT_PROVIDERS,
  readAntigravity,
  readConfigSync,
  removeConfiguredAccount,
  sanitizeAccountId,
  upsertConfiguredAccount,
  writeConfig,
  type KuotaConfigFile,
  type MultiAccountProviderId,
  type QuotaAccountConfig,
} from "@kuota/providers";
import type { CliOutput } from "./commands.js";

export interface AccountCommandService {
  readConfig(): KuotaConfigFile;
  upsertAccount(input: {
    provider: MultiAccountProviderId;
    id: string;
    label?: string;
    dir?: string;
    monthlyPriceUsd?: number;
    billingDay?: number;
    included?: boolean;
  }): Promise<{ account: QuotaAccountConfig; config: KuotaConfigFile }>;
  removeAccount(provider: MultiAccountProviderId, id: string): Promise<KuotaConfigFile>;
  readAntigravitySnapshot(accountId: string, accountLabel: string): Promise<QuotaSnapshot>;
  saveAntigravityState(accountId: string, snapshot: QuotaSnapshot): Promise<KuotaConfigFile>;
}

const defaultAccountCommandService: AccountCommandService = {
  readConfig: () => readConfigSync(),
  upsertAccount: (input) => upsertConfiguredAccount(input),
  removeAccount: (provider, id) => removeConfiguredAccount(provider, id),
  readAntigravitySnapshot: (accountId, accountLabel) =>
    Effect.runPromise(readAntigravity({ accountId, accountLabel })),
  saveAntigravityState: (accountId, snapshot) =>
    writeConfig({
      activeAntigravityAccountId: accountId,
      antigravityCachedSnapshots: { [accountId]: snapshot },
    }),
};

function isMultiAccountProvider(value: string): value is MultiAccountProviderId {
  return (MULTI_ACCOUNT_PROVIDERS as readonly string[]).includes(value);
}

export function accountCommands(
  output: CliOutput,
  setExit: (code: number) => void,
  service: AccountCommandService = defaultAccountCommandService,
) {
  const json = Options.boolean("json");
  const emitJsonError = (asJson: boolean, code: string, human: string, exitCode: number) => {
    setExit(exitCode);
    if (asJson) {
      output.writeStdout(JSON.stringify({ error: { code } }));
    } else {
      output.writeStderr(human);
    }
  };

  const emitList = (asJson: boolean) => {
    const cfg = service.readConfig();
    const accounts = cfg.accounts ?? [];
    const activeAntigravityAccountId = cfg.activeAntigravityAccountId ?? null;
    if (asJson) {
      output.writeStdout(
        JSON.stringify({
          schemaVersion: 1,
          accounts,
          activeAntigravityAccountId,
        }),
      );
      return;
    }
    if (accounts.length === 0) {
      output.writeStdout("No multi-account profiles configured.");
      return;
    }
    output.writeStdout(
      accounts
        .map(
          (acc) =>
            `${acc.provider} ${acc.id}${acc.label ? ` (${acc.label})` : ""}${acc.dir ? ` · ${acc.dir}` : ""}`,
        )
        .join("\n"),
    );
  };

  const list = Command.make("list", { json }, ({ json: asJson }) =>
    Effect.sync(() => emitList(asJson)),
  );

  const add = Command.make(
    "add",
    {
      provider: Options.text("provider"),
      id: Options.text("id"),
      label: Options.optional(Options.text("label")),
      dir: Options.optional(Options.text("dir")),
      monthlyPrice: Options.optional(Options.float("monthly-price")),
      billingDay: Options.optional(Options.integer("billing-day")),
      included: Options.optional(Options.text("included")),
      json,
    },
    (flags) =>
      Effect.promise(async () => {
        if (!isMultiAccountProvider(flags.provider) || !flags.id.trim()) {
          emitJsonError(flags.json, "INVALID_ACCOUNT", "Invalid account provider or ID.", 2);
          return;
        }
        const includedRaw = Option.getOrUndefined(flags.included);
        let included: boolean | undefined;
        if (includedRaw !== undefined) {
          if (includedRaw === "true") included = true;
          else if (includedRaw === "false") included = false;
          else {
            emitJsonError(flags.json, "INVALID_ACCOUNT", "--included must be true or false.", 2);
            return;
          }
        }
        try {
          const result = await service.upsertAccount({
            provider: flags.provider,
            id: flags.id,
            label: Option.getOrUndefined(flags.label),
            dir: Option.getOrUndefined(flags.dir),
            monthlyPriceUsd: Option.getOrUndefined(flags.monthlyPrice),
            billingDay: Option.getOrUndefined(flags.billingDay),
            included,
          });
          if (flags.json) {
            output.writeStdout(JSON.stringify({ success: true, ...result }));
          } else {
            output.writeStdout(
              `Configured ${result.account.provider} account "${result.account.id}"`,
            );
          }
        } catch {
          emitJsonError(flags.json, "ACCOUNT_WRITE_FAILED", "Unable to save account.", 1);
        }
      }),
  );

  const remove = Command.make(
    "remove",
    {
      provider: Options.text("provider"),
      id: Options.text("id"),
      json,
    },
    (flags) =>
      Effect.promise(async () => {
        if (!isMultiAccountProvider(flags.provider) || !flags.id.trim()) {
          emitJsonError(flags.json, "INVALID_ACCOUNT", "Invalid account provider or ID.", 2);
          return;
        }
        try {
          const config = await service.removeAccount(flags.provider, flags.id);
          if (flags.json) {
            output.writeStdout(
              JSON.stringify({ success: true, accounts: config.accounts ?? [] }),
            );
          } else {
            output.writeStdout(`Removed ${flags.provider} account "${flags.id}"`);
          }
        } catch {
          emitJsonError(flags.json, "ACCOUNT_WRITE_FAILED", "Unable to remove account.", 1);
        }
      }),
  );

  const saveAntigravity = Command.make(
    "save-antigravity",
    {
      id: Options.optional(Options.text("id")),
      label: Options.optional(Options.text("label")),
      monthlyPrice: Options.optional(Options.float("monthly-price")),
      json,
    },
    (flags) =>
      Effect.promise(async () => {
        const rawId =
          Option.getOrUndefined(flags.id) ?? Option.getOrUndefined(flags.label) ?? "default";
        const accountId = sanitizeAccountId(rawId);
        if (!accountId) {
          emitJsonError(flags.json, "INVALID_ACCOUNT", "Invalid Antigravity account ID.", 2);
          return;
        }
        const rawLabel = Option.getOrUndefined(flags.label);
        const label = rawLabel?.trim() ? rawLabel.trim() : accountId;
        try {
          const snapshot = await service.readAntigravitySnapshot(accountId, label);
          await service.upsertAccount({
            provider: "antigravity",
            id: accountId,
            label,
            monthlyPriceUsd: Option.getOrUndefined(flags.monthlyPrice),
          });
          const config = await service.saveAntigravityState(accountId, snapshot);
          if (flags.json) {
            output.writeStdout(JSON.stringify({ success: true, snapshot, config }));
          } else {
            output.writeStdout(`Saved active Antigravity snapshot as "${accountId}"`);
          }
        } catch {
          emitJsonError(
            flags.json,
            "ANTIGRAVITY_SAVE_FAILED",
            "Unable to save Antigravity account snapshot.",
            1,
          );
        }
      }),
  );

  const accounts = Command.make("accounts", { json }, ({ json: asJson }) =>
    Effect.sync(() => emitList(asJson)),
  ).pipe(Command.withSubcommands([list, add, remove, saveAntigravity]));

  return [accounts] as const;
}
