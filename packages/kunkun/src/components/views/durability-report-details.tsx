// Renders the report's accessible evidence tables and researched pricing sidecar.
import {
  compact,
  latestWeeklyWindows,
  localDailyTables,
  poolName,
  providerName,
  quotaSources,
  timeFormatter,
  whole,
  type TableData,
  type ComparisonScale,
  resolveTargetMultiplier,
} from "@kuota/charts";
import type { ReactNode } from "react";
import type { DurabilityReportWithInsights } from "@kuota/core";
import { useI18n } from "../../lib/i18n.js";

export function ReportTable({
  data,
  wrapClass = "",
  numeric = false,
}: {
  data: TableData;
  wrapClass?: string;
  numeric?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      className={`qr-table-wrap ${wrapClass}`}
      tabIndex={0}
      role="region"
      aria-label={data.headings.slice(0, 3).join(", ")}
    >
      <table className="qr-table" data-numeric={numeric}>
        <thead>
          <tr>
            {data.headings.map((heading) => (
              <th scope="col" key={heading}>
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.length ? (
            data.rows.map((row, i) => (
              <tr key={i}>
                {row.map((value, j) => (
                  <td key={j}>{value}</td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={data.headings.length}>{t("ui.no_records_in_this_range", "No records in this range.")}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function DailyDetails({ day }: { day: DurabilityReportWithInsights["daily"][number] }) {
  const { t } = useI18n();
  const [models, snapshots] = localDailyTables(day);
  return (
    <section className="qr-section" aria-label={`Daily usage for ${day.date}`} aria-live="polite">
      <h3>
        {day.date} · {whole.format(day.events)} {t("ui.records", "records ·")} {whole.format(day.sessions)} {t("ui.sessions", "sessions")}
      </h3>
      <ReportTable data={models} numeric />
      <h3>{t("ui.quota_snapshots", "Quota snapshots")}</h3>
      <ReportTable data={snapshots} />
    </section>
  );
}

export function ReportDetails({
  report,
  scale = "actual",
}: {
  report: DurabilityReportWithInsights;
  scale?: ComparisonScale;
}) {
  const { t } = useI18n();
  const when = timeFormatter(report.timezone);
  const { benchmarks } = report.capabilityCatalog;
  const scores = new Map<string, { intelligence?: number; coding?: number }>(
    Object.entries(benchmarks.scores),
  );
  const targetMultiplier = resolveTargetMultiplier(scale);
  const rawCounts = (counters: typeof report.capability.raw) =>
    `${compact.format(counters.freshInput)} in · ${compact.format(counters.output)} out`;
  const localUsageColumns = (capability: typeof report.capability) => [
    rawCounts(capability.raw),
    rawCounts(capability.tierSA),
    rawCounts(capability.solEquivalent),
  ];
  const capacity = latestWeeklyWindows(report.windows, true).flatMap((row) => {
    const pool = poolName(row.provider, row.windowId);
    const observed = row.observedInterval.weeklyCapacityCapability;
    const actualTier = row.actualPlanTier ?? report.actualPlanTiers?.[row.provider];
    const actualMultiplier = actualTier?.multiplier ?? 1;
    const factor =
      targetMultiplier !== null
        ? targetMultiplier / (actualMultiplier > 0 ? actualMultiplier : 1)
        : 1;
    const isExtrapolated = targetMultiplier !== null && targetMultiplier !== actualMultiplier;
    const annotation = !isExtrapolated
      ? `Native ${actualMultiplier}x`
      : actualMultiplier > targetMultiplier
        ? `Scaled ${actualMultiplier}x → ${targetMultiplier}x`
        : `Extrapolated from ${actualMultiplier}x → ${targetMultiplier}x`;

    const scaleCounts = (counters: { freshInput: number; output: number }) =>
      `${compact.format(counters.freshInput * factor)} in · ${compact.format(counters.output * factor)} out`;
    const capacityColumns = (capability: typeof report.capability) => [
      scaleCounts(capability.raw),
      scaleCounts(capability.tierSA),
      scaleCounts(capability.solEquivalent),
    ];

    return [
      ...(observed
        ? [
            [
              `${pool} · observed interval`,
              actualTier?.label ?? "Standard",
              annotation,
              ...capacityColumns(observed),
            ],
          ]
        : []),
      ...(row.fullEpoch
        ? [
            [
              `${pool} · full epoch (${row.fullEpoch.basis === "observed-zero-sample" ? "observed" : "inferred"} start)`,
              actualTier?.label ?? "Standard",
              annotation,
              ...capacityColumns(row.fullEpoch.capability),
            ],
          ]
        : []),
    ];
  });
  return (
    <>
      <section className="qr-card qr-section">
        <h2>{t("ui.capability_tiers_sol_equivalent_tokens", "Capability tiers & Sol-equivalent tokens")}</h2>
        <p className="qr-description">
          {t("ui.catalog_v", "Catalog v")}{report.capabilityCatalog.version}{t("ui.fresh_input_includes_uncached_input_and_", ". Fresh input includes uncached input and cache writes. Unmapped models stay in raw totals.")}
        </p>
        <ReportTable
          data={{
            headings: ["Lookback", "Raw", "Tier S+A", "Sol-equivalent"],
            rows: [["Local usage", ...localUsageColumns(report.capability)]],
          }}
          numeric
        />
        <h3>{t("ui.projected_capacity_at_100_of_a_weekly_qu", "Projected capacity at 100% of a weekly quota")}</h3>
        <ReportTable
          data={{
            headings: [
              "Weekly pool / Basis",
              "Subscribed Plan",
              "Basis / Scale",
              "Raw",
              "Tier S+A",
              "Sol-equivalent",
            ],
            rows: capacity,
          }}
          numeric
        />
        {report.actualPlanTiers && Object.keys(report.actualPlanTiers).length > 0 && (
          <details open className="qr-detail">
            <summary>{t("ui.subscribed_plan_tiers_normalization_mult", "Subscribed plan tiers & normalization multipliers")}</summary>
            <ReportTable
              data={{
                headings: ["Provider", "Plan tier", "Multiplier", "Monthly USD", "Source"],
                rows: Object.entries(report.actualPlanTiers).map(([provider, tier]) => [
                  providerName(provider),
                  tier.label,
                  `${tier.multiplier}x`,
                  tier.monthlyUsd != null ? `$${tier.monthlyUsd}` : "—",
                  tier.source,
                ]),
              }}
            />
          </details>
        )}
        <details className="qr-detail">
          <summary>{t("ui.catalog_weights_and_aa_reference", "Catalog weights and AA reference")}</summary>
          <p className="qr-description">
            {benchmarks.label} ·{" "}
            <a href={benchmarks.intelligenceSource}>
              {t("ui.intelligence_v_8fead7", "Intelligence v")}{benchmarks.intelligenceVersion}
            </a>
            {" · "}
            <a href={benchmarks.codingSource}>{t("ui.coding_v_bdfd1d", "Coding v")}{benchmarks.codingVersion}</a>
          </p>
          <ReportTable
            data={{
              headings: ["Model", "Tier", "Sol weight", "AA Intelligence", "AA Coding", "Notes"],
              rows: report.capabilityCatalog.entries.map((entry) => [
                entry.model + (entry.variants ? "*" : ""),
                entry.tier,
                `${entry.weight}×`,
                scores.get(entry.model)?.intelligence ?? "—",
                scores.get(entry.model)?.coding ?? "—",
                "note" in entry ? entry.note : "",
              ]),
            }}
          />
        </details>
        <details className="qr-detail">
          <summary>{t("ui.quota_movement_and_confidence_by_epoch", "Quota movement and confidence by epoch")}</summary>
          <ReportTable
            data={{
              headings: [
                "Pool",
                "Latest observation",
                "Quota movement",
                "Burn / hour",
                "White Pace delta",
                "Unattributed",
                "Confidence",
                "Source",
              ],
              rows: report.windows.map((row) => [
                poolName(row.provider, row.windowId),
                when(row.lastAt),
                delta(row.deltaPoints, " pp"),
                delta(row.burnRatePctPerHour, " pp"),
                delta(row.whitePaceDeltaPoints, " pp"),
                delta(row.foreignBurnPoints, " pp"),
                row.confidence,
                quotaSources[row.source],
              ]),
            }}
          />
        </details>
      </section>
      <section className="qr-card qr-section">
        <h2>{t("ui.where_quota_token_data_comes_from", "Where quota & token data comes from")}</h2>
        <p className="qr-description">
          {t("ui.counts_are_per_source_within_the_selecte", "Counts are per source within the selected lookback. Mirrored data can appear in multiple sources.")}
        </p>
        <ReportTable
          data={{
            headings: ["Provider", "Data", "Local path", "Parser", "Samples", "Latest observation"],
            rows: report.sources.map((row) => [
              providerName(row.provider),
              row.kind,
              row.path,
              row.method,
              whole.format(row.sampleCount),
              row.latestObservationAt ?? "—",
            ]),
          }}
        />
      </section>
      {report.insights && <PricingInsights insights={report.insights} />}
      <p className="qr-caveat">{report.multiMachineCaveat}</p>
    </>
  );
}

const delta = (value: number | null, unit: string) =>
  value === null ? "—" : `${value.toFixed(2)}${unit}`;
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});
const money = (value: number | null | undefined) => (value == null ? "—" : usd.format(value));
function PricingInsights({
  insights,
}: {
  insights: NonNullable<DurabilityReportWithInsights["insights"]>;
}) {
  const { t } = useI18n();
  const source = (url: string) => (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {t("ui.source", "Source")}
    </a>
  );
  return (
    <section className="qr-card qr-section">
      <h2>{t("ui.ai_pricing_equivalent_api_roi_verdict", "AI Pricing, Equivalent API ROI & Verdict")}</h2>
      <p className="qr-description">
        {t("ui.research_sidecar", "Research sidecar ·")} {insights.researchedAt.slice(0, 10)} {t("ui.estimates_use_the_stated_model_mapping_t", "· Estimates use the stated model mapping, time range and billing assumptions.")}
      </p>
      <p>{insights.diagnosis}</p>
      {insights.recommendations.length > 0 && (
        <ul>
          {insights.recommendations.map((text, i) => (
            <li key={i}>{text}</li>
          ))}
        </ul>
      )}
      {insights.estimates.length > 0 && (
        <ReportTable
          data={{
            headings: ["Estimate", "API equivalent", "Subscription", "ROI", "Basis"],
            rows: insights.estimates.map((row) => [
              `${row.label} · ${row.periodFrom.slice(0, 10)} → ${row.periodTo.slice(0, 10)}`,
              money(row.equivalentApiSpendUsd),
              money(row.subscriptionCostUsd),
              delta(row.roiMultiple, "×"),
              row.basis,
            ]),
          }}
        />
      )}
      {insights.tiers.length > 0 && (
        <details open className="qr-detail">
          <summary>{t("ui.subscription_tiers", "Subscription tiers")}</summary>
          <PricingTable
            headings={["Provider", "Tier", "USD / month", "Terms", "Source"]}
            rows={insights.tiers.map((row) => [
              row.provider,
              row.name,
              money(row.monthlyUsd),
              row.terms,
              source(row.sourceUrl),
            ])}
          />
        </details>
      )}
      {insights.prices.length > 0 && (
        <details className="qr-detail">
          <summary>{t("ui.api_token_prices", "API token prices")}</summary>
          <PricingTable
            headings={[
              "Model",
              "Input / 1M",
              "Cache read / 1M",
              "Cache write / 1M",
              "Output / 1M",
              "Source",
            ]}
            rows={insights.prices.map((row) => [
              row.model,
              money(row.inputUsdPerMillion),
              money(row.cacheReadUsdPerMillion),
              money(row.cacheWriteUsdPerMillion),
              money(row.outputUsdPerMillion),
              source(row.sourceUrl),
            ])}
          />
        </details>
      )}
    </section>
  );
}

function PricingTable({ headings, rows }: { headings: string[]; rows: ReactNode[][] }) {
  return (
    <div
      className="qr-table-wrap"
      tabIndex={0}
      role="region"
      aria-label={headings.slice(0, 3).join(", ")}
    >
      <table className="qr-table">
        <thead>
          <tr>
            {headings.map((heading) => (
              <th scope="col" key={heading}>
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
