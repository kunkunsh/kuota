// Couples option builders to the modules registered in the ECharts runtime.
import type { ComposeOption } from "echarts/core";
import type {
  LineSeriesOption,
  BarSeriesOption,
  PieSeriesOption,
  SunburstSeriesOption,
  TreemapSeriesOption,
  RadarSeriesOption,
} from "echarts/charts";
import type {
  GridComponentOption,
  TooltipComponentOption,
  LegendComponentOption,
  DataZoomComponentOption,
  MarkLineComponentOption,
  MarkAreaComponentOption,
  MarkPointComponentOption,
  GraphicComponentOption,
  RadarComponentOption,
  AriaComponentOption,
} from "echarts/components";
import type { XAxisComponentOption, YAxisComponentOption } from "echarts/types/dist/option";

export type ChartOption = ComposeOption<
  | LineSeriesOption
  | BarSeriesOption
  | PieSeriesOption
  | SunburstSeriesOption
  | TreemapSeriesOption
  | RadarSeriesOption
  | GridComponentOption
  | TooltipComponentOption
  | LegendComponentOption
  | DataZoomComponentOption
  | MarkLineComponentOption
  | MarkAreaComponentOption
  | MarkPointComponentOption
  | GraphicComponentOption
  | RadarComponentOption
  | AriaComponentOption
  | XAxisComponentOption
  | YAxisComponentOption
>;
