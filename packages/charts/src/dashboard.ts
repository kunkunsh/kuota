// Shares chart cards, fallback table data and report controls across both hosts.
import {
  driftOption,
  driftPoolName,
  sawtoothOption,
  type DriftChartBasis,
} from "./options/timeline.js";
import { ringRows, ringsOption, shareOption, sunburstOption } from "./options/composition.js";
import {
  bytes,
  categoryNames,
  dailyOption,
  radarAxes,
  radarOption,
  radarRows,
  storageOption,
} from "./options/detail.js";
import { accessible } from "./options/shared.js";
import type { ChartOption } from "./options/types.js";
import {
  bases,
  compact,
  modelPool,
  modelValue,
  percent,
  poolName,
  providerName,
  quotaSources,
  resetName,
  resetSource,
  whole,
  type ChartBasis,
  type ChartInputs,
  type ComparisonScale,
} from "./view-model.js";
import { providers } from "./theme.js";

export const cards = {
  drift: {
    title: "Weekly capacity drift",
    description:
      "Checkpoints indexed to each pool’s baseline of 100. Hollow points indicate low confidence.",
    table: "Checkpoint values",
    height: 290,
    weight: 12,
  },
  sawtooth: {
    title: "Remaining quota & resets",
    description:
      "Solid traces show observations. Dashed spans connect sparse or inferred boundaries. ▲ Standard reset · ◆ Extra/partial reset · ◇ Overlapping epoch · ○ Unattributed burn.",
    table: "Reset and unattributed burn evidence",
    height: 320,
    weight: 7,
  },
  rings: {
    title: "Used, remaining & White Pace",
    description:
      "The white tick shows where usage would sit on an even pace across the weekly window.",
    table: "Weekly pool values",
    height: 320,
    weight: 5,
  },
  sunburst: {
    title: "Model mix by pool & capability tier",
    description: "Select a sector to zoom in. Select the center to go back.",
    table: "Model values",
    height: 330,
    weight: 7,
  },
  share: {
    title: "Share of Tier S+A output",
    description: "Local output on frontier and workhorse models in the selected lookback.",
    table: "Tier S+A totals",
    height: 255,
    weight: 5,
  },
  radar: {
    title: "Weekly capacity & capability radar",
    description:
      "Each axis is scaled to the highest plotted pool. Consistency appears when two epochs can be compared for every pool.",
    table: "Radar values",
    height: 290,
    weight: 5,
  },
  daily: {
    title: "Daily tokens by subscription",
    description:
      "Select a day bar or use the date control to read its full token and quota records.",
    table: "Daily totals by provider",
    height: 285,
    weight: 7,
  },
  storage: {
    title: "Session Storage & Footprint",
    description:
      "Allocated space by provider and directory. Select a block to zoom in. Worktrees include project files.",
    table: "Directory values",
    height: 300,
    weight: 12,
  },
} as const;

export type CardId = keyof typeof cards;
export const cardIds = Object.keys(cards).filter(isCardId);
export function isCardId(value: string): value is CardId {
  return Object.hasOwn(cards, value);
}

export type ChartState = {
  basis: ChartBasis;
  driftBasis: DriftChartBasis;
  driftFilter: string;
  scale: ComparisonScale;
  date: string | null;
  decals: boolean;
};

export function initialChartState(inputs: ChartInputs): ChartState {
  return {
    basis: "sol",
    driftBasis: "index",
    driftFilter: "",
    scale: "actual",
    date: inputs.report.daily.at(-1)?.date ?? null,
    decals: false,
  };
}

export function chartFor(
  id: CardId,
  inputs: ChartInputs,
  state = initialChartState(inputs),
): ChartOption | null {
  const { report, storage } = inputs;
  let option: ChartOption | null;
  switch (id) {
    case "drift":
      option = driftOption(inputs, state.driftBasis, state.driftFilter);
      break;
    case "sawtooth":
      option = sawtoothOption(report);
      break;
    case "rings":
      option = ringsOption(inputs);
      break;
    case "sunburst":
      option = sunburstOption(report, state.basis);
      break;
    case "share":
      option = shareOption(report);
      break;
    case "radar":
      option = radarOption(inputs, state.scale);
      break;
    case "daily":
      option = dailyOption(report, state.basis, state.date);
      break;
    case "storage":
      option = storageOption(storage);
      break;
  }
  return option && accessible(option, cards[id].description, state.decals);
}

export type TableData = {
  headings: readonly string[];
  rows: readonly (readonly (string | number)[])[];
};
const table = (headings: string[], rows: TableData["rows"]): TableData => ({ headings, rows });
export const unplotted: Record<CardId, string> = {
  drift: "An eligible baseline and capacity checkpoints are needed to plot change.",
  sawtooth: "Weekly quota observations are unavailable for this range.",
  rings: "Weekly quota snapshots are unavailable.",
  sunburst: "No values are available for this token basis.",
  share: "No Tier S+A output was observed in this range.",
  radar: "No comparable weekly capacity estimates are available.",
  daily: "No daily values are available for this token basis.",
  storage: "No measured storage is available.",
};

export function tableFor(id: CardId, input: ChartInputs, state: ChartState): TableData {
  const { drift, storage, report } = input;
  switch (id) {
    case "drift":
      return table(
        ["Pool", "Checkpoint", "Index", "Sol-eq output", "Confidence"],
        (drift?.pools ?? [])
          .filter((pool) => !state.driftFilter || state.driftFilter === driftPoolName(pool))
          .flatMap((pool) =>
            pool.points.map((p) => [
              driftPoolName(pool),
              p.checkpointAt,
              p[state.driftBasis]?.toFixed(1) ?? "—",
              p.solEqOutput === null ? "—" : whole.format(p.solEqOutput),
              percent(p.confidence * 100),
            ]),
          ),
      );
    case "sawtooth":
      return table(
        ["Pool", "Timestamp", "Event", "Before", "After", "Source"],
        report.resetTimelines.flatMap((row) => [
          ...row.traces.flatMap((points) => {
            const start = points[0];
            const end = points.at(-1);
            if (!start || !end) return [];
            const meta =
              quotaSources[row.source] + (row.unverifiedScope ? " · scope unverified" : "");
            return [
              [
                poolName(row.provider, row.windowId),
                end.at,
                "Observed span end",
                percent(start.remainingPercent),
                percent(end.remainingPercent),
                meta,
              ],
            ];
          }),
          ...row.resets.map((r) => [
            poolName(row.provider, row.windowId),
            r.at,
            resetName(r.kind),
            percent(r.beforeRemaining),
            percent(r.afterRemaining),
            resetSource(r.source) +
              (r.corroborationAt ? ` · Claude Code notice ${r.corroborationAt}` : ""),
          ]),
          ...(row.foreignBurn ?? []).map((r) => [
            poolName(row.provider, row.windowId),
            r.to,
            `Unattributed +${r.points.toFixed(1)} pp`,
            percent(r.beforeRemaining),
            percent(r.afterRemaining),
            quotaSources[row.source],
          ]),
        ]),
      );
    case "rings":
      return table(
        ["Weekly pool", "Observed", "Used", "Remaining", "White Pace"],
        ringRows(input).map((row) => [
          row.name,
          row.at,
          percent(row.used),
          percent(100 - row.used),
          percent(row.ideal),
        ]),
      );
    case "sunburst":
      return table(
        ["Pool", "Tier", "Model", bases[state.basis]],
        report.models.map((row) => [
          poolName(row.provider, modelPool(row)),
          row.capabilityTier ?? "Unmapped",
          row.model,
          whole.format(modelValue(row, state.basis)),
        ]),
      );
    case "share":
      return table(
        ["Provider", "Tier S+A output"],
        providers.map((provider) => [
          providerName(provider),
          whole.format(
            report.models
              .filter((row) => row.provider === provider)
              .reduce((sum, row) => sum + modelValue(row, "tierSA"), 0),
          ),
        ]),
      );
    case "radar":
      return table(
        ["Pool", "Basis / Scale", ...radarAxes.map((a) => a.name)],
        radarRows(input, state.scale).map((row) => [
          row.name,
          row.annotation,
          ...radarAxes.map(({ key }) => (row[key] === null ? "—" : whole.format(row[key]))),
        ]),
      );
    case "daily":
      return table(
        ["Date", ...providers.map(providerName)],
        report.daily.map((day) => [
          day.date,
          ...providers.map((p) =>
            whole.format(
              day.models
                .filter((row) => row.provider === p)
                .reduce((sum, row) => sum + modelValue(row, state.basis), 0),
            ),
          ),
        ]),
      );
    case "storage":
      return table(
        ["Provider", "Directory", "Contents", "Allocated", "Logical", "Files"],
        (storage?.providers ?? []).flatMap((row) =>
          row.groups.map((group) => [
            providerName(row.provider),
            group.pathHint + (group.rootSymlink ? " · symbolic-link root" : ""),
            categoryNames[group.category],
            bytes(group.allocatedBytes),
            bytes(group.logicalBytes),
            whole.format(group.files),
          ]),
        ),
      );
  }
}

export function mixDecomposition(drift?: ChartInputs["drift"]): TableData {
  return table(
    ["Pool", "Raw change", "Tier S+A change", "Sol-eq change", "Verdict"],
    (drift?.pools ?? []).map((row) => [
      driftPoolName(row),
      percent(row.weekOverWeek?.rawPct ?? null),
      percent(row.weekOverWeek?.tierSAPct ?? null),
      percent(row.weekOverWeek?.solEqPct ?? null),
      row.verdict,
    ]),
  );
}

export function localDailyTables(
  row: ChartInputs["report"]["daily"][number],
): [TableData, TableData] {
  return [
    table(
      [
        "Provider / Model",
        "Uncached input",
        "Fresh input",
        "Cache read",
        "Cache write",
        "Output",
        "Reasoning",
        "Turns",
        "Sessions",
      ],
      row.models.map((m) => [
        `${providerName(m.provider)} · ${m.model}`,
        whole.format(m.tokens.input),
        whole.format(m.tokens.input + m.tokens.cacheWrite),
        whole.format(m.tokens.cacheRead),
        whole.format(m.tokens.cacheWrite),
        whole.format(m.tokens.output),
        whole.format(m.tokens.reasoning),
        whole.format(m.turns),
        whole.format(m.sessions),
      ]),
    ),
    table(
      ["Provider / Pool", "Source", "Observed", "Used", "Next reset"],
      row.quotaSnapshots.map((q) => [
        poolName(q.provider, q.windowId),
        quotaSources[q.source] +
          (q.scopedAccount ? " · other account" : "") +
          (q.foreignDevice ? " · other device" : "") +
          (q.unverifiedScope ? " · scope unverified" : ""),
        q.at,
        percent(q.usedPercent),
        q.resetAt ?? "—",
      ]),
    ),
  ];
}

export const driftLevels = {
  stable: { icon: "✓", label: "Stable" },
  warning: { icon: "▲", label: "Warning" },
  alert: { icon: "!", label: "Alert" },
  insufficient: { icon: "○", label: "Insufficient evidence" },
  confounded: { icon: "◇", label: "Uncertain attribution" },
} as const;

export function usageTiles(
  report: ChartInputs["report"] & {
    totals: { input: number; cacheWrite: number; cacheRead: number; output: number };
    events: number;
  },
) {
  return [
    {
      title: "Fresh input",
      value: compact.format(report.totals.input + report.totals.cacheWrite),
      detail: "Uncached input + cache writes",
    },
    {
      title: "Local output",
      value: compact.format(report.totals.output),
      detail: `${whole.format(report.events)} usage records`,
    },
    {
      title: "Cache reads",
      value: compact.format(report.totals.cacheRead),
      detail: "Reported by local transcripts",
    },
    {
      title: "Aligned quota epochs",
      value: whole.format(report.windows.filter((w) => w.tokensPer1Pct !== null).length),
      detail: `${report.windows.length} observed epochs`,
    },
  ];
}

export { ringRows } from "./options/composition.js";
export { driftBases, driftPoolName } from "./options/timeline.js";
