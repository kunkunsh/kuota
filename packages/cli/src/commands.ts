import { readCredits, recordCreditSnapshots } from "./credits-service.js";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { Command, Options } from "@effect/cli";
import * as NodeContext from "@effect/platform-node/NodeContext";
import { Effect, Option } from "effect";
import {
  aggregateQuota,
  createDefaultPortfolio,
  formatFractionPercent,
  formatPaceDeltaLabel,
  formatPaceStatusLabel,
  formatPromptString,
  QUOTA_HORIZONS,
  WEIGHT_MODES,
  type ProviderId,
  type QuotaHorizon,
  type QuotaSnapshot,
  type WeightMode,
} from "@kuota/core";
import type { AgentUsageService } from "@kuota/agent-usage";
import { storageCommand } from "./storage-command.js";
import { durabilityCommands } from "./durability-commands.js";
import { createCheckpointCommands } from "./checkpoint-commands.js";
import { createCollectorCommand } from "./collector-commands.js";
import { agentUsageCommands } from "./agent-usage-commands.js";
import { accountCommands, type AccountCommandService } from "./account-commands.js";
import { historyCommands, type CliRuntime } from "./history-commands.js";
import {
  CodexTransportError,
  PROVIDER_METADATA,
  builtInProviders,
  consumeCodexRateLimitResetCredit,
  defaultAccountDir,
  isProviderId,
  readAll,
  readAllWithAccounts,
  readConfigSync,
  type QuotaProvider,
} from "@kuota/providers";

export interface CliOutput {
  writeStdout(value: string): void;
  writeStderr(value: string): void;
}

const processOutput: CliOutput = {
  writeStdout: (value) => process.stdout.write(`${value}\n`),
  writeStderr: (value) => process.stderr.write(`${value}\n`),
};

export interface CliEnvelope {
  schemaVersion: 1;
  generatedAt: string;
  providers: readonly QuotaSnapshot[];
  errors: readonly { code: string }[];
}

function envelope(
  providers: readonly QuotaSnapshot[],
  errors: readonly { code: string }[] = [],
): CliEnvelope {
  return { schemaVersion: 1, generatedAt: new Date().toISOString(), providers, errors };
}

function showHuman(snapshot: QuotaSnapshot): string {
  if (snapshot.status !== "ok" && snapshot.status !== "partial") {
    return `${snapshot.provider}: ${snapshot.status} (${snapshot.errorCode ?? "unknown"})`;
  }
  const lines: string[] = [];
  if (snapshot.balance && snapshot.balance.balances.length > 0) {
    for (const b of snapshot.balance.balances) {
      const sym = b.currency === "USD" ? "$" : b.currency === "CNY" ? "¥" : `${b.currency} `;
      let s = `${sym}${b.totalBalance.toFixed(2)}`;
      if (b.grantedBalance != null && b.grantedBalance > 0) {
        s += ` (grant: ${sym}${b.grantedBalance.toFixed(2)})`;
      }
      lines.push(`Balance: ${s}`);
    }
    if (snapshot.balance.usage != null) {
      lines.push(`Usage: $${snapshot.balance.usage.toFixed(2)}`);
    }
  }
  if (snapshot.windows.length > 0) {
    const windows = snapshot.windows.map(
      (window) =>
        `${window.windowId}: ${window.remainingPercent === null ? "unknown" : `${window.remainingPercent}% remaining`}${window.resetAt ? ` · resets ${window.resetAt}` : ""}`,
    );
    lines.push(...windows);
  }
  return `${snapshot.provider}: ${snapshot.status}\n  ${lines.join("\n  ") || "quota unknown"}`;
}

/** An executable presence check, not a logged-in/account-readiness claim. */
function hasBinary(name: string): boolean {
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!folder) continue;
    try {
      accessSync(join(folder, name), constants.X_OK);
      return true;
    } catch {
      // Continue to the next PATH directory.
    }
  }
  return false;
}

export async function runCli(
  args: readonly string[],
  output: CliOutput = processOutput,
  providersArg?: readonly QuotaProvider[],
  startTui: () => Promise<void> = async () => {
    const module = await import("@kuota/tui");
    return module.startTui();
  },
  runtime: CliRuntime = {},
  agentUsageService?: AgentUsageService,
  accountService?: AccountCommandService,
): Promise<number> {
  const providers = providersArg ?? builtInProviders();
  const readSnapshots = (ids: readonly ProviderId[]) =>
    providersArg ? readAll(ids, providers) : readAllWithAccounts(ids, providers);
  let exitCode = 0;

  const credits = Command.make("credits", { json: Options.boolean("json"), since: Options.withDefault(Options.text("since"), "30d") }, ({ json, since }) => Effect.promise(async () => {
    try { const result = await readCredits(runtime.directory, since); output.writeStdout(json ? JSON.stringify(result) : result.records.map((r) => `${r.observedAt} ${r.provider} ${r.currency ?? ""} ${r.remaining ?? r.status}`).join("\n") || "No credit observations."); }
    catch { exitCode = 2; output.writeStderr("Invalid credits range."); }
  }));

  const status = Command.make(
    "status",
    { provider: Options.optional(Options.text("provider")), json: Options.boolean("json") },
    ({ provider, json }) =>
      Effect.gen(function* () {
        const selector = Option.getOrUndefined(provider);
        if (selector !== undefined && !isProviderId(selector)) {
          exitCode = 2;
          if (json)
            output.writeStdout(JSON.stringify(envelope([], [{ code: "UNKNOWN_PROVIDER" }])));
          else output.writeStderr("Unknown provider. Run `kuota providers` to see supported IDs.");
          return;
        }
        const ids: ProviderId[] = selector
          ? [selector as ProviderId]
          : PROVIDER_METADATA.map((item) => item.id);
        const snapshots = yield* readSnapshots(ids);
        const creditFailed = yield* Effect.promise(() => recordCreditSnapshots(snapshots, runtime.directory).then(() => false, () => true));
        if (creditFailed) exitCode = 1;
        if (json) output.writeStdout(JSON.stringify(envelope(snapshots, creditFailed ? [{ code: "CREDIT_HISTORY_WRITE_FAILED" }] : [])));
        else { output.writeStdout(snapshots.map(showHuman).join("\n")); if (creditFailed) output.writeStderr("Credit history could not be saved."); }
      }),
  );

  const providerList = Command.make("providers", { json: Options.boolean("json") }, ({ json }) =>
    Effect.sync(() => {
      if (json)
        output.writeStdout(JSON.stringify({ schemaVersion: 1, providers: PROVIDER_METADATA }));
      else
        output.writeStdout(
          PROVIDER_METADATA.map(
            (item) =>
              `${item.id.padEnd(12)} ${item.label} ${item.implemented ? "implemented" : "planned"}`,
          ).join("\n"),
        );
    }),
  );

  const doctor = Command.make("doctor", { json: Options.boolean("json") }, ({ json }) =>
    Effect.sync(() => {
      const tools = PROVIDER_METADATA.map((item) => {
        const isCli = !item.envKeys || item.envKeys.length === 0;
        const exeName = item.id === "antigravity" ? "agy" : item.id;
        const hasEnv = item.envKeys?.some((k) => Boolean(process.env[k]));
        const ready = isCli ? hasBinary(exeName) : hasEnv;
        return {
          provider: item.id,
          type: item.billingModel ?? (isCli ? "subscription" : "balance"),
          installed: ready,
          status: ready ? "ready" : isCli ? "binary missing" : "api key missing",
          adapterImplemented: item.implemented,
        };
      });
      if (json) output.writeStdout(JSON.stringify({ schemaVersion: 1, tools }));
      else
        output.writeStdout(
          tools
            .map(
              (tool) =>
                `${tool.provider.padEnd(12)}: ${tool.status.padEnd(16)} (adapter ${tool.adapterImplemented ? "ready" : "planned"})`,
            )
            .join("\n"),
        );
    }),
  );

  const tui = Command.make("tui", {}, () => Effect.promise(startTui));

  const prompt = Command.make(
    "prompt",
    {
      provider: Options.optional(Options.text("provider")),
      format: Options.optional(Options.text("format")),
      init: Options.optional(Options.text("init")),
    },
    ({ provider, format, init }) =>
      Effect.gen(function* () {
        const shell = Option.getOrUndefined(init);
        if (shell) {
          if (shell === "starship") {
            output.writeStdout(
              [
                "# Add to ~/.config/starship.toml:",
                "[custom.kuota]",
                'command = "kuota prompt --format starship"',
                'when = "command -v kuota >/dev/null 2>&1"',
                'style = "bold cyan"',
                'format = "[$output]($style) "',
              ].join("\n"),
            );
            return;
          }
          if (shell === "zsh") {
            output.writeStdout(["# Add to ~/.zshrc:", "RPROMPT='$(kuota prompt)'"].join("\n"));
            return;
          }
          if (shell === "tmux") {
            output.writeStdout(
              [
                "# Add to ~/.tmux.conf:",
                "set -ag status-right ' #[fg=cyan]#(kuota prompt --format detailed)#[default]'",
              ].join("\n"),
            );
            return;
          }
          output.writeStderr(`Unknown shell "${shell}". Supported: starship, zsh, tmux`);
          return;
        }

        const selector = Option.getOrUndefined(provider);
        const fmt = (Option.getOrUndefined(format) ?? "minimal") as
          | "minimal"
          | "detailed"
          | "starship";
        const ids: ProviderId[] =
          selector && isProviderId(selector)
            ? [selector as ProviderId]
            : PROVIDER_METADATA.map((item) => item.id);
        const snapshots = yield* readAll(ids, providers);
        const text = formatPromptString(snapshots, fmt, selector);
        if (text) {
          output.writeStdout(text);
        }
      }),
  );

  const makeWebCommand = (name: string) =>
    Command.make(
      name,
      {
        port: Options.optional(Options.integer("port")),
        host: Options.optional(Options.text("host")),
        noOpen: Options.boolean("no-open"),
        durability: Options.boolean("durability"),
      },
      ({ port, host, noOpen, durability }) =>
        Effect.promise(async () => {
          const { startWebServer } = await import("./web-server.js");
          await startWebServer(
            {
              port: Option.getOrUndefined(port),
              host: Option.getOrUndefined(host),
              open: !noOpen,
              durability,
            },
            output,
            providers,
          );
        }),
    );

  const web = makeWebCommand("web");
  const serve = makeWebCommand("serve");

  const aggregate = Command.make(
    "aggregate",
    {
      horizon: Options.optional(Options.text("horizon")),
      weight: Options.optional(Options.text("weight")),
      providers: Options.optional(Options.text("providers")),
      json: Options.boolean("json"),
    },
    ({ horizon, weight, providers: providerListOpt, json }) =>
      Effect.gen(function* () {
        const rawHorizon = Option.getOrUndefined(horizon);
        const rawWeight = Option.getOrUndefined(weight);
        if (
          rawHorizon !== undefined &&
          !(QUOTA_HORIZONS as readonly string[]).includes(rawHorizon)
        ) {
          exitCode = 2;
          if (json) {
            output.writeStdout(
              JSON.stringify({ schemaVersion: 1, errors: [{ code: "INVALID_HORIZON" }] }),
            );
          } else {
            output.writeStderr(`Invalid --horizon "${rawHorizon}". Use: budget, session`);
          }
          return;
        }
        if (rawWeight !== undefined && !(WEIGHT_MODES as readonly string[]).includes(rawWeight)) {
          exitCode = 2;
          if (json) {
            output.writeStdout(
              JSON.stringify({ schemaVersion: 1, errors: [{ code: "INVALID_WEIGHT_MODE" }] }),
            );
          } else {
            output.writeStderr(`Invalid --weight "${rawWeight}". Use: price, equal, custom`);
          }
          return;
        }

        const savedConfig = readConfigSync();
        const rawSelector = Option.getOrUndefined(providerListOpt);
        const requestedIds: ProviderId[] = rawSelector
          ? rawSelector
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : savedConfig.portfolio?.members.length
            ? savedConfig.portfolio.members.map((m) => m.providerId)
            : PROVIDER_METADATA.filter((item) => item.billingModel === "subscription").map(
                (item) => item.id,
              );

        const unknown = requestedIds.find(
          (id) => !isProviderId(id) && !providers.some((p) => p.id === id),
        );
        if (unknown) {
          exitCode = 2;
          if (json) {
            output.writeStdout(
              JSON.stringify({ schemaVersion: 1, errors: [{ code: "UNKNOWN_PROVIDER" }] }),
            );
          } else {
            output.writeStderr(`Unknown provider "${unknown}".`);
          }
          return;
        }

        const snapshots = yield* readSnapshots(requestedIds);
        const accountOverrides = (savedConfig.accounts ?? []).map((acc) => ({
          providerId: acc.provider,
          accountId: acc.id,
          ...(acc.monthlyPriceUsd !== undefined ? { monthlyPriceUsd: acc.monthlyPriceUsd } : {}),
          ...(acc.billingDay !== undefined ? { billingDay: acc.billingDay } : {}),
          ...(acc.included !== undefined ? { included: acc.included } : {}),
        }));
        const basePortfolio = savedConfig.portfolio
          ? {
              ...savedConfig.portfolio,
              members: rawSelector
                ? requestedIds.map((id) => ({
                    ...(savedConfig.portfolio?.members.find((m) => m.providerId === id) ?? {
                      providerId: id,
                      included: true,
                    }),
                    included: true,
                  }))
                : savedConfig.portfolio.members,
            }
          : createDefaultPortfolio(snapshots, { overrides: accountOverrides });

        const portfolio = {
          ...basePortfolio,
          horizon: (rawHorizon as QuotaHorizon | undefined) ?? basePortfolio.horizon,
          weightMode: (rawWeight as WeightMode | undefined) ?? basePortfolio.weightMode,
        };

        const now = new Date();
        const result = aggregateQuota(snapshots, portfolio, now);
        if (json) {
          output.writeStdout(
            JSON.stringify({
              schemaVersion: 1,
              generatedAt: now.toISOString(),
              portfolio,
              aggregate: result,
              providers: snapshots,
            }),
          );
          return;
        }

        if (result.status === "insufficient") {
          output.writeStdout(
            `Aggregate (${result.horizon}, ${result.weightMode}): insufficient coverage (${Math.round(result.coverage * 100)}%)`,
          );
          return;
        }
        output.writeStdout(
          `Aggregate (${result.horizon}, ${result.weightMode}): ${result.approximate ? "~" : ""}${formatFractionPercent(result.remaining)}% left · expected ${formatFractionPercent(result.expectedRemaining)}% · ${formatPaceStatusLabel(result.status)} (${formatPaceDeltaLabel(result.delta)})`,
        );
      }),
  );

  const codexReset = Command.make(
    "codex-reset",
    {
      json: Options.boolean("json"),
      accountId: Options.optional(Options.text("account-id")),
      codexHome: Options.optional(Options.text("codex-home")),
      creditId: Options.optional(Options.text("credit-id")),
      idempotencyKey: Options.optional(Options.text("idempotency-key")),
    },
    ({ json, accountId, codexHome, creditId, idempotencyKey }) =>
      Effect.promise(async () => {
        try {
          const requestedAccount = Option.getOrUndefined(accountId)?.trim();
          let resolvedCodexHome = Option.getOrUndefined(codexHome)?.trim();
          if (!resolvedCodexHome && requestedAccount && requestedAccount !== "default") {
            const cfg = readConfigSync();
            const acc = (cfg.accounts ?? []).find(
              (a) => a.provider === "codex" && a.id === requestedAccount,
            );
            resolvedCodexHome = acc?.dir ?? defaultAccountDir("codex", requestedAccount);
          }
          const result = await consumeCodexRateLimitResetCredit({
            codexHome: resolvedCodexHome,
            creditId: Option.getOrUndefined(creditId) ?? null,
            idempotencyKey: Option.getOrUndefined(idempotencyKey),
          });
          if (json) {
            output.writeStdout(
              JSON.stringify({
                schemaVersion: 1,
                generatedAt: new Date().toISOString(),
                ...result,
              }),
            );
          } else {
            output.writeStdout(`Codex rate-limit reset outcome: ${result.outcome}`);
          }
        } catch (error) {
          exitCode = 1;
          const code = error instanceof CodexTransportError ? error.code : "CODEX_RESET_FAILED";
          if (json) {
            output.writeStdout(
              JSON.stringify({
                schemaVersion: 1,
                generatedAt: new Date().toISOString(),
                error: { code },
              }),
            );
          } else {
            output.writeStderr(
              error instanceof Error ? error.message : "Failed to consume Codex reset credit.",
            );
          }
        }
      }),
  );

  const root = Command.make("kuota", {}, () =>
    Effect.promise(async () => {
      if (process.stdout.isTTY) {
        await startTui();
      } else {
        output.writeStdout(
          "Kuota — Multi-provider AI Quota & Usage Monitor\nRun `kuota --help` for available commands, or `kuota web` to launch the web UI.",
        );
      }
    }),
  ).pipe(
    Command.withSubcommands([
      status,
      credits,
      codexReset,
      aggregate,
      prompt,
      providerList,
      doctor,
      tui,
      web,
      serve,
      ...historyCommands(output, providers, runtime, (code) => {
        exitCode = code;
      }),
      storageCommand(output),
      ...durabilityCommands(output, runtime, (code) => { exitCode = code; }),
      ...createCheckpointCommands(output, runtime, (code) => { exitCode = code; }),
      createCollectorCommand(output, (code) => { exitCode = code; }),
      ...agentUsageCommands(output, agentUsageService, (code) => {
        exitCode = code;
      }),
      ...accountCommands(output, (code) => {
        exitCode = code;
      }, accountService),
    ]),
  );
  const cli = Command.run(root, { name: "Kuota", version: "0.1.0" });

  try {
    await Effect.runPromise(
      cli([process.execPath, "kuota", ...args]).pipe(Effect.provide(NodeContext.layer)),
    );
  } catch (error) {
    exitCode = 1;
    if (args.includes("--json"))
      output.writeStdout(JSON.stringify(envelope([], [{ code: "CLI_ERROR" }])));
    else if (args[0] === "tui" && String(error).includes("TUI requires an interactive terminal")) {
      output.writeStderr(
        "Kuota TUI requires an interactive terminal; use `kuota status --json` in non-TTY contexts.",
      );
    } else output.writeStderr("Unable to execute command. Run `kuota --help` for usage.");
  }
  return exitCode;
}
