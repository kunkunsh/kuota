import { describe, expect, it } from "vitest";
import { calculatePace, resolveIdealPace, windowPace, type PaceInput } from "./pace.js";

const start = new Date("2026-11-01T00:00:00.000Z");
const end = new Date("2026-11-08T00:00:00.000Z");

const fixed: PaceInput = {
  now: new Date("2026-11-04T12:00:00.000Z"),
  startAt: start,
  resetAt: end,
  usedPercent: 55,
  semantics: "fixed",
  startSource: "provider",
};

describe("calculatePace", () => {
  it("produces the single ideal mark for a seven-day fixed window", () => {
    expect(calculatePace(fixed)).toEqual({
      elapsedFraction: 0.5,
      idealUsedPercent: 50,
      idealRemainingPercent: 50,
      actualUsedPercent: 55,
      paceDeltaPoints: 5,
      paceRatio: 1.1,
      remainingHours: 84,
      quality: "exact",
    });
  });

  it("allows explicitly labeled inferred fixed starts", () => {
    expect(calculatePace({ ...fixed, startSource: "inferred" })?.quality).toBe("inferred");
  });

  it("reports no pace ratio before any of the window has elapsed", () => {
    expect(calculatePace({ ...fixed, now: start, usedPercent: 0 })).toMatchObject({
      elapsedFraction: 0,
      idealUsedPercent: 0,
      paceRatio: null,
      paceDeltaPoints: 0,
    });
  });

  it("clamps the elapsed marker at reset even if observation is delayed", () => {
    expect(
      calculatePace({ ...fixed, now: new Date("2026-11-09T00:00:00Z"), usedPercent: 100 }),
    ).toMatchObject({
      elapsedFraction: 1,
      idealUsedPercent: 100,
      idealRemainingPercent: 0,
      remainingHours: 0,
    });
  });

  it("allows first-use windows only with provider-supplied concrete starts", () => {
    expect(calculatePace({ ...fixed, semantics: "first_use" })?.quality).toBe("exact");
    expect(calculatePace({ ...fixed, semantics: "first_use", startSource: "inferred" })).toBeNull();
  });

  it.each(["rolling", "unknown"] as const)("hides an ideal mark for %s windows", (semantics) => {
    expect(calculatePace({ ...fixed, semantics })).toBeNull();
  });

  it("rejects missing/unknown starts and invalid timestamps", () => {
    expect(calculatePace({ ...fixed, startAt: null })).toBeNull();
    expect(calculatePace({ ...fixed, startSource: "unknown" })).toBeNull();
    expect(calculatePace({ ...fixed, resetAt: start })).toBeNull();
    expect(calculatePace({ ...fixed, now: new Date("2026-10-31T00:00:00Z") })).toBeNull();
    expect(calculatePace({ ...fixed, now: new Date("invalid") })).toBeNull();
  });

  it.each([-1, 101, NaN, Infinity, null])("rejects invalid usedPercent %s", (usedPercent) => {
    expect(calculatePace({ ...fixed, usedPercent })).toBeNull();
  });
});

describe("windowPace", () => {
  it("computes exact pace for Codex 7-day secondary window even with < 24h remaining", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const resetAt = new Date(now.getTime() + 12 * 3_600_000).toISOString(); // 12h left out of 168h
    const result = windowPace(
      {
        windowId: "secondary",
        usedPercent: 90,
        remainingPercent: 10,
        resetAt,
        windowSeconds: 604_800,
        durationSource: "provider",
        cadence: "weekly",
        scope: "all",
      },
      now,
    );
    expect(result).not.toBeNull();
    expect(result!.elapsedFraction).toBeCloseTo(156 / 168, 5);
    expect(result!.idealRemainingPercent).toBeCloseTo((12 / 168) * 100, 3);
    expect(result!.quality).toBe("exact");
    expect(result!.status).toBe("on_pace");
  });

  it("matches §4.2 Claude and Codex examples and computes linear depletion lead", () => {
    const now = new Date("2026-11-27T00:00:00.000Z");
    const claude = windowPace(
      {
        windowId: "weekly.all",
        usedPercent: 83,
        remainingPercent: 17,
        resetAt: new Date(now.getTime() + 87 * 3_600_000).toISOString(),
        windowSeconds: 604_800,
        durationSource: "catalog",
        cadence: "weekly",
        scope: "all",
      },
      now,
    );
    expect(claude?.idealRemainingPercent).toBeCloseTo(51.79, 1);
    expect(claude?.deltaPoints).toBeCloseTo(34.79, 1);
    expect(claude?.status).toBe("too_fast");
    expect(claude?.projectedDepletionLeadMs).toBeCloseTo(
      168 * 3_600_000 * (1 - 81 / 168 / 0.83),
      -3,
    );

    const codex = windowPace(
      {
        windowId: "secondary",
        usedPercent: 100,
        remainingPercent: 0,
        resetAt: new Date(now.getTime() + 193 * 60_000).toISOString(),
        windowSeconds: 604_800,
        durationSource: "provider",
        cadence: "weekly",
        scope: "all",
      },
      now,
    );
    expect(codex?.status).toBe("exhausted");
    expect(codex?.deltaPoints).toBeCloseTo(1.91, 1);
  });

  it("detects rolled-over windows (E7) and aging/stale freshness (E5/E6)", () => {
    const now = new Date("2026-11-27T12:00:00.000Z");
    const rolled = windowPace(
      {
        windowId: "secondary",
        usedPercent: 90,
        remainingPercent: 10,
        resetAt: "2026-11-27T11:00:00.000Z",
        windowSeconds: 604_800,
        durationSource: "provider",
      },
      now,
      { fetchedAt: "2026-11-27T10:00:00.000Z" },
    );
    expect(rolled?.freshness).toBe("rolled");

    const aging = windowPace(
      {
        windowId: "secondary",
        usedPercent: 40,
        remainingPercent: 60,
        resetAt: "2026-11-30T12:00:00.000Z",
        windowSeconds: 604_800,
        durationSource: "provider",
      },
      now,
      { fetchedAt: "2026-11-27T10:00:00.000Z" },
    );
    expect(aging?.freshness).toBe("aging");

    const stale = windowPace(
      {
        windowId: "secondary",
        usedPercent: 40,
        remainingPercent: 60,
        resetAt: "2026-11-30T12:00:00.000Z",
        windowSeconds: 604_800,
        durationSource: "provider",
      },
      now,
      { fetchedAt: "2026-11-27T05:00:00.000Z" },
    );
    expect(stale?.freshness).toBe("stale");
  });
});

describe("resolveIdealPace", () => {
  it("calculates ideal pace for weekly window with 3.5 days remaining (mid-cycle)", () => {
    const now = new Date("2026-11-04T12:00:00.000Z");
    const resetAt = new Date("2026-11-08T00:00:00.000Z").toISOString(); // exactly 3.5 days left out of 7 days
    const result = resolveIdealPace(
      { windowId: "weekly", resetAt, remainingPercent: 60 },
      "claude",
      now,
    );
    expect(result).not.toBeNull();
    expect(result?.idealUsedPercent).toBe(50);
    expect(result?.idealRemainingPercent).toBe(50);
    expect(result?.paceStatus).toBe("ahead"); // remaining (60%) > ideal remaining (50%)
  });

  it("calculates ideal pace for monthly window with 15 days remaining", () => {
    const now = new Date("2026-11-15T00:00:00.000Z");
    const resetAt = new Date("2026-11-30T00:00:00.000Z").toISOString(); // 15 days left out of 30 days
    const result = resolveIdealPace(
      { windowId: "monthly.token_plan", resetAt, remainingPercent: 30 },
      "mimo",
      now,
    );
    expect(result).not.toBeNull();
    expect(result?.idealRemainingPercent).toBe(50);
    expect(result?.paceStatus).toBe("behind"); // remaining (30%) < ideal remaining (50%)
  });

  it("handles window with no reset timestamp cleanly", () => {
    expect(resolveIdealPace({ windowId: "unlimited" })).toBeNull();
  });
});
