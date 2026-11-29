import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createCreditLedger } from "./credits.js";

test("appends and reads content-free credit records", async () => {
  const directory = await mkdtemp(join(tmpdir(), "credit-ledger-"));
  try {
    const ledger = createCreditLedger(directory);
    await ledger.append([Object.assign({ schemaVersion: 1 as const, observedAt: "2026-11-01T00:00:00.000Z", provider: "kimi", accountLabel: "default", currency: "USD", remaining: 50, granted: null, toppedUp: null, spend: null, expiresAt: null, source: "official" as const, confidence: "high" as const, status: "ok" as const }, { apiKey: "test-secret" })]);
    expect((await ledger.read()).records[0]?.remaining).toBe(50);
    expect(await readFile(join(directory, "credits.jsonl"), "utf8")).not.toContain("test-secret");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
