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
});
