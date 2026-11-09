/**
 * Portable contracts and local-time usage rollups for coding-agent activity.
 * Host-specific file discovery, parsing, and persistence belong to `@kuota/agent-usage`.
 */
import { Schema } from "effect";

export const AGENT_PROVIDER_IDS = ["codex", "claude", "copilot", "opencode"] as const;
export const AGENT_USAGE_PERIODS = ["today", "week", "month"] as const;
export const AGENT_SOURCE_STATES = ["disabled", "empty", "ok", "partial", "unavailable", "error"] as const;
export const AGENT_COST_BASES = ["api_estimate", "reported", "unavailable"] as const;
export const AGENT_SOURCE_ERROR_CODES = [
  "READ_FAILED",
  "INVALID_DATA",
  "UNSUPPORTED_SCHEMA",
  "STORE_ERROR",
] as const;

export type AgentProviderId = (typeof AGENT_PROVIDER_IDS)[number];
export type AgentUsagePeriod = (typeof AGENT_USAGE_PERIODS)[number];
export type AgentSourceState = (typeof AGENT_SOURCE_STATES)[number];
export type AgentCostBasis = (typeof AGENT_COST_BASES)[number];
export type AgentSourceErrorCode = (typeof AGENT_SOURCE_ERROR_CODES)[number];

const MAX_COUNT = 1_000_000_000_000;
const MAX_MODEL_LENGTH = 128;
const MAX_PROJECT_LENGTH = 120;

export const AgentUsageTimestampSchema = Schema.String.pipe(
  Schema.filter(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) &&
        Number.isFinite(Date.parse(value)) || "must be a UTC ISO timestamp",
  ),
);

export const AgentUsageCountSchema = Schema.Number.pipe(
  Schema.filter(
    (value) =>
      Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT ||
        `must be an integer between 0 and ${MAX_COUNT}`,
  ),
);

const MoneySchema = Schema.Number.pipe(
  Schema.filter((value) => Number.isFinite(value) && value >= 0 || "must be a finite nonnegative amount"),
);

export const AgentUsageOpaqueIdSchema = Schema.String.pipe(
  Schema.filter((value) => /^[0-9a-f]{64}$/.test(value) || "must be a SHA-256 identifier"),
);

export const AgentModelIdSchema = Schema.String.pipe(
  Schema.filter(
    (value) =>
      value.length > 0 &&
        value.length <= MAX_MODEL_LENGTH &&
        /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(value) ||
        `must be a model identifier of at most ${MAX_MODEL_LENGTH} characters`,
  ),
);

export const AgentProjectBasenameSchema = Schema.String.pipe(
  Schema.filter(
    (value) =>
      value.length <= MAX_PROJECT_LENGTH &&
        !/[\\/\u0000-\u001f\u007f]/.test(value) ||
        `must be a project basename of at most ${MAX_PROJECT_LENGTH} characters`,
  ),
);

const SharePercentSchema = Schema.Number.pipe(
  Schema.filter((value) => Number.isFinite(value) && value >= 0 && value <= 100 || "must be between 0 and 100"),
);

export const AgentProviderIdSchema = Schema.Literal(...AGENT_PROVIDER_IDS);
export const AgentUsagePeriodSchema = Schema.Literal(...AGENT_USAGE_PERIODS);
export const AgentSourceStateSchema = Schema.Literal(...AGENT_SOURCE_STATES);
export const AgentCostBasisSchema = Schema.Literal(...AGENT_COST_BASES);
export const AgentSourceErrorCodeSchema = Schema.Literal(...AGENT_SOURCE_ERROR_CODES);

export const AgentTokensSchema = Schema.Struct({
  input: AgentUsageCountSchema,
  cacheWrite: AgentUsageCountSchema,
  cacheRead: AgentUsageCountSchema,
  output: AgentUsageCountSchema,
  reasoning: AgentUsageCountSchema,
});
export type AgentTokens = Schema.Schema.Type<typeof AgentTokensSchema>;

export const AgentUsageRecordSchema = Schema.Struct({
  id: AgentUsageOpaqueIdSchema,
  provider: AgentProviderIdSchema,
  occurredAt: AgentUsageTimestampSchema,
  sessionKey: AgentUsageOpaqueIdSchema,
  model: AgentModelIdSchema,
  project: AgentProjectBasenameSchema,
  tokens: AgentTokensSchema,
  costUsd: Schema.NullOr(MoneySchema),
  costBasis: AgentCostBasisSchema,
}).pipe(
  Schema.filter(
    (record) =>
      (record.costBasis === "unavailable") === (record.costUsd === null) ||
        "costUsd must be null exactly when costBasis is unavailable",
  ),
);
export type AgentUsageRecord = Schema.Schema.Type<typeof AgentUsageRecordSchema>;

export const AgentLiveSessionSchema = Schema.Struct({
  id: AgentUsageOpaqueIdSchema,
  provider: AgentProviderIdSchema,
  startedAt: AgentUsageTimestampSchema,
  lastActivityAt: AgentUsageTimestampSchema,
  model: AgentModelIdSchema,
  project: AgentProjectBasenameSchema,
  tokens: AgentTokensSchema,
  estimatedUsd: Schema.NullOr(MoneySchema),
  reportedUsd: Schema.NullOr(MoneySchema),
  unpricedRecords: AgentUsageCountSchema,
});
export type AgentLiveSession = Schema.Schema.Type<typeof AgentLiveSessionSchema>;

export const AgentUsageTotalsSchema = Schema.Struct({
  tokens: AgentTokensSchema,
  estimatedUsd: Schema.NullOr(MoneySchema),
  reportedUsd: Schema.NullOr(MoneySchema),
  unpricedRecords: AgentUsageCountSchema,
  recordCount: AgentUsageCountSchema,
});
export type AgentUsageTotals = Schema.Schema.Type<typeof AgentUsageTotalsSchema>;

export const AgentUsageShareSchema = Schema.Struct({
  id: Schema.String.pipe(Schema.maxLength(260)),
  name: Schema.String.pipe(Schema.maxLength(MAX_MODEL_LENGTH)),
  provider: Schema.NullOr(AgentProviderIdSchema),
  sharePercent: SharePercentSchema,
  totals: AgentUsageTotalsSchema,
});
export type AgentUsageShare = Schema.Schema.Type<typeof AgentUsageShareSchema>;

export const AgentUsageSourceStatusSchema = Schema.Struct({
  provider: AgentProviderIdSchema,
  state: AgentSourceStateSchema,
  checkedAt: Schema.NullOr(AgentUsageTimestampSchema),
  errorCode: Schema.NullOr(AgentSourceErrorCodeSchema),
  invalidRecords: AgentUsageCountSchema,
});
export type AgentUsageSourceStatus = Schema.Schema.Type<typeof AgentUsageSourceStatusSchema>;

export const AgentPeriodSummarySchema = Schema.Struct({
  fromAt: AgentUsageTimestampSchema,
  toAt: AgentUsageTimestampSchema,
  totals: AgentUsageTotalsSchema,
  providers: Schema.Array(AgentUsageShareSchema),
  models: Schema.Array(AgentUsageShareSchema),
  projects: Schema.Array(AgentUsageShareSchema),
});
export type AgentPeriodSummary = Schema.Schema.Type<typeof AgentPeriodSummarySchema>;

const AgentProviderTotalsSchema = Schema.Struct({
  codex: Schema.optional(AgentUsageTotalsSchema),
  claude: Schema.optional(AgentUsageTotalsSchema),
  copilot: Schema.optional(AgentUsageTotalsSchema),
  opencode: Schema.optional(AgentUsageTotalsSchema),
});

export const AgentUsageBucketSchema = Schema.Struct({
  startAt: AgentUsageTimestampSchema,
  totals: AgentUsageTotalsSchema,
  providers: AgentProviderTotalsSchema,
});
export type AgentUsageBucket = Schema.Schema.Type<typeof AgentUsageBucketSchema>;

const summaryFields = {
  periods: Schema.Struct({
    today: AgentPeriodSummarySchema,
    week: AgentPeriodSummarySchema,
    month: AgentPeriodSummarySchema,
  }),
  days: Schema.Array(AgentUsageBucketSchema),
  hours: Schema.Array(AgentUsageBucketSchema),
} as const;

export const AgentUsageSummarySchema = Schema.Struct(summaryFields);
export type AgentUsageSummary = Schema.Schema.Type<typeof AgentUsageSummarySchema>;

export const AgentUsageSnapshotV1Schema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  generatedAt: AgentUsageTimestampSchema,
  trackingEnabled: Schema.Boolean,
  sources: Schema.Array(AgentUsageSourceStatusSchema),
  live: Schema.Array(AgentLiveSessionSchema),
  ...summaryFields,
  historyFrom: Schema.NullOr(AgentUsageTimestampSchema),
});
export type AgentUsageSnapshotV1 = Schema.Schema.Type<typeof AgentUsageSnapshotV1Schema>;

/** Strict decoder shared by the HTTP and desktop IPC snapshot boundaries. */
export const decodeAgentUsageSnapshotV1 = Schema.decodeUnknownEither(
  AgentUsageSnapshotV1Schema,
  { onExcessProperty: "error" },
);

const TOKENS_PER_RECORD = (tokens: AgentTokens): number =>
  tokens.input + tokens.cacheWrite + tokens.cacheRead + tokens.output;

function emptyTokens(): AgentTokens {
  return { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0 };
}

function emptyTotals(): AgentUsageTotals {
  return {
    tokens: emptyTokens(),
    estimatedUsd: null,
    reportedUsd: null,
    unpricedRecords: 0,
    recordCount: 0,
  };
}

function addRecord(totals: AgentUsageTotals, record: AgentUsageRecord): AgentUsageTotals {
  const unpriced = record.costUsd === null || record.costBasis === "unavailable";
  return {
    tokens: {
      input: totals.tokens.input + record.tokens.input,
      cacheWrite: totals.tokens.cacheWrite + record.tokens.cacheWrite,
      cacheRead: totals.tokens.cacheRead + record.tokens.cacheRead,
      output: totals.tokens.output + record.tokens.output,
      reasoning: totals.tokens.reasoning + record.tokens.reasoning,
    },
    estimatedUsd:
      record.costBasis === "api_estimate" && record.costUsd !== null
        ? (totals.estimatedUsd ?? 0) + record.costUsd
        : totals.estimatedUsd,
    reportedUsd:
      record.costBasis === "reported" && record.costUsd !== null
        ? (totals.reportedUsd ?? 0) + record.costUsd
        : totals.reportedUsd,
    unpricedRecords: totals.unpricedRecords + (unpriced ? 1 : 0),
    recordCount: totals.recordCount + 1,
  };
}

function dateStart(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate());
}

type ShareAccumulator = Map<string, Omit<AgentUsageShare, "sharePercent">>;

function addShare(
  groups: ShareAccumulator,
  key: string,
  name: string,
  provider: AgentProviderId | null,
  record: AgentUsageRecord,
): void {
  const previous = groups.get(key);
  groups.set(key, {
    id: key,
    name: previous?.name ?? name,
    provider: previous?.provider ?? provider,
    totals: addRecord(previous?.totals ?? emptyTotals(), record),
  });
}

function finishShares(groups: ShareAccumulator, denominator: AgentUsageTotals): AgentUsageShare[] {
  const denominatorTokens = TOKENS_PER_RECORD(denominator.tokens);
  return [...groups.values()]
    .map((share) => {
      const tokens = TOKENS_PER_RECORD(share.totals.tokens);
      return {
        ...share,
        sharePercent:
          denominatorTokens > 0 ? Math.round((tokens / denominatorTokens) * 10_000) / 100 : 0,
      };
    })
    .sort(
      (left, right) =>
        TOKENS_PER_RECORD(right.totals.tokens) - TOKENS_PER_RECORD(left.totals.tokens) ||
        left.id.localeCompare(right.id),
    );
}

function periodSummary(
  records: readonly AgentUsageRecord[],
  start: Date,
  end: Date,
): AgentPeriodSummary {
  let totals = emptyTotals();
  const providers: ShareAccumulator = new Map();
  const models: ShareAccumulator = new Map();
  const projects: ShareAccumulator = new Map();

  for (const record of records) {
    totals = addRecord(totals, record);
    addShare(providers, record.provider, record.provider, record.provider, record);
    addShare(models, `${record.provider}:${record.model}`, record.model, record.provider, record);
    if (record.project.length > 0) {
      addShare(projects, record.project, record.project, null, record);
    }
  }

  return {
    fromAt: start.toISOString(),
    toAt: end.toISOString(),
    totals,
    providers: finishShares(providers, totals),
    models: finishShares(models, totals),
    projects: finishShares(projects, totals),
  };
}

function bucket(records: readonly AgentUsageRecord[], start: Date, end: Date): AgentUsageBucket {
  let totals = emptyTotals();
  const providers: Partial<Record<AgentProviderId, AgentUsageTotals>> = {};

  for (const record of records) {
    totals = addRecord(totals, record);
    const providerTotals = providers[record.provider] ?? emptyTotals();
    providers[record.provider] = addRecord(providerTotals, record);
  }

  return { startAt: start.toISOString(), totals, providers };
}

/** Builds fixed recent periods and local-time buckets from already validated records. */
export function summarizeAgentUsage(
  records: readonly AgentUsageRecord[],
  now: Date,
): AgentUsageSummary {
  const nowMs = now.getTime();
  const today = dateStart(now);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29);

  const dayStarts: Date[] = [];
  const dayEnds: Date[] = [];
  const dayIndexByKey = new Map<string, number>();
  for (let offset = 90; offset >= 0; offset -= 1) {
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
    dayIndexByKey.set(`${start.getFullYear()}-${start.getMonth()}-${start.getDate()}`, dayStarts.length);
    dayStarts.push(start);
    dayEnds.push(end);
  }

  const hourStarts: Date[] = [];
  const hourEnds: Date[] = [];
  const hourIndexByStart = new Map<number, number>();
  for (let startMs = today.getTime(); startMs < tomorrow.getTime(); startMs += 3_600_000) {
    const start = new Date(startMs);
    const end = new Date(Math.min(startMs + 3_600_000, tomorrow.getTime()));
    hourIndexByStart.set(startMs, hourStarts.length);
    hourStarts.push(start);
    hourEnds.push(end);
  }

  const dayRecords: AgentUsageRecord[][] = Array.from({ length: dayStarts.length }, () => []);
  const hourRecords: AgentUsageRecord[][] = Array.from({ length: hourStarts.length }, () => []);
  const todayRecords: AgentUsageRecord[] = [];
  const weekRecords: AgentUsageRecord[] = [];
  const monthRecords: AgentUsageRecord[] = [];
  const todayStartMs = today.getTime();
  const weekStartMs = weekStart.getTime();
  const monthStartMs = monthStart.getTime();
  const tomorrowMs = tomorrow.getTime();

  for (const record of records) {
    const occurredAt = Date.parse(record.occurredAt);
    if (!Number.isFinite(occurredAt) || occurredAt > nowMs || occurredAt >= tomorrowMs) continue;
    const date = new Date(occurredAt);
    const dayIndex = dayIndexByKey.get(`${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`);
    if (dayIndex !== undefined) dayRecords[dayIndex]?.push(record);
    const hourStartMs = occurredAt - (
      date.getMinutes() * 60_000 + date.getSeconds() * 1_000 + date.getMilliseconds()
    );
    const hourIndex = hourIndexByStart.get(hourStartMs);
    if (hourIndex !== undefined) hourRecords[hourIndex]?.push(record);
    if (occurredAt >= todayStartMs) todayRecords.push(record);
    if (occurredAt >= weekStartMs) weekRecords.push(record);
    if (occurredAt >= monthStartMs) monthRecords.push(record);
  }

  const days = dayStarts.map((start, index) => bucket(dayRecords[index] ?? [], start, dayEnds[index] ?? start));
  const hours = hourStarts.map((start, index) => bucket(hourRecords[index] ?? [], start, hourEnds[index] ?? start));

  return {
    periods: {
      today: periodSummary(todayRecords, today, tomorrow),
      week: periodSummary(weekRecords, weekStart, tomorrow),
      month: periodSummary(monthRecords, monthStart, tomorrow),
    },
    days,
    hours,
  };
}
