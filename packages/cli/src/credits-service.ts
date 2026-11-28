// Compose provider snapshots into the local credit ledger without retaining secrets.
import { monthlyCreditPeriod, type MonthlyGrantRule, type CreditRecord, type QuotaSnapshot } from "@kuota/core";
import { createCreditLedger } from "@kuota/history";
import { Effect } from "effect";
import { PROVIDER_METADATA, builtInProviders, readAll, readConfigSync } from "@kuota/providers";

export function creditsFromSnapshot(snapshot: QuotaSnapshot): CreditRecord[] {
  const base = { schemaVersion: 1 as const, observedAt: snapshot.fetchedAt, provider: snapshot.provider, accountLabel: snapshot.accountLabel && /^[a-zA-Z0-9._ -]{1,64}$/.test(snapshot.accountLabel) ? snapshot.accountLabel : "default", spend: (snapshot.provider === "anthropic-api" || snapshot.provider === "openai") ? snapshot.balance?.usage ?? null : null, expiresAt: null, source: "official" as const };
  const balances = snapshot.status === "ok" || snapshot.status === "partial" ? snapshot.balance?.balances ?? [] : [];
  if (balances.some((b) => !Number.isFinite(b.totalBalance) || !/^[A-Z]{3}$/.test(b.currency) || b.grantedBalance != null && !Number.isFinite(b.grantedBalance) || b.toppedUpBalance != null && !Number.isFinite(b.toppedUpBalance))) return [{ ...base, spend: null, currency: null, remaining: null, granted: null, toppedUp: null, confidence: "unknown", status: "error" }];
  if (!balances.length) return [{ ...base, currency: null, remaining: null, granted: null, toppedUp: null, confidence: "unknown", status: snapshot.status === "error" || snapshot.status === "unauthenticated" || snapshot.errorCode === "PROVIDER_FAILED" ? "error" : "unavailable" }];
  return balances.map((balance) => ({ ...base, currency: balance.currency, remaining: balance.totalBalance, granted: balance.grantedBalance ?? null, toppedUp: balance.toppedUpBalance ?? null, confidence: "high", status: "ok" }));
}
export async function readCredits(directory?: string, since = "30d") {
  const count = /^(\d+)d$/.exec(since)?.[1];
  const from = since === "all" ? undefined : count && Number(count) > 0 ? new Date(Date.now() - Number(count) * 86_400_000).toISOString() : undefined;
  if (since !== "all" && !from) throw new Error("INVALID_RANGE");
  const result = await createCreditLedger(directory).read(from);
  return { schemaVersion: 1 as const, generatedAt: new Date().toISOString(), ...result };
}

export interface ProviderGrantRule extends MonthlyGrantRule { provider: string; accountLabel: string; currency: string }
export function applyGrantRule(rule: ProviderGrantRule, spend: number | null, now: Date): CreditRecord {
  const period = monthlyCreditPeriod(rule, now);
  if (spend !== null && (!Number.isFinite(spend) || spend < 0)) throw new Error("INVALID_SPEND");
  const active = Date.parse(period.expiresAt) > now.getTime();
  return { schemaVersion: 1, observedAt: now.toISOString(), provider: rule.provider, accountLabel: rule.accountLabel, currency: rule.currency, remaining: !active || spend === null ? null : Math.max(0, rule.amount - spend), granted: active ? rule.amount : null, grantedAt: active ? period.startsAt : null, toppedUp: null, spend: active ? spend : null, expiresAt: period.expiresAt, source: "user", confidence: active && spend !== null ? "estimated" : "unknown", status: active && spend !== null ? "ok" : "unavailable" };
}

export function grantSpend(snapshot: QuotaSnapshot, rule: ProviderGrantRule, rules: readonly ProviderGrantRule[]): number | null {
  if ((snapshot.provider !== "anthropic-api" && snapshot.provider !== "openai") || rules.filter((r) => r.provider === snapshot.provider).length !== 1 || rule.accountLabel !== "default" || rule.currency !== "USD" || rule.day !== 1 || rule.timezone !== "UTC" || (snapshot.status !== "partial" && snapshot.status !== "ok")) return null;
  return snapshot.balance?.usage ?? null;
}
export async function recordCreditSnapshots(snapshots: readonly QuotaSnapshot[], directory?: string, now = new Date(), authorized?: () => void) {
  const providers = builtInProviders();
  const ids = new Set([...PROVIDER_METADATA, ...providers].filter((m) => m.billingModel === "balance" || m.billingModel === "hybrid").map((m) => m.id));
  const rules = readConfigSync().creditGrants ?? [];
  let failed = false;
  for (const snapshot of snapshots) {
    if (!ids.has(snapshot.provider)) continue;
    const estimates = rules.filter((rule) => rule.provider === snapshot.provider).flatMap((rule) => {
      try {
        const spend = grantSpend(snapshot, rule, rules);
        return [applyGrantRule(rule, spend, now)];
      } catch { return []; }
    });
    authorized?.();
    try { await createCreditLedger(directory).append([...creditsFromSnapshot(snapshot), ...estimates]); } catch { failed = true; }
  }
  if (failed) throw new Error("CREDIT_HISTORY_WRITE_FAILED");
}
export async function collectCredits(directory: string | undefined, now: Date, authorized?: () => void) {
  const providers = builtInProviders();
  const ids = [...new Set([...PROVIDER_METADATA, ...providers].filter((m) => m.billingModel === "balance" || m.billingModel === "hybrid").map((m) => m.id))];
  const snapshots = await Effect.runPromise(readAll(ids, providers));
  await recordCreditSnapshots(snapshots, directory, now, authorized);
}
