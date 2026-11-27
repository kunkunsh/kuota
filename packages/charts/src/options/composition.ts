// Builds the pool, tier, and model composition charts.
import type { PieSeriesOption, SunburstSeriesOption } from "echarts/charts";
import type { ChartReport, ChartBasis, ChartInputs } from "../view-model.js";
import {
  bases,
  compact,
  latestUsage,
  modelPool,
  modelValue,
  poolName,
  providerColor,
} from "../view-model.js";
import { providerNames, providers, theme, tint } from "../theme.js";
import { itemName, itemNumber, tooltip } from "./shared.js";
import type { ChartOption } from "./types.js";

export function ringRows({ report, checkpoints }: ChartInputs) {
  const rows = new Map(latestUsage(report).map((row) => [row.name, row]));
  for (const checkpoint of checkpoints ?? []) {
    if (checkpoint.accountScope || checkpoint.trigger === "epoch_close") continue;
    const name = poolName(checkpoint.provider, checkpoint.pool);
    const at = checkpoint.quotaObservedAt;
    if ((rows.get(name)?.at ?? "") > at) continue;
    rows.set(name, {
      name,
      at,
      provider: checkpoint.provider,
      used: checkpoint.usedPercent,
      ideal: checkpoint.idealUsedPercent,
    });
  }
  return [...rows.values()].sort(
    (a, b) =>
      providers.indexOf(a.provider) - providers.indexOf(b.provider) || a.name.localeCompare(b.name),
  );
}

export function ringsOption(inputs: ChartInputs): ChartOption | null {
  const rows = ringRows(inputs);
  if (rows.length === 0) return null;
  const step = Math.min(23, 82 / rows.length);
  return {
    tooltip: {
      ...tooltip,
      trigger: "item",
      formatter: (p) =>
        Array.isArray(p) ? "" : `${p.seriesName}\n${itemName(p)}: ${itemNumber(p).toFixed(1)}%`,
    },
    series: rows.flatMap((row, i): PieSeriesOption[] => {
      const outer = 94 - i * step;
      const inner = outer - step + 5;
      const data = [
        { name: "Used", value: row.used, itemStyle: { color: providerColor(row.provider) } },
        { name: "Remaining", value: 100 - row.used, itemStyle: { color: theme.track } },
      ];
      const ring: PieSeriesOption = {
        name: row.name,
        type: "pie",
        center: ["50%", "51%"],
        radius: [`${inner}%`, `${outer}%`],
        label: { show: false },
        labelLine: { show: false },
        emphasis: { scale: false },
        itemStyle: { borderColor: theme.surface, borderWidth: 1, borderRadius: 3 },
        data,
      };
      if (row.ideal === null) return [ring];
      const tick = Math.min(99, Math.max(0, row.ideal - 0.5));
      return [
        ring,
        {
          ...ring,
          name: `${row.name} ideal pace`,
          silent: true,
          z: 5,
          itemStyle: { borderWidth: 0 },
          tooltip: { show: false },
          data: [
            { value: tick, itemStyle: { color: "transparent" } },
            { value: 1, itemStyle: { color: theme.text } },
            { value: 99 - tick, itemStyle: { color: "transparent" } },
          ],
        },
      ];
    }),
    graphic: [
      {
        type: "text",
        left: "center",
        top: "48%",
        style: { text: "weekly", fill: theme.text2, fontSize: 11 },
      },
    ],
  };
}

export function shareOption(report: ChartReport): ChartOption | null {
  const totals = providers
    .map((provider) => {
      const value = report.models
        .filter((row) => row.provider === provider)
        .reduce((sum, row) => sum + modelValue(row, "tierSA"), 0);
      return { name: providerNames[provider], value, itemStyle: { color: theme[provider] } };
    })
    .filter(({ value }) => value > 0);
  if (!totals.length) return null;
  const total = totals.reduce((sum, row) => sum + row.value, 0);
  return {
    tooltip: {
      ...tooltip,
      trigger: "item",
      formatter: (param) =>
        `${itemName(param)}\n${compact.format(itemNumber(param))} Tier S+A out · ${((itemNumber(param) * 100) / total).toFixed(1)}%`,
    },
    graphic: [
      {
        type: "text",
        left: "center",
        top: "46%",
        style: { text: compact.format(total), fill: theme.text, fontSize: 19, fontWeight: 600 },
      },
    ],
    series: [
      {
        type: "pie",
        radius: ["45%", "71%"],
        label: { color: theme.text2, formatter: "{b} {d}%" },
        itemStyle: { borderColor: theme.surface, borderWidth: 2, borderRadius: 3 },
        data: totals,
      },
    ],
  };
}

type SunburstNode = NonNullable<SunburstSeriesOption["data"]>[number];
const strengths = { S: 1, A: 0.83, B: 0.57, Unmapped: 0.43 } as const;
export function sunburstOption(report: ChartReport, basis: ChartBasis): ChartOption | null {
  const pools = new Map<string, SunburstNode>();
  for (const model of report.models) {
    const value = modelValue(model, basis);
    if (value <= 0) continue;
    const name = poolName(model.provider, modelPool(model));
    const color = theme[model.provider];
    const tier = model.capabilityTier ?? "Unmapped";
    const pool = pools.get(name) ?? { name, itemStyle: { color }, children: [] };
    const tierName = tier === "Unmapped" ? tier : `Tier ${tier}`;
    const nodes = pool.children!;
    let group = nodes.find((node) => node.name === tierName);
    if (!group) {
      group = { name: tierName, itemStyle: { color: tint(color, strengths[tier]) }, children: [] };
      nodes.push(group);
    }
    group.children!.push({
      name: model.model,
      value,
      itemStyle: { color: tint(color, strengths[tier] * 0.85) },
    });
    pools.set(name, pool);
  }
  if (!pools.size) return null;
  return {
    tooltip: {
      ...tooltip,
      trigger: "item",
      formatter: (param) =>
        `${itemName(param)}\n${compact.format(itemNumber(param))} ${bases[basis].toLowerCase()}`,
    },
    series: [
      {
        type: "sunburst",
        radius: ["13%", "95%"],
        nodeClick: "rootToNode",
        sort: "desc",
        data: [...pools.values()],
        emphasis: { focus: "ancestor" },
        itemStyle: { borderColor: theme.surface, borderWidth: 2, borderRadius: 3 },
        label: { color: theme.text, fontSize: 11, minAngle: 12, overflow: "truncate" },
        levels: [
          { label: { show: false }, itemStyle: { color: theme.raised } },
          {
            r0: "13%",
            r: "34%",
            label: { rotate: "tangential", formatter: (param) => itemName(param).split(" · ")[0] },
          },
          { r0: "34%", r: "52%", label: { rotate: "tangential" } },
          { r0: "52%", r: "95%", label: { rotate: "radial", width: 108 } },
        ],
      },
    ],
  };
}
