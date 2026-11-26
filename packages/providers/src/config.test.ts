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

  it("round-trips multi-account configs and Antigravity attribution snapshots", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kuota-config-accounts-"));
    const path = join(directory, "config.json");
    try {
      const updated = await writeConfigFile(
        {
          claudeCliFallbackEnabled: true,
          activeAntigravityAccountId: "personal",
          accounts: [
            {
              id: "work",
              provider: "codex",
              label: "Work Team",
              monthlyPriceUsd: 30,
              included: true,
            },
            {
              id: "personal",
              provider: "antigravity",
              label: "Personal Ultra",
              monthlyPriceUsd: 250,
            },
          ],
          antigravityCachedSnapshots: {
            personal: {
              provider: "antigravity",
              status: "ok",
              fetchedAt: "2026-11-27T00:00:00.000Z",
              source: "agy-cli-print",
              windows: [
                {
                  windowId: "gemini.weekly",
                  usedPercent: 10,
                  remainingPercent: 90,
                  resetAt: "2026-12-03T00:00:00.000Z",
                  windowSeconds: 604800,
                  durationSource: "catalog",
                  cadence: "weekly",
                  scope: "family",
                  scopeLabel: "Gemini",
                },
              ],
              errorCode: null,
            },
          },
        },
        path,
      );
      expect(updated.accounts).toHaveLength(2);
      expect(updated.claudeCliFallbackEnabled).toBe(true);
      expect(updated.activeAntigravityAccountId).toBe("personal");
      expect(updated.antigravityCachedSnapshots?.personal?.windows[0]?.remainingPercent).toBe(90);
      expect(readConfigFile(path).accounts?.[0]?.label).toBe("Work Team");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
