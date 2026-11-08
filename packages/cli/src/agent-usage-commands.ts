/**
 * Defines the explicit CLI entry point for local agent usage.
 * The command composes `@kuota/agent-usage` and emits only its versioned snapshot contract.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { Command, Options } from "@effect/cli";
import { Effect } from "effect";
import { createAgentUsageService, type AgentUsageService } from "@kuota/agent-usage";
import { readConfigSync } from "@kuota/providers";
import type { CliOutput } from "./commands.js";

function defaultService(enabled: boolean): AgentUsageService {
  const homeDirectory = homedir();
  return createAgentUsageService({
    homeDirectory,
    dataDirectory: join(homeDirectory, ".kuota", "agent-usage"),
    enabled,
  });
}

export function agentUsageCommands(
  output: CliOutput,
  service: AgentUsageService | undefined = undefined,
  setExitCode: (code: number) => void = () => {},
) {
  const agents = Command.make(
    "agents",
    {
      json: Options.boolean("json"),
      clear: Options.boolean("clear"),
      respectConfig: Options.boolean("respect-config"),
    },
    ({ json, clear, respectConfig }) =>
      Effect.promise(async () => {
        const activeService = service ?? defaultService(
          respectConfig ? readConfigSync().agentUsageEnabled === true : true,
        );
        if (clear) {
          try {
            await activeService.clear();
            if (json) {
              output.writeStdout(JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), cleared: true }));
            } else {
              output.writeStdout("Agent usage data cleared.");
            }
          } catch {
            setExitCode(1);
            if (json) {
              output.writeStdout(JSON.stringify({
                schemaVersion: 1,
                generatedAt: new Date().toISOString(),
                error: { code: "AGENT_USAGE_UNAVAILABLE" },
              }));
            } else {
              output.writeStderr("Agent usage data could not be cleared.");
            }
          }
          return;
        }

        try {
          const snapshot = await activeService.read();
          if (json) {
            output.writeStdout(JSON.stringify({ schemaVersion: 1, generatedAt: snapshot.generatedAt, snapshot }));
          } else {
            const totals = snapshot.periods.today.totals;
            output.writeStdout(
              snapshot.trackingEnabled
                ? `Today: ${totals.recordCount} usage records · ${totals.tokens.input + totals.tokens.cacheRead + totals.tokens.cacheWrite + totals.tokens.output} tokens`
                : "Agent usage tracking is disabled.",
            );
          }
        } catch {
          setExitCode(1);
          if (json) {
            output.writeStdout(JSON.stringify({
              schemaVersion: 1,
              generatedAt: new Date().toISOString(),
              error: { code: "AGENT_USAGE_UNAVAILABLE" },
            }));
          } else {
            output.writeStderr("Agent usage data could not be read.");
          }
        }
      }),
  );
  return [agents];
}
