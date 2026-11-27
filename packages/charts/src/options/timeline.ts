// Builds the capacity trend and quota reset charts from measured history.
import type { LineSeriesOption } from "echarts/charts";
import type { CapacityDriftPool } from "@kuota/core";
import {
  compact,
  poolName,
  preferredTimelines,
  providerColor,
  quotaSources,
  resetName,
  resetSource,
  timeFormatter,
  type ChartInputs,
  type ChartReport,
} from "../view-model.js";
import { theme } from "../theme.js";
import { axis, itemName, legend, tooltip, values } from "./shared.js";
import type { ChartOption } from "./types.js";

export const driftBases = {
  index: "Sol-equivalent",
  tierSAIndex: "Tier S+A",
  rawIndex: "Raw output",
  usdIndex: "API equivalent",
} as const;
export type DriftChartBasis = keyof typeof driftBases;

export const driftPoolName = (row: CapacityDriftPool): string =>
  poolName(row.provider, row.pool) + (row.accountScope ? " · separate account" : "");

export function driftOption(
  { drift, report }: ChartInputs,
  basis: DriftChartBasis,
  filter: string,
): ChartOption | null {
  if (!drift) return null;
  const rows = drift.pools.filter((row) => !filter || driftPoolName(row) === filter);
  if (!rows.some(({ points }) => points.some((point) => point[basis] !== null))) return null;
  const fmt = timeFormatter(report.timezone);
  const { warnPct, alertPct, minConfidence } = drift.thresholds;
  return {
    grid: { left: 47, right: 108, top: 32, bottom: 31 },
    legend,
    tooltip: {
      ...tooltip,
      trigger: "item",
      formatter: (param) => {
        const coordinate = values(param);
        if (!coordinate || Array.isArray(param)) return "";
        const row = rows[param.seriesIndex ?? -1];
        const point = row?.points[param.dataIndex];
        if (!point) return "";
        return `${param.seriesName}\n${fmt(coordinate[0])} · index ${coordinate[1].toFixed(1)} · ${point.currentEpoch ? "Current epoch" : "Prior epoch"}\nConfidence ${Math.round(point.confidence * 100)}% · ${point.solEqOutput === null ? "—" : compact.format(point.solEqOutput)} Sol-eq out`;
      },
    },
    xAxis: {
      ...axis,
      type: "time",
      axisLabel: { ...axis.axisLabel, formatter: "{MMM} {d}" },
      splitLine: { show: false },
    },
    yAxis: {
      ...axis,
      type: "value",
      min: ({ min }) => Math.min(100 - alertPct - 10, Math.floor(min / 10) * 10),
      max: ({ max }) => Math.max(100 + warnPct + 10, Math.ceil(max / 10) * 10),
    },
    series: rows.map((row, i): LineSeriesOption => {
      const color = providerColor(row.provider);
      return {
        name: driftPoolName(row),
        type: "line",
        symbolSize: 7,
        lineStyle: { width: 2, color },
        itemStyle: { color },
        emphasis: { focus: "series" },
        data: row.points.map((point) => ({
          value: [Date.parse(point.checkpointAt), point[basis]],
          itemStyle: {
            color: point.confidence >= minConfidence ? color : theme.surface,
            borderColor: color,
            borderWidth: 2,
          },
        })),
        endLabel: {
          show: true,
          formatter: (param) => {
            const coordinate = values(param);
            return coordinate
              ? `${row.provider === "antigravity" ? row.pool.split(".")[0] : row.provider} ${Math.round(coordinate[1])}`
              : "";
          },
          color: theme.text2,
          fontSize: 11,
          distance: 6,
        },
        labelLayout: { moveOverlap: "shiftY" },
        markLine:
          i === 0
            ? {
                silent: true,
                symbol: "none",
                label: { show: false },
                data: [
                  { yAxis: 100, lineStyle: { color: theme.axis, type: "solid" } },
                  { yAxis: 100 - alertPct, lineStyle: { color: theme.crit, type: "dashed" } },
                ],
              }
            : undefined,
        markArea:
          i === 0
            ? {
                silent: true,
                itemStyle: { color: "rgba(238,241,246,0.055)" },
                data: [[{ yAxis: 100 - warnPct }, { yAxis: 100 + warnPct }]],
              }
            : undefined,
      };
    }),
  };
}

type Point = [number, number | null];
const GAP = 24 * 3_600_000;

export function sawtoothOption(report: ChartReport): ChartOption | null {
  const timelines = preferredTimelines(report);
  if (timelines.length === 0) return null;
  const fmt = timeFormatter(report.timezone);
  const names = timelines.map((row) => poolName(row.provider, row.windowId));
  const series = timelines.flatMap((timeline, i): LineSeriesOption[] => {
    const color = providerColor(timeline.provider);
    const name = names[i]!;
    const observed: Point[] = [];
    const inferred: Point[] = [];
    for (const trace of timeline.traces) {
      const first = trace[0];
      if (!first) continue;
      const t = Date.parse(first.at);
      const last = observed.at(-1);
      const reset = timeline.resets
        .filter((event) => event.at <= first.at && Date.parse(event.at) > (last?.[0] ?? -Infinity))
        .at(-1);
      if (last) observed.push([t, null]);
      if (reset && reset.at !== first.at && reset.kind !== "overlapping") {
        inferred.push(
          [Date.parse(reset.at), reset.afterRemaining],
          [t, first.remainingPercent],
          [t, null],
        );
      }
      for (const point of trace) {
        const at = Date.parse(point.at);
        const previous = observed.at(-1);
        if (previous && previous[1] !== null && at - previous[0] > GAP) {
          observed.push([at, null]);
          inferred.push(previous, [at, point.remainingPercent], [at, null]);
        }
        observed.push([at, point.remainingPercent]);
      }
    }
    const resets = timeline.resets.filter((reset) => reset.kind !== "overlapping");
    const overlaps = timeline.resets.filter((reset) => reset.kind === "overlapping");
    return [
      {
        name,
        type: "line",
        showSymbol: observed.length < 100,
        symbolSize: 5,
        data: observed,
        itemStyle: { color },
        lineStyle: { width: 2, color },
        emphasis: { focus: "series" },
        markLine: {
          symbol: "none",
          animation: false,
          label: { show: false },
          tooltip: { ...tooltip, formatter: (param) => itemName(param) },
          data: resets.map((reset) => ({
            name: `${resetName(reset.kind)} · ${reset.at}\n${reset.beforeRemaining === null ? "Unknown" : reset.beforeRemaining + "%"} → ${reset.afterRemaining}% remaining\n${resetSource(reset.source)}`,
            xAxis: Date.parse(reset.at),
            lineStyle: { color, type: "dashed", opacity: 0.65 },
          })),
        },
        markPoint: {
          label: { show: false },
          tooltip: { ...tooltip, formatter: (param) => itemName(param) },
          data: [
            ...resets.map((r) => ({
              name: `${resetName(r.kind)} · ${r.at}\n${r.afterRemaining}% remaining · ${resetSource(r.source)}`,
              coord: [Date.parse(r.at), r.afterRemaining],
              symbol: r.kind === "standard" ? "triangle" : "diamond",
              symbolSize: 10,
              itemStyle: { color },
            })),
            ...overlaps.map((r) => ({
              name: `Overlapping epoch · ${r.at}\n${r.afterRemaining}% remaining · ${resetSource(r.source)}`,
              coord: [Date.parse(r.at), r.afterRemaining],
              symbol: "diamond",
              symbolSize: 11,
              itemStyle: { color: theme.surface, borderColor: color, borderWidth: 2 },
            })),
            ...(timeline.foreignBurn ?? []).map((r) => ({
              name: `Quota moved without matching local usage · ${r.to}\n${r.points.toFixed(1)} pp · ${r.afterRemaining}% remaining\nInterval start ${r.from}`,
              coord: [Date.parse(r.to), r.afterRemaining],
              symbol: "emptyCircle",
              symbolSize: 10,
              itemStyle: { color },
            })),
          ],
        },
      },
      {
        name,
        type: "line",
        showSymbol: false,
        silent: true,
        lineStyle: { width: 1.6, color, type: "dashed", opacity: 0.75 },
        data: inferred,
        tooltip: { show: false },
      },
      {
        name,
        type: "line",
        showSymbol: false,
        silent: true,
        lineStyle: { width: 2, color },
        data: resets.flatMap((r): Point[] =>
          r.beforeRemaining === null
            ? []
            : [
                [Date.parse(r.at), r.beforeRemaining],
                [Date.parse(r.at), r.afterRemaining],
                [Date.parse(r.at), null],
              ],
        ),
        tooltip: { show: false },
      },
    ];
  });
  return {
    grid: { left: 47, right: 19, top: 36, bottom: 57 },
    legend: { ...legend, data: names },
    tooltip: {
      ...tooltip,
      trigger: "axis",
      formatter: (params) =>
        (Array.isArray(params) ? params : [params])
          .flatMap((param) => {
            const pair = values(param);
            const timeline = timelines[Math.floor((param.seriesIndex ?? -1) / 3)];
            return !pair || !timeline
              ? []
              : [
                  `${param.seriesName}: ${pair[1].toFixed(1)}% remaining\n${fmt(pair[0])} · ${new Date(pair[0]).toISOString()}\n${quotaSources[timeline.source]}`,
                ];
          })
          .join("\n"),
    },
    xAxis: {
      ...axis,
      type: "time",
      min: Date.parse(report.from),
      max: Date.parse(report.generatedAt),
      axisLabel: { ...axis.axisLabel, formatter: "{MMM} {d}" },
      splitLine: { show: false },
    },
    yAxis: {
      ...axis,
      type: "value",
      min: 0,
      max: 100,
      interval: 25,
      axisLabel: { ...axis.axisLabel, formatter: "{value}%" },
    },
    dataZoom: [
      { type: "inside", filterMode: "none", zoomOnMouseWheel: "ctrl", moveOnMouseWheel: false },
      {
        type: "slider",
        filterMode: "none",
        height: 18,
        bottom: 7,
        borderColor: theme.axis,
        backgroundColor: theme.bg,
        fillerColor: "rgba(116,129,238,.2)",
        handleStyle: { color: theme.text2 },
        textStyle: { color: theme.text2 },
        brushSelect: false,
      },
    ],
    series,
  };
}
