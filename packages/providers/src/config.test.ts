import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfigFile, writeConfigFile } from "./config.js";

describe("Kuota config agent-usage setting", () => {
  it("round-trips the opt-in flag while preserving existing settings", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kuota-config-"));
    const path = join(directory, "config.json");
    try {
      await writeFile(
        path,
        JSON.stringify({
          version: 1,
          keys: { openai: "private-key" },
          endpoints: { custom: "https://example.invalid" },
          visibility: { sidebar: true },
          agentUsageEnabled: true,
        }),
      );

      expect(readConfigFile(path)).toMatchObject({ agentUsageEnabled: true });
      const updated = await writeConfigFile({ agentUsageEnabled: false }, path);
      expect(updated).toEqual({
        version: 1,
        keys: { openai: "private-key" },
        endpoints: { custom: "https://example.invalid" },
        visibility: { sidebar: true },
        agentUsageEnabled: false,
      });
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual(updated);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("ignores a non-boolean agent usage setting from malformed config", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kuota-config-"));
    const path = join(directory, "config.json");
    try {
      await writeFile(path, JSON.stringify({ version: 1, keys: {}, visibility: {}, agentUsageEnabled: "yes" }));
      expect(readConfigFile(path).agentUsageEnabled).toBeUndefined();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
