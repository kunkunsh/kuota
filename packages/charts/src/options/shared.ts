// Applies consistent axes, legend, tooltip and accessibility defaults.
import { theme } from "../theme.js";
import type { ChartOption } from "./types.js";

export const tooltip = {
  renderMode: "richText",
  confine: true,
  backgroundColor: theme.raised,
  borderColor: theme.axis,
  textStyle: { color: theme.text, fontSize: 12 },
} as const;

export const legend = {
  type: "scroll",
  top: 0,
  itemWidth: 11,
  itemHeight: 9,
  textStyle: { color: theme.text2, fontSize: 11 },
  pageTextStyle: { color: theme.text2 },
} as const;

export const axis = {
  axisLabel: { color: theme.text2, hideOverlap: true, fontSize: 11 },
  axisLine: { lineStyle: { color: theme.axis } },
  axisTick: { show: false },
  splitLine: { lineStyle: { color: theme.grid } },
} as const;

export function accessible(option: ChartOption, description: string, decals = false): ChartOption {
  return {
    useUTC: true,
    backgroundColor: "transparent",
    textStyle: { fontFamily: "system-ui, sans-serif" },
    animationDuration: 360,
    animationDurationUpdate: 320,
    animationEasing: "cubicOut",
    aria: { enabled: true, label: { description }, decal: { show: decals } },
    ...option,
  };
}

export function values(param: unknown): [number, number] | null {
  if (!param || typeof param !== "object" || !("value" in param)) return null;
  const value = param.value;
  if (!Array.isArray(value) || typeof value[0] !== "number" || typeof value[1] !== "number")
    return null;
  return [value[0], value[1]];
}

export function itemName(param: unknown): string {
  return param && typeof param === "object" && "name" in param && typeof param.name === "string"
    ? param.name
    : "";
}

export function itemNumber(param: unknown): number {
  return param && typeof param === "object" && "value" in param && typeof param.value === "number"
    ? param.value
    : 0;
}
