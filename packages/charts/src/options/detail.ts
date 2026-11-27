// Builds the daily, storage, and capability-comparison charts.
import type { SessionStorageReport } from "@kuota/core";
import { providers, providerNames, theme, tint } from "../theme.js";
import {
  bases,
  modelValue,
  latestWeeklyWindows,
  poolName,
  providerColor,
  compact,
  resolveTargetMultiplier,
  normalizeWeeklyCapacity,
  type ComparisonScale,
  type ChartBasis,
  type ChartInputs,
  type ChartReport,
} from "../view-model.js";
import type { ChartOption } from "./types.js";
import { axis, itemName, itemNumber, legend, tooltip } from "./shared.js";

export function dailyOption(
  report: ChartReport,
  basis: ChartBasis,
  selected: string | null,
): ChartOption | null {
  if (
    !report.daily.length ||
    !report.daily.some((day) => day.models.some((row) => modelValue(row, basis) > 0))
  )
    return null;
  const zoom = report.daily.length > 25;
  return {
    grid: { left: 52, right: 18, top: 32, bottom: zoom ? 49 : 27 },
    legend,
    tooltip: { ...tooltip, trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: {
      ...axis,
      type: "category",
      axisLabel: { ...axis.axisLabel, formatter: (date: string) => date.slice(5) },
      data: report.daily.map((day) => day.date),
    },
    yAxis: {
      ...axis,
      type: "value",
      axisLabel: { ...axis.axisLabel, formatter: (value: number) => compact.format(value) },
    },
    dataZoom: zoom
      ? [
          { type: "inside", zoomOnMouseWheel: "ctrl", moveOnMouseWheel: false },
          {
            type: "slider",
            height: 13,
            bottom: 5,
            borderColor: theme.axis,
            backgroundColor: theme.bg,
            showDetail: false,
          },
        ]
      : [],
    series: providers.map((provider) => ({
      type: "bar",
      name: providerNames[provider],
      stack: "daily",
      barMaxWidth: 23,
      itemStyle: {
        color: theme[provider],
        borderColor: theme.surface,
        borderWidth: 1,
        borderRadius: 2,
      },
      emphasis: { focus: "series" },
      data: report.daily.map((day) => ({
        value: day.models
          .filter((row) => row.provider === provider)
          .reduce((sum, row) => sum + modelValue(row, basis), 0),
        itemStyle: { opacity: selected === null || selected === day.date ? 1 : 0.57 },
      })),
    })),
  };
}

export function bytes(value: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const unit =
    value < 1024 ? 0 : Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** unit).toLocaleString("en-US", { maximumFractionDigits: 1 })} ${units[unit]}`;
}

const categories = { session: 1, workspace: 0.83, mixed: 0.67, support: 0.52 } as const;
export const categoryNames = {
  session: "Session logs",
  workspace: "Worktrees",
  mixed: "Mixed data",
  support: "Support data",
};

export function storageOption(
  storage: SessionStorageReport | null | undefined,
): ChartOption | null {
  const data = (storage?.providers ?? [])
    .filter((row) => row.allocatedBytes > 0)
    .map((row) => ({
      name: providerNames[row.provider],
      value: row.allocatedBytes,
      itemStyle: { color: theme[row.provider] },
      children: row.groups
        .filter((group) => group.allocatedBytes > 0)
        .map((group) => ({
          name: group.pathHint
            .replace(/^~\//, "")
            .replace("Library/Application Support/", "App Support/"),
          value: group.allocatedBytes,
          itemStyle: { color: tint(theme[row.provider], categories[group.category]) },
        })),
    }));
  if (!data.length) return null;
  return {
    tooltip: {
      ...tooltip,
      trigger: "item",
      formatter: (param) => `${itemName(param)}\n${bytes(itemNumber(param))} allocated`,
    },
    series: [
      {
        type: "treemap",
        roam: false,
        nodeClick: "zoomToNode",
        data,
        left: 0,
        right: 0,
        top: 5,
        bottom: 20,
        breadcrumb: {
          show: true,
          height: 19,
          bottom: 0,
          itemStyle: {
            color: theme.raised,
            borderColor: theme.axis,
            textStyle: { color: theme.text },
          },
        },
        label: {
          color: theme.text,
          fontSize: 11,
          overflow: "truncate",
          formatter: (param) => `${itemName(param)}\n${bytes(itemNumber(param))}`,
        },
        upperLabel: { show: true, height: 23, color: theme.text, fontWeight: 600 },
        itemStyle: { gapWidth: 2, borderColor: theme.surface, borderWidth: 2 },
        levels: [
          { itemStyle: { borderWidth: 1, gapWidth: 2 } },
          {
            upperLabel: { show: true, height: 21 },
            itemStyle: { borderColor: theme.surface, borderWidth: 2, gapWidth: 2 },
          },
        ],
      },
    ],
  };
}

export const radarAxes = [
  { name: "Tier S+A out", key: "tierSA" },
  { name: "Sol-eq out", key: "sol" },
  { name: "Fresh input", key: "fresh" },
  { name: "Cache reads", key: "cache" },
  { name: "Headroom", key: "headroom" },
  { name: "Consistency", key: "consistency" },
] as const;

export function radarRows({ report, drift }: ChartInputs, scale: ComparisonScale = "actual") {
  const targetMultiplier = resolveTargetMultiplier(scale);
  return latestWeeklyWindows(report.windows, true).flatMap((row) => {
    const estimate = row.fullEpoch?.capability ?? row.observedInterval.weeklyCapacityCapability;
    const tokens = row.fullEpoch?.projectedWeeklyTokens ?? row.projectedWeeklyTokens;
    if (estimate === null || tokens === null) return [];
    const wow =
      drift?.pools.find(
        (pool) =>
          pool.provider === row.provider && pool.pool === row.windowId && !pool.accountScope,
      )?.weekOverWeek?.solEqPct ?? null;

    const actualMultiplier = row.actualPlanTier?.multiplier ?? 1;
    const normalized = normalizeWeeklyCapacity(
      {
        freshInput: estimate.raw.freshInput,
        output: estimate.raw.output,
        tierSAOutput: estimate.tierSA.output,
        solEqOutput: estimate.solEquivalent.output,
        cacheRead: tokens.cacheRead,
      },
      actualMultiplier,
      targetMultiplier,
    );

    return [
      {
        name: poolName(row.provider, row.windowId),
        color: providerColor(row.provider),
        provider: row.provider,
        windowId: row.windowId,
        tierSA: normalized.tierSAOutput,
        sol: normalized.solEqOutput,
        fresh: normalized.freshInput,
        cache: normalized.cacheRead ?? 0,
        headroom: 100 - row.usedPercent,
        consistency: wow === null ? null : Math.max(0, 100 - Math.abs(wow)),
        actualMultiplier: normalized.actualMultiplier,
        targetMultiplier: normalized.targetMultiplier,
        scaleFactor: normalized.scaleFactor,
        isExtrapolated: normalized.isExtrapolated,
        annotation: normalized.annotation,
        actualPlanTier: row.actualPlanTier,
      },
    ];
  });
}

export function radarOption(
  inputs: ChartInputs,
  scale: ComparisonScale = "actual",
): ChartOption | null {
  const rows = radarRows(inputs, scale);
  if (!rows.length) return null;
  const axes = radarAxes.filter(({ key }) => rows.every((row) => row[key] !== null));
  const max = axes.map(({ key }) => Math.max(1, ...rows.map((row) => row[key] ?? 0)));
  return {
    legend: {
      ...legend,
      top: undefined,
      bottom: 0,
      formatter: (name: string) => {
        const row = rows.find((r) => r.name === name);
        if (!row) return name;
        return row.isExtrapolated ? `${name} [${row.annotation}]` : `${name} [Native]`;
      },
    },
    tooltip: {
      ...tooltip,
      trigger: "item",
      formatter: (p) => {
        const row = rows.find((candidate) => candidate.name === itemName(p));
        if (!row) return "";
        const badge = row.isExtrapolated
          ? `⚡ ${row.annotation} (extrapolated)`
          : `✓ ${row.annotation} (measured native)`;
        return [
          `${row.name} · ${badge}`,
          ...axes.map(({ key, name }) => `${name}: ${compact.format(row[key] ?? 0)}`),
        ].join("\n");
      },
    },
    radar: {
      center: ["50%", "46%"],
      radius: "59%",
      indicator: axes.map(({ name }) => ({ name, max: 100 })),
      axisName: { color: theme.text2, fontSize: 11 },
      splitNumber: 4,
      splitArea: { show: false },
      splitLine: { lineStyle: { color: theme.grid } },
      axisLine: { lineStyle: { color: theme.axis } },
    },
    series: [
      {
        type: "radar",
        data: rows.map((row) => {
          const isExtrapolated = row.isExtrapolated;
          return {
            name: row.name,
            value: axes.map(({ key }, i) => ((row[key] ?? 0) / max[i]!) * 100),
            symbol: "circle",
            symbolSize: isExtrapolated ? 7 : 5,
            lineStyle: {
              width: 2,
              type: isExtrapolated ? "dashed" : "solid",
              color: row.color,
            },
            itemStyle: isExtrapolated
              ? {
                  color: theme.surface,
                  borderColor: row.color,
                  borderWidth: 2,
                }
              : {
                  color: row.color,
                },
            areaStyle: {
              color: row.color,
              opacity: isExtrapolated ? 0.05 : 0.14,
            },
          };
        }),
      },
    ],
  };
}
