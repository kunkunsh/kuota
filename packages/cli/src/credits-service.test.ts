import { expect, test } from "vitest";
import { creditsFromSnapshot } from "./credits-service.js";

test("records balances without copying provider source or credentials", () => {
  const records = creditsFromSnapshot({ provider: "kimi", status: "ok", fetchedAt: "2026-11-01T00:00:00.000Z", billingModel: "balance", source: "test-secret", windows: [], balance: { balances: [{ currency: "USD", totalBalance: 42, grantedBalance: 5 }] } });
  expect(records[0]).toMatchObject({ provider: "kimi", remaining: 42, granted: 5, source: "official" });
  expect(JSON.stringify(records)).not.toContain("test-secret");
});

test("estimates grant balance from reported period spend without calling it official", async () => {
  const { applyGrantRule } = await import("./credits-service.js");
  expect(applyGrantRule({ provider: "anthropic", accountLabel: "default", currency: "USD", amount: 200, day: 1, timezone: "UTC" }, 45, new Date("2026-11-10T00:00:00Z"))).toMatchObject({ remaining: 155, granted: 200, spend: 45, source: "user", confidence: "estimated", expiresAt: "2026-12-01T00:00:00.000Z" });
});

test("malformed numeric balance produces an error record", () => {
  const rows = creditsFromSnapshot({ provider: "kimi", status: "ok", fetchedAt: "2026-11-01T00:00:00Z", source: "test", windows: [], balance: { balances: [{ currency: "USD", totalBalance: NaN }] }, errorCode: null });
  expect(rows[0]).toMatchObject({ status: "error", remaining: null });
});

test("never graphs an unavailable provider balance as usable", () => {
  const rows = creditsFromSnapshot({ provider: "deepseek", status: "unavailable", fetchedAt: "2026-11-01T00:00:00Z", source: "test", windows: [], balance: { balances: [{ currency: "USD", totalBalance: 50 }] }, errorCode: null });
  expect(rows[0]).toMatchObject({ status: "unavailable", remaining: null });
});

test("a mid-month grant is unavailable before its grant day", async () => {
  const { applyGrantRule } = await import("./credits-service.js");
  const record = applyGrantRule({ provider: "anthropic-api", accountLabel: "default", currency: "USD", amount: 200, day: 15, timezone: "UTC" }, null, new Date("2026-12-05T00:00:00Z"));
  expect(record).toMatchObject({ remaining: null, granted: null, status: "unavailable" });
});

test("a bad provider record does not prevent other providers being recorded", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createCreditLedger } = await import("@kuota/history");
  const { recordCreditSnapshots } = await import("./credits-service.js");
  const directory = await mkdtemp(join(tmpdir(), "kuota-credit-errors-"));
  const row = { status: "ok" as const, fetchedAt: "2026-11-01T00:00:00Z", source: "fixture", windows: [], balance: { balances: [{ currency: "USD", totalBalance: 10 }] }, errorCode: null };
  try {
    await expect(recordCreditSnapshots([{ ...row, provider: "kimi", fetchedAt: "invalid" }, { ...row, provider: "deepseek" }], directory)).rejects.toThrow("CREDIT_HISTORY_WRITE_FAILED");
    expect((await createCreditLedger(directory).read()).records.map((r) => r.provider)).toEqual(["deepseek"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("organization spend is not applied to other currencies or accounts", async () => {
  const { grantSpend } = await import("./credits-service.js");
  const snapshot = { provider: "anthropic-api", status: "partial" as const, fetchedAt: "2026-11-01T00:00:00Z", source: "test", windows: [], balance: { balances: [], usage: 25 }, errorCode: null };
  const rule = { provider: "anthropic-api", accountLabel: "default", currency: "USD", amount: 200, day: 1, timezone: "UTC" };
  expect(grantSpend(snapshot, rule, [rule])).toBe(25);
  expect(grantSpend(snapshot, { ...rule, currency: "CNY" }, [{ ...rule, currency: "CNY" }])).toBeNull();
  expect(grantSpend(snapshot, { ...rule, accountLabel: "work" }, [{ ...rule, accountLabel: "work" }])).toBeNull();
  expect(grantSpend(snapshot, rule, [rule, rule])).toBeNull();
});

test("a failed provider probe becomes an error observation", () => {
  const rows = creditsFromSnapshot({ provider: "kimi", status: "unavailable", fetchedAt: "2026-11-01T00:00:00Z", source: "probe", windows: [], errorCode: "PROVIDER_FAILED" });
  expect(rows[0]).toMatchObject({ status: "error", remaining: null });
});
