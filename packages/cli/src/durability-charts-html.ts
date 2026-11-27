// Composes shared chart options with server-rendered SVG and text tables.
import {
  bases,
  cardIds,
  cards,
  chartBases,
  chartFor,
  comparisonScaleList,
  comparisonScales,
  driftBases,
  driftLevels,
  driftPoolName,
  initialChartState,
  mixDecomposition,
  tableFor,
  unplotted,
  usageTiles,
  type CardId,
  type ChartInputs,
  type TableData,
} from "@kuota/charts";
import { offlineScript, renderChartSvg } from "@kuota/charts/offline";
import type { DurabilityReportWithInsights } from "@kuota/core";

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export const escape = (value: string) =>
  value.replace(/[&<>"']/g, (character) => entities[character]!);

export function reportTable(table: TableData, attributes = ""): string {
  return `<table class="qr-table"><thead><tr>${table.headings.map((heading) => `<th scope="col">${escape(heading)}</th>`).join("")}</tr></thead>
    <tbody ${attributes}>${
      table.rows.length
        ? table.rows
            .map(
              (row) =>
                `<tr>${row.map((value) => `<td>${escape(String(value))}</td>`).join("")}</tr>`,
            )
            .join("")
        : `<tr><td colspan="${table.headings.length}">No records in this range.</td></tr>`
    }</tbody></table>`;
}

const controlClass = "qr-button";
export function offlineControls(inputs: ChartInputs): string {
  return `<div class="qr-controls" aria-label="Report filters" data-qr-interactive hidden>
    <div role="group" aria-label="Token basis" class="qr-segment">${chartBases
      .map(
        (basis) =>
          `<button type="button" class="${controlClass}" data-chart-basis="${basis}" aria-pressed="${basis === "sol"}">${bases[basis]}</button>`,
      )
      .join("")}</div>
    <div role="group" aria-label="Comparison scale" class="qr-segment"><span class="qr-label">Scale:</span>${comparisonScaleList
      .map(
        (scale) =>
          `<button type="button" class="${controlClass}" data-chart-scale="${scale}" aria-pressed="${scale === "actual"}">${comparisonScales[scale]}</button>`,
      )
      .join("")}</div>
    <button type="button" class="${controlClass}" data-chart-decals aria-pressed="false">Pattern fills</button>
  </div>${
    inputs.drift?.pools.length
      ? `<div class="qr-verdicts" aria-label="Capacity verdicts">${inputs.drift.pools
          .map((row) => {
            const level = driftLevels[row.level];
            const label = driftPoolName(row);
            return `<a href="#chart-card-drift" class="qr-verdict" data-drift-pool="${escape(label)}" data-level="${row.level}">
      <span data-provider="${row.provider}">${escape(label)}</span><strong><i aria-hidden="true">${level.icon}</i> ${level.label}</strong><small>${escape(row.verdict)}</small></a>`;
          })
          .join("")}</div>`
      : ""
  }`;
}

export function offlineKpis(report: DurabilityReportWithInsights): string {
  return `<section class="qr-kpis" aria-label="Local token and quota totals">${usageTiles(report)
    .map(
      (row) =>
        `<div class="qr-kpi"><span>${row.title}</span><strong>${row.value}</strong><small>${row.detail}</small></div>`,
    )
    .join("")}</section>`;
}

export function offlineCharts(inputs: ChartInputs, dailyDetails: string): string {
  const state = initialChartState(inputs);
  const filterOptions = [...new Set((inputs.drift?.pools ?? []).map(driftPoolName))];
  const extraControls = (id: CardId) => {
    if (id === "drift" && filterOptions.length)
      return `<div class="qr-chart-action" data-qr-interactive hidden>
      <label>Basis <select data-drift-basis>${Object.entries(driftBases)
        .map(([key, value]) => `<option value="${key}">${value}</option>`)
        .join("")}</select></label>
      <label>Pool <select data-drift-filter><option value="">All pools</option>${filterOptions.map((label) => `<option>${escape(label)}</option>`).join("")}</select></label>
      </div>`;
    if (id === "storage" && inputs.storage)
      return `<div class="qr-chart-action" data-qr-interactive hidden><button type="button" class="${controlClass}" data-tree-reset>Reset view</button></div>`;
    if (id === "radar")
      return `<div class="qr-chart-action" data-qr-interactive hidden>
      <label>Comparison scale <select data-radar-scale>${comparisonScaleList
        .map((scale) => `<option value="${scale}">${comparisonScales[scale]}</option>`)
        .join("")}</select></label>
      </div>`;
    if (id === "daily" && state.date)
      return `<div class="qr-chart-action" data-qr-interactive hidden>
      <label>Date <select data-day-select>${inputs.report.daily
        .map(
          (row) =>
            `<option ${row.date === state.date ? "selected" : ""}>${escape(row.date)}</option>`,
        )
        .join(
          "",
        )}</select></label> <a href="#daily-explorer">Daily model and quota tables</a></div>`;
    return "";
  };
  const variants = { 5: " qr-card--small", 7: " qr-card--large", 12: "" } as const;
  const charts = cardIds
    .map((id) => {
      const card = cards[id];
      const data = tableFor(id, inputs, state);
      const option = chartFor(id, inputs, state);
      const svg = option ? renderChartSvg(option, card.weight < 7 ? 470 : 780, card.height) : "";
      return `<section class="qr-card${id === "drift" ? " qr-card--wide" : variants[card.weight]}" id="chart-card-${id}"
      aria-labelledby="chart-title-${id}">
      <h2 id="chart-title-${id}">${escape(card.title)}</h2><p class="qr-description">${escape(card.description)}</p>
      ${id === "drift" && inputs.drift ? `<p class="qr-description">±${inputs.drift.thresholds.warnPct}% warning band · −${inputs.drift.thresholds.alertPct}% alert line</p>` : ""}
      ${extraControls(id)}
      <div class="qr-chart" style="--qr-height:${card.height}px" role="img" aria-label="${escape(card.description)}" data-qr-chart="${id}" ${svg ? "" : "hidden"}>${svg}</div>
      <p class="qr-empty" data-chart-empty ${svg ? "hidden" : ""}>${escape(unplotted[id])}</p>
      <details class="qr-detail"><summary>${escape(card.table)}</summary><div class="qr-table-wrap">${reportTable(data, "data-chart-table")}</div></details>
      ${id === "daily" ? dailyDetails : ""}
    </section>${
      id === "drift"
        ? `<section class="qr-card qr-card--sidebar"><h2>Why a raw drop is not always shrinkage</h2>
      <p class="qr-description">Week-over-week movement on the three capacity bases. A warning requires consistent Sol-equivalent and Tier S+A declines.</p>
      <div class="qr-table-wrap qr-mix-table">${reportTable(mixDecomposition(inputs.drift))}</div></section>`
        : ""
    }`;
    })
    .join("");
  return `<div class="qr-grid">${charts}</div>`;
}

export function offlineRuntime(inputs: ChartInputs): { hash: string; html: string } {
  // The escaped data has no script semantics, including provider model and path fields.
  const payload = JSON.stringify(inputs).replaceAll("<", "\\u003c");
  const script = offlineScript();
  return {
    hash: script.sha256,
    html: `<script type="application/json" id="kuota-report">${payload}</script><script>${script.source}</script>`,
  };
}
