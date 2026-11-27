// Reports metadata-only local session storage through the standard Kuota command tree.
import { Command, Options } from "@effect/cli";
import { Effect } from "effect";
import { readSessionStorage } from "@kuota/agent-usage";
import { formatSessionStorageBytes } from "@kuota/core";
import type { CliOutput } from "./commands.js";

export function storageCommand(output: CliOutput) {
  return Command.make("storage", { json: Options.boolean("json") }, ({ json }) => Effect.promise(async () => {
    const report = await readSessionStorage();
    if (json) return output.writeStdout(JSON.stringify(report));
    const count = new Intl.NumberFormat("en-US");
    const lines = report.providers.flatMap((provider) => [
      `${provider.provider} · ${formatSessionStorageBytes(provider.allocatedBytes)} allocated · ${count.format(provider.files)} files`,
      ...provider.groups.map((group) => [
        `  ${group.pathHint} [${group.category}] · ${formatSessionStorageBytes(group.allocatedBytes)} · ${count.format(group.files)} files${group.rootSymlink ? " · linked directory" : ""}${group.status === "ok" ? "" : ` · ${group.status}`}`,
        ...group.months.map((month) => `    ${month.month} · ${formatSessionStorageBytes(month.allocatedBytes)} · ${count.format(month.files)} files`),
      ]).flat(),
    ]);
    output.writeStdout(["Session Storage & Footprint", ...lines].join("\n"));
  }));
}
