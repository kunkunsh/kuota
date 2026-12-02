import { describe, expect, it, vi } from "vitest";
import type { QuotaSnapshot } from "@kuota/core";
import type { KuotaConfigFile } from "@kuota/providers";
import type { AccountCommandService } from "./account-commands.js";
import { runCli, type CliOutput } from "./commands.js";

function recordingOutput() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const output: CliOutput = {
    writeStdout: (value) => {
      stdout.push(value);
    },
    writeStderr: (value) => {
      stderr.push(value);
    },
  };
  return { output, stdout, stderr };
}

function baseConfig(overrides: Partial<KuotaConfigFile> = {}): KuotaConfigFile {
  return {
    version: 1,
    keys: {},
    visibility: {},
    accounts: [],
    ...overrides,
  };
}

function makeSnapshot(accountId: string, accountLabel: string): QuotaSnapshot {
  return {
    provider: "antigravity",
    status: "ok",
    fetchedAt: "2026-12-01T00:00:00.000Z",
    source: "agy",
    accountId,
    accountLabel,
    windows: [],
    errorCode: null,
  };
}

describe("kuota accounts CLI", () => {
  it("lists configured accounts and active Antigravity ID as JSON", async () => {
    const sink = recordingOutput();
    const service: AccountCommandService = {
      readConfig: () =>
        baseConfig({
          accounts: [{ id: "work", provider: "claude", label: "Work", monthlyPriceUsd: 200 }],
          activeAntigravityAccountId: "personal",
        }),
      upsertAccount: vi.fn(),
      removeAccount: vi.fn(),
      readAntigravitySnapshot: vi.fn(),
      saveAntigravityState: vi.fn(),
    };

    const code = await runCli(["accounts", "list", "--json"], sink.output, [], undefined, {}, undefined, service);
    expect(code).toBe(0);
    expect(JSON.parse(sink.stdout[0]!)).toEqual({
      schemaVersion: 1,
      accounts: [{ id: "work", provider: "claude", label: "Work", monthlyPriceUsd: 200 }],
      activeAntigravityAccountId: "personal",
    });

    const defaultSink = recordingOutput();
    const defaultCode = await runCli(["accounts", "--json"], defaultSink.output, [], undefined, {}, undefined, service);
    expect(defaultCode).toBe(0);
    expect(JSON.parse(defaultSink.stdout[0]!)).toEqual({
      schemaVersion: 1,
      accounts: [{ id: "work", provider: "claude", label: "Work", monthlyPriceUsd: 200 }],
      activeAntigravityAccountId: "personal",
    });
  });

  it("adds an isolated multi-account profile with JSON output", async () => {
    const sink = recordingOutput();
    const entry = { id: "work", provider: "claude" as const, label: "Work", monthlyPriceUsd: 200 };
    const upsertAccount = vi.fn(async () => ({
      account: entry,
      config: baseConfig({ accounts: [entry] }),
    }));
    const service: AccountCommandService = {
      readConfig: () => baseConfig(),
      upsertAccount,
      removeAccount: vi.fn(),
      readAntigravitySnapshot: vi.fn(),
      saveAntigravityState: vi.fn(),
    };

    const code = await runCli(
      ["accounts", "add", "--provider", "claude", "--id", "work", "--label", "Work", "--monthly-price", "200", "--json"],
      sink.output,
      [],
      undefined,
      {},
      undefined,
      service,
    );

    expect(code).toBe(0);
    expect(upsertAccount).toHaveBeenCalledWith({
      provider: "claude",
      id: "work",
      label: "Work",
      dir: undefined,
      monthlyPriceUsd: 200,
      billingDay: undefined,
      included: undefined,
    });
    expect(JSON.parse(sink.stdout[0]!)).toMatchObject({
      success: true,
      account: entry,
    });
  });

  it("rejects invalid account providers with exit code 2", async () => {
    const sink = recordingOutput();
    const service: AccountCommandService = {
      readConfig: () => baseConfig(),
      upsertAccount: vi.fn(),
      removeAccount: vi.fn(),
      readAntigravitySnapshot: vi.fn(),
      saveAntigravityState: vi.fn(),
    };

    const code = await runCli(
      ["accounts", "add", "--provider", "deepseek", "--id", "work", "--json"],
      sink.output,
      [],
      undefined,
      {},
      undefined,
      service,
    );

    expect(code).toBe(2);
    expect(JSON.parse(sink.stdout[0]!)).toEqual({ error: { code: "INVALID_ACCOUNT" } });
  });

  it("removes a configured account and returns remaining accounts", async () => {
    const sink = recordingOutput();
    const removeAccount = vi.fn(async () => baseConfig({ accounts: [] }));
    const service: AccountCommandService = {
      readConfig: () => baseConfig(),
      upsertAccount: vi.fn(),
      removeAccount,
      readAntigravitySnapshot: vi.fn(),
      saveAntigravityState: vi.fn(),
    };

    const code = await runCli(
      ["accounts", "remove", "--provider", "codex", "--id", "work", "--json"],
      sink.output,
      [],
      undefined,
      {},
      undefined,
      service,
    );

    expect(code).toBe(0);
    expect(removeAccount).toHaveBeenCalledWith("codex", "work");
    expect(JSON.parse(sink.stdout[0]!)).toEqual({ success: true, accounts: [] });
  });

  it("saves an active Antigravity snapshot and updates config", async () => {
    const sink = recordingOutput();
    const snap = makeSnapshot("work", "Work");
    const upsertAccount = vi.fn(async () => ({
      account: { id: "work", provider: "antigravity" as const, label: "Work", monthlyPriceUsd: 100 },
      config: baseConfig(),
    }));
    const saveAntigravityState = vi.fn(async () =>
      baseConfig({
        activeAntigravityAccountId: "work",
        antigravityCachedSnapshots: { work: snap },
      }),
    );
    const service: AccountCommandService = {
      readConfig: () => baseConfig(),
      upsertAccount,
      removeAccount: vi.fn(),
      readAntigravitySnapshot: vi.fn(async () => snap),
      saveAntigravityState,
    };

    const code = await runCli(
      ["accounts", "save-antigravity", "--id", "work", "--label", "Work", "--monthly-price", "100", "--json"],
      sink.output,
      [],
      undefined,
      {},
      undefined,
      service,
    );

    expect(code).toBe(0);
    expect(upsertAccount).toHaveBeenCalledWith({
      provider: "antigravity",
      id: "work",
      label: "Work",
      monthlyPriceUsd: 100,
    });
    expect(saveAntigravityState).toHaveBeenCalledWith("work", snap);
    expect(JSON.parse(sink.stdout[0]!)).toMatchObject({
      success: true,
      snapshot: snap,
      config: { activeAntigravityAccountId: "work" },
    });
  });
});
