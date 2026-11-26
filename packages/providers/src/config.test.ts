import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfigPatch, readConfigFile, writeConfigFile } from "./config.js";

describe("Kuota config settings", () => {
  it("round-trips agentUsageEnabled, claudeKeychainEnabled, and portfolio settings", async () => {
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
          claudeKeychainEnabled: false,
        }),
      );

      expect(readConfigFile(path)).toMatchObject({
        agentUsageEnabled: true,
        claudeKeychainEnabled: false,
      });
      const updated = await writeConfigFile(
        {
          agentUsageEnabled: false,
          claudeKeychainEnabled: true,
          portfolio: {
            id: "default",
            horizon: "budget",
            weightMode: "price",
            members: [
              { providerId: "claude", included: true },
              { providerId: "mimo", billingDay: 15, included: true },
            ],
          },
        },
        path,
      );
      expect(updated.claudeKeychainEnabled).toBe(true);
      expect(updated.portfolio?.members).toHaveLength(2);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual(updated);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("ignores malformed agent usage, keychain flags, and invalid portfolio patches", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kuota-config-"));
    const path = join(directory, "config.json");
    try {
      await writeFile(
        path,
        JSON.stringify({
          version: 1,
          keys: {},
          visibility: {},
          agentUsageEnabled: "yes",
          claudeKeychainEnabled: 1,
        }),
      );
      expect(readConfigFile(path).agentUsageEnabled).toBeUndefined();
      expect(readConfigFile(path).claudeKeychainEnabled).toBeUndefined();
      expect(parseConfigPatch({ portfolio: { horizon: "invalid" } })).toBeNull();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
