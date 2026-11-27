// Exercises the browser option path and real SVG rendering against one fixture.
import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { cardIds, cards, chartFor, initialChartState, tableFor } from "../src/index.js";
import { offlineScript, renderChartSvg } from "../src/offline.js";
import { fixture } from "./fixture.js";

describe("dashboard chart options", () => {
  const live = fixture();
  const offline = JSON.parse(JSON.stringify(live)) as typeof live;
  const state = initialChartState(live);
  for (const id of cardIds) {
    test(`${id} plots local records and exposes their table in both report hosts`, () => {
      const web = chartFor(id, live, state);
      const saved = chartFor(id, offline);
      expect(web).not.toBeNull();
      expect(saved).not.toBeNull();
      const dropFormatters = (option: typeof web) => JSON.parse(JSON.stringify(option));
      expect(dropFormatters(web)).toEqual(dropFormatters(saved));
      expect(tableFor(id, live, state).rows.length).toBeGreaterThan(0);
      if (!saved) return;
      const svg = renderChartSvg(saved, 760, cards[id].height);
      expect(/^<svg\b/.test(svg)).toBe(true);
      expect((svg.match(/<(?:path|polygon|circle|text)\b/g) ?? []).length).toBeGreaterThan(1);
      expect(svg.includes("NaN")).toBe(false);
      const normalized = svg.replace(/zr\d+/g, "zr");
      expect(createHash("sha256").update(normalized).digest("hex")).toMatchSnapshot();
    });
  }
  test("keeps the inline code hash pinned and within the runtime size gate", () => {
    const { source, sha256 } = offlineScript();
    expect(createHash("sha256").update(source).digest("base64")).toBe(sha256);
    expect(Buffer.byteLength(source)).toBeLessThanOrEqual(750_000);
    expect(/<\/script/i.test(source)).toBe(false);
  });

  test("radar chart normalizes capacity and visually distinguishes native vs extrapolated series", () => {
    const actualOption = chartFor("radar", live, { ...state, scale: "actual" });
    expect(actualOption).not.toBeNull();
    const actualData = (actualOption as any).series[0].data;
    const actualLegend = (actualOption as any).legend.formatter;
    const actualTooltip = (actualOption as any).tooltip.formatter;
    expect(actualData.length).toBeGreaterThan(0);
    for (const item of actualData) {
      expect(actualLegend(item.name)).toContain("[Native]");
      expect(actualTooltip({ name: item.name })).toContain("measured native");
      expect(item.lineStyle.type).toBe("solid");
      expect(item.areaStyle.opacity).toBe(0.14);
    }

    const scaled1xOption = chartFor("radar", live, { ...state, scale: "1x" });
    expect(scaled1xOption).not.toBeNull();
    const scaled1xData = (scaled1xOption as any).series[0].data;
    const scaled1xLegend = (scaled1xOption as any).legend.formatter;
    const scaled1xTooltip = (scaled1xOption as any).tooltip.formatter;
    // Providers in fixture: codex (10x Pro default), claude (20x Max default), antigravity (20x Ultra default)
    // When scaled to 1x, all 20x / 10x series should be marked as Scaled and rendered dashed
    const extrapolatedItems = scaled1xData.filter((item: any) => item.lineStyle.type === "dashed");
    expect(extrapolatedItems.length).toBeGreaterThan(0);
    for (const item of extrapolatedItems) {
      expect(scaled1xLegend(item.name)).toMatch(/\[Scaled \d+x → 1x\]/);
      expect(scaled1xTooltip({ name: item.name })).toContain("extrapolated");
      expect(item.lineStyle.width).toBe(2);
      expect(item.itemStyle.borderWidth).toBe(2);
      expect(item.areaStyle.opacity).toBe(0.05);
    }

    // Verify SVG renders cleanly for scaled option without NaN or broken nodes
    const svg1x = renderChartSvg(scaled1xOption, 760, cards.radar.height);
    expect(/^<svg\b/.test(svg1x)).toBe(true);
    expect(svg1x.includes("NaN")).toBe(false);
    expect(svg1x.includes("stroke-dasharray")).toBe(true);

    const scaled20xOption = chartFor("radar", live, { ...state, scale: "20x" });
    const scaled20xData = (scaled20xOption as any).series[0].data;
    const scaled20xLegend = (scaled20xOption as any).legend.formatter;
    // 20x providers (claude, antigravity) will be Native 20x, codex (10x) will be Extrapolated 10x -> 20x
    const native20x = scaled20xData.filter((item: any) => item.lineStyle.type === "solid");
    const extra20x = scaled20xData.filter((item: any) => item.lineStyle.type === "dashed");
    expect(native20x.length).toBeGreaterThan(0);
    expect(extra20x.length).toBeGreaterThan(0);
    for (const item of native20x) {
      expect(scaled20xLegend(item.name)).toContain("[Native]");
    }
    for (const item of extra20x) {
      expect(scaled20xLegend(item.name)).toContain("[Extrapolated from 10x → 20x]");
    }
  });
});
