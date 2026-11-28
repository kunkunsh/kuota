// Renders the self-contained, offline Drive export.
import type { CreditRecord, AgentTokens, DurabilityReportWithInsights } from "@kuota/core";
import { creditsHtml, reportStyle, type ChartInputs } from "@kuota/charts";
import { capabilitySection, durabilityEvidenceStyles, provenanceSection } from "./durability-evidence-html.js";
import { escape, offlineCharts, offlineControls, offlineKpis, offlineRuntime } from "./durability-charts-html.js";

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const span = (value: number | null, suffix: string) => value === null ? "—" : `${value.toFixed(2)}${suffix}`;
const money = (value: number | null | undefined) => value == null ? "—" : usd.format(value);
const NAMES: Record<string, string> = { codex: "Codex", claude: "Claude", antigravity: "Antigravity" };
const name = (provider: string) => NAMES[provider] ?? provider;
const when = (iso: string, zone: string) => new Intl.DateTimeFormat("en-GB", {
  timeZone: zone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(iso));
const buckets = (tokens: AgentTokens | null) => tokens
  ? `${compact.format(tokens.input)} in · ${compact.format(tokens.cacheRead)} cached · ${compact.format(tokens.output)} out${tokens.cacheWrite ? ` · ${compact.format(tokens.cacheWrite)} cache write` : ""}`
  : "—";

const styles = `
*{box-sizing:border-box}body{margin:0}
.kuota-report .meta,.kuota-report small,.kuota-report .muted{color:var(--q-report-text2)}
.mini{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin:15px 0}
.panel,.section details{background:var(--q-report-surface);border:1px solid var(--q-report-track);border-radius:12px}
.panel{padding:16px;min-width:0}.section{margin-top:18px}.section>p,.panel>p{margin:6px 0 12px}
.day-detail{display:none;scroll-margin-top:12px}.day-detail:target,.day-default{display:block}
.day-explorer:has(.day-detail:target) .day-default:not(:target){display:none}
.day-detail h3{margin-top:14px}.daily-list{max-height:25rem;overflow:auto}
.daily-list thead{position:sticky;top:0;background:var(--q-report-surface)}
.row{display:flex;justify-content:space-between;gap:8px}.num{font-variant-numeric:tabular-nums;white-space:nowrap}
.pill{color:var(--q-report-text2);font:11px ui-monospace,monospace;text-transform:uppercase}
.section details{margin:8px 0;padding:10px 16px}.section summary{cursor:pointer;padding:4px 0}.section summary strong{margin-right:8px}
.mini strong{display:block}.table{overflow:auto}.table table{border-collapse:collapse;width:100%;text-align:left}
.table td,.table th{padding:8px 10px;border-bottom:1px solid var(--q-report-track);vertical-align:top}
.table td:first-child,.table th:first-child{padding-left:0}.table th{color:var(--q-report-text2)}
.caveat{padding:12px 14px;margin:17px 0;border-left:2px solid var(--q-report-axis);color:var(--q-report-text2);background:var(--q-report-surface)}
ul{padding-left:20px}
@media(max-width:760px){.mini{grid-template-columns:repeat(2,minmax(0,1fr))}}
`;

const exact = new Intl.NumberFormat("en-US");
const QUOTA_SOURCES = { journal: "Kuota quota journal", "codex-session": "Codex session", "codex-archive": "Codex archive", "claude-desktop": "Claude Desktop history" };

function dailyExplorer(report: DurabilityReportWithInsights): string {
  const latest = report.daily.at(-1)?.date;
  if (!latest) return "";
  const detail = report.daily.map((row) => `<article class="panel section day-detail${row.date === latest ? " day-default" : ""}" id="day-${escape(row.date)}" tabindex="-1">
    <div class="row"><h2>${escape(row.date)} · Daily usage</h2><a href="#daily-totals">All dates</a></div>
    <p class="muted">${exact.format(row.events)} usage records · ${exact.format(row.sessions)} sessions · ${escape(report.timezone)}</p>
    <h3>Model breakdown</h3>
    ${row.models.length ? `<div class="table"><table><thead><tr><th>Provider / Model</th><th>Uncached input</th><th>Cache read</th><th>Cache write</th>
    <th>Fresh input</th><th>Output</th><th>Reasoning</th><th>Turns</th><th>Sessions</th></tr></thead><tbody>${row.models.map((model) =>
      `<tr><td><small>${escape(name(model.provider))}</small><br>${escape(model.model)}</td>
      ${[model.uncachedInput, model.cacheRead, model.cacheCreate, model.uncachedInput + model.cacheCreate, model.output, model.reasoning, model.turns, model.sessions]
        .map((value) => `<td class="num">${exact.format(value)}</td>`).join("")}</tr>`,
    ).join("")}</tbody></table></div>` : '<p class="muted">No local token records on this date.</p>'}
    <h3>Quota snapshots</h3>
    ${row.quotaSnapshots.length ? `<div class="table"><table><thead><tr><th>Provider / Window</th><th>Used</th><th>Observed</th><th>Reset</th><th>Source / Scope</th></tr></thead><tbody>
    ${row.quotaSnapshots.map((snapshot) => `<tr><td>${escape(name(snapshot.provider))} · ${escape(snapshot.windowId)}</td>
      <td class="num">${span(snapshot.usedPercent, "%")}</td><td>${escape(when(snapshot.at, report.timezone))}</td>
      <td>${snapshot.resetAt ? escape(when(snapshot.resetAt, report.timezone)) : "—"}</td>
      <td>${QUOTA_SOURCES[snapshot.source]}
      ${snapshot.scopedAccount ? " · separate account" : ""}${snapshot.foreignDevice ? " · other device" : ""}
      ${snapshot.unverifiedScope ? " · scope unverified" : ""}</td></tr>`).join("")}</tbody></table></div>`
      : '<p class="muted">No quota snapshots recorded on this date.</p>'}
    </article>`).join("");
  return `<section class="day-explorer" id="daily-explorer" aria-label="Usage history explorer">${detail}</section>`;
}

function dailyTotals(report: DurabilityReportWithInsights): string {
  if (!report.daily.length) return "";
  return `<section class="panel section" id="daily-totals"><h2>Daily totals</h2><p class="muted">Choose a date to see its model usage and quota snapshots.</p>
    <div class="table daily-list"><table><thead><tr><th>Local day</th><th>Uncached input</th><th>Cache read</th><th>Cache write</th><th>Output</th><th>Records</th><th>Sessions</th></tr></thead><tbody>
    ${[...report.daily].reverse().map((row) => `<tr><td><a href="#day-${escape(row.date)}">${escape(row.date)}</a></td><td>${compact.format(row.totals.input)}</td>
    <td>${compact.format(row.totals.cacheRead)}</td><td>${compact.format(row.totals.cacheWrite)}</td>
    <td>${compact.format(row.totals.output)}</td><td>${row.events}</td><td>${row.sessions}</td></tr>`).join("")}</tbody></table></div></section>`;
}

function insightsSection(report: DurabilityReportWithInsights): string {
  const insights = report.insights;
  if (!insights) return "";
  const source = (url: string) => `<a rel="noopener noreferrer" href="${escape(url)}" target="_blank">Source</a>`;
  return `<section class="panel section"><h2>AI Pricing, Equivalent API ROI &amp; Verdict</h2>
    <p class="muted">Research sidecar · ${escape(insights.researchedAt.slice(0, 10))} · Estimates use the stated model mapping, time range and billing assumptions.</p>
    <p>${escape(insights.diagnosis)}</p>
    ${insights.recommendations.length ? `<ul>${insights.recommendations.map((item) => `<li>${escape(item)}</li>`).join("")}</ul>` : ""}
    ${insights.estimates.length ? `<div class="table"><table><thead><tr><th>Estimate</th><th>API equivalent</th><th>Subscription</th><th>ROI</th><th>Basis</th></tr></thead><tbody>
      ${insights.estimates.map((row) => `<tr><td>${escape(row.label)}<br><small>${escape(row.periodFrom.slice(0, 10))} → ${escape(row.periodTo.slice(0, 10))}</small></td>
      <td>${money(row.equivalentApiSpendUsd)}</td><td>${money(row.subscriptionCostUsd)}</td>
      <td>${span(row.roiMultiple, "×")}</td><td>${escape(row.basis)}</td></tr>`).join("")}</tbody></table></div>` : ""}
    ${insights.tiers.length ? `<details open><summary>Subscription tiers</summary><div class="table"><table><thead><tr><th>Provider / Tier</th><th>USD / month</th><th>Terms</th><th>Source</th></tr></thead><tbody>
      ${insights.tiers.map((row) => `<tr><td>${escape(row.provider)} · ${escape(row.name)}</td><td>${money(row.monthlyUsd)}</td><td>${escape(row.terms)}</td><td>${source(row.sourceUrl)}</td></tr>`).join("")}</tbody></table></div></details>` : ""}
    ${insights.prices.length ? `<details><summary>API token prices</summary><div class="table"><table><thead><tr><th>Model</th><th>Input / 1M</th><th>Cache read / 1M</th><th>Cache write / 1M</th><th>Output / 1M</th><th>Source</th></tr></thead><tbody>
      ${insights.prices.map((row) => `<tr><td>${escape(row.model)}</td><td>${money(row.inputUsdPerMillion)}</td><td>${money(row.cacheReadUsdPerMillion)}</td>
      <td>${money(row.cacheWriteUsdPerMillion)}</td><td>${money(row.outputUsdPerMillion)}</td><td>${source(row.sourceUrl)}</td></tr>`).join("")}</tbody></table></div></details>` : ""}
  </section>`;
}

export function renderDurabilityHtml(report: DurabilityReportWithInsights,
  options: Omit<ChartInputs, "report"> & { archiveMonth?: string; closedArchiveMonth?: string; credits?: readonly CreditRecord[] } = {}): string {
  const { timezone } = report;
  const inputs: ChartInputs = { report: {
    timezone, from: report.from, generatedAt: report.generatedAt, daily: report.daily, models: report.models,
    windows: report.windows, resetTimelines: report.resetTimelines, actualPlanTiers: report.actualPlanTiers,
  }, checkpoints: options.checkpoints, drift: options.drift, storage: options.storage };
  const runtime = offlineRuntime(inputs);
  const view = { escape, name, when, compact, exact };
  const measured = report.windows.filter((window) => window.tokensPer1Pct !== null);
  const firstMeasured = measured[0];
  const windows = report.windows.map((w) => `<details${w === firstMeasured ? " open" : ""}>
    <summary><strong>${escape(name(w.provider))} · ${escape(w.windowId)}</strong>
    <span class="pill">${w.confidence === "none" ? "Unpaired" : `${w.confidence} confidence`}</span>
    <small> · ${span(w.usedPercent, "% used")} · ${escape(when(w.lastAt, timezone))}</small></summary>
    <p class="muted">${QUOTA_SOURCES[w.source]} · ${w.sampleCount} observations ·
    ${w.pairedEvents} aligned local records${w.ignoredRegressions ? ` · ${w.ignoredRegressions} lower readings skipped` : ""}
    ${w.resetAt ? ` · resets ${escape(when(w.resetAt, timezone))}` : ""}
    ${w.scopedAccount ? " · separate account scope" : ""}
    ${w.foreignDevice ? " · quota sampled by another device" : ""}
    ${w.unverifiedScope ? " · transcript account differs from the journal default or cannot be verified" : ""}
    ${w.ambiguousOverlap ? " · overlapping quota series prevent attribution" : ""}
    ${w.ambiguousFullEpoch ? " · competing epochs prevent full-epoch attribution" : ""}</p>
    <div class="mini">
      <div><small>Usage movement</small><strong>${span(w.deltaPoints, " pp")}</strong></div>
      <div><small>Burn rate</small><strong>${span(w.burnRatePctPerHour, " pp/h")}</strong></div>
      <div><small>Unattributed</small><strong>${span(w.foreignBurnPoints, " pp")}</strong></div>
      <div><small>White Pace delta</small><strong>${span(w.whitePaceDeltaPoints, " pp")}</strong></div>
      <div><small>Confidence</small><strong>${w.confidence === "none" ? "Insufficient" : w.confidence}</strong></div>
    </div>
    <p><small>Local tokens / 1 pp</small><br>${buckets(w.tokensPer1Pct)}</p>
    <p><small>Projected local tokens / 100% weekly window</small><br>${buckets(w.projectedWeeklyTokens)}</p>
    </details>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${runtime.hash}'; img-src data:; base-uri 'none'; form-action 'none'">
    ${options.closedArchiveMonth ? `<meta name="kuota-closed-archive-month" content="${escape(options.closedArchiveMonth)}">` : ""}
    <title>Kuota · Subscription Durability &amp; ROI</title><style>${styles}${durabilityEvidenceStyles}${reportStyle}</style></head>
    <body class="kuota-report"><main class="kuota-report__content">
    <header class="qr-top"><div><div class="qr-kicker">Kuota · Subscription analysis</div>
    <h1>Durability &amp; ROI</h1><p class="qr-sub">${report.days === "all" ? "All available history" : `${report.days}-day lookback`} · ${escape(when(report.from, timezone))} – ${escape(when(report.generatedAt, timezone))} · ${escape(timezone)}</p>
      ${options.archiveMonth ? `<p class="qr-sub">Daily archive for ${escape(options.archiveMonth)}. Summary and reset charts use the lookback above.</p>` : ""}
      <nav class="report-nav" aria-label="Report sections">
      <a href="#chart-card-sawtooth">Quota resets</a><a href="#capability">Capability comparison</a>
      ${report.sources.length ? '<a href="#sources">Data sources</a>' : ""}</nav></div></header>
    ${offlineControls(inputs)}
    ${offlineKpis(report)}
    ${offlineCharts(inputs, dailyExplorer(report))}
    ${creditsHtml(options.credits ?? [])}
    ${capabilitySection(report, view)}
    ${provenanceSection(report, view)}
    <div class="caveat">${escape(report.multiMachineCaveat)}</div>
    <section class="section"><h2>Quota movement &amp; capacity</h2><p class="muted">White Pace compares account usage with elapsed time at the last observation. A positive delta means usage is ahead of pace.</p>
      ${windows || '<p class="muted">No usable quota snapshots in this range. Local token totals are shown above when available.</p>'}</section>
    ${insightsSection(report)}
    ${dailyTotals(report)}
    ${report.models.length ? `<section class="panel section"><h2>Model breakdown</h2><div class="table"><table><thead><tr><th>Model</th><th>Provider</th><th>Mix</th><th>Tier / Weight</th><th>Local tokens</th></tr></thead><tbody>
    ${report.models.map((row) => `<tr><td>${escape(row.model)}</td><td>${escape(name(row.provider))}</td>
    <td>${span(row.modelMixShare * 100, "%")}</td><td>${row.capabilityTier ?? "—"}${row.solWeight === null ? "" : ` · ${row.solWeight}×`}</td><td>${buckets(row.tokens)}</td></tr>`).join("")}</tbody></table></div></section>` : ""}
    <section class="section"><h2>Data coverage</h2>
    ${report.coverage.map((row) => `<p class="muted">${escape(name(row.provider))} · ${row.filesScanned} files · ${row.readFailures} read issues · ${row.invalidLines} invalid records${row.mixedCodexFiles ? ` · ${row.mixedCodexFiles} mixed-format files (cumulative coverage only)` : ""}</p>`).join("")}
    ${report.invalidHistoryLines ? `<p class="muted">${report.invalidHistoryLines} invalid quota journal lines skipped.</p>` : ""}
    </section></main>${runtime.html}</body></html>`;
}
