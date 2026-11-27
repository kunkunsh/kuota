// Registers chart and component modules independently of the host renderer.
import { use } from "echarts/core";
import {
  LineChart,
  BarChart,
  PieChart,
  SunburstChart,
  TreemapChart,
  RadarChart,
} from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  MarkLineComponent,
  MarkAreaComponent,
  MarkPointComponent,
  GraphicComponent,
  RadarComponent,
  AriaComponent,
} from "echarts/components";
import { LabelLayout } from "echarts/features";

use([
  LineChart,
  BarChart,
  PieChart,
  SunburstChart,
  TreemapChart,
  RadarChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  MarkLineComponent,
  MarkAreaComponent,
  MarkPointComponent,
  GraphicComponent,
  RadarComponent,
  AriaComponent,
  LabelLayout,
]);
