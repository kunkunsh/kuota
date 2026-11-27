// Renders the same self-contained report for the Drive export and Web App.
import type { AgentTokens, DurabilityReportWithInsights } from "@kuota/core";
import { capabilitySection, durabilityEvidenceStyles, provenanceSection, resetSection } from "./durability-evidence-html.js";

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: string) => value.replace(/[&<>"']/g, (character) => entities[character]!);
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const span = (value: number | null, suffix: string) => value === null ? "—" : `${value.toFixed(2)}${suffix}`;
const money = (value: number | null | undefined) => value == null ? "—" : usd.format(value);
const NAMES: Record<string, string> = { codex: "Codex", claude: "Claude", antigravity: "Antigravity" };
const name = (provider: string) => NAMES[provider] ?? provider;
const when = (iso: string, zone: string) => new Intl.DateTimeFormat("en-GB", {
  timeZone: zone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(iso));
const work = (tokens: AgentTokens) => tokens.input + tokens.cacheWrite + tokens.output;
const buckets = (tokens: AgentTokens | null) => tokens
  ? `${compact.format(tokens.input)} in · ${compact.format(tokens.cacheRead)} cached · ${compact.format(tokens.output)} out${tokens.cacheWrite ? ` · ${compact.format(tokens.cacheWrite)} cache write` : ""}`
  : "—";

const styles = `
:root{color-scheme:dark;--bg:#0c1017;--panel:#111822;--line:#253241;--ink:#e7eef8;--muted:#9eb0c5;--cyan:#70e1e5;--violet:#b0a1fd;--gold:#ffd594}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 system-ui,sans-serif}
main{width:min(100%,1260px);margin:auto;padding:32px clamp(16px,4vw,48px) 52px}h1,h2,h3,p{margin:0}h1{font-size:clamp(31px,5vw,54px);line-height:1.06;letter-spacing:-.048em;font-weight:630;margin:8px 0 12px}h2{font-size:20px;letter-spacing:-.025em}h3{font-size:15px}a{color:var(--cyan)}a:focus-visible,summary:focus-visible{outline:2px solid var(--cyan);outline-offset:4px}
.hero{padding:28px 0 25px;border-top:1px solid #38505c;background:radial-gradient(ellipse at top right,#152d37 0%,transparent 56%)}.meta,small,.muted{color:var(--muted)}.meta,.kicker,th{font:11px/1.45 ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase}.kicker{color:var(--cyan)}.hero p{max-width:76ch;color:var(--muted)}.tiles,.grid,.mini{display:grid;gap:12px}.tiles{grid-template-columns:repeat(4,minmax(0,1fr));margin-bottom:16px}.grid{grid-template-columns:minmax(0,1.24fr) minmax(0,1fr);margin-bottom:16px}.mini{grid-template-columns:repeat(4,minmax(0,1fr));margin:15px 0}.panel,.tile,details{background:var(--panel);border:1px solid var(--line);border-radius:12px}.panel,.tile{padding:17px 18px;min-width:0}.tile strong{display:block;font:600 clamp(23px,3vw,38px)/1.3 ui-monospace,monospace;letter-spacing:-.07em}.tile:first-child strong{color:var(--cyan)}.section{margin-top:24px}.section>p,.panel>p{margin:4px 0 12px}.chart{width:100%;height:auto;display:block;margin-top:12px;overflow:visible}.chart text{fill:var(--muted);font:12px ui-monospace,monospace}.axis{stroke:var(--line)}.daily-bar{fill:#3d858f}.chart a:hover rect,.chart a:focus rect{fill:var(--cyan)}.chart a:focus text{fill:var(--ink)}.chart-scroll{overflow-x:auto;margin-top:10px}.chart-scroll .chart{margin-top:0}.day-detail{display:none;scroll-margin-top:12px}.day-detail:target,.day-default{display:block}.day-explorer:has(.day-detail:target) .day-default:not(:target){display:none}.day-detail h3{margin-top:14px}.daily-list{max-height:25rem;overflow:auto}.daily-list thead{position:sticky;top:0;background:var(--panel)}.track{height:5px;background:var(--line);border-radius:8px;margin-top:5px}.mix-bar{height:100%;display:block;background:var(--violet);border-radius:8px}.mix-row{padding:7px 0}.row{display:flex;justify-content:space-between;gap:8px}.row span:first-child{overflow-wrap:anywhere}.num{font-variant-numeric:tabular-nums;white-space:nowrap}.pill{color:var(--gold);font:11px ui-monospace,monospace;text-transform:uppercase}details{margin:8px 0;padding:10px 16px}summary{cursor:pointer;color:var(--ink);padding:4px 0}summary strong{margin-right:8px}.mini strong{display:block}.table{overflow:auto}table{border-collapse:collapse;width:100%;text-align:left}td,th{padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}td:first-child,th:first-child{padding-left:0}th{color:var(--muted)}tr:target{background:#213c45}.caveat{padding:12px 14px;margin:17px 0;border-left:2px solid var(--gold);color:var(--muted);background:#171b23}ul{padding-left:20px}
@media(max-width:760px){.tiles,.mini{grid-template-columns:repeat(2,minmax(0,1fr))}.grid{grid-template-columns:minmax(0,1fr)}}
`;

function dailyChart(report: DurabilityReportWithInsights): string {
  const days = report.daily;
  if (!days.length) return '<p class="muted">No token records in this range.</p>';
  const max = Math.max(1, ...days.map(({ totals }) => work(totals)));
  const width = Math.max(520, 20 + days.length * 16);
  const step = (width - 20) / days.length;
  const bars = days.map(({ date, totals }, index) => {
    const height = 136 * work(totals) / max;
    const x = 10 + step * index;
    const label = `${date}: ${compact.format(work(totals))} tokens excluding cache reads`;
    const showDate = days.length <= 10 || index % (width > 520 ? 6 : Math.ceil(days.length / 8)) === 0;
    return `<a href="#day-${escape(date)}" aria-label="${escape(label)}"><title>${escape(label)}</title>
      <rect class="daily-bar" x="${x + 2}" y="${149 - height}" width="${step - 5}" height="${Math.max(1, height)}" rx="3"/>
      ${showDate ? `<text x="${x + step / 2}" y="171" text-anchor="middle">${escape(date.slice(5))}</text>` : ""}
      </a>`;
  }).join("");
  return `<div class="chart-scroll" tabindex="0" aria-label="Scrollable daily chart"><svg class="chart" style="min-width:${width > 520 ? width : 0}px" viewBox="0 0 ${width} 180" aria-label="Daily local tokens, excluding cache reads">
    <path class="axis" d="M10 149H${width - 10} M10 80H${width - 10}" fill="none"/>${bars}</svg></div>`;
}

function mixRows(models: DurabilityReportWithInsights["models"], limit: number): string {
  return models.slice(0, limit).map((row) => `<div class="mix-row">
    <div class="row"><span>${escape(row.model)} <small>${escape(name(row.provider))}</small></span>
    <span class="num">${(row.modelMixShare * 100).toFixed(1)}%</span></div>
    <div class="track"><span class="mix-bar" style="width:${row.modelMixShare * 100}%"></span></div></div>`).join("");
}

function quotaChart(window: DurabilityReportWithInsights["windows"][number], zone: string): string {
  const first = window.timeline[0];
  const last = window.timeline.at(-1);
  if (!first || !last || first.at === last.at) return "";
  const start = Date.parse(first.at);
  const spanMs = Date.parse(last.at) - start;
  // Draw the entire series and provide sampled, keyboard-focusable points.
  const coordinate = (point: typeof first) => [
    44 + 612 * (Date.parse(point.at) - start) / spanMs, 116 - point.usedPercent * 1.04,
  ];
  const interval = Math.max(1, Math.ceil(window.timeline.length / 16));
  const series = window.timeline.map((point) => coordinate(point).join(",")).join(" ");
  const points = window.timeline.filter((_, index) => index % interval === 0 || index === window.timeline.length - 1)
    .map((point) => {
      const [x, y] = coordinate(point);
      const label = `${when(point.at, zone)} · ${point.usedPercent.toFixed(2)}% used`;
      return `<circle tabindex="0" cx="${x}" cy="${y}" r="4" fill="#70e1e5" aria-label="${escape(label)}"><title>${escape(label)}</title></circle>`;
    }).join("");
  return `<svg class="chart" viewBox="0 0 680 140" aria-label="Account quota used over time">
    <path class="axis" d="M44 12H656 M44 64H656 M44 116H656" fill="none"/>
    <text x="0" y="16">100%</text><text x="9" y="68">50%</text><text x="18" y="120">0%</text>
    <polyline points="${series}" fill="none" stroke="#70e1e5" stroke-width="2"/>${points}
    <text x="44" y="136">${escape(when(first.at, zone))}</text>
    <text x="656" y="136" text-anchor="end">${escape(when(last.at, zone))}</text>
  </svg>`;
}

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
    <th>Output</th><th>Reasoning</th><th>Turns</th><th>Sessions</th></tr></thead><tbody>${row.models.map((model) =>
      `<tr><td><small>${escape(name(model.provider))}</small><br>${escape(model.model)}</td>
      ${[model.uncachedInput, model.cacheRead, model.cacheCreate, model.output, model.reasoning, model.turns, model.sessions]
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
  return `<section class="day-explorer" aria-label="Usage history explorer">${detail}</section>`;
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

export function renderDurabilityHtml(report: DurabilityReportWithInsights, options: { embedded?: boolean } = {}): string {
  const { totals, timezone } = report;
  const view = { escape, name, when, compact, exact, source: (key: keyof typeof QUOTA_SOURCES) => QUOTA_SOURCES[key] };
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
      <div><small>White Pace delta</small><strong>${span(w.whitePaceDeltaPoints, " pp")}</strong></div>
      <div><small>Confidence</small><strong>${w.confidence === "none" ? "Insufficient" : w.confidence}</strong></div>
    </div>
    <p><small>Local tokens / 1 pp</small><br>${buckets(w.tokensPer1Pct)}</p>
    <p><small>Projected local tokens / 100% weekly window</small><br>${buckets(w.projectedWeeklyTokens)}</p>
    ${quotaChart(w, timezone)}${mixRows(w.models, 8)}</details>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>Kuota · Subscription Durability &amp; ROI</title><style>${styles}${durabilityEvidenceStyles}${options.embedded ? "main{padding-top:16px}" : ""}</style></head>
    <body><main><header class="hero"><div class="kicker">Kuota / Subscription analysis</div>
    <h1>Durability &amp; ROI</h1><p class="meta">${report.days === "all" ? "All available history" : `${report.days}-day lookback`} · ${escape(when(report.from, timezone))} – ${escape(when(report.generatedAt, timezone))} · ${escape(timezone)}</p>
      <nav class="report-nav" aria-label="Report sections">
      ${report.resetTimelines.length ? '<a href="#quota-resets">Quota resets</a>' : ""}<a href="#capability">Capability comparison</a>
      ${report.sources.length ? '<a href="#sources">Data sources</a>' : ""}</nav></header>
    <div class="tiles">
      <div class="tile"><small>Uncached input</small><strong>${compact.format(totals.input)}</strong><small>${compact.format(report.events)} local usage records</small></div>
      <div class="tile"><small>Cache reads</small><strong>${compact.format(totals.cacheRead)}</strong><small>${compact.format(totals.cacheWrite)} cache writes</small></div>
      <div class="tile"><small>Output</small><strong>${compact.format(totals.output)}</strong><small>${compact.format(totals.reasoning)} reasoning included</small></div>
      <div class="tile"><small>Aligned quota epochs</small><strong>${measured.length}</strong><small>of ${report.windows.length} observed</small></div>
    </div>
    <div class="grid"><section class="panel"><h2>Daily local tokens</h2><p class="muted">Uncached input, cache writes and output. Select a bar to open that day.</p>${dailyChart(report)}</section>
      <section class="panel"><h2>Model mix</h2><p class="muted">Share of local tokens excluding cache reads</p>${mixRows(report.models, 5) || '<p class="muted">No local usage in this range.</p>'}</section></div>
    ${resetSection(report, view)}
    ${capabilitySection(report, view)}
    ${provenanceSection(report, view)}
    ${dailyExplorer(report)}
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
    </section></main></body></html>`;
}
