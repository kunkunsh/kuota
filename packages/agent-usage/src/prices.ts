/**
 * Converts supported model token counters into API-equivalent estimates.
 * Prices are a bundled snapshot of official USD per-million-token rates, never fetched at runtime.
 */
import type { AgentUsageRecord } from "@kuota/core";

const TOKENS_PER_MILLION = 1_000_000;

interface ModelPrice {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number | null;
  readonly highContext?: {
    readonly threshold: number;
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
  };
}

// Sources checked 2026-11-08: https://developers.openai.com/api/docs/pricing and
// https://platform.claude.com/docs/en/about-claude/pricing. Variable cache-write tiers stay unpriced.
const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: null },
  "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: null },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: null },
  "gpt-6-astra": { input: 10, output: 50, cacheRead: 1, cacheWrite: null },
  "gpt-5.6-sol": { input: 4, output: 20, cacheRead: 0.4, cacheWrite: null },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: null },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: null },
  "claude-haiku-5-5": {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: null,
    highContext: { threshold: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 },
  },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: null },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: null },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: null },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: null },
  "claude-opus-4-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: null },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: null },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: null },
  "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: null },
  "claude-sonnet-4": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: null },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: null },
};

function modelPrice(model: string): ModelPrice | null {
  const candidate = model.toLowerCase().split("/").at(-1) ?? "";
  const exact = MODEL_PRICES[candidate];
  if (exact !== undefined) return exact;
  for (const [modelId, price] of Object.entries(MODEL_PRICES)) {
    if (candidate.startsWith(`${modelId}-`)) return price;
  }
  return null;
}

function unavailable(record: AgentUsageRecord): AgentUsageRecord {
  return { ...record, costUsd: null, costBasis: "unavailable" };
}

/** Prices only known first-party Codex/Claude models; reported provider costs are preserved. */
export function priceAgentUsageRecord(record: AgentUsageRecord): AgentUsageRecord {
  if (record.costBasis === "reported" || record.costBasis === "api_estimate") return record;
  if (record.provider !== "codex" && record.provider !== "claude") return record;
  const price = modelPrice(record.model);
  if (price === null || record.tokens.cacheWrite > 0) {
    return unavailable(record);
  }

  const totalInput = record.tokens.input + record.tokens.cacheRead;
  const activePrice = price.highContext !== undefined && totalInput > price.highContext.threshold
    ? price.highContext
    : price;
  const costUsd = (
    record.tokens.input * activePrice.input +
    record.tokens.cacheRead * activePrice.cacheRead +
    record.tokens.output * activePrice.output
  ) / TOKENS_PER_MILLION;
  if (!Number.isFinite(costUsd) || costUsd < 0) return unavailable(record);
  return { ...record, costUsd, costBasis: "api_estimate" };
}
