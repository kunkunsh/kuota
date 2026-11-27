// Mounts interactive charts with canvas, reduced motion and resize handling.
import "./registry.js";
import { init, use, type EChartsType } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import type { ChartOption } from "./options/types.js";

use([CanvasRenderer]);

export function mountChart(element: HTMLElement) {
  const chart = init(element, undefined, { renderer: "canvas" });
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let option: ChartOption | undefined;
  const update = (next: ChartOption | undefined) => {
    option = next;
    if (option) chart.setOption({ ...option, animation: !motion.matches }, { notMerge: true });
    else chart.clear();
  };
  const onMotionChange = () => update(option);
  const observer = new ResizeObserver(() => chart.resize());
  observer.observe(element);
  motion.addEventListener("change", onMotionChange);
  return {
    chart,
    update,
    dispose() {
      observer.disconnect();
      motion.removeEventListener("change", onMotionChange);
      chart.dispose();
    },
  };
}

export type { EChartsType };
