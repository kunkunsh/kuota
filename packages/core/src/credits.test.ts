import { expect, test } from "vitest";
import { monthlyCreditPeriod, creditProjection } from "./credits.js";

test("monthly grants follow the configured timezone across a year boundary", () => {
  expect(monthlyCreditPeriod({ amount: 200, day: 1, timezone: "Asia/Shanghai" }, new Date("2026-12-31T16:30:00Z")))
    .toEqual({ startsAt: "2026-12-31T16:00:00.000Z", expiresAt: "2027-01-31T16:00:00.000Z", amount: 200 });
});

test("projection stops at expiry and estimates waste from observed spend", () => {
  expect(creditProjection(100, 2, "2027-01-11T00:00:00.000Z", new Date("2027-01-01T00:00:00Z")))
    .toEqual({ exhaustionAt: null, unusedAtExpiry: 80 });
});

test("a mid-month grant expires at the start of the next calendar month", () => {
  expect(monthlyCreditPeriod({ amount: 100, day: 15, timezone: "UTC" }, new Date("2026-11-20T00:00:00Z"))).toMatchObject({ startsAt: "2026-11-15T00:00:00.000Z", expiresAt: "2026-12-01T00:00:00.000Z" });
});

test("redaction does not turn malformed balances into zero", async () => {
  const { redactSnapshot } = await import("./normalize.js");
  const snapshot = redactSnapshot({ provider: "kimi", status: "ok", fetchedAt: "2026-11-01T00:00:00Z", source: "test", windows: [], balance: { balances: [{ currency: "USD", totalBalance: NaN }] } });
  expect(snapshot.balance?.balances).toEqual([]);
});
