// Local append-only financial observations; serialization is allowlisted.
import { join } from "node:path";
import type { CreditRecord } from "@kuota/core";
import { appendJsonl, readJournalText, withJournalLock } from "./jsonl-write.js";
import { defaultHistoryDirectory } from "./local-jsonl.js";

function valid(value: unknown): value is CreditRecord {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  const number = (n: unknown) => n === null || typeof n === "number" && Number.isFinite(n);
  return r.schemaVersion === 1 && typeof r.observedAt === "string" && Number.isFinite(Date.parse(r.observedAt)) &&
    typeof r.provider === "string" && /^[a-z0-9_-]{1,64}$/.test(r.provider) &&
    typeof r.accountLabel === "string" && /^[a-zA-Z0-9._ -]{1,64}$/.test(r.accountLabel) &&
    (r.currency === null || typeof r.currency === "string" && /^[A-Z]{3}$/.test(r.currency)) &&
    number(r.remaining) && number(r.granted) && number(r.toppedUp) && number(r.spend) &&
    (r.grantedAt === undefined || r.grantedAt === null || typeof r.grantedAt === "string" && Number.isFinite(Date.parse(r.grantedAt))) &&
    (r.expiresAt === null || typeof r.expiresAt === "string" && Number.isFinite(Date.parse(r.expiresAt))) &&
    (r.source === "official" || r.source === "user") && (r.confidence === "high" || r.confidence === "estimated" || r.confidence === "unknown") &&
    (r.status === "ok" || r.status === "error" || r.status === "unavailable");
}
function clean(r: CreditRecord): CreditRecord {
  return { schemaVersion: 1, observedAt: r.observedAt, provider: r.provider, accountLabel: r.accountLabel, currency: r.currency, remaining: r.remaining, granted: r.granted, ...(r.grantedAt ? { grantedAt: r.grantedAt } : {}), toppedUp: r.toppedUp, spend: r.spend, expiresAt: r.expiresAt, source: r.source, confidence: r.confidence, status: r.status };
}
export function createCreditLedger(directory = defaultHistoryDirectory()) {
  const path = join(directory, "credits.jsonl");
  return {
    async append(records: readonly CreditRecord[]) {
      if (!records.every(valid)) throw new Error("INVALID_CREDIT_RECORD");
      if (records.length) await withJournalLock(directory, () => appendJsonl(path, records.map((r) => JSON.stringify(clean(r))).join("\n") + "\n"));
    },
    async read(since?: string) {
      const records: CreditRecord[] = []; let invalidLines = 0;
      for (const line of (await readJournalText(path)).split("\n")) {
        if (!line.trim()) continue;
        try { const row: unknown = JSON.parse(line); if (!valid(row)) { invalidLines++; continue; } if (!since || row.observedAt >= since) records.push(clean(row)); }
        catch { invalidLines++; }
      }
      return { records, invalidLines };
    },
  };
}
