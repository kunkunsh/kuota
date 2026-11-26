import { describe, expect, it } from "vitest";
import {
  formatFractionPercent,
  formatPaceDeltaLabel,
  formatPaceStatusLabel,
  formatRemainingDuration,
  formatResetDate,
  formatWindowLabel,
  sortWindowsForDisplay,
} from "./format.js";

describe("core format helpers", () => {
  it("formats remaining durations and <1% edge cases cleanly", () => {
    expect(formatRemainingDuration(null)).toBe("Now");
    expect(formatRemainingDuration(0)).toBe("Now");
    expect(formatRemainingDuration(45 * 60_000)).toBe("45m");
    expect(formatRemainingDuration(193 * 60_000)).toBe("3h 13m");
    expect(formatRemainingDuration(87 * 3_600_000)).toBe("3d 15h");
    expect(formatFractionPercent(0.004)).toBe("<1");
    expect(formatFractionPercent(0)).toBe("0");
    expect(formatFractionPercent(0.326)).toBe("33");
  });

  it("formats pace statuses without ambiguous ahead/behind wording", () => {
    expect(formatPaceStatusLabel("too_fast", "en")).toBe("Too fast");
    expect(formatPaceStatusLabel("too_fast", "zh")).toBe("明显超前");
    expect(formatPaceDeltaLabel(0.12, "zh")).toBe("超前 +12 点");
    expect(formatPaceDeltaLabel(-0.08, "zh")).toBe("富余 8 点");
  });

  it("sorts windows by duration/priority and formats labels", () => {
    const sorted = sortWindowsForDisplay([
      {
        windowId: "primary",
        usedPercent: 10,
        remainingPercent: 90,
        resetAt: null,
        windowSeconds: 18_000,
      },
      {
        windowId: "secondary",
        usedPercent: 40,
        remainingPercent: 60,
        resetAt: null,
        windowSeconds: 604_800,
      },
      {
        windowId: "weekly.opus",
        usedPercent: 20,
        remainingPercent: 80,
        resetAt: null,
        windowSeconds: 604_800,
        scope: "model",
        scopeLabel: "Opus",
      },
    ]);
    expect(sorted.map((w) => w.windowId)).toEqual(["secondary", "primary", "weekly.opus"]);
    expect(formatWindowLabel("secondary")).toBe("Week");
    expect(formatWindowLabel("primary")).toBe("5h");
    expect(formatWindowLabel("weekly.opus", "Opus")).toBe("Week · Opus");
    expect(formatResetDate("2026-11-10T08:05:00")).toMatch(/^Nov 10 08:05$/);
  });
});
