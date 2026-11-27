// Applies the versioned, owner-supplied Sol-equivalent weights to two token counters.
import type { AgentTokens } from "./agent-usage.js";

export const CAPABILITY_CATALOG = {
  version: 1,
  tierLabels: { S: "Frontier", A: "Coding Workhorse", B: "Lightweight / Cheap" },
  basis: "Owner-supplied comparison weights with Sol = 1. This is a modeled comparison.",
  benchmarks: {
    label: "Artificial Analysis reference snapshot (scores vary by reasoning setting and harness)",
    intelligenceVersion: "5.0.2",
    codingVersion: "2.1",
    intelligenceSource: "https://artificialanalysis.ai/methodology/intelligence-benchmarking",
    codingSource: "https://artificialanalysis.ai/methodology/coding-agents-benchmarking",
    scores: {
      "claude-fable-5-2": { intelligence: 65, coding: 58 },
      "gemini-4-neon": { intelligence: 62, coding: 59 },
      "gpt-6.2-astra": { intelligence: 62, coding: 53 },
      "claude-opus-5-5": { intelligence: 59, coding: 58 },
      "gpt-6.2-sol": { intelligence: 57, coding: 50 },
      "claude-sonnet-5-5": { intelligence: 55, coding: 56 },
      "gemini-4-hydrogen": { intelligence: 54, coding: 52 },
      "gpt-6.1-terra": { intelligence: 51 },
      "claude-haiku-5-5": { intelligence: 37 },
    },
  },
  entries: [
    { model: "gemini-4-neon", variants: true, tier: "S", weight: 1.5 },
    { model: "gemini-pro-orchestrator-neon", variants: true, tier: "S", weight: 1.5 },
    { model: "claude-fable-5-2", variants: true, tier: "S", weight: 4 },
    { model: "claude-opus-5-5", variants: true, tier: "S", weight: 2 },
    { model: "gpt-6.2-astra", variants: true, tier: "S", weight: 4 },
    { model: "claude-sonnet-5-5", variants: true, tier: "A", weight: 1 },
    { model: "gemini-4-hydrogen", variants: true, tier: "A", weight: 0.75, note: "Owner-supplied AA Coding reference: Hydrogen 52, Sol 50. Weight uses cost equivalence." },
    { model: "gpt-6.2-sol", variants: true, tier: "A", weight: 1 },
    { model: "gpt-6.1-sol", variants: true, tier: "A", weight: 1 },
    { model: "gpt-6.1-terra", variants: true, tier: "A", weight: 0.5 },
    { model: "claude-haiku-5-5", variants: true, tier: "B", weight: 0.05 },
    { model: "gemini-flash-worker-agy", variants: false, tier: "B", weight: 0.375 },
    { model: "gemini-3.8-flash", variants: true, tier: "B", weight: 0.375 },
    { model: "gemini-3.5-flash-lite", variants: false, tier: "B", weight: 0.25 },
    { model: "gpt-6-luna", variants: true, tier: "B", weight: 0.05 },
    { model: "codex-auto-review", variants: false, tier: "B", weight: 0.1 },
  ],
} as const;

export function modelCapability(model: string) {
  const id = model.toLowerCase();
  return CAPABILITY_CATALOG.entries.find(({ model, variants }) =>
    id === model || (variants && id.startsWith(`${model}-`)));
}

export function freshInput(tokens: AgentTokens): number {
  return tokens.input + tokens.cacheWrite;
}

export function compareCapability(rows: readonly { model: string; tokens: AgentTokens }[], scale = 1) {
  const counters = () => ({ freshInput: 0, uncachedInput: 0, output: 0 });
  const result = { raw: counters(), tierSA: counters(), solEquivalent: counters(), unmapped: counters() };
  for (const { model, tokens } of rows) {
    const entry = modelCapability(model);
    const add = (bucket: ReturnType<typeof counters>, weight = 1) => {
      bucket.freshInput += freshInput(tokens) * weight;
      bucket.uncachedInput += tokens.input * weight;
      bucket.output += tokens.output * weight;
    };
    add(result.raw);
    if (!entry) add(result.unmapped);
    else {
      if (entry.tier !== "B") add(result.tierSA);
      add(result.solEquivalent, entry.weight);
    }
  }
  for (const bucket of Object.values(result)) {
    bucket.freshInput *= scale;
    bucket.uncachedInput *= scale;
    bucket.output *= scale;
  }
  return result;
}
