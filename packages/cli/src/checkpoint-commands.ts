import { Command, Options } from "@effect/cli";
import { Effect, Option } from "effect";
import type { DriftBasis } from "@kuota/core";
import { isCheckpointProvider, readCheckpoints, readDrift, takeCheckpoints } from "./checkpoint-service.js";
import type { CliOutput } from "./commands.js";
import type { CliRuntime } from "./history-commands.js";

export function createCheckpointCommands(output: CliOutput, runtime: CliRuntime, setExit: (code: number) => void) {
  const json = Options.boolean("json");
  const context = () => ({ directory: runtime.directory, now: runtime.now?.() });
  const optionalText = (name: string) => Options.optional(Options.text(name));
  const emit = (asJson: boolean, value: unknown, human: string) =>
    output.writeStdout(asJson ? JSON.stringify(value) : human);
  const fail = (asJson: boolean, code: string, argument = false) => {
    setExit(argument ? 2 : 1);
    if (asJson) emit(true, { schemaVersion: 1, errors: [{ code }] }, "");
    else output.writeStderr(code);
  };
  const checkpointBase = Command.make("checkpoint", {
    now: Options.boolean("now"), ifDue: Options.boolean("if-due"), provider: optionalText("provider"),
    interval: optionalText("interval"), json,
  }, (flags) => Effect.promise(async () => {
    const provider = Option.getOrUndefined(flags.provider);
    const interval = Option.getOrUndefined(flags.interval);
    if (flags.now && flags.ifDue) return fail(flags.json, "Choose --now or --if-due", true);
    if (provider !== undefined && !isCheckpointProvider(provider)) return fail(flags.json, "Unknown checkpoint provider", true);
    if (provider !== undefined && flags.ifDue) return fail(flags.json, "--provider requires a manual checkpoint", true);
    if (interval !== undefined && interval !== "6h" && interval !== "12h" && interval !== "24h") {
      return fail(flags.json, "Checkpoint interval must be 6h, 12h or 24h", true);
    }
    try {
      const intervalHours = interval === "6h" ? 6 : interval === "12h" ? 12 : interval === "24h" ? 24 : undefined;
      const result = await takeCheckpoints({ ...context(), deviceId: runtime.deviceId,
        provider, ifDue: flags.ifDue, intervalHours });
      const summary = result.skipped ? `Checkpoint already recorded for ${result.slot}`
        : `Wrote ${result.written} capacity checkpoints · ${result.duplicates} already recorded`;
      emit(flags.json, result, result.rollupState === "incomplete_sources"
        ? summary + "\nUsage rollup was retained because one or more transcript sources were incomplete." : summary);
    } catch (error) {
      fail(flags.json, error instanceof Error ? error.message : "CHECKPOINT_FAILED");
    }
  }));
  const list = Command.make("list", { since: optionalText("since"), json }, (flags) =>
    Effect.promise(async () => {
      try {
        const result = await readCheckpoints({ ...context(), since: Option.getOrUndefined(flags.since) });
        emit(flags.json, result, result.checkpoints.map((row) =>
          `${row.checkpointAt}  ${row.provider} ${row.pool}  ${row.trigger}  ${row.usedPercent.toFixed(1)}% used  ${row.confidence.level}`
        ).join("\n") || "No capacity checkpoints.");
      } catch (error) {
        fail(flags.json, error instanceof Error ? error.message : "CHECKPOINT_READ_FAILED", true);
      }
    }));
  const checkpoint = checkpointBase.pipe(Command.withSubcommands([list]));
  const drift = Command.make("drift", { basis: optionalText("basis"), failOn: optionalText("fail-on"), json }, (flags) =>
    Effect.promise(async () => {
      const basis = Option.getOrUndefined(flags.basis);
      const failOn = Option.getOrUndefined(flags.failOn);
      if (basis !== undefined && basis !== "sol" && basis !== "sa" && basis !== "usd") {
        return fail(flags.json, "Drift basis must be sol, sa or usd", true);
      }
      if (failOn !== undefined && failOn !== "warn" && failOn !== "alert") {
        return fail(flags.json, "--fail-on must be warn or alert", true);
      }
      try {
        const report = await readDrift({ ...context(), basis: basis as DriftBasis | undefined });
        const deltaField = report.basis === "sa" ? "tierSAPct" : report.basis === "usd" ? "apiEqPct" : "solEqPct";
        emit(flags.json, report, report.pools.map((row) =>
          `${row.provider} ${row.pool} · ${row.level} · ${row.verdict}${
            row.baselineDelta?.[deltaField] != null ? ` · ${row.baselineDelta[deltaField].toFixed(1)}% vs baseline` : ""}`
        ).join("\n") || "No capacity checkpoints.");
        if (failOn && report.pools.some((row) => row.level === "alert" || (failOn === "warn" && row.level === "warning"))) setExit(1);
      } catch (error) {
        fail(flags.json, error instanceof Error ? error.message : "DRIFT_READ_FAILED");
      }
    }));
  return [checkpoint, drift] as const;
}
