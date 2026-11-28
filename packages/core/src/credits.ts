// Credit observations contain only financial metadata, never credentials.
export interface CreditRecord {
  schemaVersion: 1;
  observedAt: string;
  provider: string;
  accountLabel: string;
  currency: string | null;
  remaining: number | null;
  granted: number | null;
  grantedAt?: string | null;
  toppedUp: number | null;
  spend: number | null;
  expiresAt: string | null;
  source: "official" | "user";
  confidence: "high" | "estimated" | "unknown";
  status: "ok" | "error" | "unavailable";
}
export interface MonthlyGrantRule { amount: number; day: number; timezone: string }

function parts(date: Date, timezone: string) {
  const values = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (type: string) => Number(values.find((part) => part.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}
function midnight(year: number, month: number, day: number, timezone: string): Date {
  const target = Date.UTC(year, month - 1, day);
  let timestamp = target;
  for (let i = 0; i < 4; i++) {
    const p = parts(new Date(timestamp), timezone);
    const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const adjustment = target - represented;
    if (!adjustment) break;
    timestamp += adjustment;
  }
  const p = parts(new Date(timestamp), timezone);
  if (p.year !== year || p.month !== month || p.day !== day || p.hour !== 0) throw new Error("INVALID_GRANT_MIDNIGHT");
  return new Date(timestamp);
}
export function monthlyCreditPeriod(rule: MonthlyGrantRule, now: Date) {
  if (!Number.isFinite(rule.amount) || rule.amount < 0 || !Number.isInteger(rule.day) || rule.day < 1 || rule.day > 28) throw new Error("INVALID_GRANT_RULE");
  const local = parts(now, rule.timezone);
  const current = new Date(Date.UTC(local.year, local.month - 1 - (local.day < rule.day ? 1 : 0), 1));
  const next = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1));
  return { startsAt: midnight(current.getUTCFullYear(), current.getUTCMonth() + 1, rule.day, rule.timezone).toISOString(), expiresAt: midnight(next.getUTCFullYear(), next.getUTCMonth() + 1, 1, rule.timezone).toISOString(), amount: rule.amount };
}
export function creditProjection(remaining: number, spendPerDay: number, expiresAt: string | null, now: Date) {
  const expiry = expiresAt ? Date.parse(expiresAt) : Infinity;
  const exhaustion = spendPerDay > 0 ? now.getTime() + Math.max(0, remaining) / spendPerDay * 86_400_000 : Infinity;
  return { exhaustionAt: Number.isFinite(exhaustion) && exhaustion < expiry ? new Date(exhaustion).toISOString() : null,
    unusedAtExpiry: Number.isFinite(expiry) && expiry >= now.getTime() ? Math.max(0, remaining - Math.max(0, spendPerDay) * (expiry - now.getTime()) / 86_400_000) : null };
}
