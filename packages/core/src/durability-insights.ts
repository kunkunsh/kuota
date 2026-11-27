// Validates separately researched pricing and commentary for durability reports.
import { Schema } from "effect";
import { AgentUsageTimestampSchema } from "./agent-usage.js";
import type { DurabilityReport } from "./durability.js";

const Label = Schema.String.pipe(Schema.minLength(1), Schema.maxLength(200));
const Narrative = Schema.String.pipe(Schema.minLength(1), Schema.maxLength(4_000));
const Money = Schema.Number.pipe(Schema.finite(), Schema.nonNegative());
const OptionalMoney = Schema.NullOr(Money);
const HttpsSource = Schema.String.pipe(Schema.maxLength(2048), Schema.filter((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}));

export const DurabilityInsightsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  researchedAt: AgentUsageTimestampSchema,
  prices: Schema.Array(Schema.Struct({
    model: Label,
    inputUsdPerMillion: Money,
    cacheReadUsdPerMillion: OptionalMoney,
    cacheWriteUsdPerMillion: Schema.optional(OptionalMoney),
    outputUsdPerMillion: Money,
    sourceUrl: HttpsSource,
  })).pipe(Schema.maxItems(200)),
  tiers: Schema.Array(Schema.Struct({
    provider: Label, name: Label, monthlyUsd: OptionalMoney,
    terms: Narrative, sourceUrl: HttpsSource,
  })).pipe(Schema.maxItems(40)),
  estimates: Schema.Array(Schema.Struct({
    label: Label, periodFrom: AgentUsageTimestampSchema, periodTo: AgentUsageTimestampSchema,
    equivalentApiSpendUsd: Money, subscriptionCostUsd: OptionalMoney, roiMultiple: OptionalMoney,
    basis: Narrative,
  }).pipe(Schema.filter((value) => Date.parse(value.periodTo) > Date.parse(value.periodFrom))))
    .pipe(Schema.maxItems(40)),
  diagnosis: Narrative,
  recommendations: Schema.Array(Narrative).pipe(Schema.maxItems(20)),
});

export type DurabilityInsights = Schema.Schema.Type<typeof DurabilityInsightsSchema>;
export type DurabilityReportWithInsights = DurabilityReport & { insights: DurabilityInsights | null };

const decode = Schema.decodeUnknownOption(DurabilityInsightsSchema, { onExcessProperty: "error" });

export function decodeDurabilityInsights(value: unknown): DurabilityInsights | null {
  const result = decode(value);
  return result._tag === "Some" ? result.value : null;
}
