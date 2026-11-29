import { expect, test } from "vitest";
import { creditPanels } from "./credits.js";
import type { CreditRecord } from "@kuota/core";

test("keeps currencies in separate panels and orders each provider's observations", () => {
  const record = (currency: string, remaining: number, observedAt: string): CreditRecord => ({ schemaVersion: 1, provider: "kimi", accountLabel: "default", observedAt, currency, remaining, granted: null, toppedUp: null, spend: null, expiresAt: null, source: "official", confidence: "high", status: "ok" });
  const panels = creditPanels([record("USD", 4, "2026-11-02T00:00:00Z"), record("CNY", 9, "2026-11-02T00:00:00Z"), record("USD", 5, "2026-11-01T00:00:00Z")]);
  expect(panels.map((p) => p.currency)).toEqual(["CNY", "USD"]);
  expect(panels[1]?.series[0]?.points.map((p) => p.remaining)).toEqual([5, 4]);
});

test("offline graph explains an empty history", async () => {
  const { creditsHtml } = await import("./credits.js");
  expect(creditsHtml([])).toContain("No credit history");
});

test("spend rate uses consecutive observations without crossing a grant", async () => {
  const { creditSeriesInsight } = await import("./credits.js");
  const row = (at: string, remaining: number): CreditRecord => ({ schemaVersion: 1, observedAt: at, provider: "kimi", accountLabel: "default", currency: "USD", remaining, granted: null, toppedUp: null, spend: null, expiresAt: "2026-12-01T00:00:00Z", source: "official", confidence: "high", status: "ok" });
  expect(creditSeriesInsight([row("2026-11-01T00:00:00Z", 100), row("2026-11-02T00:00:00Z", 90)])?.spendPerDay).toBe(10);
  expect(creditSeriesInsight([row("2026-11-01T00:00:00Z", 90), row("2026-11-02T00:00:00Z", 100)])).toBeNull();
});

test("separates estimated grants from official balances", () => {
  const row: CreditRecord = { schemaVersion: 1, observedAt: "2026-11-01T00:00:00Z", provider: "kimi", accountLabel: "default", currency: "USD", remaining: 100, granted: null, toppedUp: null, spend: null, expiresAt: null, source: "official", confidence: "high", status: "ok" };
  expect(creditPanels([row, { ...row, source: "user", confidence: "estimated" }])[0]?.series).toHaveLength(2);
});

test("does not join balance lines across expired grant periods", async () => {
  const { creditSegments } = await import("./credits.js");
  const row: CreditRecord = { schemaVersion: 1, observedAt: "2026-11-30T12:00:00Z", provider: "kimi", accountLabel: "default", currency: "USD", remaining: 20, granted: 200, toppedUp: null, spend: 180, expiresAt: "2026-12-01T00:00:00Z", source: "user", confidence: "estimated", status: "ok" };
  expect(creditSegments([row, { ...row, observedAt: "2026-12-01T12:00:00Z", expiresAt: "2027-01-01T00:00:00Z" }])).toHaveLength(2);
});

test("shows known grant markers even if remaining balance is unavailable", () => {
  const row: CreditRecord = { schemaVersion: 1, observedAt: "2026-11-03T00:00:00Z", provider: "kimi", accountLabel: "default", currency: "USD", remaining: null, granted: 200, grantedAt: "2026-11-01T00:00:00Z", toppedUp: null, spend: null, expiresAt: "2026-12-01T00:00:00Z", source: "user", confidence: "unknown", status: "unavailable" };
  expect(creditPanels([row])[0]?.grants).toHaveLength(1);
});

test("offline report identifies overlapping grants for both accounts", async () => {
  const { creditsHtml } = await import("./credits.js");
  const row: CreditRecord = { schemaVersion: 1, observedAt: "2026-11-03T00:00:00Z", provider: "kimi", accountLabel: "personal", currency: "USD", remaining: null, granted: 200, grantedAt: "2026-11-01T00:00:00Z", toppedUp: null, spend: null, expiresAt: "2026-12-01T00:00:00Z", source: "user", confidence: "unknown", status: "unavailable" };
  const html = creditsHtml([row, { ...row, accountLabel: "work", granted: 50 }]);
  expect(html).toContain("kimi (personal) 200 USD");
  expect(html).toContain("kimi (work) 50 USD");
});
